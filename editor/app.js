// WOMB editor — the hub UI: projects, assets, live preview, console and the AI chat.
const $ = s => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else if (v !== undefined && v !== null) e.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
};
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function api(path, opts = {}) {
  const res = await fetch('/api' + path, { headers: opts.body && !(opts.body instanceof Blob) && !(opts.body instanceof File) ? { 'Content-Type': 'application/json' } : {}, ...opts });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw new Error(data?.error || res.statusText);
  return data;
}

const S = { projects: [], project: null, meta: null, providers: [], settings: {}, attachments: [], errors: [], busy: false, es: null };
const MODEL_SUGGESTIONS = {
  'claude-code': ['opus', 'sonnet', 'haiku', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2'],
  codex: [],
  openrouter: [],
};
const QUICK = {
  '3d': ['Troque o boneco por um modelo que eu enviei', 'Adicione inimigos com IA e combate', 'Deixe as animações mais pesadas e expressivas', 'Crie uma fase com plataformas e coletáveis', 'Adicione menu inicial e HUD'],
  openworld: ['Adicione uma cidade com ruas e prédios', 'Coloque veículos dirigíveis', 'Adicione NPCs andando pelo mapa', 'Ciclo de dia e noite em tempo real', 'Crie missões com marcadores no mapa'],
  '2d': ['Adicione inimigos que patrulham', 'Use a spritesheet que eu enviei no jogador', 'Crie mais 3 fases', 'Adicione chefe no final', 'Adicione menu inicial e música'],
};

// ------------------------------------------------------------------ boot
async function init() {
  [S.providers, S.settings, S.projects] = await Promise.all([api('/providers'), api('/settings'), api('/projects')]);
  const ps = $('#providerSelect');
  ps.innerHTML = '';
  for (const p of S.providers) ps.append(el('option', { value: p.id }, `${p.label}${p.available ? '' : ' (indisponível)'}`));
  ps.value = localStorage.wombProvider || S.settings.defaultProvider || 'claude-code';
  onProviderChange();
  renderProjectSelect();
  const fromHash = decodeURIComponent(location.hash.replace(/^#p=/, ''));
  const name = S.projects.find(p => p.name === fromHash)?.name || S.projects.find(p => p.name === localStorage.wombProject)?.name;
  if (name) openProject(name); else showWelcome();
}

function renderProjectSelect() {
  const sel = $('#projectSelect');
  sel.innerHTML = '';
  if (!S.projects.length) sel.append(el('option', { value: '' }, '— nenhum projeto —'));
  for (const p of S.projects) sel.append(el('option', { value: p.name }, `${p.title || p.name}  ·  ${(p.mode || '').toUpperCase()}`));
  if (S.project) sel.value = S.project;
}

function showWelcome(cancelable = false) {
  $('#workspace').classList.add('hidden');
  $('#welcome').classList.remove('hidden');
  $('#cancelNew').classList.toggle('hidden', !cancelable);
  const rec = $('#recent'); rec.innerHTML = '';
  for (const p of S.projects.slice(0, 8)) rec.append(el('button', { class: 'ghost', onclick: () => openProject(p.name) }, `${p.title || p.name} · ${p.mode}`));
  $('#newName').focus();
}

// ------------------------------------------------------------------ projects
async function openProject(name) {
  S.project = name; localStorage.wombProject = name; location.hash = 'p=' + encodeURIComponent(name);
  $('#welcome').classList.add('hidden'); $('#workspace').classList.remove('hidden');
  renderProjectSelect();
  S.attachments = []; renderAttachments(); clearConsole();
  await refreshProject();
  $('#briefInput').value = S.meta.brief || '';
  $('#projectMode').textContent = (S.meta.mode || '').toUpperCase();
  reloadPreview(true);
  $('#openTab').href = `/play/${encodeURIComponent(name)}/`;
  renderQuick();
  setBusy(false);
  await loadHistory();
  connectEvents();
  resumeTurn();
}

async function refreshProject() {
  S.meta = await api(`/projects/${encodeURIComponent(S.project)}`);
  renderFiles();
}

function renderFiles() {
  const files = S.meta.files.filter(f => !f.dir);
  const assets = files.filter(f => f.path.startsWith('assets/') && !f.path.endsWith('.keep'));
  const code = files.filter(f => !f.path.startsWith('assets/') && !['CLAUDE.md', 'AGENTS.md'].includes(f.path));
  const al = $('#assetList'); al.innerHTML = '';
  if (!assets.length) al.append(el('div', { class: 'muted' }, 'Nenhum asset ainda.'));
  const groups = {};
  for (const a of assets) (groups[a.path.split('/')[1]] ||= []).push(a);
  for (const [g, list] of Object.entries(groups)) {
    al.append(el('div', { class: 'grp' }, g));
    for (const a of list) {
      const name = a.path.split('/').slice(2).join('/');
      const isImg = /\.(png|jpe?g|gif|webp|svg)$/i.test(name);
      al.append(el('div', { class: 'item', title: `${a.path} — clique para anexar ao prompt`, onclick: () => attach(a.path) },
        isImg ? el('img', { src: `/play/${encodeURIComponent(S.project)}/${a.path}?t=${a.mtime}` }) : el('span', {}, iconFor(name)),
        el('span', { class: 'n' }, name),
        /\.(mp4|webm|mov|m4v|mkv)$/i.test(name) ? el('button', { class: 'mini', type: 'button', title: 'Gerar animação a partir deste vídeo', onclick: e => { e.stopPropagation(); openMocap(a.path); } }, 'mocap') : '',
        el('span', { class: 'muted' }, fmtSize(a.size)),
        el('span', { class: 'x', title: 'apagar', onclick: e => { e.stopPropagation(); deleteFile(a.path); } }, '✕')));
    }
  }
  const fl = $('#fileList'); fl.innerHTML = '';
  for (const f of code) fl.append(el('div', { class: 'item', onclick: () => viewFile(f.path) }, el('span', {}, iconFor(f.path)), el('span', { class: 'n' }, f.path), el('span', { class: 'muted' }, fmtSize(f.size))));
}
const iconFor = n => /\.(mp4|webm|mov|m4v|mkv)$/i.test(n) ? '🎞' : /\.anim\.json$/i.test(n) ? '🕺' : /\.(glb|gltf|fbx|obj|vrm)$/i.test(n) ? '🧊' : /\.(mp3|ogg|wav|m4a|flac)$/i.test(n) ? '🔊' : /\.(png|jpe?g|webp|gif|svg)$/i.test(n) ? '🖼' : /\.bvh$/i.test(n) ? '🕺' : /\.(js|mjs)$/.test(n) ? '📜' : /\.html$/.test(n) ? '🌐' : /\.json$/.test(n) ? '🧾' : '📄';
const fmtSize = b => b > 1048576 ? (b / 1048576).toFixed(1) + 'M' : b > 1024 ? Math.round(b / 1024) + 'K' : b + 'B';

async function deleteFile(path) {
  if (!confirm(`Apagar ${path}?`)) return;
  await api(`/projects/${encodeURIComponent(S.project)}/file?path=${encodeURIComponent(path)}`, { method: 'DELETE' });
  S.attachments = S.attachments.filter(a => a !== path); renderAttachments();
  refreshProject();
}

async function viewFile(path) {
  const txt = await fetch(`/api/projects/${encodeURIComponent(S.project)}/file?path=${encodeURIComponent(path)}`).then(r => r.text());
  $('#fileDlgTitle').textContent = path; $('#fileDlgBody').textContent = txt; $('#fileDlg').showModal();
}

$('#projectSelect').onchange = e => e.target.value && openProject(e.target.value);
$('#newProjectBtn').onclick = () => showWelcome(!!S.project);
$('#cancelNew').onclick = () => S.project && openProject(S.project);
$('#newForm').onsubmit = async e => {
  e.preventDefault();
  const name = $('#newName').value.trim(), mode = document.querySelector('input[name=mode]:checked').value, brief = $('#newBrief').value.trim();
  try {
    const p = await api('/projects', { method: 'POST', body: JSON.stringify({ name, mode, brief }) });
    S.projects = await api('/projects');
    await openProject(p.name);
    if (brief && $('#newSendBrief').checked) {
      $('#promptInput').value = `Crie este jogo a partir do template atual:\n\n${brief}`;
      send();
    }
    $('#newName').value = ''; $('#newBrief').value = '';
  } catch (err) { alert(err.message); }
};
let briefTimer;
$('#briefInput').oninput = () => { clearTimeout(briefTimer); briefTimer = setTimeout(() => api(`/projects/${encodeURIComponent(S.project)}`, { method: 'PATCH', body: JSON.stringify({ brief: $('#briefInput').value }) }), 600); };

// ------------------------------------------------------------------ preview + live reload
let reloadTimer;
function reloadPreview(now = false) {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    $('#preview').src = `/play/${encodeURIComponent(S.project)}/?t=${Date.now()}`;
    $('#fpsLabel').textContent = '';
    const d = $('#liveDot'); d.classList.add('flash'); setTimeout(() => d.classList.remove('flash'), 400);
  }, now ? 0 : 250);
}
function connectEvents() {
  S.es?.close();
  S.es = new EventSource(`/api/projects/${encodeURIComponent(S.project)}/events`);
  S.es.addEventListener('change', e => {
    const { files } = JSON.parse(e.data);
    const relevant = files.some(f => !/^(CLAUDE|AGENTS)\.md$|^womb\.json$/.test(f));
    if (!relevant) return;
    if ($('#autoReload').checked) { clearConsole(); reloadPreview(); }
    clearTimeout(S._refresh); S._refresh = setTimeout(refreshProject, 400);
  });
}
$('#reloadBtn').onclick = () => { clearConsole(); reloadPreview(true); };
$('#fullBtn').onclick = () => $('#preview').requestFullscreen?.();

window.addEventListener('message', e => {
  const m = e.data;
  if (!m || !m.womb || e.source !== $('#preview').contentWindow) return;
  if (m.womb === 'stats') $('#fpsLabel').textContent = `${m.fps} fps`;
  else if (m.womb === 'error') logConsole(m.text, 'error');
  else if (m.womb === 'log') logConsole(m.text, m.level);
});
function logConsole(text, level = 'log') {
  const log = $('#consoleLog');
  if (log.children.length > 300) log.firstChild.remove();
  log.append(el('div', { class: level }, text));
  log.scrollTop = log.scrollHeight;
  if (level === 'error' && !S.errors.includes(text)) {
    S.errors.push(text);
    $('#errCount').textContent = S.errors.length; $('#errCount').classList.remove('hidden'); $('#fixErrorsBtn').classList.remove('hidden');
    $('#consolePanel').classList.remove('min');
  }
}
function clearConsole() { $('#consoleLog').innerHTML = ''; S.errors = []; $('#errCount').classList.add('hidden'); $('#fixErrorsBtn').classList.add('hidden'); }
$('#clearConsole').onclick = clearConsole;
$('#toggleConsole').onclick = () => $('#consolePanel').classList.toggle('min');
$('#fixErrorsBtn').onclick = () => {
  $('#promptInput').value = 'O jogo está com erros no preview (detalhes abaixo). Corrija-os.';
  send({ errors: [...S.errors] });
};

// ------------------------------------------------------------------ assets upload / attachments
async function upload(files) {
  for (const f of files) {
    try {
      const r = await api(`/projects/${encodeURIComponent(S.project)}/assets?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f });
      attach(r.path);
    } catch (err) { logConsole(`Falha no upload de ${f.name}: ${err.message}`, 'error'); }
  }
  refreshProject();
}
function attach(path) { if (!S.attachments.includes(path)) S.attachments.push(path); renderAttachments(); $('#promptInput').focus(); }
function renderAttachments() {
  const c = $('#attachments'); c.innerHTML = '';
  for (const a of S.attachments) c.append(el('span', { class: 'chip', title: 'remover', onclick: () => { S.attachments = S.attachments.filter(x => x !== a); renderAttachments(); } }, `${iconFor(a)} ${a.split('/').pop()}`));
}
$('#uploadBtn').onclick = $('#attachBtn').onclick = () => $('#fileInput').click();
$('#fileInput').onchange = e => { upload([...e.target.files]); e.target.value = ''; };
let dragDepth = 0;
window.addEventListener('dragenter', e => { if (e.dataTransfer?.types.includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => {
  e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
  if (S.project && e.dataTransfer.files.length) upload([...e.dataTransfer.files]);
});

// ------------------------------------------------------------------ chat
function renderQuick() {
  const q = $('#quickPrompts'); q.innerHTML = '';
  for (const t of QUICK[S.meta.mode] || []) q.append(el('button', { onclick: () => { $('#promptInput').value = t; $('#promptInput').focus(); } }, t));
}

async function loadHistory() {
  const h = await api(`/projects/${encodeURIComponent(S.project)}/history`);
  const chat = $('#chat'); chat.innerHTML = '';
  if (!h.messages.length) chat.append(el('div', { class: 'empty' }, 'Descreva o que você quer. A IA trabalha dentro do projeto, usando a engine Womb, e o preview atualiza sozinho. ✦'));
  for (const m of h.messages) chat.append(renderMessage(m));
  $('#sessionInfo').textContent = h.providers.length ? `sessões: ${h.providers.join(', ')}` : '';
  chat.scrollTop = chat.scrollHeight;
}

function renderMessage(m) {
  if (m.role === 'user') {
    const box = el('div', { class: 'msg user' }, m.text);
    if (m.attachments?.length) box.append(el('div', { class: 'muted' }, '📎 ' + m.attachments.map(a => a.split('/').pop()).join(', ')));
    return box;
  }
  const box = el('div', { class: 'msg assistant' });
  box.append(el('div', { class: 'meta' }, el('span', {}, providerLabel(m.provider) + (m.model ? ` · ${m.model}` : '')), m.checkpoint ? el('code', {}, m.checkpoint) : null, m.cost ? el('span', {}, `$${m.cost.toFixed(3)}`) : null));
  if (m.tools?.length) box.append(toolList(m.tools.map(t => { const [n, ...r] = t.split(' '); return { name: n, detail: r.join(' ') }; })));
  const body = el('div', { class: 'body' }); body.innerHTML = md(m.text || ''); box.append(body);
  if (m.error) box.append(el('div', { class: 'err' }, '⚠ ' + m.error));
  return box;
}
const providerLabel = id => S.providers.find(p => p.id === id)?.label || id;
function toolList(tools) {
  const t = el('div', { class: 'tools' });
  const shown = tools.slice(-14);
  if (tools.length > shown.length) t.append(el('div', { class: 'muted' }, `… +${tools.length - shown.length} ações`));
  for (const x of shown) t.append(el('div', {}, el('b', {}, toolIcon(x.name) + ' ' + x.name), ' ', x.detail || ''));
  return t;
}
const toolIcon = n => /write|create|add/i.test(n) ? '✎' : /edit|update|patch/i.test(n) ? '✐' : /read|view/i.test(n) ? '👁' : /bash|shell|command/i.test(n) ? '$' : /glob|grep|list|search/i.test(n) ? '⌕' : '•';

function md(src) {
  const blocks = [];
  let s = esc(src).replace(/```(\w*)\n([\s\S]*?)```/g, (_, l, code) => { blocks.push(`<pre><code>${code}</code></pre>`); return `\u0000${blocks.length - 1}\u0000`; });
  s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|\s)\*([^*\n]+)\*/g, '$1<i>$2</i>');
  s = s.split(/\n{2,}/).map(p => {
    if (/^\s*[-*] /m.test(p) && p.split('\n').every(l => /^\s*([-*] |\s{2,})/.test(l) || !l.trim())) return '<ul>' + p.split('\n').filter(l => l.trim()).map(l => `<li>${l.replace(/^\s*[-*] /, '')}</li>`).join('') + '</ul>';
    if (/^#{1,4} /.test(p)) return `<p><b>${p.replace(/^#+ /, '')}</b></p>`;
    return `<p>${p.replace(/\n/g, '<br>')}</p>`;
  }).join('');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[i]);
}

function setBusy(b, status) {
  S.busy = b;
  $('#busy').classList.toggle('hidden', !b); $('#stopBtn').classList.toggle('hidden', !b);
  $('#stopBtn').disabled = false; $('#stopBtn').textContent = '■ parar';
  $('#sendBtn').disabled = b;
  if (status) logConsole(status, 'warn');
}

/** Live view of an AI turn: a message box fed by the job's NDJSON event stream. */
function liveTurn({ provider, model }) {
  const chat = $('#chat');
  const box = el('div', { class: 'msg assistant' });
  const meta = el('div', { class: 'meta' }, providerLabel(provider) + (model ? ` · ${model}` : ''));
  const status = el('div', { class: 'status' }, 'conectando…');
  const tools = []; let toolsEl = toolList([]);
  const body = el('div', { class: 'body' });
  box.append(meta, toolsEl, body, status);
  chat.append(box); chat.scrollTop = chat.scrollHeight;
  let text = '', finished = false;
  return {
    box,
    get finished() { return finished; },
    event(ev) {
      if (ev.type === 'text') { text += (text ? '\n\n' : '') + ev.text; body.innerHTML = md(text); }
      else if (ev.type === 'tool') { tools.push(ev); const n = toolList(tools); toolsEl.replaceWith(n); toolsEl = n; status.textContent = `${ev.name} ${ev.detail || ''}`; }
      else if (ev.type === 'status') status.textContent = ev.text;
      else if (ev.type === 'thinking') status.textContent = '💭 ' + ev.text.slice(0, 140);
      else if (ev.type === 'error') box.append(el('div', { class: 'err' }, '⚠ ' + ev.text));
      else if (ev.type === 'done') {
        finished = true;
        status.remove();
        if (ev.stopped) body.append(el('p', { class: 'muted' }, el('i', {}, '(interrompido pelo usuário)')));
        if (ev.checkpoint) meta.append(' ', el('code', {}, ev.checkpoint));
        if (ev.cost) meta.append(` · $${ev.cost.toFixed(3)}`);
      }
      chat.scrollTop = chat.scrollHeight;
    },
    fail(msg) { if (!finished) { status.remove(); box.append(el('div', { class: 'err' }, '⚠ ' + msg)); finished = true; } },
  };
}

/** Read an NDJSON response, handing each event to `onEvent`. */
async function readEvents(res, onEvent) {
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (line.trim()) onEvent(JSON.parse(line));
    }
  }
}

/**
 * Follow a turn until it ends. If the connection drops while the job is still running on the
 * server (network blip, server restart…), reattach to it instead of losing the answer.
 */
async function followTurn(project, firstRes, turnFor) {
  let res = firstRes, turn = null;
  const onEvent = ev => {
    if (ev.type === 'start') { if (!turn) turn = turnFor(ev); return; }
    (turn ||= turnFor({}))?.event(ev);
  };
  for (let attempt = 0; ; attempt++) {
    try { await readEvents(res, onEvent); } catch { /* dropped */ }
    if (S.project !== project || turn?.finished) break;
    await new Promise(r => setTimeout(r, Math.min(500 * (attempt + 1), 3000)));
    try {
      res = await fetch(`/api/projects/${encodeURIComponent(project)}/chat/stream`);
      if (res.headers.get('content-type')?.includes('application/json')) break;   // job is over
      turn?.box.remove(); turn = null;                                           // the stream replays from the start
    } catch { if (attempt > 20) break; }
  }
  if (S.project === project) {
    if (turn && !turn.finished) { turn.box.remove(); await loadHistory(); }   // ended while we were away: show the saved answer
    setBusy(false);
    refreshProject();
  }
}

async function send(extra = {}) {
  const prompt = $('#promptInput').value.trim();
  if (!prompt || S.busy || !S.project) return;
  const project = S.project;
  const provider = $('#providerSelect').value, model = $('#modelInput').value.trim();
  const chat = $('#chat');
  chat.querySelector('.empty')?.remove();
  const userBox = renderMessage({ role: 'user', text: prompt, attachments: S.attachments });
  chat.append(userBox);
  const payload = { prompt, provider, model, attachments: [...S.attachments], ...extra };
  if (S.newSession) { payload.newSession = true; S.newSession = false; }
  $('#promptInput').value = ''; S.attachments = []; renderAttachments();
  setBusy(true);
  let res;
  try {
    res = await fetch(`/api/projects/${encodeURIComponent(project)}/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
  } catch (err) {
    const t = liveTurn({ provider, model }); t.fail(err.message);
    setBusy(false);
    return;
  }
  await followTurn(project, res, () => liveTurn({ provider, model }));
}

/** After opening a project (or reloading the page): reattach to an AI turn still running on the server. */
async function resumeTurn() {
  const project = S.project;
  let res;
  try { res = await fetch(`/api/projects/${encodeURIComponent(project)}/chat/stream`); } catch { return; }
  if (res.headers.get('content-type')?.includes('application/json')) return;     // nothing running
  setBusy(true);
  const chat = $('#chat');
  chat.querySelector('.empty')?.remove();
  let shownPrompt = false;
  await followTurn(project, res, start => {
    if (start.prompt && !shownPrompt) { shownPrompt = true; chat.append(renderMessage({ role: 'user', text: start.prompt, attachments: start.attachments })); }
    return liveTurn({ provider: start.provider, model: start.model });
  });
}

$('#sendBtn').onclick = () => send();
$('#promptInput').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } });
$('#stopBtn').onclick = async () => {
  const btn = $('#stopBtn');
  btn.disabled = true; btn.textContent = 'parando…';
  try {
    const r = await api(`/projects/${encodeURIComponent(S.project)}/cancel`, { method: 'POST' });
    if (!r.running) setBusy(false);
  } catch (e) { btn.disabled = false; btn.textContent = '■ parar'; logConsole('Falha ao parar: ' + e.message, 'error'); }
};
$('#newSessionBtn').onclick = () => { S.newSession = true; $('#sessionInfo').textContent = 'próxima mensagem inicia nova conversa'; };

// ------------------------------------------------------------------ provider / model
function onProviderChange() {
  const id = $('#providerSelect').value;
  localStorage.wombProvider = id;
  $('#modelInput').value = localStorage['wombModel_' + id] || '';
  const dl = $('#modelList'); dl.innerHTML = '';
  for (const m of MODEL_SUGGESTIONS[id] || []) dl.append(el('option', { value: m }));
  if (id === 'openrouter' && !MODEL_SUGGESTIONS.openrouter.length) {
    fetch('https://openrouter.ai/api/v1/models').then(r => r.json()).then(d => {
      MODEL_SUGGESTIONS.openrouter = d.data.map(m => m.id).sort();
      if ($('#providerSelect').value === 'openrouter') for (const m of MODEL_SUGGESTIONS.openrouter) dl.append(el('option', { value: m }));
    }).catch(() => {});
  }
  const p = S.providers.find(x => x.id === id);
  if (p && !p.available) logConsole(id === 'openrouter' ? 'OpenRouter: configure a chave em ⚙ Configurações.' : `${p.label} não encontrado no PATH.`, 'warn');
}
$('#providerSelect').onchange = onProviderChange;
$('#modelInput').onchange = () => { localStorage['wombModel_' + $('#providerSelect').value] = $('#modelInput').value.trim(); };

// ------------------------------------------------------------------ settings / checkpoints / export
$('#settingsBtn').onclick = async () => {
  S.settings = await api('/settings');
  const sp = $('#setProvider'); sp.innerHTML = '';
  for (const p of S.providers) sp.append(el('option', { value: p.id }, p.label));
  sp.value = S.settings.defaultProvider || 'claude-code';
  $('#setOpenrouter').value = S.settings.openrouterKey || '';
  $('#setClaudePerm').value = S.settings.claudePermissionMode || 'acceptEdits';
  $('#setCodexSandbox').value = S.settings.codexSandbox || 'workspace-write';
  $('#settingsDlg').showModal();
};
$('#saveSettings').onclick = async () => {
  await api('/settings', { method: 'POST', body: JSON.stringify({ defaultProvider: $('#setProvider').value, openrouterKey: $('#setOpenrouter').value, claudePermissionMode: $('#setClaudePerm').value, codexSandbox: $('#setCodexSandbox').value }) });
  S.providers = await api('/providers');
  const cur = $('#providerSelect').value; $('#providerSelect').innerHTML = '';
  for (const p of S.providers) $('#providerSelect').append(el('option', { value: p.id }, `${p.label}${p.available ? '' : ' (indisponível)'}`));
  $('#providerSelect').value = cur;
};
$('#checkpointsBtn').onclick = async () => {
  if (!S.project) return;
  const list = await api(`/projects/${encodeURIComponent(S.project)}/checkpoints`);
  const c = $('#checkpointList'); c.innerHTML = '';
  if (!list.length) c.append(el('div', { class: 'muted' }, 'Sem checkpoints (git não encontrado?).'));
  list.forEach((cp, i) => c.append(el('div', { class: 'cp' }, el('code', {}, cp.sha), el('span', { title: cp.message }, cp.message), el('small', { class: 'muted' }, new Date(cp.time).toLocaleString()),
    i === 0 ? el('small', { class: 'muted' }, 'atual') : el('button', { class: 'mini', type: 'button', onclick: async () => {
      if (!confirm(`Restaurar o projeto para ${cp.sha}?`)) return;
      try { await api(`/projects/${encodeURIComponent(S.project)}/restore`, { method: 'POST', body: JSON.stringify({ sha: cp.sha }) }); $('#checkpointsDlg').close(); reloadPreview(true); refreshProject(); } catch (e) { alert(e.message); }
    } }, 'restaurar'))));
  $('#checkpointsDlg').showModal();
};
function openMocap(video) {
  if (!S.project) return alert('Abra um projeto primeiro.');
  window.open(`/editor/mocap.html?project=${encodeURIComponent(S.project)}${video ? '&video=' + encodeURIComponent(video) : ''}`, 'womb-mocap');
}
$('#mocapBtn').onclick = () => openMocap();
$('#exportBtn').onclick = () => {
  if (!S.project) return;
  $('#exportLog').textContent = ''; $('#exportArtifacts').innerHTML = ''; $('#expProg').style.width = '0';
  $('#exportDlg').showModal();
};
$('#expGo').onclick = async () => {
  const targets = [...document.querySelectorAll('#exportDlg .tgt input:checked')].map(i => i.value);
  if (!targets.length) return;
  const logEl = $('#exportLog'), arts = $('#exportArtifacts'), prog = $('#expProg');
  const log = t => { logEl.textContent += t + '\n'; logEl.scrollTop = logEl.scrollHeight; };
  logEl.textContent = ''; arts.innerHTML = ''; $('#expGo').disabled = true;
  let done = 0;
  try {
    const res = await fetch(`/api/projects/${encodeURIComponent(S.project)}/export`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targets, orientation: $('#expOrientation').value }) });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
    const reader = res.body.getReader(), dec = new TextDecoder(); let buf = '', lastProg = '';
    for (;;) {
      const { value, done: end } = await reader.read(); if (end) break;
      buf += dec.decode(value, { stream: true });
      let i; while ((i = buf.indexOf('\n')) >= 0) {
        const ev = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
        if (ev.type === 'log') log(ev.text);
        else if (ev.type === 'progress') { const t = `↓ ${ev.text} ${ev.mb} MB${ev.value != null ? ` (${Math.round(ev.value * 100)}%)` : ''}`; if (t !== lastProg) { lastProg = t; log(t); } }
        else if (ev.type === 'step') log(`— ${ev.target} —`);
        else if (ev.type === 'artifact') {
          done++; prog.style.width = (done / targets.length * 100) + '%';
          const isDir = ev.target === 'web';
          arts.append(el('div', {}, `✔ ${ev.target}: `, isDir ? el('a', { href: ev.url + '/index.html', target: '_blank' }, 'abrir build web ↗') : el('a', { href: ev.url }, `baixar ${ev.path.split('/').pop()}`), el('span', { class: 'muted' }, ` ${ev.path}`)));
        } else if (ev.type === 'done') { prog.style.width = '100%'; log(`pronto em ${ev.seconds.toFixed(1)}s`); }
        else if (ev.type === 'error') log('✖ ' + ev.error);
      }
    }
  } catch (e) { log('✖ ' + e.message); }
  finally { $('#expGo').disabled = false; }
};

init().catch(e => { document.body.append(el('pre', { class: 'err' }, e.stack)); });
