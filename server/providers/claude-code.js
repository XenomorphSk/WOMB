import { runJSONL, summarizeToolInput } from './cli.js';
import { which, ENGINE_DIR, DOCS_DIR } from '../util.js';

export const id = 'claude-code';
export const label = 'Claude Code';

export function available() { return !!which('claude'); }

/**
 * Runs `claude -p` inside the project folder. Claude Code reads CLAUDE.md automatically,
 * edits files with its own tools and keeps the conversation through --resume.
 *
 * Conversations live in ~/.claude on the machine that created them, so a project that moved to
 * another computer points at a session that isn't there. In that case the turn is retried once in
 * a new conversation, with `recap` (a summary of the project's chat history) in front of the prompt.
 */
export async function run(opts) {
  const result = await runOnce(opts);
  if (!result.sessionMissing || opts.signal?.aborted) return result;
  opts.onEvent({ type: 'status', text: 'Conversa anterior não existe neste computador; iniciando uma nova…' });
  const prompt = opts.recap ? `${opts.recap}\n\n${opts.prompt}` : opts.prompt;
  return runOnce({ ...opts, prompt, session: null });
}

async function runOnce({ dir, prompt, model, session, settings, onEvent, signal }) {
  const bin = which('claude');
  if (!bin) throw new Error('Claude Code CLI não encontrado no PATH (instale: npm i -g @anthropic-ai/claude-code)');
  const args = [
    '-p', prompt,
    '--output-format', 'stream-json',
    '--verbose',
    '--permission-mode', settings?.claudePermissionMode || 'acceptEdits',
    '--add-dir', ENGINE_DIR, DOCS_DIR,
  ];
  if (model) args.push('--model', model);
  if (session) args.push('--resume', session);

  let newSession = session;
  let cost = null;
  let failed = false, sessionMissing = false;
  const code = await runJSONL(bin, args, {
    cwd: dir, signal,
    onStderr: l => onEvent({ type: 'log', text: l }),
    onLine: msg => {
      if (msg.__raw) return onEvent({ type: 'log', text: msg.__raw });
      if (msg.session_id) newSession = msg.session_id;
      if (msg.type === 'system' && msg.subtype === 'init') {
        onEvent({ type: 'status', text: `Claude Code conectado (${msg.model || 'modelo padrão'})` });
      } else if (msg.type === 'assistant') {
        for (const c of msg.message?.content || []) {
          if (c.type === 'text' && c.text) onEvent({ type: 'text', text: c.text });
          else if (c.type === 'tool_use') onEvent({ type: 'tool', name: c.name, detail: summarizeToolInput(c.name, c.input) });
        }
      } else if (msg.type === 'user') {
        for (const c of msg.message?.content || []) {
          if (c.type === 'tool_result' && c.is_error) {
            const t = Array.isArray(c.content) ? c.content.map(x => x.text || '').join('') : String(c.content || '');
            onEvent({ type: 'log', text: 'tool error: ' + t.slice(0, 400) });
          }
        }
      } else if (msg.type === 'result') {
        cost = msg.total_cost_usd ?? null;
        if (msg.is_error) {
          const reason = msg.result || (msg.errors || []).join('\n') || msg.subtype || 'erro';
          if (session && (msg.startup_failure_reason === 'resume_target_not_found' || /No conversation found with session ID/i.test(reason))) {
            sessionMissing = true;
            return;
          }
          failed = true;
          onEvent({ type: 'error', text: String(reason) });
        }
      }
    },
  });
  if (sessionMissing) return { session: null, cost, sessionMissing };
  // The exit code adds nothing once the actual reason was reported.
  if (code !== 0 && !failed && !signal?.aborted) onEvent({ type: 'error', text: `claude saiu com código ${code}` });
  return { session: newSession, cost };
}
