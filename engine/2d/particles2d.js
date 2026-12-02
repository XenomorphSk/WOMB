/**
 * Lightweight particle system for juice (dust, sparks, explosions).
 *   const fx = new Particles2D();
 *   fx.burst(x, y, { count: 20, speed: [60, 180], angle: [0, Math.PI*2], life: [0.3, 0.7], size: [2, 4],
 *                    color: ['#ffd', '#fa4'], gravity: 400, drag: 2, shrink: true, glow: false });
 *   game.onUpdate(dt => fx.update(dt));  renderer.draw(fx)
 */
const r = v => (Array.isArray(v) ? v[0] + Math.random() * (v[1] - v[0]) : v);
export class Particles2D {
  constructor({ max = 4000, z = 5 } = {}) { this.p = []; this.max = max; this.z = z; this.visible = true; }
  burst(x, y, o = {}) {
    const n = o.count ?? 12;
    for (let i = 0; i < n && this.p.length < this.max; i++) {
      const a = r(o.angle ?? [0, Math.PI * 2]), s = r(o.speed ?? [40, 120]);
      const colors = [].concat(o.color ?? '#fff');
      const life = r(o.life ?? [0.4, 0.8]);
      this.p.push({ x: x + r(o.spread ?? 0) * (Math.random() - 0.5), y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life, max: life,
        size: r(o.size ?? [2, 4]), color: colors[(Math.random() * colors.length) | 0], g: o.gravity ?? 0, drag: o.drag ?? 0,
        shrink: o.shrink ?? true, glow: o.glow ?? false, square: o.square ?? true });
    }
  }
  update(dt) {
    for (const p of this.p) {
      p.life -= dt; p.vy += p.g * dt;
      if (p.drag) { const k = Math.max(0, 1 - p.drag * dt); p.vx *= k; p.vy *= k; }
      p.x += p.vx * dt; p.y += p.vy * dt;
    }
    if (this.p.some(p => p.life <= 0)) this.p = this.p.filter(p => p.life > 0);
  }
  draw(ctx) {
    ctx.save();
    for (const p of this.p) {
      const k = p.life / p.max, s = p.shrink ? p.size * k : p.size;
      ctx.globalAlpha = Math.min(1, k * 1.5);
      ctx.globalCompositeOperation = p.glow ? 'lighter' : 'source-over';
      ctx.fillStyle = p.color;
      if (p.square) ctx.fillRect(p.x - s / 2, p.y - s / 2, s, s); else { ctx.beginPath(); ctx.arc(p.x, p.y, s / 2, 0, Math.PI * 2); ctx.fill(); }
    }
    ctx.restore();
  }
}
