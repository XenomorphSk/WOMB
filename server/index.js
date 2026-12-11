#!/usr/bin/env node
/**
 * WOMB — central hub.
 * Serves the editor, the engine runtime and the games, and bridges prompts to
 * Claude Code, Codex or OpenRouter, which then write the game inside projects/<name>.
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  ROOT, ENGINE_DIR, DATA_DIR, safeJoin, readJSON, writeJSON, readBody, readJSONBody,
  sendJSON, sendFile, copyDir, listTree,
} from './util.js';
import * as P from './projects.js';
import * as git from './git.js';
import * as claudeCode from './providers/claude-code.js';
import * as codex from './providers/codex.js';
import * as openrouter from './providers/openrouter.js';
import { exportGame, TARGETS, EXPORTS_DIR } from './export/index.js';

const PORT = +(process.env.WOMB_PORT || process.env.PORT || 4777);
const HOST = process.env.WOMB_HOST || '127.0.0.1';
const PROVIDERS = { [claudeCode.id]: claudeCode, [codex.id]: codex, [openrouter.id]: openrouter };
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const THREE_DIR = path.join(ROOT, 'node_modules', 'three');
const MEDIAPIPE_DIR = path.join(ROOT, 'node_modules', '@mediapipe', 'tasks-vision');
const MODELS_DIR = path.join(DATA_DIR, 'models');
const POSE_MODELS = ['lite', 'full', 'heavy'];
const downloads = new Map();
const exporting = new Set();

/** Pose-landmarker models are downloaded once on demand (~5-30 MB) and cached in .womb/models. */
async function poseModel(variant) {
  const file = path.join(MODELS_DIR, `pose_landmarker_${variant}.task`);
  if (fs.existsSync(file)) return file;
  if (!downloads.has(variant)) {
    downloads.set(variant, (async () => {
      const url = `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_${variant}/float16/latest/pose_landmarker_${variant}.task`;
      console.log('[womb] baixando modelo de pose', variant);
      const r = await fetch(url);
      if (!r.ok) throw new Error(`download do modelo falhou (${r.status})`);
      await fsp.mkdir(MODELS_DIR, { recursive: true });
      await fsp.writeFile(file + '.part', Buffer.from(await r.arrayBuffer()));
      await fsp.rename(file + '.part', file);
      return file;
    })().finally(() => downloads.delete(variant)));
  }
  return downloads.get(variant);
}

const jobs = new Map();          // project -> running AI job (see handleChat)
const watchers = new Map();      // project -> { watcher, clients:Set<res> }

async function getSettings() {
  return readJSON(SETTINGS_FILE, { defaultProvider: 'claude-code', claudePermissionMode: 'acceptEdits', codexSandbox: 'workspace-write' });
}

// ---------------------------------------------------------------- file watch (live reload)
function subscribe(project, res) {
  let w = watchers.get(project);
  if (!w) {
    const dir = P.projectDir(project);
    const clients = new Set();
    let timer = null, changed = new Set();
    const watcher = fs.watch(dir, { recursive: true }, (_ev, file) => {
      if (!file || /(^|[/\\])(\.git|\.womb|node_modules)([/\\]|$)/.test(file)) return;
      changed.add(String(file).split(path.sep).join('/'));
      clearTimeout(timer);
      timer = setTimeout(() => {
        const files = [...changed]; changed = new Set();
        for (const c of clients) c.write(`event: change\ndata: ${JSON.stringify({ files })}\n\n`);
      }, 350);
    });
    w = { watcher, clients };
    watchers.set(project, w);
  }
  w.clients.add(res);
  res.on('close', () => {
    w.clients.delete(res);
    if (!w.clients.size) { w.watcher.close(); watchers.delete(project); }
  });
}

