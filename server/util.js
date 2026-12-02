import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PROJECTS_DIR = path.join(ROOT, 'projects');
export const ENGINE_DIR = path.join(ROOT, 'engine');
export const DOCS_DIR = path.join(ROOT, 'docs');
export const DATA_DIR = path.join(ROOT, '.womb');

export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ktx2': 'image/ktx2', '.hdr': 'application/octet-stream',
  '.exr': 'application/octet-stream',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.flac': 'audio/flac',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.fbx': 'application/octet-stream',
  '.obj': 'text/plain', '.mtl': 'text/plain', '.bin': 'application/octet-stream',
  '.vrm': 'model/gltf-binary', '.bvh': 'text/plain',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.mkv': 'video/x-matroska',
  '.task': 'application/octet-stream', '.apk': 'application/vnd.android.package-archive', '.zip': 'application/zip',
  '.wasm': 'application/wasm', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2',
};

/** Classify an uploaded file into an asset folder by extension. */
export function assetKind(filename) {
  const ext = path.extname(filename).toLowerCase();
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ktx2', '.hdr', '.exr'].includes(ext)) return 'textures';
  if (['.mp3', '.ogg', '.wav', '.m4a', '.flac'].includes(ext)) return 'audio';
  if (['.glb', '.gltf', '.fbx', '.obj', '.mtl', '.bin', '.vrm'].includes(ext)) return 'models';
  if (['.bvh'].includes(ext) || filename.toLowerCase().endsWith('.anim.json') || filename.toLowerCase().endsWith('.mocap.json')) return 'animations';
  if (['.mp4', '.webm', '.mov', '.m4v', '.mkv'].includes(ext)) return 'video';
  if (['.ttf', '.otf', '.woff', '.woff2'].includes(ext)) return 'fonts';
  if (['.json', '.tmj', '.tmx', '.ldtk'].includes(ext)) return 'data';
  return 'misc';
}

/** Resolve `rel` inside `base`, refusing anything that escapes it. */
export function safeJoin(base, rel) {
  const p = path.resolve(base, '.' + path.sep + String(rel || '').replace(/^[/\\]+/, ''));
  if (p !== base && !p.startsWith(base + path.sep)) throw Object.assign(new Error('Path escapes base'), { status: 400 });
  return p;
}

export function safeName(name) {
  const n = String(name || '').trim().replace(/[^a-zA-Z0-9_\-.]/g, '-').replace(/^[.-]+/, '').slice(0, 64);
  if (!n) throw Object.assign(new Error('Invalid name'), { status: 400 });
  return n;
}

export async function readJSON(file, fallback) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return fallback; }
}

export async function writeJSON(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify(data, null, 2));
}

export async function readBody(req, limit = 512 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('Body too large'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

export async function readJSONBody(req) {
  const b = await readBody(req, 20 * 1024 * 1024);
  if (!b.length) return {};
  try { return JSON.parse(b.toString('utf8')); } catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
}

export function sendJSON(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

export async function sendFile(res, file, extraHeaders = {}) {
  let st;
  try { st = await fsp.stat(file); } catch { return false; }
  if (st.isDirectory()) {
    const idx = path.join(file, 'index.html');
    if (fs.existsSync(idx)) return sendFile(res, idx, extraHeaders);
    return false;
  }
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const range = /^bytes=(\d*)-(\d*)$/.exec(res.req?.headers.range || '');
  if (range && (range[1] || range[2])) {                       // partial content (video seeking)
    let start = range[1] ? +range[1] : st.size - +range[2], end = range[1] && range[2] ? +range[2] : st.size - 1;
    end = Math.min(end, st.size - 1);
    if (start > end || start < 0) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); res.end(); return true; }
    res.writeHead(206, { 'Content-Type': type, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${st.size}`,
      'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', ...extraHeaders });
    fs.createReadStream(file, { start, end }).pipe(res);
    return true;
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', ...extraHeaders });
  if (res.req?.method === 'HEAD') { res.end(); return true; }
  fs.createReadStream(file).pipe(res);
  return true;
}

const IGNORE = new Set(['node_modules', '.git', '.womb']);

/** Recursive file listing (relative paths) with sizes. */
export async function listTree(dir, base = dir, out = []) {
  let entries = [];
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (IGNORE.has(e.name)) continue;
    const full = path.join(dir, e.name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    if (e.isDirectory()) { out.push({ path: rel, dir: true }); await listTree(full, base, out); }
    else { const st = await fsp.stat(full); out.push({ path: rel, size: st.size, mtime: st.mtimeMs }); }
  }
  return out;
}

export async function copyDir(src, dst) {
  await fsp.mkdir(dst, { recursive: true });
  for (const e of await fsp.readdir(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) await copyDir(s, d); else await fsp.copyFile(s, d);
  }
}

export function which(cmd) {
  const paths = (process.env.PATH || '').split(path.delimiter);
  const extra = [path.join(process.env.HOME || '', '.local/bin'), path.join(process.env.HOME || '', '.npm-global/bin')];
  for (const p of [...paths, ...extra]) {
    const f = path.join(p, cmd);
    try { fs.accessSync(f, fs.constants.X_OK); return f; } catch { /* next */ }
  }
  return null;
}
