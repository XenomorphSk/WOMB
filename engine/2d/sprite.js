/**
 * Sprite: image (or a frame of a sheet) with transform.
 *   const s = new Sprite(img, { x: 10, y: 20, anchor: [0.5, 1], scale: 2 });
 */
export class Sprite {
  constructor(image, { x = 0, y = 0, frame = null, anchor = [0.5, 0.5], scale = 1, rotation = 0, alpha = 1, flipX = false, flipY = false, z = 0 } = {}) {
    this.image = image; this.x = x; this.y = y; this.frame = frame; // {x,y,w,h}
    this.anchor = anchor; this.scaleX = this.scaleY = scale; this.rotation = rotation; this.alpha = alpha;
    this.flipX = flipX; this.flipY = flipY; this.z = z; this.visible = true; this.tint = null; this.flash = 0;
  }
  set scale(s) { this.scaleX = this.scaleY = s; }
  get width() { return (this.frame ? this.frame.w : this.image.width) * Math.abs(this.scaleX); }
  get height() { return (this.frame ? this.frame.h : this.image.height) * Math.abs(this.scaleY); }
  draw(ctx) {
    if (!this.image) return;
    const f = this.frame || { x: 0, y: 0, w: this.image.width, h: this.image.height };
    ctx.save();
    ctx.globalAlpha *= this.alpha;
    ctx.translate(this.x, this.y); if (this.rotation) ctx.rotate(this.rotation);
    ctx.scale(this.scaleX * (this.flipX ? -1 : 1), this.scaleY * (this.flipY ? -1 : 1));
    const dx = -f.w * this.anchor[0], dy = -f.h * this.anchor[1];
    ctx.drawImage(this.image, f.x, f.y, f.w, f.h, dx, dy, f.w, f.h);
    if (this.flash > 0) { ctx.globalCompositeOperation = 'source-atop'; ctx.globalAlpha = this.flash; ctx.fillStyle = '#fff'; ctx.fillRect(dx, dy, f.w, f.h); }
    ctx.restore();
  }
}

/** Grid sprite sheet. frames are numbered left->right, top->bottom. */
export class SpriteSheet {
  constructor(image, frameW, frameH, { margin = 0, spacing = 0 } = {}) {
    this.image = image; this.fw = frameW; this.fh = frameH; this.frames = [];
    for (let y = margin; y + frameH <= image.height; y += frameH + spacing)
      for (let x = margin; x + frameW <= image.width; x += frameW + spacing) this.frames.push({ x, y, w: frameW, h: frameH });
  }
  frame(i) { return this.frames[i]; }
}

/**
 * AnimatedSprite with named animations.
 *   const p = new AnimatedSprite(sheet, { idle: { frames: [0,1,2,3], fps: 8 }, run: { frames: [8,9,10,11], fps: 12 }, jump: { frames: [16], loop: false } });
 *   p.play('run'); p.update(dt);  p.onEnd = name => ...
 *   p.events = { run: { 1: 'step', 3: 'step' } }; p.onEvent = (name) => audio.synth('step')
 */
export class AnimatedSprite extends Sprite {
  constructor(sheet, animations, opts = {}) {
    super(sheet.image, opts);
    this.sheet = sheet; this.animations = animations; this.current = null; this.time = 0; this.index = 0; this.speed = 1;
    this.onEnd = null; this.events = {}; this.onEvent = null;
    this.play(opts.animation || Object.keys(animations)[0]);
  }
  play(name, restart = false) {
    if (!this.animations[name]) throw new Error(`Animação inexistente: ${name}`);
    if (this.current === name && !restart) return this;
    this.current = name; this.time = 0; this.index = 0; this._done = false;
    this.frame = this.sheet.frame(this.animations[name].frames[0]);
    return this;
  }
  update(dt) {
    const a = this.animations[this.current]; if (!a || this._done) return;
    this.time += dt * this.speed;
    const fps = a.fps || 10, n = a.frames.length, loop = a.loop !== false;
    let i = Math.floor(this.time * fps);
    if (i >= n) { if (loop) i %= n; else { i = n - 1; this._done = true; this.onEnd?.(this.current); } }
    if (i !== this.index) { this.index = i; const ev = this.events[this.current]?.[i]; if (ev) this.onEvent?.(ev, this.current); }
    this.frame = this.sheet.frame(a.frames[i]);
  }
}

/** Draw procedural pixel art from a string grid (great when there are no texture assets).
 *   const img = pixelArt(['..rr..', '.rrrr.', 'rr..rr'], { r: '#e33' }, 1)
 */
export function pixelArt(rows, palette, scale = 1) {
  const h = rows.length, w = Math.max(...rows.map(r => r.length));
  const c = document.createElement('canvas'); c.width = w * scale; c.height = h * scale;
  const ctx = c.getContext('2d');
  rows.forEach((row, y) => [...row].forEach((ch, x) => { if (palette[ch]) { ctx.fillStyle = palette[ch]; ctx.fillRect(x * scale, y * scale, scale, scale); } }));
  return c;
}
