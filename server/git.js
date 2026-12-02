import { execFile } from 'node:child_process';
import { which } from './util.js';

function git(dir, args) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd: dir, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr || err.message)); else resolve(stdout.trim());
    });
  });
}

const ID = ['-c', 'user.name=Womb', '-c', 'user.email=womb@localhost'];

export const hasGit = () => !!which('git');

export async function init(dir) {
  if (!hasGit()) return;
  await git(dir, ['init', '-q']);
  await git(dir, ['add', '-A']);
  await git(dir, [...ID, 'commit', '-q', '-m', 'Womb: projeto criado', '--allow-empty']);
}

/** Snapshot after every AI turn so the user can always go back. */
export async function checkpoint(dir, message) {
  if (!hasGit()) return null;
  try {
    await git(dir, ['add', '-A']);
    const status = await git(dir, ['status', '--porcelain']);
    if (!status) return null;
    await git(dir, [...ID, 'commit', '-q', '-m', message.slice(0, 200)]);
    return await git(dir, ['rev-parse', '--short', 'HEAD']);
  } catch { return null; }
}

export async function log(dir, n = 50) {
  if (!hasGit()) return [];
  try {
    const out = await git(dir, ['log', `-${n}`, '--pretty=format:%h\x1f%ct\x1f%s']);
    return out ? out.split('\n').map(l => { const [sha, t, msg] = l.split('\x1f'); return { sha, time: +t * 1000, message: msg }; }) : [];
  } catch { return []; }
}

/** Non-destructive restore: bring the files back to `sha` and record it as a new checkpoint. */
export async function restore(dir, sha) {
  if (!/^[0-9a-f]{4,40}$/i.test(sha)) throw new Error('sha inválido');
  await git(dir, ['checkout', sha, '--', '.']);
  // remove files created after that checkpoint
  const added = await git(dir, ['diff', '--name-only', '--diff-filter=A', sha, 'HEAD']);
  for (const f of added.split('\n').filter(Boolean)) await git(dir, ['rm', '-q', '-f', '--', f]).catch(() => {});
  return checkpoint(dir, `Womb: restaurado para ${sha}`);
}
