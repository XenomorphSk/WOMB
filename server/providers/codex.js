import { runJSONL } from './cli.js';
import { which } from '../util.js';

export const id = 'codex';
export const label = 'Codex';

export function available() { return !!which('codex'); }

/**
 * Runs `codex exec --json` in the project folder. Codex reads AGENTS.md automatically.
 * Follow-up turns use `codex exec resume <thread>`.
 */
export async function run({ dir, prompt, model, session, settings, images = [], onEvent, signal }) {
  const bin = which('codex');
  if (!bin) throw new Error('Codex CLI não encontrado no PATH (instale: npm i -g @openai/codex)');
  const sandbox = settings?.codexSandbox || 'workspace-write';
  const common = ['--json', '-c', `sandbox_mode="${sandbox}"`, '-c', 'approval_policy="never"'];
  if (model) common.push('-m', model);
  for (const img of images) common.push('-i', img);
  const args = session
    ? ['exec', 'resume', ...common, session, prompt]
    : ['exec', ...common, '--skip-git-repo-check', '-C', dir, prompt];

  let thread = session;
  const code = await runJSONL(bin, args, {
    cwd: dir, signal,
    onStderr: l => onEvent({ type: 'log', text: l }),
    onLine: ev => {
      if (ev.__raw) return onEvent({ type: 'log', text: ev.__raw });
      const t = ev.type || ev.msg?.type;
      if (t === 'thread.started' || t === 'session.created') {
        thread = ev.thread_id || ev.session_id || thread;
        onEvent({ type: 'status', text: 'Codex conectado' });
        return;
      }
      const item = ev.item;
      if (item && (t === 'item.completed' || t === 'item.started')) {
        const it = item.type || item.item_type;
        if (it === 'agent_message' && t === 'item.completed') onEvent({ type: 'text', text: item.text || '' });
        else if (it === 'reasoning' && t === 'item.completed' && item.text) onEvent({ type: 'thinking', text: item.text });
        else if (it === 'command_execution' && t === 'item.started') onEvent({ type: 'tool', name: 'shell', detail: String(item.command || '').slice(0, 160) });
        else if (it === 'file_change' && t === 'item.completed') {
          for (const ch of item.changes || []) onEvent({ type: 'tool', name: ch.kind || 'edit', detail: String(ch.path || '').split('/').slice(-3).join('/') });
        } else if (it === 'error') onEvent({ type: 'error', text: item.message || 'erro' });
        return;
      }
      if (t === 'error' || t === 'turn.failed') onEvent({ type: 'error', text: ev.message || ev.error?.message || JSON.stringify(ev).slice(0, 300) });
    },
  });
  if (code !== 0 && !signal?.aborted) onEvent({ type: 'error', text: `codex saiu com código ${code}` });
  return { session: thread };
}
