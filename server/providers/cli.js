import { spawn } from 'node:child_process';
import readline from 'node:readline';

/**
 * Spawn a CLI agent and feed each stdout JSON line to `onLine`.
 * Resolves with the exit code; rejects only on spawn failure.
 */
export function runJSONL(cmd, args, { cwd, env, signal, onLine, onStderr }) {
  return new Promise((resolve, reject) => {
    // Own process group (POSIX), so "parar" can kill the agent *and* everything it spawned
    // (shell tools, dev servers…), which would otherwise keep running and hold stdout open.
    const group = process.platform !== 'win32';
    const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], detached: group });
    let settled = false, hardKill = null;
    const finish = code => { if (settled) return; settled = true; clearTimeout(hardKill); signal?.removeEventListener('abort', kill); resolve(code); };
    const sig = s => {
      try { if (group && child.pid) process.kill(-child.pid, s); else child.kill(s); } catch { /* already gone */ }
    };
    function kill() {
      sig('SIGTERM');
      hardKill = setTimeout(() => { sig('SIGKILL'); finish(null); }, 2500);
    }
    if (signal) {
      if (signal.aborted) kill();
      else signal.addEventListener('abort', kill, { once: true });
    }
    readline.createInterface({ input: child.stdout }).on('line', line => {
      if (settled) return;
      const t = line.trim();
      if (!t) return;
      let obj = null;
      try { obj = JSON.parse(t); } catch { onLine({ __raw: t }); return; }
      try { onLine(obj); } catch (e) { onStderr?.(String(e)); }
    });
    readline.createInterface({ input: child.stderr }).on('line', l => { if (!settled) onStderr?.(l); });
    child.on('error', e => { if (!settled) { settled = true; reject(e); } });
    // After an abort don't wait for 'close': grandchildren may still hold the pipes.
    child.on('exit', code => { if (signal?.aborted) { sig('SIGKILL'); finish(code); } });
    child.on('close', code => finish(code));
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
