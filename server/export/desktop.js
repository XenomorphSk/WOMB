/**
 * Desktop executables (Windows x64 / Linux x64 / Linux arm64) by wrapping the web build in a prebuilt Electron runtime.
 * No compiler needed: Electron's release zip is downloaded once, the game goes into resources/app and the binary is renamed.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { toolchainDir, zipDir, run, dirSize, mb, TOOLCHAINS } from './tools.js';

const FALLBACK_ELECTRON = 'v45.6.0';
let electronVersion = null;
async function latestElectron(log) {
  if (electronVersion) return electronVersion;
  try {
    const r = await fetch('https://api.github.com/repos/electron/electron/releases/latest', { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(8000) });
    const j = await r.json();
    if (/^v\d+\.\d+\.\d+$/.test(j.tag_name)) electronVersion = j.tag_name;
  } catch { /* offline: use the pinned version or whatever is cached */ }
  if (!electronVersion) {
    const have = fs.existsSync(TOOLCHAINS) ? await fsp.readdir(TOOLCHAINS).catch(() => []) : [];
    const cachedVer = have.map(f => /^electron-(v[\d.]+)-/.exec(f)?.[1]).filter(Boolean).sort().pop();
    electronVersion = cachedVer || FALLBACK_ELECTRON;
  }
  log({ type: 'log', text: `Electron ${electronVersion}` });
  return electronVersion;
}

export const DESKTOP_TARGETS = {
  windows: { platform: 'win32', arch: 'x64', exe: n => `${n}.exe`, bin: 'electron.exe' },
  linux: { platform: 'linux', arch: 'x64', exe: n => n, bin: 'electron' },
  'linux-arm64': { platform: 'linux', arch: 'arm64', exe: n => n, bin: 'electron' },
};

const MAIN_JS = ({ title, width, height }) => `// Womb desktop runtime (Electron). Serves the game from ./game through the app:// scheme (ES modules need a real origin).
const { app, BrowserWindow, protocol, Menu, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const ROOT = path.join(__dirname, 'game');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.mp4': 'video/mp4',
  '.webm': 'video/webm', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2' };
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }]);
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.whenReady().then(() => {
  protocol.handle('app', async req => {
    let rel = decodeURIComponent(new URL(req.url).pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.join(ROOT, path.normalize(rel));
    if (!file.startsWith(ROOT)) return new Response('forbidden', { status: 403 });
    try {
      const data = await fs.promises.readFile(file);
      return new Response(data, { headers: { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' } });
    } catch { return new Response('not found', { status: 404 }); }
  });
  Menu.setApplicationMenu(null);
  const win = new BrowserWindow({ width: ${width}, height: ${height}, title: ${JSON.stringify(title)}, backgroundColor: '#000000', autoHideMenuBar: true, show: false,
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  win.once('ready-to-show', () => win.show());
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11' || (input.alt && input.key === 'Enter')) { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
    if (input.key === 'F12' && process.env.WOMB_DEBUG) win.webContents.openDevTools();
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.loadURL('app://game/index.html');
});
app.on('window-all-closed', () => app.quit());
`;

/** Build one desktop target from an existing web build. Returns { dir, archive }. */
export async function buildDesktop(target, { webDir, outRoot, name, title, version = '1.0.0', log = () => {} }) {
  const t = DESKTOP_TARGETS[target];
  if (!t) throw new Error('alvo desconhecido: ' + target);
  const ver = await latestElectron(log);
  const zipName = `electron-${ver}-${t.platform}-${t.arch}.zip`;
  const runtime = await toolchainDir(zipName.replace(/\.zip$/, ''), `https://github.com/electron/electron/releases/download/${ver}/${zipName}`, log);

  const folder = `${name}-${target}`;
  const outDir = path.join(outRoot, target);
  const appDir = path.join(outDir, folder);
  await fsp.rm(outDir, { recursive: true, force: true });
  await fsp.mkdir(outDir, { recursive: true });
  await fsp.cp(runtime, appDir, { recursive: true, verbatimSymlinks: true, filter: s => !s.endsWith('.ok') });
  await fsp.rm(path.join(appDir, 'resources', 'default_app.asar'), { force: true });
  const res = path.join(appDir, 'resources', 'app');
  await fsp.cp(webDir, path.join(res, 'game'), { recursive: true });
  await fsp.writeFile(path.join(res, 'package.json'), JSON.stringify({ name: name.toLowerCase().replace(/[^a-z0-9-]/g, '-'), productName: title, version, main: 'main.js' }, null, 2));
  await fsp.writeFile(path.join(res, 'main.js'), MAIN_JS({ title, width: 1280, height: 720 }));
  const exe = t.exe(name);
  await fsp.rename(path.join(appDir, t.bin), path.join(appDir, exe));
  await fsp.rm(path.join(appDir, 'LICENSES.chromium.html'), { force: true });
  let archive;
  if (t.platform === 'linux') {
    await fsp.chmod(path.join(appDir, exe), 0o755);
    // launcher: Chromium's sandbox needs either user namespaces or a setuid helper; fall back gracefully on distros that restrict both
    await fsp.writeFile(path.join(appDir, `${name}.sh`), `#!/bin/sh
DIR="$(cd "$(dirname "$0")" && pwd)"
SB=""
if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = "1" ] || [ "$(cat /proc/sys/kernel/unprivileged_userns_clone 2>/dev/null)" = "0" ]; then
  [ -u "$DIR/chrome-sandbox" ] || SB="--no-sandbox"
fi
exec "$DIR/${exe}" $SB "$@"
`, { mode: 0o755 });
    archive = path.join(outDir, `${folder}.tar.gz`);
    log({ type: 'log', text: 'compactando .tar.gz…' });
    await run('tar', ['-czf', archive, folder], { cwd: outDir, log });
  } else {
    archive = path.join(outDir, `${folder}.zip`);
    log({ type: 'log', text: 'compactando .zip…' });
    await zipDir(outDir, archive, { entry: folder });
  }
  log({ type: 'log', text: `${target}: ${path.basename(archive)} (${mb((await fsp.stat(archive)).size)}, ${mb(await dirSize(appDir))} descompactado)` });
  return { dir: appDir, archive, exe: path.join(appDir, exe) };
}
