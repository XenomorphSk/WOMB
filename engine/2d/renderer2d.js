import { damp, clamp } from '../core/math.js';

/**
 * Camera2D: world -> screen transform, smooth follow with deadzone, bounds and screen shake.
 */
export class Camera2D {
  constructor() {
    this.x = 0; this.y = 0; this.zoom = 1; this.rotation = 0;
    this.target = null; this.followLerp = 8; this.deadzone = { w: 0, h: 0 }; this.offset = { x: 0, y: 0 };
    this.bounds = null; // { x, y, w, h }
    this._shake = 0; this._shakeDur = 0; this._shakeT = 0; this.sx = 0; this.sy = 0;
  }
  follow(target, { lerp = 8, deadzone = { w: 0, h: 0 }, offset = { x: 0, y: 0 } } = {}) { this.target = target; this.followLerp = lerp; this.deadzone = deadzone; this.offset = offset; return this; }
  shake(intensity = 6, duration = 0.3) { this._shake = intensity; this._shakeDur = duration; this._shakeT = duration; }
  update(dt, viewW, viewH) {
    if (this.target) {
      const tx = this.target.x + this.offset.x, ty = this.target.y + this.offset.y;
      const dx = tx - this.x, dy = ty - this.y, hw = this.deadzone.w / 2, hh = this.deadzone.h / 2;
      const gx = Math.abs(dx) > hw ? this.x + dx - Math.sign(dx) * hw : this.x;
      const gy = Math.abs(dy) > hh ? this.y + dy - Math.sign(dy) * hh : this.y;
      this.x = damp(this.x, gx, this.followLerp, dt); this.y = damp(this.y, gy, this.followLerp, dt);
    }
    if (this.bounds) {
      const hw = viewW / 2 / this.zoom, hh = viewH / 2 / this.zoom, b = this.bounds;
      this.x = b.w < hw * 2 ? b.x + b.w / 2 : clamp(this.x, b.x + hw, b.x + b.w - hw);
      this.y = b.h < hh * 2 ? b.y + b.h / 2 : clamp(this.y, b.y + hh, b.y + b.h - hh);
    }
    if (this._shakeT > 0) {
      this._shakeT -= dt; const k = Math.max(0, this._shakeT / this._shakeDur) ** 2 * this._shake;
      this.sx = (Math.random() * 2 - 1) * k; this.sy = (Math.random() * 2 - 1) * k;
    } else { this.sx = this.sy = 0; }
  }
}

/**
 * Renderer2D (Canvas 2D). Optional virtual resolution for pixel art (scaled, letterboxed).
 *   const r = new Renderer2D(game, { width: 320, height: 180, pixelArt: true, background: '#123' });
 *   game.onRender(() => { r.begin(); r.rect(0,0,16,16,'#f00'); r.drawSprite(s); r.end(); r.screen(() => r.text('HUD', 8, 8)); });
 */
