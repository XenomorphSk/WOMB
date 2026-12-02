/**
 * When the game runs inside the Womb editor (iframe), forward errors, logs and stats
 * to the editor so the user can send them back to the AI with one click.
 */
const inEditor = window.parent && window.parent !== window;

function post(type, payload) {
  if (!inEditor) return;
  try { window.parent.postMessage({ womb: type, ...payload }, '*'); } catch { /* cross-origin */ }
}

function fmt(a) {
  if (a instanceof Error) return `${a.message}\n${(a.stack || '').split('\n').slice(1, 4).join('\n')}`;
  if (typeof a === 'object') { try { return JSON.stringify(a).slice(0, 500); } catch { return String(a); } }
  return String(a);
}

export function installDevBridge() {
  if (window.__wombBridge) return;
  window.__wombBridge = true;
  window.addEventListener('error', e => {
    const where = e.filename ? ` (${e.filename.split('/').slice(-2).join('/')}:${e.lineno}:${e.colno})` : '';
    post('error', { text: (e.error ? fmt(e.error) : e.message) + where });
  });
  window.addEventListener('unhandledrejection', e => post('error', { text: 'Unhandled promise: ' + fmt(e.reason) }));
  for (const level of ['log', 'warn', 'error']) {
    const orig = console[level].bind(console);
    console[level] = (...args) => { orig(...args); post(level === 'error' ? 'error' : 'log', { level, text: args.map(fmt).join(' ') }); };
  }
  // A failing module import surfaces as a script 'error' event without details: detect a blank page.
  window.addEventListener('load', () => setTimeout(() => {
    if (!window.__wombStarted) post('log', { level: 'warn', text: 'O jogo não chamou game.start() em 3s (erro de import/sintaxe?). Veja o console do navegador.' });
  }, 3000));
}

export function reportStats(stats) { post('stats', stats); }
export { inEditor };
