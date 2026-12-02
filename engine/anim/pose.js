/**
 * Pose buffers and blending math. A Pose holds local transforms of every bone:
 * p = positions (x,y,z), q = quaternions (x,y,z,w), s = scales (x,y,z).
 * All operations are allocation-free so the animation graph can run every frame.
 */
export class Pose {
  constructor(n) {
    this.n = n;
    this.p = new Float32Array(n * 3);
    this.q = new Float32Array(n * 4);
    this.s = new Float32Array(n * 3);
  }
  copy(o) { this.p.set(o.p); this.q.set(o.q); this.s.set(o.s); return this; }
  clone() { return new Pose(this.n).copy(this); }
  /** Additive identity (no offset). */
  identity() {
    this.p.fill(0); this.s.fill(1);
    for (let i = 0; i < this.n; i++) { const j = i * 4; this.q[j] = this.q[j + 1] = this.q[j + 2] = 0; this.q[j + 3] = 1; }
    return this;
  }
}

// ---------------------------------------------------------------- quaternion helpers (array based)
export function qmul(a, ai, b, bi, o, oi) {
  const ax = a[ai], ay = a[ai + 1], az = a[ai + 2], aw = a[ai + 3];
  const bx = b[bi], by = b[bi + 1], bz = b[bi + 2], bw = b[bi + 3];
  o[oi] = ax * bw + aw * bx + ay * bz - az * by;
  o[oi + 1] = ay * bw + aw * by + az * bx - ax * bz;
  o[oi + 2] = az * bw + aw * bz + ax * by - ay * bx;
  o[oi + 3] = aw * bw - ax * bx - ay * by - az * bz;
}
/** o = inverse(a) * b  (unit quaternions) */
export function qinvmul(a, ai, b, bi, o, oi) {
  const ax = -a[ai], ay = -a[ai + 1], az = -a[ai + 2], aw = a[ai + 3];
  const bx = b[bi], by = b[bi + 1], bz = b[bi + 2], bw = b[bi + 3];
  o[oi] = ax * bw + aw * bx + ay * bz - az * by;
  o[oi + 1] = ay * bw + aw * by + az * bx - ax * bz;
  o[oi + 2] = az * bw + aw * bz + ax * by - ay * bx;
  o[oi + 3] = aw * bw - ax * bx - ay * by - az * bz;
}
/** o = a * inverse(b) */
export function qmulinv(a, ai, b, bi, o, oi) {
  const ax = a[ai], ay = a[ai + 1], az = a[ai + 2], aw = a[ai + 3];
  const bx = -b[bi], by = -b[bi + 1], bz = -b[bi + 2], bw = b[bi + 3];
  o[oi] = ax * bw + aw * bx + ay * bz - az * by;
  o[oi + 1] = ay * bw + aw * by + az * bx - ax * bz;
  o[oi + 2] = az * bw + aw * bz + ax * by - ay * bx;
  o[oi + 3] = aw * bw - ax * bx - ay * by - az * bz;
}
/** Normalised lerp along the shortest arc. */
export function qnlerp(a, ai, b, bi, t, o, oi) {
  const d = a[ai] * b[bi] + a[ai + 1] * b[bi + 1] + a[ai + 2] * b[bi + 2] + a[ai + 3] * b[bi + 3];
  const s = d < 0 ? -t : t, u = 1 - t;
  const x = a[ai] * u + b[bi] * s, y = a[ai + 1] * u + b[bi + 1] * s, z = a[ai + 2] * u + b[bi + 2] * s, w = a[ai + 3] * u + b[bi + 3] * s;
  const l = 1 / (Math.hypot(x, y, z, w) || 1);
  o[oi] = x * l; o[oi + 1] = y * l; o[oi + 2] = z * l; o[oi + 3] = w * l;
}
/** Scale a rotation: slerp(identity, q, t). */
export function qscale(q, qi, t, o, oi) {
  let x = q[qi], y = q[qi + 1], z = q[qi + 2], w = q[qi + 3];
  if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
  const ang = 2 * Math.acos(Math.min(1, w)), sn = Math.sqrt(Math.max(0, 1 - w * w));
  if (sn < 1e-6) { o[oi] = x * t; o[oi + 1] = y * t; o[oi + 2] = z * t; o[oi + 3] = 1; normalize4(o, oi); return; }
  const h = ang * t * 0.5, k = Math.sin(h) / sn;
  o[oi] = x * k; o[oi + 1] = y * k; o[oi + 2] = z * k; o[oi + 3] = Math.cos(h);
}
export function normalize4(o, i) { const l = 1 / (Math.hypot(o[i], o[i + 1], o[i + 2], o[i + 3]) || 1); o[i] *= l; o[i + 1] *= l; o[i + 2] *= l; o[i + 3] *= l; }