// ---------------------------------------------------------------- AI turn
function buildPrompt({ prompt, attachments, inventory, errors, mode }) {
  let p = prompt.trim();
  if (attachments?.length) {
    p += `\n\n[Womb] The user attached these assets to this message (paths relative to the project root; load them with the Womb asset API):\n` +
      attachments.map(a => `- ${a}`).join('\n');
  }
  if (errors?.length) {
    p += `\n\n[Womb] Runtime errors captured from the running game (fix them):\n` + errors.slice(0, 20).map(e => `- ${e}`).join('\n');
  }
  if (inventory?.length) {
    p += `\n\n[Womb] Assets currently in the project:\n` + inventory.slice(0, 200).map(a => `- ${a}`).join('\n');
  }
  p += `\n\n[Womb] This is a ${mode === "openworld" ? "3D OPEN-WORLD (World3D graphics stack: Terrain, Water, Foliage, SkySystem)" : mode.toUpperCase()} Womb project. Follow CLAUDE.md / AGENTS.md. The entry point is index.html + src/main.js; ` +
    `the preview reloads automatically when you save. Reply to the user in the language they wrote in, briefly summarising what changed.`;
  return p;
}

/** Last turns of the chat, for a provider that has to restart a conversation it can no longer resume. */
function buildRecap(messages) {
  const turns = messages.filter(m => m.text && !(m.role === 'assistant' && m.error)).slice(-12)
    .map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text.length > 1200 ? m.text.slice(0, 1200) + '…' : m.text}`);
  if (!turns.length) return '';
  return `[Womb] The previous conversation could not be resumed. These are its last messages, for context only ` +
    `(the code in the project is up to date; the user's current request comes after this block):\n<history>\n${turns.join('\n\n')}\n</history>`;
}

/**
 * An AI turn runs as a job that belongs to the server, not to the browser tab that started it:
 * reloading the page doesn't stop it. Every event is buffered in the job so a reconnecting
 * editor can replay it (GET …/chat/stream), and the partial answer is written to history.json
 * while it runs, so it survives even a server restart.
 */
function attachJob(job, res) {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
  for (const ev of job.events) res.write(JSON.stringify(ev) + '\n');
  if (job.finished) return res.end();
  job.clients.add(res);
  res.on('close', () => job.clients.delete(res));   // the job keeps running
}

async function handleChat(req, res, project) {
  const body = await readJSONBody(req);
  const prompt = String(body.prompt || '').trim();
  if (!prompt) return sendJSON(res, 400, { error: 'prompt vazio' });
  if (jobs.has(project)) return sendJSON(res, 409, { error: 'A IA já está trabalhando neste projeto. Aguarde ou pare.' });
  const settings = await getSettings();
  const providerId = body.provider || settings.defaultProvider || 'claude-code';
  const provider = PROVIDERS[providerId];
  if (!provider) return sendJSON(res, 400, { error: 'provider desconhecido' });
  if (jobs.has(project)) return sendJSON(res, 409, { error: 'A IA já está trabalhando neste projeto. Aguarde ou pare.' });   // re-check after await

  const controller = new AbortController();
  const userMsg = { role: 'user', text: prompt, attachments: (body.attachments || []).map(String), provider: providerId, time: Date.now() };
  const assistant = { role: 'assistant', text: '', tools: [], provider: providerId, model: body.model || '', time: Date.now(), pending: true };
  const job = { controller, startedAt: Date.now(), prompt, provider: providerId, model: body.model || '', userMsg, events: [], clients: new Set(), finished: false };
  jobs.set(project, job);                          // claim the project before any await
  attachJob(job, res);
  runJob(project, job, { body, settings, provider, providerId, assistant }).catch(e => console.error('[chat]', e));
}

