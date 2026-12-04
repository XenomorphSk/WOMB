import { Input } from './input.js';
import { Assets } from './assets.js';
import { AudioSystem } from '../audio/audio.js';
import { Emitter, Timers } from './events.js';
import { reportStats } from './devbridge.js';
import { installBrand } from './brand.js';

/**
 * Game: owns the clock, input, assets, audio and an optional scene stack.
 *
 *   const game = new Game({ canvas, fixedStep: 1/60 });
 *   game.onUpdate(dt => ...);        // every frame (variable dt, clamped)
 *   game.onFixed(dt => ...);         // fixed-step physics
 *   game.onRender(alpha => ...);     // after updates; alpha = interpolation factor
 *   game.setScene(new MenuScene());  // scene: { enter(game), exit(), update(dt), fixedUpdate(dt), render(alpha) }
 *   game.start();
 */
export class Game extends Emitter {
  constructor({ canvas = null, fixedStep = 1 / 60, maxDelta = 0.1, autoResize = true } = {}) {
    super();
    installBrand();
    this.canvas = canvas || createCanvas();
    this.fixedStep = fixedStep;
    this.maxDelta = maxDelta;
    this.input = new Input().attach(this.canvas);
    this.audio = new AudioSystem(null);
    this.assets = new Assets(this.audio);
    this.audio.assets = this.assets;
    this.timers = new Timers();
    this.time = 0; this.frame = 0; this.timeScale = 1; this.paused = false;
    this.scene = null;
    this._u = []; this._f = []; this._r = [];
    this._acc = 0; this._last = 0; this._raf = 0;
    this._fps = { frames: 0, t: 0, value: 0 };
    if (autoResize) { const rs = () => this.emit('resize', this.width, this.height); window.addEventListener('resize', rs); }
  }
  get width() { return this.canvas.clientWidth; }
  get height() { return this.canvas.clientHeight; }
  get fps() { return this._fps.value; }

  onUpdate(fn) { this._u.push(fn); return () => (this._u = this._u.filter(f => f !== fn)); }
  onFixed(fn) { this._f.push(fn); return () => (this._f = this._f.filter(f => f !== fn)); }
  onRender(fn) { this._r.push(fn); return () => (this._r = this._r.filter(f => f !== fn)); }

  async setScene(scene) {
    if (this.scene?.exit) await this.scene.exit(this);
    this.scene = scene;
    if (scene?.enter) await scene.enter(this);
    this.emit('scene', scene);
  }

  start() {
    window.__wombStarted = true;
    this._last = performance.now();
    const tick = now => {
      this._raf = requestAnimationFrame(tick);
      let dt = Math.max(0, Math.min((now - this._last) / 1000, this.maxDelta));   // rAF time can precede start()
      this._last = now;
      this.input.poll();
      if (!this.paused) {
        dt *= this.timeScale;
        this.time += dt; this.frame++;
        this._acc += dt;
        let steps = 0;
        while (this._acc >= this.fixedStep && steps++ < 8) {
          for (const f of this._f) f(this.fixedStep);
          this.scene?.fixedUpdate?.(this.fixedStep);
          this._acc -= this.fixedStep;
        }
        this.timers.update(dt);
        for (const f of this._u) f(dt);
        this.scene?.update?.(dt);
      }
      const alpha = this._acc / this.fixedStep;
      this.scene?.render?.(alpha);
      for (const f of this._r) f(alpha);
      this.input.endFrame();
      const s = this._fps; s.frames++; s.t += (now - (s.prev || now)) / 1000; s.prev = now;
      if (s.t >= 0.5) { s.value = Math.round(s.frames / s.t); s.frames = 0; s.t = 0; reportStats({ fps: s.value }); }
    };
    this._raf = requestAnimationFrame(tick);
    this.emit('start');
    return this;
  }
  stop() { cancelAnimationFrame(this._raf); }
}

function createCanvas() {
  const c = document.createElement('canvas');
  Object.assign(c.style, { position: 'fixed', inset: '0', width: '100%', height: '100%', display: 'block', outline: 'none' });
  c.tabIndex = 0;
  document.body.appendChild(c);
  document.body.style.margin = '0';
  document.body.style.overflow = 'hidden';
  return c;
}