// ---------------------------------------------------------------- pose ops
/** out = lerp(a, b, w * mask[i]). `out` may alias `a`. */
export function blendPoses(a, b, w, out, mask = null) {
  const n = a.n;
  for (let i = 0; i < n; i++) {
    const t = mask ? w * mask[i] : w;
    const i3 = i * 3, i4 = i * 4;
    if (t <= 0) { if (out !== a) { copy3(a.p, out.p, i3); copy4(a.q, out.q, i4); copy3(a.s, out.s, i3); } continue; }
    if (t >= 1) { copy3(b.p, out.p, i3); copy4(b.q, out.q, i4); copy3(b.s, out.s, i3); continue; }
    const u = 1 - t;
    out.p[i3] = a.p[i3] * u + b.p[i3] * t; out.p[i3 + 1] = a.p[i3 + 1] * u + b.p[i3 + 1] * t; out.p[i3 + 2] = a.p[i3 + 2] * u + b.p[i3 + 2] * t;
    out.s[i3] = a.s[i3] * u + b.s[i3] * t; out.s[i3 + 1] = a.s[i3 + 1] * u + b.s[i3 + 1] * t; out.s[i3 + 2] = a.s[i3 + 2] * u + b.s[i3 + 2] * t;
    qnlerp(a.q, i4, b.q, i4, t, out.q, i4);
  }
  return out;
}

/** Accumulate `src` into `acc` with weight w (for n-way weighted blends; call normalizeAccum after). */
export function accumulate(acc, src, w, first) {
  const n = acc.n;
  for (let i = 0; i < n; i++) {
    const i3 = i * 3, i4 = i * 4;
    if (first) {
      for (let k = 0; k < 3; k++) { acc.p[i3 + k] = src.p[i3 + k] * w; acc.s[i3 + k] = src.s[i3 + k] * w; }
      for (let k = 0; k < 4; k++) acc.q[i4 + k] = src.q[i4 + k] * w;
    } else {
      for (let k = 0; k < 3; k++) { acc.p[i3 + k] += src.p[i3 + k] * w; acc.s[i3 + k] += src.s[i3 + k] * w; }
      const d = acc.q[i4] * src.q[i4] + acc.q[i4 + 1] * src.q[i4 + 1] + acc.q[i4 + 2] * src.q[i4 + 2] + acc.q[i4 + 3] * src.q[i4 + 3];
      const sw = d < 0 ? -w : w;
      for (let k = 0; k < 4; k++) acc.q[i4 + k] += src.q[i4 + k] * sw;
    }
  }
}
export function normalizeAccum(acc) { for (let i = 0; i < acc.n; i++) normalize4(acc.q, i * 4); return acc; }

/** additive = inverse(ref) * pose  (rotation), pose - ref (translation), pose / ref (scale) */
export function makeAdditive(pose, ref, out) {
  for (let i = 0; i < pose.n; i++) {
    const i3 = i * 3, i4 = i * 4;
    for (let k = 0; k < 3; k++) { out.p[i3 + k] = pose.p[i3 + k] - ref.p[i3 + k]; out.s[i3 + k] = ref.s[i3 + k] ? pose.s[i3 + k] / ref.s[i3 + k] : 1; }
    qinvmul(ref.q, i4, pose.q, i4, out.q, i4);
  }
  return out;
}

const _tq = new Float32Array(4);
/** base := base ⊕ additive * w (per-bone mask optional). */
export function applyAdditive(base, add, w, out, mask = null) {
  for (let i = 0; i < base.n; i++) {
    const t = mask ? w * mask[i] : w;
    const i3 = i * 3, i4 = i * 4;
    if (out !== base) { copy3(base.p, out.p, i3); copy4(base.q, out.q, i4); copy3(base.s, out.s, i3); }
    if (t <= 0) continue;
    for (let k = 0; k < 3; k++) { out.p[i3 + k] += add.p[i3 + k] * t; out.s[i3 + k] *= 1 + (add.s[i3 + k] - 1) * t; }
    qscale(add.q, i4, t, _tq, 0);
    qmul(out.q, i4, _tq, 0, out.q, i4);
  }
  return out;
}

function copy3(src, dst, i) { dst[i] = src[i]; dst[i + 1] = src[i + 1]; dst[i + 2] = src[i + 2]; }
function copy4(src, dst, i) { dst[i] = src[i]; dst[i + 1] = src[i + 1]; dst[i + 2] = src[i + 2]; dst[i + 3] = src[i + 3]; }
