/** Standalone web build: the game + the Womb runtime + the needed three.js files, with relative import maps. */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ROOT, ENGINE_DIR, listTree } from '../util.js';

const THREE_DIR = path.join(ROOT, 'node_modules', 'three');
const SKIP_PROJECT = new Set(['.git', '.womb', 'CLAUDE.md', 'AGENTS.md', 'node_modules', '.gitignore']);
// big three.js extras that games built with Womb don't load
const SKIP_THREE = [/^build\/(?!three\.module\.js$)/, /^examples\/jsm\/libs\/(rhino3dm|ammo|lottie|mmdparser|basis\/.*\.js$)/, /^examples\/jsm\/libs\/draco\/(?!gltf\/)/];

async function copyFiltered(src, dst, rel, skip) {
  for (const e of await fsp.readdir(src, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (skip(r, e)) continue;
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) { await fsp.mkdir(d, { recursive: true }); await copyFiltered(s, d, r, skip); }
    else { await fsp.mkdir(dst, { recursive: true }); await fsp.copyFile(s, d); }
  }
}

export async function buildWeb(projectDir, out, log = () => {}) {
  log({ type: 'log', text: 'montando build web…' });
  await fsp.rm(out, { recursive: true, force: true });
  await fsp.mkdir(out, { recursive: true });
  await copyFiltered(projectDir, out, '', r => SKIP_PROJECT.has(r.split('/')[0]));
  await copyFiltered(ENGINE_DIR, path.join(out, 'womb'), '', () => false);
  await copyFiltered(THREE_DIR, path.join(out, 'vendor/three'), '', (r, e) => {
    const parts = r.split('/');
    if (parts[0] !== 'build' && parts[0] !== 'examples') return true;
    if (parts[0] === 'examples' && parts.length >= 2 && parts[1] !== 'jsm') return true;
    return e.isDirectory() ? /^examples\/jsm\/libs\/rhino3dm$/.test(r) : SKIP_THREE.some(x => x.test(r));
  });
  for (const html of (await listTree(out)).filter(f => f.path.endsWith('.html') && !f.path.startsWith('vendor/') && !f.path.startsWith('womb/'))) {
    const file = path.join(out, html.path);
    const depth = html.path.split('/').length - 1;
    const up = depth ? '../'.repeat(depth) : './';
    let src = await fsp.readFile(file, 'utf8');
    src = src.replaceAll('"/engine/', `"${up}womb/`).replaceAll('"/vendor/', `"${up}vendor/`);
    await fsp.writeFile(file, src);
  }
  return out;
}
