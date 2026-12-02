/**
 * Keyboard / mouse / touch / gamepad input with named actions and axes.
 *   input.bind('jump', ['Space', 'KeyW', 'pad:0'])
 *   input.bindAxis('moveX', { neg: ['KeyA','ArrowLeft'], pos: ['KeyD','ArrowRight'], padAxis: 0 })
 *   if (input.pressed('jump')) ...   input.axis('moveX')  -> -1..1
 * Raw keys use KeyboardEvent.code ('KeyA', 'Space', 'ShiftLeft'...). Mouse buttons: 'mouse:0'.
 */
export class Input {
  constructor(target = window) {
    this.down = new Set(); this._pressed = new Set(); this._released = new Set();
    this.mouse = { x: 0, y: 0, dx: 0, dy: 0, wheel: 0, locked: false };
    this.actions = new Map(); this.axes = new Map();
    this.pads = []; this.deadzone = 0.18;
    this.element = null;
    const kd = e => {
      if (e.repeat) return;
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) e.preventDefault();
      this._press(e.code);
    };
    const ku = e => this._release(e.code);
    target.addEventListener('keydown', kd);
    target.addEventListener('keyup', ku);
    window.addEventListener('blur', () => { for (const k of this.down) this._released.add(k); this.down.clear(); });
    window.addEventListener('mousemove', e => {
      this.mouse.dx += e.movementX || 0; this.mouse.dy += e.movementY || 0;
      const r = this.element?.getBoundingClientRect();
      this.mouse.x = r ? e.clientX - r.left : e.clientX; this.mouse.y = r ? e.clientY - r.top : e.clientY;
    });
    window.addEventListener('mousedown', e => this._press('mouse:' + e.button));
    window.addEventListener('mouseup', e => this._release('mouse:' + e.button));
    window.addEventListener('wheel', e => { this.mouse.wheel += Math.sign(e.deltaY); }, { passive: true });
    window.addEventListener('contextmenu', e => { if (this.element && e.target === this.element) e.preventDefault(); });
    document.addEventListener('pointerlockchange', () => { this.mouse.locked = !!document.pointerLockElement; });
    window.addEventListener('touchstart', e => { const t = e.touches[0]; if (t) { this.mouse.x = t.clientX; this.mouse.y = t.clientY; } this._press('mouse:0'); }, { passive: true });
    window.addEventListener('touchend', () => this._release('mouse:0'));
  }
  attach(el) { this.element = el; return this; }
  _press(c) { if (!this.down.has(c)) { this.down.add(c); this._pressed.add(c); } }
  _release(c) { if (this.down.has(c)) { this.down.delete(c); this._released.add(c); } }

  bind(action, codes) { this.actions.set(action, [].concat(codes)); return this; }
  bindAxis(name, { neg = [], pos = [], padAxis = null, invert = false } = {}) { this.axes.set(name, { neg, pos, padAxis, invert }); return this; }
  _codes(n) { return this.actions.get(n) || [n]; }
  isDown(n) { return this._codes(n).some(c => this.down.has(c)); }
  pressed(n) { return this._codes(n).some(c => this._pressed.has(c)); }
  released(n) { return this._codes(n).some(c => this._released.has(c)); }
  axis(name) {
    const a = this.axes.get(name);
    if (!a) return 0;
    let v = (a.pos.some(c => this.down.has(c)) ? 1 : 0) - (a.neg.some(c => this.down.has(c)) ? 1 : 0);
    const st = this.stick;
    if (st?.active) {                                                  // analog virtual stick (touch)
      const K = st.keys;                                               // matches axes bound either way round (W = up = -y on screen)
      if (a.neg.includes(K.x[0]) || a.pos.includes(K.x[1])) v = st.x;
      else if (a.neg.includes(K.x[1]) || a.pos.includes(K.x[0])) v = -st.x;
      else if (a.neg.includes(K.y[0]) || a.pos.includes(K.y[1])) v = st.y;
      else if (a.neg.includes(K.y[1]) || a.pos.includes(K.y[0])) v = -st.y;
    }
    if (a.padAxis != null) {
      for (const p of this.pads) { const x = p?.axes?.[a.padAxis] || 0; if (Math.abs(x) > this.deadzone) v = x; }
    }
    return a.invert ? -v : v;
  }
  /** 2D vector from two axes, length clamped to 1. */
  vector(xAxis, yAxis) {
    let x = this.axis(xAxis), y = this.axis(yAxis);
    const l = Math.hypot(x, y); if (l > 1) { x /= l; y /= l; }
    return { x, y };
  }
  /**
   * On-screen touch controls for phones/tablets (shown only on touch screens unless { force: true }).
   *   game.input.touchControls({ buttons: [{ label: 'A', code: 'Space' }, { label: 'B', code: 'KeyE' }] })
   * The stick presses WASD + arrows digitally and drives axes bound to those keys analogically (input.axis / vector).
   */
  touchControls({ stick = true, buttons = [{ label: 'A', code: 'Space' }], force = false, keys = { x: ['KeyA', 'KeyD'], y: ['KeyW', 'KeyS'] }, opacity = 0.55 } = {}) {
    if (!force && !matchMedia('(pointer: coarse)').matches) return null;
    this.removeTouchControls?.();
    const root = document.createElement('div');
    root.style.cssText = `position:fixed;inset:0;pointer-events:none;z-index:9999;opacity:${opacity};user-select:none;-webkit-user-select:none;touch-action:none`;
    const stop = e => { e.stopPropagation(); e.preventDefault(); };
    const ARROWS = { KeyA: 'ArrowLeft', KeyD: 'ArrowRight', KeyW: 'ArrowUp', KeyS: 'ArrowDown' };
    const setKey = (code, on) => { for (const c of [code, ARROWS[code]].filter(Boolean)) on ? this._press(c) : this._release(c); };
    if (stick) {
      const base = document.createElement('div'), knob = document.createElement('div');
      base.style.cssText = 'position:absolute;left:4vmin;bottom:4vmin;width:30vmin;height:30vmin;border-radius:50%;background:#fff2;border:2px solid #fff6;pointer-events:auto;touch-action:none';
      knob.style.cssText = 'position:absolute;left:50%;top:50%;width:40%;height:40%;margin:-20% 0 0 -20%;border-radius:50%;background:#fffa';
      base.append(knob); root.append(base);
      this.stick = { x: 0, y: 0, active: false, keys };
      let id = null;
      const move = e => {
        for (const t of e.changedTouches) {
          if (t.identifier !== id) continue;
          const r = base.getBoundingClientRect(), R = r.width / 2;
          let x = (t.clientX - r.left - R) / R, y = (t.clientY - r.top - R) / R;
          const l = Math.hypot(x, y); if (l > 1) { x /= l; y /= l; }
          Object.assign(this.stick, { x, y, active: true });
          knob.style.transform = `translate(${x * 75}%, ${y * 75}%)`;
          setKey(keys.x[0], x < -0.45); setKey(keys.x[1], x > 0.45); setKey(keys.y[0], y < -0.45); setKey(keys.y[1], y > 0.45);
        }
        stop(e);
      };
      base.addEventListener('touchstart', e => { id = e.changedTouches[0].identifier; move(e); }, { passive: false });
      base.addEventListener('touchmove', move, { passive: false });
      const end = e => {
        if (![...e.changedTouches].some(t => t.identifier === id)) return;
        id = null; Object.assign(this.stick, { x: 0, y: 0, active: false }); knob.style.transform = '';
        for (const k of [...keys.x, ...keys.y]) setKey(k, false);
        stop(e);
      };
      base.addEventListener('touchend', end, { passive: false }); base.addEventListener('touchcancel', end, { passive: false });
    }
    buttons.forEach((b, i) => {
      const el = document.createElement('div');
      const col = i % 2, row = Math.floor(i / 2);
      el.textContent = b.label ?? b.code;
      el.style.cssText = `position:absolute;right:${5 + col * 17 + (row % 2) * 8}vmin;bottom:${6 + row * 16 + col * 7}vmin;width:15vmin;height:15vmin;border-radius:50%;` +
        'background:#fff3;border:2px solid #fff8;color:#fff;font:700 5vmin system-ui;display:flex;align-items:center;justify-content:center;pointer-events:auto;touch-action:none';
      el.addEventListener('touchstart', e => { this._press(b.code); el.style.background = '#fff7'; stop(e); }, { passive: false });
      const up = e => { this._release(b.code); el.style.background = '#fff3'; stop(e); };
      el.addEventListener('touchend', up, { passive: false }); el.addEventListener('touchcancel', up, { passive: false });
      root.append(el);
    });
    document.body.append(root);
    this.removeTouchControls = () => { root.remove(); this.stick = null; this.removeTouchControls = null; };
    return root;
  }
  lockPointer() { this.element?.requestPointerLock?.(); }

  /** Called by the game loop at the start of each frame. */
  poll() {
    const pads = navigator.getGamepads ? [...navigator.getGamepads()] : [];
    pads.forEach((p, i) => {
      if (!p) return;
      p.buttons.forEach((b, j) => { const c = `pad:${j}`; if (b.pressed) this._press(c); else this._release(c); });
      this.pads[i] = p;
    });
  }
  /** Called at the end of each frame. */
  endFrame() { this._pressed.clear(); this._released.clear(); this.mouse.dx = this.mouse.dy = 0; this.mouse.wheel = 0; }
}
