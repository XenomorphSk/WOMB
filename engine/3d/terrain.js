import * as THREE from 'three';
import { Noise } from './noise.js';

/**
 * Streaming open-world terrain. Chunks are generated around the camera with distance LODs (shared index buffers,
 * skirts against cracks), built a few per frame so the game never hitches, and disposed when far away.
 * Shading is procedural (grass / dirt / rock / sand / snow by slope, height and noise) or uses your textures.
 *
 *   const terrain = world.addTerrain(new Terrain({ preset: 'hills', seed: 7, viewDistance: 1800 }));
 *   const terrain = world.addTerrain(new Terrain({ height: (x, z) => 20 * Math.sin(x * 0.01), size: 2048 }));
 *   terrain.heightAt(x, z)  terrain.normalAt(x, z)  terrain.slopeAt(x, z) (0 flat .. 1 vertical)
 * Ground for CharacterController / FootIK comes for free (analytic raycast, no triangle tests).
 */
export const TERRAIN_PRESETS = {
  plains: { scale: 0.0016, amplitude: 18, ridge: 0.15, warp: 0.4, base: 0 },
  hills: { scale: 0.0022, amplitude: 55, ridge: 0.35, warp: 0.6, base: -4 },
  mountains: { scale: 0.0011, amplitude: 260, ridge: 0.75, warp: 0.8, base: -20 },
  islands: { scale: 0.0018, amplitude: 70, ridge: 0.4, warp: 0.7, base: -28, island: 1400 },
};

export class Terrain {
  constructor({
    preset = 'hills', seed = 1, height = null, size = Infinity, chunkSize = 32, resolution = 32, levels = 7, lodFactor = 1.5,
    viewDistance = 2400, buildBudgetMs = 4, maxBuildsPerFrame = 4,
    waterLevel = null, snowLine = null, colors = {}, textures = null, textureScale = 0.25, castShadow = true, flatten = [],
  } = {}) {
    this.noise = new Noise(seed);
    this.preset = typeof preset === 'object' ? preset : TERRAIN_PRESETS[preset] || TERRAIN_PRESETS.hills;
    this.userHeight = height;
    Object.assign(this, { size, chunkSize, resolution, levels, lodFactor, viewDistance, buildBudgetMs, maxBuildsPerFrame, castShadow, flatten });
    this.waterLevel = waterLevel ?? (this.preset.island ? 0 : -1e4);
    this.snowLine = snowLine ?? (this.preset.amplitude > 150 ? this.preset.amplitude * 0.55 : 1e4);
    this.spacing = chunkSize / resolution;               // LOD0 vertex spacing (heightAt matches this mesh exactly)
    this.group = new THREE.Group(); this.group.name = 'Terrain';
    this.chunks = new Map(); this.queue = []; this.retiring = [];
    this.material = makeTerrainMaterial(this, colors, textures, textureScale);
    this._indexCache = new Map();
    this._center = new THREE.Vector2(1e9, 1e9);
    this.ready = false;
  }
  attach(world) {
    this.world = world;
    world.onUpdate(dt => this.update(world.camera));
    this.update(world.camera, true);
  }

