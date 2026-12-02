/**
 * Arcade physics: AABB bodies against a tilemap and static/dynamic bodies.
 *   const phys = new Physics2D({ gravity: 1400, tilemap: map });
 *   const body = phys.add({ x, y, w: 12, h: 16, owner: player });   // x,y = center
 *   body.vx = 100;  if (body.onGround && jump) body.vy = -420;
 *   game.onFixed(dt => phys.step(dt));
 *   phys.overlaps(body, other)   phys.onOverlap = (a, b) => ...   (for bodies with trigger: true)
 * Supports one-way platforms (tile ids in phys.oneWay set), coyote time and variable gravity scale.
 */
export class Physics2D {
  constructor({ gravity = 1200, tilemap = null, maxFall = 900 } = {}) {
    this.gravity = gravity; this.tilemap = tilemap; this.maxFall = maxFall;
    this.bodies = []; this.oneWay = new Set(); this.onOverlap = null;
  }
  add(opts) {
    const b = { x: 0, y: 0, w: 16, h: 16, vx: 0, vy: 0, gravityScale: 1, isStatic: false, trigger: false, solid: true,
      onGround: false, onWall: 0, onCeiling: false, groundTime: 0, bounce: 0, friction: 0, owner: null, ...opts };
    this.bodies.push(b); return b;
  }
  remove(b) { this.bodies = this.bodies.filter(x => x !== b); }
  overlaps(a, b) { return Math.abs(a.x - b.x) * 2 < a.w + b.w && Math.abs(a.y - b.y) * 2 < a.h + b.h; }
  /** seconds since the body last touched the ground (for coyote time) */
  airTime(b) { return b.onGround ? 0 : b.groundTime; }

  step(dt) {
    for (const b of this.bodies) {
      if (b.isStatic) continue;
      b.vy = Math.min(this.maxFall, b.vy + this.gravity * b.gravityScale * dt);
      if (b.friction && b.onGround) b.vx *= Math.max(0, 1 - b.friction * dt);
      const wasGround = b.onGround;
      b.onGround = false; b.onWall = 0; b.onCeiling = false;
      this._moveAxis(b, b.vx * dt, 0);
      this._moveAxis(b, 0, b.vy * dt);
      b.groundTime = b.onGround ? 0 : (wasGround ? 0 : b.groundTime) + dt;
    }
    if (this.onOverlap) {
      const n = this.bodies.length;
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        const a = this.bodies[i], c = this.bodies[j];
        if ((a.trigger || c.trigger) && this.overlaps(a, c)) this.onOverlap(a, c);
      }
    }
  }

  _moveAxis(b, dx, dy) {
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 4));
    const sx = dx / steps, sy = dy / steps;
    for (let i = 0; i < steps; i++) {
      b.x += sx; b.y += sy;
      if (this._collide(b, sx, sy)) break;
    }
  }

  _collide(b, dx, dy) {
    if (!b.solid || b.trigger) return false;
    let hit = false;
    const m = this.tilemap;
    if (m) {
      const ts = m.tileSize;
      const x0 = Math.floor((b.x - b.w / 2 - m.x) / ts), x1 = Math.floor((b.x + b.w / 2 - 0.001 - m.x) / ts);
      const y0 = Math.floor((b.y - b.h / 2 - m.y) / ts), y1 = Math.floor((b.y + b.h / 2 - 0.001 - m.y) / ts);
      for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) {
        const id = m.get(cx, cy);
        if (!id) continue;
        const oneWay = this.oneWay.has(id);
        if (!oneWay && !m.solid(id, cx, cy)) continue;
        const tx = m.x + cx * ts, ty = m.y + cy * ts;
        if (oneWay) {
          if (!(dy > 0 && b.y + b.h / 2 - dy <= ty + 0.01)) continue;
        }
        hit = this._resolve(b, dx, dy, tx, ty, ts, ts) || hit;
      }
    }
    for (const o of this.bodies) {
      if (o === b || !o.isStatic || !o.solid || o.trigger) continue;
      if (this.overlaps(b, o)) hit = this._resolve(b, dx, dy, o.x - o.w / 2, o.y - o.h / 2, o.w, o.h) || hit;
    }
    return hit;
  }

  _resolve(b, dx, dy, rx, ry, rw, rh) {
    if (dx > 0) { b.x = rx - b.w / 2; b.vx = -b.vx * b.bounce; b.onWall = 1; return true; }
    if (dx < 0) { b.x = rx + rw + b.w / 2; b.vx = -b.vx * b.bounce; b.onWall = -1; return true; }
    if (dy > 0) { b.y = ry - b.h / 2; b.vy = -b.vy * b.bounce; if (Math.abs(b.vy) < 30) b.vy = 0; b.onGround = true; return true; }
    if (dy < 0) { b.y = ry + rh + b.h / 2; b.vy = 0; b.onCeiling = true; return true; }
    return false;
  }
}