async function runJob(project, job, { body, settings, provider, providerId, assistant }) {
  const { controller, userMsg } = job;
  const dir = P.projectDir(project);
  const send = ev => {
    job.events.push(ev);
    for (const c of job.clients) if (!c.writableEnded) c.write(JSON.stringify(ev) + '\n');
  };
  let history = { messages: [], sessions: {} };
  let saveTimer = null;
  const saveSoon = () => { saveTimer ||= setTimeout(() => { saveTimer = null; P.saveHistory(project, history).catch(() => {}); }, 1500); };
  const onEvent = ev => {
    if (ev.type === 'text') assistant.text += (assistant.text ? '\n\n' : '') + ev.text;
    if (ev.type === 'tool') assistant.tools.push(`${ev.name} ${ev.detail || ''}`.trim());
    if (ev.type === 'error') assistant.error = ev.text;
    send(ev);
    if (ev.type !== 'log') saveSoon();
  };
  send({ type: 'start', prompt: userMsg.text, attachments: userMsg.attachments, provider: providerId, model: job.model, time: job.startedAt });
  send({ type: 'status', text: `Enviando para ${provider.label}…` });

  try {
    const meta = await readJSON(path.join(dir, 'womb.json'), {});
    await P.syncAIGuide(dir);
    history = await P.getHistory(project);
    history.sessions ||= {};
    const recap = buildRecap(history.messages);
    history.messages.push(userMsg, assistant);
    await P.saveHistory(project, history);
    const images = userMsg.attachments.filter(a => /\.(png|jpe?g|webp|gif)$/i.test(a)).map(a => safeJoin(dir, a));
    const fullPrompt = buildPrompt({ prompt: userMsg.text, attachments: userMsg.attachments, errors: body.errors, inventory: await P.assetInventory(project), mode: meta.mode || '3d' });
    if (controller.signal.aborted) throw new Error('aborted');
    const result = await provider.run({
      dir, prompt: fullPrompt, model: body.model, session: body.newSession ? null : history.sessions[providerId],
      recap, settings, images, onEvent, signal: controller.signal,
    });
    if (result?.session) history.sessions[providerId] = result.session;
    if (result?.cost != null) assistant.cost = result.cost;
  } catch (e) {
    if (!controller.signal.aborted) onEvent({ type: 'error', text: e.message });
  } finally {
    clearTimeout(saveTimer);
    if (controller.signal.aborted) { assistant.text += (assistant.text ? '\n\n' : '') + '_(interrompido pelo usuário)_'; send({ type: 'status', text: 'Interrompido' }); }
    let sha = null;
    try { sha = await git.checkpoint(dir, `IA (${providerId}): ${userMsg.text.split('\n')[0]}`); } catch { /* no git */ }
    assistant.checkpoint = sha;
    delete assistant.pending;
    if (!history.messages.includes(assistant)) history.messages.push(userMsg, assistant);
    await P.saveHistory(project, history).catch(e => console.error('[chat] history', e));
    await P.updateProjectMeta(project, {}).catch(() => {});
    jobs.delete(project);
    job.finished = true;
    send({ type: 'done', checkpoint: sha, cost: assistant.cost, stopped: controller.signal.aborted });
    for (const c of job.clients) c.end();
    job.clients.clear();
  }
}

// ---------------------------------------------------------------- export (standalone build)
async function handleExport(req, res, project) {
  const body = await readJSONBody(req).catch(() => ({}));
  const targets = [].concat(body.targets || 'web').filter(t => TARGETS.includes(t));
  if (!targets.length) return sendJSON(res, 400, { error: 'alvo inválido' });
  if (exporting.has(project)) return sendJSON(res, 409, { error: 'exportação já em andamento' });
  exporting.add(project);
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
  const send = ev => { try { res.write(JSON.stringify(ev) + '\n'); } catch { /* client gone */ } };
  const t0 = Date.now();
  try {
    const artifacts = await exportGame(P.projectDir(project), { targets, orientation: body.orientation, log: send });
    send({ type: 'done', artifacts, seconds: (Date.now() - t0) / 1000 });
  } catch (e) {
    console.error('[export]', e);
    send({ type: 'error', error: e.message });
  } finally { exporting.delete(project); res.end(); }
}