  /** The raw height function (continuous). */
  rawHeight(x, z) {
    let h;
    if (this.userHeight) h = this.userHeight(x, z, this.noise);
    else {
      const p = this.preset, n = this.noise, s = p.scale;
      const warp = n.warp2(x * s, z * s, { strength: p.warp, octaves: 5 });
      const ridge = n.ridged2(x * s * 0.7 + 31.7, z * s * 0.7 - 12.3, { octaves: 5 });
      const macro = n.fbm2(x * s * 0.25 - 7.1, z * s * 0.25 + 3.3, { octaves: 2 }) * 0.5 + 0.5;
      h = p.base + p.amplitude * ((warp * 0.5 + 0.5) * (1 - p.ridge) + ridge * p.ridge) * (0.35 + 0.65 * macro);
      h += n.fbm2(x * 0.05, z * 0.05, { octaves: 3 }) * 0.6;          // small bumps
      if (p.island) { const d = Math.hypot(x, z) / p.island; h = h * (1 - smoothstep(0.55, 1.0, d)) + p.base * smoothstep(0.55, 1.0, d) - 8 * smoothstep(0.7, 1.2, d); }
    }
    for (const f of this.flatten) {                          // flat building pads: { x, z, radius, height, falloff }
      const d = Math.hypot(x - f.x, z - f.z), r = f.radius, fall = f.falloff ?? r;
      if (d < r + fall) h += ((f.height ?? h) - h) * (1 - smoothstep(r, r + fall, d));
    }
    return h;
  }
  /** Height that exactly matches the LOD0 triangles (what the player stands on). */
  heightAt(x, z) {
    const s = this.spacing, gx = x / s, gz = z / s, x0 = Math.floor(gx), z0 = Math.floor(gz), fx = gx - x0, fz = gz - z0;
    const h10 = this._h(x0 + 1, z0), h01 = this._h(x0, z0 + 1);
    // same diagonal split as the index buffer: triangles (a, c, b) and (b, c, d)
    if (fx + fz < 1) { const h00 = this._h(x0, z0); return h00 + (h10 - h00) * fx + (h01 - h00) * fz; }
    const h11 = this._h(x0 + 1, z0 + 1);
    return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz);
  }
  /** Height at an integer LOD0 lattice point (cached). */
  _h(ix, iz) {
    const k = (ix + 524288) * 1048576 + (iz + 524288);
    const c = this._hc ||= new Map();
    let v = c.get(k);
    if (v === undefined) { v = this.rawHeight(ix * this.spacing, iz * this.spacing); if (c.size > 600000) c.clear(); c.set(k, v); }
    return v;
  }
  normalAt(x, z, out = new THREE.Vector3()) {
    const e = this.spacing;
    return out.set(this.heightAt(x - e, z) - this.heightAt(x + e, z), 2 * e, this.heightAt(x, z - e) - this.heightAt(x, z + e)).normalize();
  }
  slopeAt(x, z) { return 1 - this.normalAt(x, z, _n).y; }
  /** Material weights at a point { grass, rock, sand, snow } — used by foliage scattering. */
  surfaceAt(x, z) {
    const h = this.heightAt(x, z), n = this.normalAt(x, z, _n);
    const rock = smoothstep(0.8, 0.68, n.y), sand = (1 - rock) * smoothstep(this.waterLevel + 2.2, this.waterLevel + 0.8, h);
    const snow = (1 - rock) * smoothstep(this.snowLine - 10, this.snowLine + 10, h);
    return { height: h, normal: n, rock, sand, snow, grass: Math.max(0, 1 - rock - sand - snow), underwater: h < this.waterLevel };
  }

  /** Analytic raycast against the heightfield (fast, exact for downward rays). */
  raycast(origin, dir, far = 1000) {
    if (dir.y < -0.999) {
      const h = this.heightAt(origin.x, origin.z), d = origin.y - h;
      if (d < -0.05 || d > far) return null;
      return { point: new THREE.Vector3(origin.x, h, origin.z), normal: this.normalAt(origin.x, origin.z), object: this.group, distance: Math.max(0, d) };
    }
    let t = 0, prevT = 0, prevD = origin.y - this.heightAt(origin.x, origin.z);
    if (prevD < 0) return null;
    const maxT = Math.min(far, 5000);
    while (t < maxT) {
      const step = Math.max(0.25, prevD * 0.5);
      t = Math.min(maxT, t + step);
      const x = origin.x + dir.x * t, y = origin.y + dir.y * t, z = origin.z + dir.z * t;
      const d = y - this.heightAt(x, z);
      if (d < 0) {
        let a = prevT, b = t;
        for (let i = 0; i < 12; i++) { const m = (a + b) / 2; const mx = origin.x + dir.x * m, mz = origin.z + dir.z * m; if (origin.y + dir.y * m - this.heightAt(mx, mz) < 0) b = m; else a = m; }
        const px = origin.x + dir.x * b, pz = origin.z + dir.z * b;
        return { point: new THREE.Vector3(px, this.heightAt(px, pz), pz), normal: this.normalAt(px, pz), object: this.group, distance: b };
      }
      prevT = t; prevD = d;
    }
    return null;
  }

  // ---------------------------------------------------------------- streaming (quadtree, CDLOD-style)
  /** Node (level, ix, iz) covers [ix, ix+1) * chunkSize * 2^level. Leaves near the camera are small and dense. */
  update(camera, force = false) {
    const cp = camera.position, C = this.chunkSize;
    const moved = Math.hypot(cp.x - this._center.x, cp.z - this._center.y) > C * 0.3 || Math.abs(cp.y - (this._camY ?? 1e9)) > C * 0.3;
    if (moved || force) {
      this._center.set(cp.x, cp.z); this._camY = cp.y;
      const want = new Map();
      const top = this.levels - 1, S = C * 2 ** top;
      const R = Math.ceil(this.viewDistance / S), rx = Math.floor(cp.x / S), rz = Math.floor(cp.z / S);
      const groundY = this.heightAt(cp.x, cp.z), camH = Math.max(0, cp.y - groundY);
      const visit = (lvl, ix, iz) => {
        const size = C * 2 ** lvl, x0 = ix * size, z0 = iz * size;
        if (Number.isFinite(this.size) && (x0 >= this.size / 2 || z0 >= this.size / 2 || x0 + size <= -this.size / 2 || z0 + size <= -this.size / 2)) return;
        const dx = Math.max(x0 - cp.x, 0, cp.x - (x0 + size)), dz = Math.max(z0 - cp.z, 0, cp.z - (z0 + size));
        const d = Math.hypot(dx, dz, camH * 0.7);
        if (lvl === top && d > this.viewDistance) return;
        if (lvl > 0 && d < size * this.lodFactor) { for (const [ox, oz] of [[0, 0], [1, 0], [0, 1], [1, 1]]) visit(lvl - 1, ix * 2 + ox, iz * 2 + oz); return; }
        want.set(`${lvl}:${ix}:${iz}`, { lvl, ix, iz, d });
      };
      for (let iz = rz - R; iz <= rz + R; iz++) for (let ix = rx - R; ix <= rx + R; ix++) visit(top, ix, iz);
      this.want = want;
      this.queue = [];
      for (const [k, w] of want) if (!this.chunks.has(k)) this.queue.push({ key: k, ...w });
      this.queue.sort((a, b) => a.d - b.d);
      for (const [k, ch] of this.chunks) if (!want.has(k) && !ch.retiring) { ch.retiring = true; this.retiring.push(k); }
    }
    // time-sliced building
    const t0 = performance.now();
    let n = 0;
    while (this.queue.length && (force || (n < this.maxBuildsPerFrame && performance.now() - t0 < this.buildBudgetMs))) {
      const q = this.queue.shift();
      if (this.want?.has(q.key) && !this.chunks.has(q.key)) { this._build(q); n++; }
    }
    // retire old nodes only once everything overlapping them is built (no holes while streaming)
    if (this.retiring.length) {
      this.retiring = this.retiring.filter(k => {
        const ch = this.chunks.get(k);
        if (!ch) return false;
        if (this.want.has(k)) { ch.retiring = false; return false; }
        if (this.queue.some(q => overlaps(q, ch))) return true;
        this.group.remove(ch.mesh); ch.mesh.geometry.dispose(); this.chunks.delete(k);
        return false;
      });
    }
    if (!this.queue.length) this.ready = true;
  }
  _index() {
    if (this._indexAttr) return this._indexAttr;
    const res = this.resolution, v = res + 1, idx = [];
    for (let z = 0; z < res; z++) for (let x = 0; x < res; x++) { const a = z * v + x, b = a + 1, c = a + v, d = c + 1; idx.push(a, c, b, b, c, d); }
    const edge = [];
    for (let x = 0; x <= res; x++) edge.push(x);
    for (let z = 1; z <= res; z++) edge.push(z * v + res);
    for (let x = res - 1; x >= 0; x--) edge.push(res * v + x);
    for (let z = res - 1; z >= 1; z--) edge.push(z * v);
    const base = v * v;
    for (let i = 0; i < edge.length; i++) {
      const a = edge[i], b = edge[(i + 1) % edge.length], a2 = base + i, b2 = base + (i + 1) % edge.length;
      idx.push(a, b, a2, b, b2, a2);
    }
    this._edge = edge;
    return (this._indexAttr = new THREE.BufferAttribute(new Uint32Array(idx), 1));
  }
  _build({ key, lvl, ix, iz }) {
    const res = this.resolution, v = res + 1, C = this.chunkSize, size = C * 2 ** lvl, step = size / res, k = 2 ** lvl;
    const index = this._index(), edge = this._edge;
    const total = v * v + edge.length;
    const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3);
    // heights on a (res+3)^2 grid with a 1-vertex border for normals
    const W = res + 3, H = new Float32Array(W * W);
    const gx0 = ix * res * k, gz0 = iz * res * k;
    for (let z = -1; z <= res + 1; z++) for (let x = -1; x <= res + 1; x++) H[(z + 1) * W + x + 1] = this._h(gx0 + x * k, gz0 + z * k);
    let minY = Infinity, maxY = -Infinity;
    for (let z = 0; z <= res; z++) for (let x = 0; x <= res; x++) {
      const i = z * v + x, h = H[(z + 1) * W + x + 1];
      pos[i * 3] = x * step; pos[i * 3 + 1] = h; pos[i * 3 + 2] = z * step;
      const nx = H[(z + 1) * W + x] - H[(z + 1) * W + x + 2], nz = H[z * W + x + 1] - H[(z + 2) * W + x + 1], ny = 2 * step;
      const l = Math.hypot(nx, ny, nz);
      nor[i * 3] = nx / l; nor[i * 3 + 1] = ny / l; nor[i * 3 + 2] = nz / l;
      if (h < minY) minY = h; if (h > maxY) maxY = h;
    }
    const skirt = Math.max(1, step * 1.2) + (maxY - minY) * 0.05;
    edge.forEach((e, j) => {
      const t = v * v + j;
      pos[t * 3] = pos[e * 3]; pos[t * 3 + 1] = pos[e * 3 + 1] - skirt; pos[t * 3 + 2] = pos[e * 3 + 2];
      nor[t * 3] = nor[e * 3]; nor[t * 3 + 1] = nor[e * 3 + 1]; nor[t * 3 + 2] = nor[e * 3 + 2];
    });
    const g = new THREE.BufferGeometry();
    g.setIndex(index);
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.boundingBox = new THREE.Box3(new THREE.Vector3(0, minY - skirt, 0), new THREE.Vector3(size, maxY, size));
    g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
    const mesh = new THREE.Mesh(g, this.material);
    mesh.position.set(ix * size, 0, iz * size); mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.receiveShadow = true; mesh.castShadow = this.castShadow && lvl <= 1; mesh.name = 'Terrain ' + key;
    this.group.add(mesh);
    this.chunks.set(key, { mesh, lvl, ix, iz, size });
  }
  dispose() { for (const ch of this.chunks.values()) ch.mesh.geometry.dispose(); this.chunks.clear(); this.material.dispose(); }
}

