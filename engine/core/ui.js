/**
 * Tiny DOM HUD layer over the canvas.
 *   const ui = new UI();
 *   ui.text('score', 'Score: 0', { top: '16px', left: '16px' });
 *   ui.bar('hp', 0.75, { bottom: '20px', left: '20px', color: '#e44' });
 *   ui.button('Jogar', () => start(), { center: true });
 *   ui.loading(0.4)   ui.loading(false)
 *   ui.toast('Checkpoint!')
 */
const BASE_CSS = `
.womb-ui{position:fixed;inset:0;pointer-events:none;font-family:system-ui,Segoe UI,Roboto,sans-serif;color:#fff;z-index:10;user-select:none}
.womb-ui>*{position:absolute}
.womb-ui .w-text{font-size:18px;font-weight:600;text-shadow:0 2px 6px #000a;white-space:pre}
.womb-ui .w-bar{width:220px;height:14px;background:#0008;border-radius:8px;overflow:hidden;border:1px solid #fff3}
.womb-ui .w-bar>i{display:block;height:100%;background:#e45;transition:width .15s}
.womb-ui .w-btn{pointer-events:auto;cursor:pointer;padding:12px 28px;border-radius:12px;border:1px solid #fff4;background:#111c;color:#fff;font-size:18px;font-weight:600;backdrop-filter:blur(6px)}
.womb-ui .w-btn:hover{background:#e4577ccc}
.womb-ui .w-center{left:50%;top:50%;transform:translate(-50%,-50%)}
.womb-ui .w-toast{left:50%;top:12%;transform:translateX(-50%);padding:10px 20px;border-radius:10px;background:#000a;font-weight:600;transition:opacity .4s}
.womb-ui .w-load{inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#0b0710;gap:14px;font-size:14px;letter-spacing:.3em}
.womb-ui .w-load .w-bar{width:280px;height:6px}
`;

export class UI {
  constructor(parent = document.body) {
    if (!document.getElementById('womb-ui-css')) {
      const s = document.createElement('style'); s.id = 'womb-ui-css'; s.textContent = BASE_CSS; document.head.appendChild(s);
    }
    this.root = document.createElement('div'); this.root.className = 'womb-ui'; parent.appendChild(this.root);
    this.items = new Map();
  }
  _el(id, cls, style = {}, tag = 'div') {
    let el = this.items.get(id);
    if (!el) { el = document.createElement(tag); el.className = cls; this.root.appendChild(el); this.items.set(id, el); }
    const { center, ...css } = style;
    if (center) el.classList.add('w-center');
    Object.assign(el.style, css);
    return el;
  }
  text(id, content, style) { const el = this._el(id, 'w-text', style); if (el.textContent !== String(content)) el.textContent = content; return el; }
  html(id, html, style) { const el = this._el(id, '', style); el.innerHTML = html; return el; }
  bar(id, value, style = {}) {
    const { color, ...rest } = style;
    const el = this._el(id, 'w-bar', rest);
    if (!el.firstChild) el.appendChild(document.createElement('i'));
    el.firstChild.style.width = `${Math.max(0, Math.min(1, value)) * 100}%`;
    if (color) el.firstChild.style.background = color;
    return el;
  }
  button(label, onClick, style = {}) {
    const id = style.id || 'btn:' + label;
    const el = this._el(id, 'w-btn', style, 'button');
    el.textContent = label; el.onclick = e => { e.stopPropagation(); onClick(e); };
    return el;
  }
  toast(msg, sec = 1.6) {
    const el = document.createElement('div'); el.className = 'w-toast'; el.textContent = msg; this.root.appendChild(el);
    setTimeout(() => (el.style.opacity = 0), sec * 1000); setTimeout(() => el.remove(), sec * 1000 + 500);
  }
  loading(progress) {
    if (progress === false) { this.remove('__load'); return; }
    const el = this._el('__load', 'w-load');
    if (!el.firstChild) el.innerHTML = '<div>WOMB</div><div class="w-bar"><i></i></div>';
    el.querySelector('i').style.width = `${progress * 100}%`;
  }
  remove(id) { this.items.get(id)?.remove(); this.items.delete(id); }
  clear() { for (const id of [...this.items.keys()]) this.remove(id); }
}
