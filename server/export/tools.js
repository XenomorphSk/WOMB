/** Toolchain helpers for exports: cached downloads, archive extraction, child processes. */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DATA_DIR, which } from '../util.js';

export const TOOLCHAINS = path.join(DATA_DIR, 'toolchains');
const inflight = new Map();

/** Download `url` once into .womb/toolchains/<name> (atomic, with progress). Returns the local path. */
export async function cached(name, url, log = () => {}) {
  const file = path.join(TOOLCHAINS, name);
  if (fs.existsSync(file)) return file;
  if (inflight.has(file)) return inflight.get(file);
  const p = (async () => {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    log({ type: 'log', text: `baixando ${name} (só na primeira vez)…` });
    const r = await fetch(url, { redirect: 'follow' });
    if (!r.ok || !r.body) throw new Error(`download falhou: ${url} (${r.status})`);
    const total = +r.headers.get('content-length') || 0;
    const out = fs.createWriteStream(file + '.part');
    let got = 0, lastPct = -1;
    for await (const chunk of r.body) {
      got += chunk.length;
      if (!out.write(chunk)) await new Promise(res => out.once('drain', res));
      const pct = total ? Math.floor(got / total * 100) : -1;
      if (pct !== lastPct && pct % 5 === 0) { lastPct = pct; log({ type: 'progress', text: `${name}`, value: total ? got / total : null, mb: +(got / 1048576).toFixed(1) }); }
    }
    await new Promise((res, rej) => out.end(err => (err ? rej(err) : res())));
    await fsp.rename(file + '.part', file);
    return file;
  })().finally(() => inflight.delete(file));
  inflight.set(file, p);
  return p;
}

/** Run a command; rejects with its output on failure. */
export function run(cmd, args, { cwd, env, log } = {}) {
  return new Promise((resolve, reject) => {
    const ch = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, windowsHide: true });
    let out = '';
    ch.stdout.on('data', d => { out += d; });
    ch.stderr.on('data', d => { out += d; });
    ch.on('error', e => reject(new Error(`${path.basename(cmd)}: ${e.message}`)));
    ch.on('close', code => {
      if (code === 0) resolve(out);
      else { log?.({ type: 'log', text: out.trim().split('\n').slice(-15).join('\n') }); reject(new Error(`${path.basename(cmd)} falhou (código ${code})`)); }
    });
  });
}

/** Extract a .zip into dir (uses unzip, or bsdtar which ships with Windows 10+ and macOS). */
export async function extract(archive, dir) {
  await fsp.mkdir(dir, { recursive: true });
  if (which('unzip')) await run('unzip', ['-q', '-o', archive, '-d', dir]);
  else await run('tar', ['-xf', archive, '-C', dir]);
}

/** Extract once into .womb/toolchains/<name>/ and return that directory. */
export async function extracted(name, archive) {
  const dir = path.join(TOOLCHAINS, name);
  if (fs.existsSync(path.join(dir, '.ok'))) return dir;
  await fsp.rm(dir, { recursive: true, force: true });
  await extract(archive, dir);
  await fsp.writeFile(path.join(dir, '.ok'), new Date().toISOString());
  return dir;
}

/** Download + extract once into .womb/toolchains/<name>/ (the archive is deleted afterwards to save disk). */
export async function toolchainDir(name, url, log = () => {}) {
  const dir = path.join(TOOLCHAINS, name);
  if (fs.existsSync(path.join(dir, '.ok'))) return dir;
  const archive = await cached(name + '.zip', url, log);
  log({ type: 'log', text: `extraindo ${name}…` });
  await extracted(name, archive);
  await fsp.rm(archive, { force: true });
  return dir;
}

/** Zip a directory's contents (zip -r, falling back to bsdtar). */
export async function zipDir(srcDir, outFile, { entry = '.' } = {}) {
  await fsp.rm(outFile, { force: true });
  if (which('zip')) await run('zip', ['-qr', '-y', outFile, entry], { cwd: srcDir });
  else await run('tar', ['-a', '-cf', outFile, entry], { cwd: srcDir });
}

export async function dirSize(dir) {
  let n = 0;
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    n += e.isDirectory() ? await dirSize(f) : (await fsp.lstat(f)).size;
  }
  return n;
}
export const mb = n => (n / 1048576).toFixed(1) + ' MB';
export const javaBin = () => which('java') || (process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'java') : null);
export const keytoolBin = () => which('keytool') || (process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'keytool') : null);
