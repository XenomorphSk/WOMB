import fsp from 'node:fs/promises';
import path from 'node:path';
import { safeJoin, ENGINE_DIR, DOCS_DIR, listTree } from '../util.js';

export const id = 'openrouter';
export const label = 'OpenRouter API';
export const DEFAULT_MODEL = 'anthropic/claude-sonnet-4.5';

export function available(settings) { return !!(settings?.openrouterKey || process.env.OPENROUTER_API_KEY); }

const TOOLS = [
  {
    name: 'list_files',
    description: 'List files of the game project (relative paths). Use prefix "engine/" to list the read-only Womb engine source.',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'Folder, default project root' } } },
  },
  {
    name: 'read_file',
    description: 'Read a text file of the project. Paths starting with "engine/" read the Womb engine source (read-only), "docs/" the Womb docs.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, offset: { type: 'integer', description: 'first line (1-based)' }, limit: { type: 'integer' } }, required: ['path'] },
  },
  {
    name: 'write_file',
    description: 'Create or overwrite a project file with the full content.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
  },
  {
    name: 'edit_file',
    description: 'Replace an exact, unique snippet of a project file.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' } }, required: ['path', 'old_string', 'new_string'] },
  },
  {
    name: 'delete_file',
    description: 'Delete a project file (not assets uploaded by the user unless asked).',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
];

function resolveRead(dir, p) {
  const rel = String(p || '.');
  if (rel.startsWith('engine/') || rel === 'engine') return safeJoin(ENGINE_DIR, rel.slice(7));
  if (rel.startsWith('docs/') || rel === 'docs') return safeJoin(DOCS_DIR, rel.slice(5));
  return safeJoin(dir, rel);
}

async function execTool(dir, name, args) {
  switch (name) {
    case 'list_files': {
      const base = resolveRead(dir, args.path || '.');
      const tree = await listTree(base);
      return tree.slice(0, 400).map(f => f.dir ? f.path + '/' : `${f.path} (${f.size}b)`).join('\n') || '(vazio)';
    }
    case 'read_file': {
      const f = resolveRead(dir, args.path);
      const st = await fsp.stat(f);
      if (st.size > 2_000_000) return 'File too large / binary. Reference it by path from code instead.';
      const lines = (await fsp.readFile(f, 'utf8')).split('\n');
      const off = Math.max(1, args.offset || 1), lim = args.limit || 1500;
      return lines.slice(off - 1, off - 1 + lim).map((l, i) => `${off + i}\t${l}`).join('\n');
    }
    case 'write_file': {
      const f = safeJoin(dir, args.path);
      await fsp.mkdir(path.dirname(f), { recursive: true });
      await fsp.writeFile(f, args.content ?? '');
      return `wrote ${args.path}`;
    }
    case 'edit_file': {
      const f = safeJoin(dir, args.path);
      const src = await fsp.readFile(f, 'utf8');
      const n = src.split(args.old_string).length - 1;
      if (n !== 1) return `ERROR: old_string found ${n} times; it must be unique.`;
      await fsp.writeFile(f, src.replace(args.old_string, () => args.new_string));
      return `edited ${args.path}`;
    }
    case 'delete_file': {
      await fsp.rm(safeJoin(dir, args.path), { force: true });
      return `deleted ${args.path}`;
    }
    default: return `Unknown tool ${name}`;
  }
}

/**
 * Minimal agent loop over OpenRouter's OpenAI-compatible chat API with file tools.
 * `session` holds the message array, so the conversation carries across turns.
 */
export async function run({ dir, prompt, model, session, settings, images = [], onEvent, signal }) {
  const key = settings?.openrouterKey || process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error('Configure a chave da OpenRouter em ⚙ Configurações (ou OPENROUTER_API_KEY).');
  const guide = await fsp.readFile(path.join(dir, 'AGENTS.md'), 'utf8');
  const messages = Array.isArray(session) && session.length ? session : [{ role: 'system', content: guide }];
  messages[0] = { role: 'system', content: guide };

  const content = [{ type: 'text', text: prompt }];
  for (const img of images) {
    const ext = path.extname(img).slice(1).toLowerCase().replace('jpg', 'jpeg');
    const b64 = (await fsp.readFile(img)).toString('base64');
    content.push({ type: 'image_url', image_url: { url: `data:image/${ext};base64,${b64}` } });
  }
  messages.push({ role: 'user', content: images.length ? content : prompt });
  onEvent({ type: 'status', text: `OpenRouter: ${model || DEFAULT_MODEL}` });

  const maxSteps = settings?.openrouterMaxSteps || 40;
  for (let step = 0; step < maxSteps; step++) {
    if (signal?.aborted) break;
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-Title': 'Womb Engine' },
      body: JSON.stringify({
        model: model || DEFAULT_MODEL,
        messages: compact(messages),
        tools: TOOLS.map(t => ({ type: 'function', function: t })),
        max_tokens: 16000,
      }),
    });
    if (!res.ok) throw new Error(`OpenRouter ${res.status}: ${(await res.text()).slice(0, 500)}`);
    const data = await res.json();
    const msg = data.choices?.[0]?.message;
    if (!msg) throw new Error('Resposta vazia da OpenRouter');
    messages.push({ role: 'assistant', content: msg.content || '', ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}) });
    if (msg.content) onEvent({ type: 'text', text: msg.content });
    if (!msg.tool_calls?.length) break;
    for (const call of msg.tool_calls) {
      let args = {};
      try { args = JSON.parse(call.function.arguments || '{}'); } catch { /* keep empty */ }
      onEvent({ type: 'tool', name: call.function.name, detail: args.path || '' });
      let out;
      try { out = await execTool(dir, call.function.name, args); } catch (e) { out = 'ERROR: ' + e.message; }
      messages.push({ role: 'tool', tool_call_id: call.id, content: String(out).slice(0, 60000) });
    }
  }
  return { session: messages };
}

/** Keep the context bounded: old tool outputs are truncated. */
function compact(messages) {
  const keepFrom = Math.max(0, messages.length - 30);
  return messages.map((m, i) => (m.role === 'tool' && i < keepFrom && m.content.length > 400)
    ? { ...m, content: m.content.slice(0, 400) + '\n…(truncated)' } : m);
}