// ---------------------------------------------------------------- router
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const m = req.method === 'HEAD' ? 'GET' : req.method;

    // ---- static
    if (m === 'GET' && url.pathname.endsWith('/favicon.ico')) { res.writeHead(204); return res.end(); }
    if (m === 'GET' && (url.pathname === '/' || parts[0] === 'editor')) {
      const rel = url.pathname === '/' ? 'index.html' : parts.slice(1).join('/');
      if (await sendFile(res, safeJoin(path.join(ROOT, 'editor'), rel))) return;
    }
    if (m === 'GET' && parts[0] === 'engine') {
      if (await sendFile(res, safeJoin(ENGINE_DIR, parts.slice(1).join('/')))) return;
    }
    if (m === 'GET' && parts[0] === 'vendor' && parts[1] === 'three') {
      if (await sendFile(res, safeJoin(THREE_DIR, parts.slice(2).join('/')), { 'Cache-Control': 'max-age=86400' })) return;
    }
    if (m === 'GET' && parts[0] === 'vendor' && parts[1] === 'mediapipe') {
      if (parts[2] === 'models') {
        const variant = String(parts[3] || '').replace(/\.task$/, '').replace(/^pose_landmarker_/, '');
        if (!POSE_MODELS.includes(variant)) return sendJSON(res, 404, { error: 'modelo desconhecido' });
        return void await sendFile(res, await poseModel(variant), { 'Cache-Control': 'max-age=86400' });
      }
      if (await sendFile(res, safeJoin(MEDIAPIPE_DIR, parts.slice(2).join('/')), { 'Cache-Control': 'max-age=86400' })) return;
    }
    if (m === 'GET' && parts[0] === 'exports' && parts[1]) {
      const file = safeJoin(EXPORTS_DIR, parts.slice(1).join('/'));
      const dl = /\.(zip|apk|gz)$/i.test(file) ? { 'Content-Disposition': `attachment; filename="${path.basename(file)}"` } : {};
      if (await sendFile(res, file, dl)) return;
    }
    if (m === 'GET' && parts[0] === 'docs') {
      if (await sendFile(res, safeJoin(path.join(ROOT, 'docs'), parts.slice(1).join('/')))) return;
    }
    if (m === 'GET' && parts[0] === 'play' && parts[1]) {
      if (url.pathname === `/play/${encodeURIComponent(parts[1])}`) { res.writeHead(302, { Location: url.pathname + '/' }); return res.end(); }
      const rel = parts.slice(2).join('/');
      if (/^(\.git|\.womb)(\/|$)/.test(rel)) return sendJSON(res, 403, { error: 'forbidden' });
      if (await sendFile(res, safeJoin(P.projectDir(parts[1]), rel || 'index.html'))) return;
    }

    // ---- API
    if (parts[0] === 'api') {
      const [, a, b, c] = parts;
      if (a === 'providers' && m === 'GET') {
        const s = await getSettings();
        return sendJSON(res, 200, Object.values(PROVIDERS).map(p => ({ id: p.id, label: p.label, available: p.available(s) })));
      }
      if (a === 'settings') {
        if (m === 'GET') {
          const s = await getSettings();
          return sendJSON(res, 200, { ...s, openrouterKey: s.openrouterKey ? '••••' + s.openrouterKey.slice(-4) : '' });
        }
        if (m === 'POST') {
          const body = await readJSONBody(req);
          const s = await getSettings();
          for (const k of ['defaultProvider', 'claudePermissionMode', 'codexSandbox', 'defaultModels']) if (k in body) s[k] = body[k];
          if (body.openrouterKey && !body.openrouterKey.startsWith('••••')) s.openrouterKey = body.openrouterKey.trim();
          if (body.openrouterKey === '') delete s.openrouterKey;
          await writeJSON(SETTINGS_FILE, s);
          return sendJSON(res, 200, { ok: true });
        }
      }
      if (a === 'projects' && !b) {
        if (m === 'GET') return sendJSON(res, 200, await P.listProjects());
        if (m === 'POST') {
          const body = await readJSONBody(req);
          const proj = await P.createProject(body);
          await git.init(P.projectDir(proj.name)).catch(() => {});
          return sendJSON(res, 201, proj);
        }
      }
      if (a === 'projects' && b) {
        const dir = P.projectDir(b);
        if (!fs.existsSync(dir)) return sendJSON(res, 404, { error: 'Projeto não encontrado' });
        if (!c && m === 'GET') return sendJSON(res, 200, { ...(await P.getProject(b)), busy: jobs.has(b) });
        if (!c && m === 'PATCH') {
          const body = await readJSONBody(req);
          const patch = {};
          for (const k of ['title', 'brief']) if (k in body) patch[k] = String(body[k]);
          const meta = await P.updateProjectMeta(b, patch);
          await P.syncAIGuide(dir);
          return sendJSON(res, 200, meta);
        }
        if (c === 'file') {
          const rel = url.searchParams.get('path');
          const file = safeJoin(dir, rel);
          if (m === 'GET') { if (await sendFile(res, file)) return; return sendJSON(res, 404, { error: 'not found' }); }
          if (m === 'PUT') { await fsp.mkdir(path.dirname(file), { recursive: true }); await fsp.writeFile(file, await readBody(req)); return sendJSON(res, 200, { ok: true }); }
          if (m === 'DELETE') { await P.deleteFile(b, rel); return sendJSON(res, 200, { ok: true }); }
        }
        if (c === 'assets' && m === 'POST') {
          const name = url.searchParams.get('name');
          const folder = url.searchParams.get('folder') || undefined;
          return sendJSON(res, 201, await P.saveAsset(b, name, await readBody(req), folder));
        }
        if (c === 'history' && m === 'GET') {
          const h = await P.getHistory(b);
          const job = jobs.get(b);
          let messages = h.messages;
          if (job) messages = messages.filter(x => !x.pending && !(x.role === 'user' && x.time === job.userMsg.time));
          else if (messages.some(x => x.pending)) {     // the server stopped mid-turn: keep what it wrote
            for (const x of messages) if (x.pending) { delete x.pending; x.error ||= 'interrompido (o servidor do Womb foi encerrado durante a resposta)'; }
            await P.saveHistory(b, h);
          }
          return sendJSON(res, 200, { messages, providers: Object.keys(h.sessions || {}), running: !!job });
        }
        if (c === 'history' && m === 'DELETE') {
          const h = await P.getHistory(b);
          const which = url.searchParams.get('provider');
          if (which) delete h.sessions[which]; else h.sessions = {};
          if (url.searchParams.get('messages') === '1') h.messages = [];
          await P.saveHistory(b, h);
          return sendJSON(res, 200, { ok: true });
        }
        if (c === 'chat' && m === 'POST' && !parts[4]) return handleChat(req, res, b);
        if (c === 'chat' && parts[4] === 'stream' && m === 'GET') {
          const job = jobs.get(b);
          if (!job) return sendJSON(res, 200, { running: false });
          return attachJob(job, res);
        }
        if (c === 'cancel' && m === 'POST') {
          const job = jobs.get(b);
          if (job && !job.controller.signal.aborted) { job.controller.abort(); job.events.push({ type: 'status', text: 'Parando…' }); }
          return sendJSON(res, 200, { ok: true, running: !!job });
        }
        if (c === 'events' && m === 'GET') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
          res.write(`event: hello\ndata: {}\n\n`);
          const ping = setInterval(() => res.write(': ping\n\n'), 20000);
          res.on('close', () => clearInterval(ping));
          return subscribe(b, res);
        }
        if (c === 'checkpoints' && m === 'GET') return sendJSON(res, 200, await git.log(dir));
        if (c === 'restore' && m === 'POST') {
          if (jobs.has(b)) return sendJSON(res, 409, { error: 'IA trabalhando' });
          const body = await readJSONBody(req);
          return sendJSON(res, 200, { sha: await git.restore(dir, String(body.sha)) });
        }
        if (c === 'export' && m === 'POST') return handleExport(req, res, b);
      }
      return sendJSON(res, 404, { error: 'rota não encontrada' });
    }
    sendJSON(res, 404, { error: 'not found' });
  } catch (e) {
    if (!res.headersSent) sendJSON(res, e.status || 500, { error: e.message });
    else res.end();
    if (!e.status) console.error(e);
  }
});

