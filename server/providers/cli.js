import { spawn } from 'node:child_process';
import readline from 'node:readline';

/**
 * Spawn a CLI agent and feed each stdout JSON line to `onLine`.
 * Resolves with the exit code; rejects only on spawn failure.
 */
export function runJSONL(cmd, args, { cwd, env, signal, onLine, onStderr }) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    const kill = () => { try { child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 3000); } catch { /* gone */ } };
    if (signal) {
      if (signal.aborted) kill();
      signal.addEventListener('abort', kill, { once: true });
    }
    readline.createInterface({ input: child.stdout }).on('line', line => {
      const t = line.trim();
      if (!t) return;
      let obj = null;
      try { obj = JSON.parse(t); } catch { onLine({ __raw: t }); return; }
      try { onLine(obj); } catch (e) { onStderr?.(String(e)); }
    });
    readline.createInterface({ input: child.stderr }).on('line', l => onStderr?.(l));
    child.on('error', reject);
    child.on('close', code => resolve(code));
  });
}

export function summarizeToolInput(name, input = {}) {
  if (!input || typeof input !== 'object') return '';
  const p = input.file_path || input.path || input.notebook_path;
  if (p) return String(p).split('/').slice(-3).join('/');
  if (input.command) return String(input.command).slice(0, 160);
  if (input.pattern) return String(input.pattern);
  if (input.url) return String(input.url);
  if (input.description) return String(input.description).slice(0, 160);
  return '';
}