const _n = new THREE.Vector3();
function overlaps(q, ch) {           // in level-0 chunk units
  const s1 = 2 ** q.lvl, x0 = q.ix * s1, z0 = q.iz * s1, s2 = 2 ** ch.lvl, x1 = ch.ix * s2, z1 = ch.iz * s2;
  return x0 < x1 + s2 && x1 < x0 + s1 && z0 < z1 + s2 && z1 < z0 + s1;
}
function smoothstep(a, b, x) { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }

/** Procedural splat material: lit by the standard PBR pipeline (shadows, IBL, CSM), coloured in the shader. */
function makeTerrainMaterial(terrain, colors, textures, textureScale) {
  const C = {
    grass: '#4d6b2a', grass2: '#6f7f35', dirt: '#6b5a40', rock: '#6e6a63', rock2: '#4f4b45', sand: '#c2b088', snow: '#e8edf2', ...colors,
  };
  const m = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.92, metalness: 0 });
  const uniforms = {
    tGrass: { value: new THREE.Color(C.grass) }, tGrass2: { value: new THREE.Color(C.grass2) }, tDirt: { value: new THREE.Color(C.dirt) },
    tRock: { value: new THREE.Color(C.rock) }, tRock2: { value: new THREE.Color(C.rock2) }, tSand: { value: new THREE.Color(C.sand) }, tSnow: { value: new THREE.Color(C.snow) },
    waterLevel: { value: terrain.waterLevel }, snowLine: { value: terrain.snowLine },
  };
  const tex = textures || {};
  for (const k of ['grass', 'rock', 'sand', 'snow']) {
    uniforms['map_' + k] = { value: tex[k] || null };
    if (tex[k]) { tex[k].wrapS = tex[k].wrapT = THREE.RepeatWrapping; tex[k].colorSpace = THREE.SRGBColorSpace; tex[k].anisotropy = 8; }
  }
  uniforms.texScale = { value: textureScale };
  m.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTPos; varying vec3 vTNor;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvTPos = (modelMatrix * vec4(transformed, 1.0)).xyz; vTNor = normalize(mat3(modelMatrix) * objectNormal);');
    const defs = Object.keys(tex).filter(k => tex[k]).map(k => `#define HAS_${k.toUpperCase()}`).join('\n');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