// Stopping the server (Ctrl+C) also stops running agents, which live in their own process groups.
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => {
  for (const job of jobs.values()) job.controller.abort();
  const t0 = Date.now();   // give the jobs a moment to save their history
  const wait = setInterval(() => { if (!jobs.size || Date.now() - t0 > 4000) { clearInterval(wait); process.exit(0); } }, 100);
});

server.on('error', e => {
  if (e.code === 'EADDRINUSE') {
    console.error(`\n[womb] A porta ${PORT} já está em uso (outro Womb rodando?). Feche-o ou use WOMB_PORT=<porta> npm start\n`);
    process.exit(1);
  }
  throw e;
});

server.listen(PORT, HOST, () => {
  const s = '\x1b[38;5;204m';
  console.log(`${s}
  ██╗    ██╗ ██████╗ ███╗   ███╗██████╗
  ██║    ██║██╔═══██╗████╗ ████║██╔══██╗
  ██║ █╗ ██║██║   ██║██╔████╔██║██████╔╝
  ██║███╗██║██║   ██║██║╚██╔╝██║██╔══██╗
  ╚███╔███╔╝╚██████╔╝██║ ╚═╝ ██║██████╔╝
   ╚══╝╚══╝  ╚═════╝ ╚═╝     ╚═╝╚═════╝ \x1b[0m
  Editor:  http://${HOST}:${PORT}
  Providers: ${Object.values(PROVIDERS).map(p => p.label).join(' · ')}
`);
});
