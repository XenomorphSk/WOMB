export class Emitter {
  constructor() { this._h = new Map(); }
  on(ev, fn) { if (!this._h.has(ev)) this._h.set(ev, new Set()); this._h.get(ev).add(fn); return () => this.off(ev, fn); }
  once(ev, fn) { const off = this.on(ev, (...a) => { off(); fn(...a); }); return off; }
  off(ev, fn) { this._h.get(ev)?.delete(fn); }
  emit(ev, ...args) { const s = this._h.get(ev); if (s) for (const fn of [...s]) fn(...args); if (ev !== '*') this._h.get('*')?.forEach(fn => fn(ev, ...args)); }
}

/** Simple timers / tweens driven by the game clock. */
export class Timers {
  constructor() { this.list = []; }
  after(sec, fn) { const t = { t: sec, fn }; this.list.push(t); return () => (t.dead = true); }
  every(sec, fn) { const t = { t: sec, every: sec, fn }; this.list.push(t); return () => (t.dead = true); }
  /** tween(obj, {x: 10}, 0.5, Ease.outQuad) -> Promise */
  tween(obj, to, dur, ease = x => x) {
    return new Promise(res => {
      const from = {}; for (const k in to) from[k] = obj[k];
      const t = { t: 0, dur, tween: true, step: dt => {
        t.t += dt; const k = Math.min(1, t.t / dur), e = ease(k);
        for (const p in to) obj[p] = from[p] + (to[p] - from[p]) * e;
        if (k >= 1) { t.dead = true; res(); }
      } };
      this.list.push(t);
    });
  }
  wait(sec) { return new Promise(r => this.after(sec, r)); }
  update(dt) {
    for (const t of this.list) {
      if (t.dead) continue;
      if (t.tween) { t.step(dt); continue; }
      t.t -= dt;
      if (t.t <= 0) { t.fn(); if (t.every) t.t += t.every; else t.dead = true; }
    }
    if (this.list.some(t => t.dead)) this.list = this.list.filter(t => !t.dead);
  }
}
