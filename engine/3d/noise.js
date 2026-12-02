/**
 * Deterministic procedural noise (simplex 2D/3D, fBm, ridged, domain warp) for terrain, foliage and props.
 *   const n = new Noise(1234);  n.simplex2(x, y) -> -1..1   n.fbm2(x, y, { octaves: 5 }) -> ~-1..1
 */
const F2 = 0.5 * (Math.sqrt(3) - 1), G2 = (3 - Math.sqrt(3)) / 6, F3 = 1 / 3, G3 = 1 / 6;
const GRAD3 = new Float32Array([1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1, 0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1]);

export class Noise {
  constructor(seed = 1337) {
    this.seed = seed;
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    let s = (seed >>> 0) || 1;
    const rnd = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };
    for (let i = 255; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const t = p[i]; p[i] = p[j]; p[j] = t; }
    this.perm = new Uint8Array(512); this.permMod12 = new Uint8Array(512);
    for (let i = 0; i < 512; i++) { this.perm[i] = p[i & 255]; this.permMod12[i] = this.perm[i] % 12; }
  }
  simplex2(xin, yin) {
    const perm = this.perm, pm = this.permMod12;
    const s = (xin + yin) * F2, i = Math.floor(xin + s), j = Math.floor(yin + s);
    const t = (i + j) * G2, x0 = xin - (i - t), y0 = yin - (j - t);
    const i1 = x0 > y0 ? 1 : 0, j1 = 1 - i1;
    const x1 = x0 - i1 + G2, y1 = y0 - j1 + G2, x2 = x0 - 1 + 2 * G2, y2 = y0 - 1 + 2 * G2;
    const ii = i & 255, jj = j & 255;
    let n = 0, tt;
    tt = 0.5 - x0 * x0 - y0 * y0; if (tt > 0) { const g = pm[ii + perm[jj]] * 3; tt *= tt; n += tt * tt * (GRAD3[g] * x0 + GRAD3[g + 1] * y0); }
    tt = 0.5 - x1 * x1 - y1 * y1; if (tt > 0) { const g = pm[ii + i1 + perm[jj + j1]] * 3; tt *= tt; n += tt * tt * (GRAD3[g] * x1 + GRAD3[g + 1] * y1); }
    tt = 0.5 - x2 * x2 - y2 * y2; if (tt > 0) { const g = pm[ii + 1 + perm[jj + 1]] * 3; tt *= tt; n += tt * tt * (GRAD3[g] * x2 + GRAD3[g + 1] * y2); }
    return 70 * n;
  }
  simplex3(x, y, z) {
    const perm = this.perm, pm = this.permMod12;
    const s = (x + y + z) * F3, i = Math.floor(x + s), j = Math.floor(y + s), k = Math.floor(z + s);
    const t = (i + j + k) * G3, x0 = x - (i - t), y0 = y - (j - t), z0 = z - (k - t);
    let i1, j1, k1, i2, j2, k2;
    if (x0 >= y0) { if (y0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 1; k2 = 0; } else if (x0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 0; k2 = 1; } else { i1 = 0; j1 = 0; k1 = 1; i2 = 1; j2 = 0; k2 = 1; } }
    else if (y0 < z0) { i1 = 0; j1 = 0; k1 = 1; i2 = 0; j2 = 1; k2 = 1; } else if (x0 < z0) { i1 = 0; j1 = 1; k1 = 0; i2 = 0; j2 = 1; k2 = 1; } else { i1 = 0; j1 = 1; k1 = 0; i2 = 1; j2 = 1; k2 = 0; }
    const c = [[x0, y0, z0, 0, 0, 0], [x0 - i1 + G3, y0 - j1 + G3, z0 - k1 + G3, i1, j1, k1], [x0 - i2 + 2 * G3, y0 - j2 + 2 * G3, z0 - k2 + 2 * G3, i2, j2, k2], [x0 - 1 + 3 * G3, y0 - 1 + 3 * G3, z0 - 1 + 3 * G3, 1, 1, 1]];
    const ii = i & 255, jj = j & 255, kk = k & 255;
    let n = 0;
    for (const [a, b, d, oi, oj, ok] of c) {
      let tt = 0.6 - a * a - b * b - d * d;
      if (tt < 0) continue;
      const g = pm[ii + oi + perm[jj + oj + perm[kk + ok]]] * 3;
      tt *= tt; n += tt * tt * (GRAD3[g] * a + GRAD3[g + 1] * b + GRAD3[g + 2] * d);
    }
    return 32 * n;
  }
  /** fractal Brownian motion */
  fbm2(x, y, { octaves = 5, lacunarity = 2, gain = 0.5, frequency = 1 } = {}) {
    let a = 1, f = frequency, s = 0, n = 0;
    for (let o = 0; o < octaves; o++) { s += a * this.simplex2(x * f, y * f); n += a; a *= gain; f *= lacunarity; }
    return s / n;
  }
  /** ridged multifractal (mountain ridges), 0..1 */
  ridged2(x, y, { octaves = 5, lacunarity = 2.05, gain = 0.5, frequency = 1 } = {}) {
    let a = 0.5, f = frequency, s = 0, w = 1, n = 0;
    for (let o = 0; o < octaves; o++) {
      let v = 1 - Math.abs(this.simplex2(x * f, y * f)); v *= v; v *= w; w = Math.min(1, v * 2);
      s += v * a; n += a; a *= gain; f *= lacunarity;
    }
    return s / n;
  }
  /** domain-warped fBm: organic, eroded-looking shapes */
  warp2(x, y, { strength = 0.6, frequency = 1, octaves = 5 } = {}) {
    const qx = this.fbm2(x + 5.2, y + 1.3, { octaves: 3, frequency }), qy = this.fbm2(x + 1.7, y + 9.2, { octaves: 3, frequency });
    return this.fbm2(x + strength * qx, y + strength * qy, { octaves, frequency });
  }
}

/** Fast deterministic hash -> 0..1 (for scattering) */
export function hash2(x, y, seed = 0) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