export class Renderer2D {
  constructor(game, { width = null, height = null, pixelArt = false, background = '#101018' } = {}) {
    this.game = game; this.canvas = game.canvas; this.ctx = this.canvas.getContext('2d');
    this.virtual = width && height ? { w: width, h: height } : null;
    this.pixelArt = pixelArt; this.background = background;
    this.camera = new Camera2D();
    this.scale = 1; this.ox = 0; this.oy = 0;
    this.resize(); window.addEventListener('resize', () => this.resize());
    game.onUpdate(dt => this.camera.update(dt, this.width, this.height));
  }
  /** Logical view size (virtual resolution when set, else CSS pixels). */
  get width() { return this.virtual ? this.virtual.w : this.canvas.clientWidth; }
  get height() { return this.virtual ? this.virtual.h : this.canvas.clientHeight; }
  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    this.canvas.width = Math.round(cw * dpr); this.canvas.height = Math.round(ch * dpr);
    if (this.virtual) {
      let s = Math.min(cw / this.virtual.w, ch / this.virtual.h);
      if (this.pixelArt && s >= 2) s = Math.floor(s);
      this.scale = s * dpr; this.ox = (this.canvas.width - this.virtual.w * this.scale) / 2; this.oy = (this.canvas.height - this.virtual.h * this.scale) / 2;
    } else { this.scale = dpr; this.ox = this.oy = 0; }
    this.ctx.imageSmoothingEnabled = !this.pixelArt;
  }
  _screenTransform() { const c = this.ctx; c.setTransform(this.scale, 0, 0, this.scale, this.ox, this.oy); c.imageSmoothingEnabled = !this.pixelArt; }
  begin(clear = true) {
    const c = this.ctx, cam = this.camera;
    c.setTransform(1, 0, 0, 1, 0, 0);
    if (clear) { c.fillStyle = '#000'; c.fillRect(0, 0, this.canvas.width, this.canvas.height); }
    this._screenTransform();
    if (clear) { c.fillStyle = this.background; c.fillRect(0, 0, this.width, this.height); }
    if (this.virtual) { c.save(); c.beginPath(); c.rect(0, 0, this.width, this.height); c.clip(); }
    c.save();
    c.translate(this.width / 2, this.height / 2);
    c.rotate(cam.rotation); c.scale(cam.zoom, cam.zoom);
    let x = -cam.x + cam.sx, y = -cam.y + cam.sy;
    if (this.pixelArt) { x = Math.round(x * cam.zoom) / cam.zoom; y = Math.round(y * cam.zoom) / cam.zoom; }
    c.translate(x, y);
  }
  end() { this.ctx.restore(); if (this.virtual) this.ctx.restore(); }
  /** Draw in screen space (HUD), after end(). */
  screen(fn) { this._screenTransform(); fn(this.ctx); }
  /** Visible world rectangle (for culling). */
  view() { const cam = this.camera, hw = this.width / 2 / cam.zoom, hh = this.height / 2 / cam.zoom; return { x: cam.x - hw, y: cam.y - hh, w: hw * 2, h: hh * 2 }; }
  screenToWorld(sx, sy) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const lx = (sx * dpr - this.ox) / this.scale, ly = (sy * dpr - this.oy) / this.scale, cam = this.camera;
    return { x: (lx - this.width / 2) / cam.zoom + cam.x, y: (ly - this.height / 2) / cam.zoom + cam.y };
  }

  // ---- primitives
  rect(x, y, w, h, color = '#fff') { this.ctx.fillStyle = color; this.ctx.fillRect(x, y, w, h); }
  strokeRect(x, y, w, h, color = '#fff', lw = 1) { this.ctx.strokeStyle = color; this.ctx.lineWidth = lw; this.ctx.strokeRect(x, y, w, h); }
  circle(x, y, r, color = '#fff') { const c = this.ctx; c.fillStyle = color; c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill(); }
  line(x1, y1, x2, y2, color = '#fff', lw = 1) { const c = this.ctx; c.strokeStyle = color; c.lineWidth = lw; c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke(); }
  poly(points, color = '#fff') { const c = this.ctx; c.fillStyle = color; c.beginPath(); points.forEach((p, i) => (i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]))); c.closePath(); c.fill(); }
  text(str, x, y, { size = 16, color = '#fff', font = 'system-ui, sans-serif', align = 'left', baseline = 'top', weight = '600', shadow = true } = {}) {
    const c = this.ctx; c.font = `${weight} ${size}px ${font}`; c.textAlign = align; c.textBaseline = baseline;
    if (shadow) { c.fillStyle = '#0009'; c.fillText(str, x + 1, y + 1); }
    c.fillStyle = color; c.fillText(str, x, y);
  }
  image(img, x, y, w = img.width, h = img.height) { this.ctx.drawImage(img, x, y, w, h); }
  /** Draw a Sprite / AnimatedSprite or anything with draw(ctx). */
  draw(obj) { if (obj.visible === false) return; obj.draw(this.ctx, this); }
  drawAll(list) { [...list].sort((a, b) => (a.z || 0) - (b.z || 0) || (a.y || 0) - (b.y || 0)).forEach(o => this.draw(o)); }
}