${defs}
varying vec3 vTPos; varying vec3 vTNor;
uniform vec3 tGrass, tGrass2, tDirt, tRock, tRock2, tSand, tSnow; uniform float waterLevel, snowLine, texScale;
uniform sampler2D map_grass, map_rock, map_sand, map_snow;
float th(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float tn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(th(i), th(i + vec2(1, 0)), f.x), mix(th(i + vec2(0, 1)), th(i + vec2(1, 1)), f.x), f.y); }
float tfbm(vec2 p){ return tn(p) * 0.5 + tn(p * 2.03) * 0.25 + tn(p * 4.01) * 0.125 + tn(p * 8.1) * 0.0625; }
vec3 triplanar(sampler2D t, vec3 p, vec3 n){ vec3 w = pow(abs(n), vec3(4.0)); w /= w.x + w.y + w.z;
  return texture2D(t, p.zy * texScale).rgb * w.x + texture2D(t, p.xz * texScale).rgb * w.y + texture2D(t, p.xy * texScale).rgb * w.z; }
float tRough = 0.9;
`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  vec3 p = vTPos, n = normalize(vTNor);
  float macro = tfbm(p.xz * 0.012), micro = tfbm(p.xz * 0.35), detail = tn(p.xz * 2.7);
  vec3 grass = mix(tGrass, tGrass2, smoothstep(0.35, 0.75, macro)) * (0.82 + 0.3 * micro);
  grass = mix(grass, tDirt, smoothstep(0.62, 0.8, tfbm(p.xz * 0.04 + 7.0)) * 0.7);
  vec3 rock = mix(tRock2, tRock, tfbm(vec2(p.x + p.z, p.y) * 0.25)) * (0.8 + 0.35 * detail);
  vec3 sand = tSand * (0.9 + 0.15 * micro);
  vec3 snow = tSnow * (0.93 + 0.07 * micro);
#ifdef HAS_GRASS
  grass = triplanar(map_grass, p, n) * (0.75 + 0.5 * macro);
#endif
#ifdef HAS_ROCK
  rock = triplanar(map_rock, p, n);
#endif
#ifdef HAS_SAND
  sand = triplanar(map_sand, p, n);
#endif
#ifdef HAS_SNOW
  snow = triplanar(map_snow, p, n);
#endif
  float slope = 1.0 - n.y;
  float wRock = smoothstep(0.2, 0.32, slope + (micro - 0.5) * 0.1);
  float wSand = (1.0 - wRock) * smoothstep(waterLevel + 2.4 + macro, waterLevel + 0.6, p.y);
  float wSnow = (1.0 - wRock * 0.7) * smoothstep(snowLine - 12.0, snowLine + 6.0, p.y + (macro - 0.5) * 20.0) * smoothstep(0.45, 0.2, slope);
  vec3 c = mix(grass, rock, wRock);
  c = mix(c, sand, wSand);
  c = mix(c, snow, wSnow);
  float wet = smoothstep(waterLevel + 0.5, waterLevel - 0.2, p.y);
  c *= 1.0 - wet * 0.45;
  diffuseColor.rgb = c;
  tRough = mix(mix(0.95, 0.78, wRock), 0.45, max(wet, wSnow * 0.6));
}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = tRough;');
  };
  m.customProgramCacheKey = () => 'womb-terrain' + Object.keys(tex).filter(k => tex[k]).join();
  return m;
}
