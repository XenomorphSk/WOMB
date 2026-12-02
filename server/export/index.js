/** Export pipeline: web build first, then wrap it for each requested platform. */
import path from 'node:path';
import fsp from 'node:fs/promises';
import { ROOT, readJSON } from '../util.js';
import { buildWeb } from './web.js';
import { buildDesktop, DESKTOP_TARGETS } from './desktop.js';
import { buildAndroid } from './android.js';

export const TARGETS = ['web', 'windows', 'linux', 'linux-arm64', 'android'];
export const EXPORTS_DIR = path.join(ROOT, 'exports');

/** targets: subset of TARGETS. log(event) receives {type:'log'|'progress'|'artifact', ...}. */
export async function exportGame(projectDir, { targets = ['web'], orientation, log = () => {} } = {}) {
  const name = path.basename(projectDir);
  const meta = await readJSON(path.join(projectDir, 'womb.json'), {});
  const title = meta.title || name;
  const version = meta.version || '1.0.0';
  const outRoot = path.join(EXPORTS_DIR, name);
  await fsp.mkdir(outRoot, { recursive: true });
  const webDir = path.join(outRoot, 'web');
  await buildWeb(projectDir, webDir, log);
  const artifacts = [];
  if (targets.includes('web')) artifacts.push({ target: 'web', path: webDir });
  for (const t of targets) {
    log({ type: 'step', target: t });
    if (DESKTOP_TARGETS[t]) {
      const r = await buildDesktop(t, { webDir, outRoot, name, title, version, log });
      artifacts.push({ target: t, path: r.archive, dir: r.dir });
    } else if (t === 'android') {
      const r = await buildAndroid({ webDir, outRoot, projectDir, name, title, version, orientation: orientation || meta.orientation || 'sensorLandscape', log });
      artifacts.push({ target: t, path: r.apk, package: r.package });
    }
    const a = artifacts.find(x => x.target === t);
    if (a) log({ type: 'artifact', ...a, url: '/exports/' + path.relative(EXPORTS_DIR, a.path).split(path.sep).map(encodeURIComponent).join('/') });
  }
  return artifacts;
}
