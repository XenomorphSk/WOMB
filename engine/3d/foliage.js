import * as THREE from 'three';
import { hash2 } from './noise.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * GPU-instanced vegetation streamed in tiles around the camera: grass (hundreds of thousands of blades with wind),
 * trees (procedural pine / broadleaf, near + far LOD, wind sway), rocks, or any of your own meshes.
 *
 *   const veg = new Foliage(world, terrain, { density: world.preset?.foliageDensity });
 *   veg.addGrass({ radius: 70, density: 22 });
 *   veg.addTrees({ radius: 700, density: 0.004, types: ['pine', 'broadleaf'] });
 *   veg.addRocks({ radius: 300, density: 0.006 });
 *   veg.addLayer({ name: 'bush', geometry, material, density: 0.02, radius: 150, rule: s => s.grass > 0.6, scale: [0.8, 1.4] });
 * `rule(surface, x, z)` receives terrain.surfaceAt() ({ grass, rock, sand, snow, height, underwater }) and returns
 * a probability 0..1. Everything is deterministic (same seed = same forest).
 */
export const WIND = { time: { value: 0 }, strength: { value: 1 }, direction: { value: new THREE.Vector2(1, 0.3).normalize() } };

export class Foliage {
  constructor(world, terrain, { density = 1, seed = 11 } = {}) {
    Object.assign(this, { world, terrain, density, seed });
    this.layers = [];
    this.group = new THREE.Group(); this.group.name = 'Foliage';
    world.add(this.group);
    world.onUpdate(dt => this.update(dt));
  }
  get wind() { return WIND; }

  /** Generic instanced scatter layer. lods: [{ geometry, material, distance, castShadow }] (first = closest). */
  addLayer({ name = 'layer', lods, geometry, material, density = 0.01, radius = 200, tile = null, rule = () => 1, scale = [0.8, 1.2], alignToNormal = 0, yOffset = 0, castShadow = true, maxPerFrame = 2, randomYaw = true, minSpacing = 0 }) {
    if (!lods) lods = [{ geometry, material, distance: radius, castShadow }];
    const tileSize = tile || Math.max(8, Math.min(64, Math.sqrt(400 / Math.max(density, 1e-4))));
    const L = { name, lods, density: density * this.density, radius, tileSize, rule, scale, alignToNormal, yOffset, maxPerFrame, randomYaw, tiles: new Map(), queue: [], center: new THREE.Vector2(1e9, 1e9), id: this.layers.length };
    this.layers.push(L);
    return L;
  }
  update(dt) {
    WIND.time.value += dt;
    const cam = this.world.camera.position;
    for (const L of this.layers) {
      const T = L.tileSize;
      if (Math.hypot(cam.x - L.center.x, cam.z - L.center.y) > T * 0.5) {
        L.center.set(cam.x, cam.z);
        const R = Math.ceil(L.radius / T), cx = Math.floor(cam.x / T), cz = Math.floor(cam.z / T), want = new Map();
        for (let z = cz - R; z <= cz + R; z++) for (let x = cx - R; x <= cx + R; x++) {
          const d = Math.max(0, Math.hypot((x + 0.5) * T - cam.x, (z + 0.5) * T - cam.z) - T * 0.7);
          if (d > L.radius) continue;
          let lod = 0; while (lod < L.lods.length - 1 && d > L.lods[lod].distance) lod++;
          want.set(x + ',' + z, { x, z, lod, d });
        }
        for (const [k, t] of L.tiles) {
          const w = want.get(k);
          if (!w) { this._free(t); L.tiles.delete(k); }
          else if (w.lod !== t.lod) { t.stale = true; }
        }
        L.queue = [...want.entries()].filter(([k, w]) => !L.tiles.has(k) || L.tiles.get(k).lod !== w.lod).map(([k, w]) => ({ k, ...w })).sort((a, b) => a.d - b.d);
      }
      let n = 0;
      while (L.queue.length && n < L.maxPerFrame) {
        const q = L.queue.shift(), old = L.tiles.get(q.k);
        const t = this._build(L, q);
        if (old) this._free(old);
        if (t) L.tiles.set(q.k, t); else L.tiles.delete(q.k);
        n++;
      }
    }
  }
  _free(t) { if (t.mesh) { this.group.remove(t.mesh); t.mesh.dispose(); } }
  _build(L, { x, z, lod }) {
    const T = L.tileSize, terr = this.terrain, Lod = L.lods[lod];
    const count = Math.round(L.density * T * T * (Lod.densityScale ?? 1));
    const mats = [];
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), qa = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    // rule inputs come from a coarse surface grid (cheap); the height of each instance is exact
    const G = Math.max(2, Math.min(8, Math.round(T / 2))), cell = T / G, grid = [];
    for (let gz = 0; gz < G; gz++) for (let gx = 0; gx < G; gx++) grid.push(terr.surfaceAt((x * T) + (gx + 0.5) * cell, (z * T) + (gz + 0.5) * cell));
    for (let i = 0; i < count; i++) {
      const r1 = hash2(x * 7919 + i, z * 104729 - i, this.seed + L.id * 31), r2 = hash2(i * 13 + x, i * 17 + z, this.seed + 5 + L.id), r3 = hash2(x - i * 3, z + i * 5, this.seed + 9);
      const px = (x + r1) * T, pz = (z + r2) * T;
      const g = grid[Math.min(G - 1, Math.floor(r2 * G)) * G + Math.min(G - 1, Math.floor(r1 * G))];
      const h = terr.heightAt(px, pz);
      if (h < terr.waterLevel + 0.05) continue;
      const surf = { ...g, height: h };
      const prob = L.rule(surf, px, pz);
      if (prob <= 0 || r3 > prob) continue;
      const r4 = hash2(i, x + z * 977, this.seed + 3), r5 = hash2(i * 3, z - x * 31, this.seed + 7);
      const sc = L.scale[0] + (L.scale[1] - L.scale[0]) * r4;
      q.setFromAxisAngle(up, L.randomYaw ? r5 * Math.PI * 2 : 0);
      if (L.alignToNormal > 0) { qa.setFromUnitVectors(up, surf.normal); qa.slerp(_id, 1 - L.alignToNormal); q.premultiply(qa); }
      p.set(px, h + L.yOffset * sc, pz); s.setScalar(sc);
      mats.push(m.compose(p, q, s).clone());
    }
    if (!mats.length) return { mesh: null, lod };
    const mesh = new THREE.InstancedMesh(Lod.geometry, Lod.material, mats.length);
    mats.forEach((mm, i) => mesh.setMatrixAt(i, mm));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = Lod.castShadow ?? false; mesh.receiveShadow = true;
    mesh.computeBoundingSphere(); mesh.name = `${L.name} ${x},${z} lod${lod}`;
    this.group.add(mesh);
    this.world.csm?.setupMaterial(Lod.material);
    return { mesh, lod };
  }

  // ---------------------------------------------------------------- ready-made layers
  addGrass({ radius = 70, density = 14, height = 0.4, color = '#5d7f2e', tipColor = '#a8b85a', rule = s => s.grass * (1 - s.snow), tile = 16 } = {}) {
    const geo = grassGeometry(height);
    const mat = windMaterial(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85, side: THREE.DoubleSide, vertexColors: false }), {
      kind: 'grass', baseColor: color, tipColor, fadeDistance: radius,
    });
    return this.addLayer({ name: 'grass', lods: [{ geometry: geo, material: mat, distance: radius * 0.45, castShadow: false }, { geometry: geo, material: mat, distance: radius, castShadow: false, densityScale: 0.35 }],
      density, radius, tile, rule, scale: [0.7, 1.35], maxPerFrame: 3 });
  }
  addTrees({ radius = 650, density = 0.007, types = ['pine', 'broadleaf'], rule = s => s.grass * (1 - s.sand) * (s.normal.y > 0.86 ? 1 : 0), scale = [0.75, 1.35], tile = 128 } = {}) {
    const out = [];
    for (const type of types) {
      const near = treeGeometry(type, 'near'), far = treeGeometry(type, 'far');
      const mat = windMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82 }), { kind: 'tree' });
      out.push(this.addLayer({
        name: 'tree-' + type, density: density / types.length, radius, tile, scale,
        rule: (s, x, z) => rule(s, x, z) * clusterNoise(this.terrain, x, z, type === 'pine' ? 0 : 50),
        lods: [{ geometry: near, material: mat, distance: radius * 0.22, castShadow: true }, { geometry: far, material: mat, distance: radius * 0.55, castShadow: true }, { geometry: far, material: mat, distance: radius, castShadow: false }],
        maxPerFrame: 2,
      }));
    }
    return out;
  }
  addRocks({ radius = 300, density = 0.006, rule = s => 0.25 + s.rock * 0.75, tile = 64, color = '#7a756c' } = {}) {
    const geos = [rockGeometry(1, 2), rockGeometry(2, 1)];
    const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.95, flatShading: false });
    return this.addLayer({ name: 'rocks', lods: [{ geometry: geos[0], material: mat, distance: radius * 0.35, castShadow: true }, { geometry: geos[1], material: mat, distance: radius, castShadow: false }],
      density, radius, tile, rule, scale: [0.3, 1.6], alignToNormal: 0.6, yOffset: -0.15 });
  }
  dispose() { for (const L of this.layers) for (const t of L.tiles.values()) this._free(t); this.world.remove(this.group); }
}
const _id = new THREE.Quaternion();

function clusterNoise(terrain, x, z, off) {
  const n = terrain.noise.fbm2(x * 0.006 + off, z * 0.006 - off, { octaves: 3 });
  return THREE.MathUtils.smoothstep(n, -0.1, 0.35);
}

// ---------------------------------------------------------------- wind shader (keeps PBR lighting + shadows)
export function windMaterial(material, { kind = 'tree', baseColor = '#5d7f2e', tipColor = '#a8b85a', fadeDistance = 70 } = {}) {
  const uniforms = { windTime: WIND.time, windStrength: WIND.strength, windDir: WIND.direction, grassBase: { value: new THREE.Color(baseColor) }, grassTip: { value: new THREE.Color(tipColor) }, fadeDist: { value: fadeDistance } };
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
uniform float windTime; uniform float windStrength; uniform vec2 windDir; uniform float fadeDist; varying float vGrassH; varying vec3 vInstPos;
vec3 wombWind(vec3 p, vec3 world, float h, float phase){
  float t = windTime;
  float gust = sin(t * 0.7 + world.x * 0.02 + world.z * 0.015) * 0.5 + 0.5;
  float w = (sin(t * 1.9 + phase + world.x * 0.35 + world.z * 0.27) * 0.6 + sin(t * 3.7 + phase * 1.7 + world.x * 0.9) * 0.25 + gust * 0.8) * windStrength;
  return vec3(windDir.x, 0.0, windDir.y) * w * h;
}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vec3 instOrigin = vec3(0.0);
#ifdef USE_INSTANCING
instOrigin = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
#endif
vec3 worldOrigin = (modelMatrix * vec4(instOrigin, 1.0)).xyz;
vInstPos = worldOrigin;
float phase = fract(sin(dot(worldOrigin.xz, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831;
${kind === 'grass' ? `
  float hgt = clamp(position.y / 0.42, 0.0, 1.0);
  vGrassH = hgt;
  float camDist = distance(worldOrigin, cameraPosition);
  float shrink = 1.0 - smoothstep(fadeDist * 0.7, fadeDist, camDist);
  transformed.y *= shrink;
  transformed.xz *= mix(0.6, 1.0, shrink);
` : `
  float hgt = max(position.y, 0.0) / 6.0;
  vGrassH = 0.0;
`}`)
      .replace('#include <project_vertex>', `
#ifdef USE_INSTANCING
  vec3 lp = (instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
  vec3 lp = transformed;
#endif
  lp += ${kind === 'grass' ? 'wombWind(lp, worldOrigin, hgt * hgt * 0.35, phase)' : 'wombWind(lp, worldOrigin, hgt * hgt * 0.18, phase)'};
  vec4 mvPosition = modelViewMatrix * vec4(lp, 1.0);
  gl_Position = projectionMatrix * mvPosition;`)
      .replace('#include <worldpos_vertex>', `
  vec4 worldPosition = modelMatrix * vec4(lp, 1.0);
#if defined( USE_SHADOWMAP ) || defined( USE_ENVMAP ) || defined( DISTANCE ) || defined( USE_TRANSMISSION )
#endif`);
    if (kind === 'grass') {
      // grass normals point mostly up: soft, bright lighting like real lawns (no dark backfaces)
      shader.vertexShader = shader.vertexShader.replace('#include <defaultnormal_vertex>', `#include <defaultnormal_vertex>
  transformedNormal = normalize(mix(transformedNormal, normalMatrix * vec3(0.0, 1.0, 0.0), 0.75));`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 grassBase; uniform vec3 grassTip; varying float vGrassH; varying vec3 vInstPos;')
        .replace('#include <color_fragment>', `#include <color_fragment>
  float vary = fract(sin(dot(floor(vInstPos.xz * 0.35), vec2(12.98, 78.23))) * 43758.5);
  diffuseColor.rgb = mix(grassBase * (0.75 + 0.4 * vary), grassTip * (0.85 + 0.3 * vary), vGrassH) * mix(0.55, 1.0, vGrassH);`)
        .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n  normal *= faceDirection;   // keep the up-facing normal on both sides');
    } else {
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vGrassH; varying vec3 vInstPos;');
    }
  };
  material.customProgramCacheKey = () => 'womb-wind-' + kind;
  return material;
}

// ---------------------------------------------------------------- procedural geometry
function grassGeometry(h = 0.55) {
  // a tuft of 3 curved, tapered blades (7 verts each)
  const geos = [];
  for (let b = 0; b < 3; b++) {
    const pos = [], idx = [];
    const ang = b * 2.1 + 0.3, bend = 0.1 + b * 0.04, w = 0.022, hh = h * (0.75 + b * 0.15);
    const cx = Math.cos(ang), cz = Math.sin(ang), ox = (b - 1) * 0.04;
    const segs = 3;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs, y = t * hh, ww = w * (1 - t * 0.85), off = bend * t * t;
      const mx = ox + cx * off, mz = cz * off;                      // blade centre line, bending along (cx, cz)
      if (i < segs) pos.push(mx + cz * ww, y, mz - cx * ww, mx - cz * ww, y, mz + cx * ww);
      else pos.push(mx, y, mz);
    }
    for (let i = 0; i < segs - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    const a = (segs - 1) * 2; idx.push(a, a + 1, a + 2);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
    geos.push(g);
  }
  return mergeGeometries(geos);
}

const ni = g => (g.index ? g.toNonIndexed() : g);
function colored(geo, color, jitter = 0.08, seed = 1) {
  const c = new THREE.Color(color), n = geo.attributes.position.count, col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const j = 1 + (hash2(i, seed) - 0.5) * jitter * 2; col[i * 3] = c.r * j; col[i * 3 + 1] = c.g * j; col[i * 3 + 2] = c.b * j; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}
function displace(geo, amount, freq, seed) {
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const n = Math.sin(x * freq + seed) * Math.cos(z * freq * 1.3 - seed) * Math.sin(y * freq * 0.7 + seed * 2);
    const l = Math.hypot(x, z) || 1;
    p.setXYZ(i, x + (x / l) * n * amount, y + n * amount * 0.4, z + (z / l) * n * amount);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Procedural low-poly trees: type 'pine' | 'broadleaf', quality 'near' | 'far'. Vertex coloured, ~6 m tall. */
export function treeGeometry(type = 'pine', quality = 'near') {
  const near = quality === 'near', parts = [];
  if (type === 'pine') {
    const trunk = new THREE.CylinderGeometry(0.12, 0.22, 3.2, near ? 7 : 4, 1); trunk.translate(0, 1.6, 0);
    parts.push(colored(ni(trunk), '#4a3526', 0.1, 2));
    const layers = near ? 5 : 3;
    for (let i = 0; i < layers; i++) {
      const t = i / (layers - 1), r = 2.0 * (1 - t * 0.8) + 0.25, h = 2.4 - t * 0.9;
      const cone = new THREE.ConeGeometry(r, h, near ? 9 : 5, 1, true);
      cone.translate(0, 1.6 + t * 4.6 + h / 2, 0);
      if (near) displace(cone, 0.18, 2.3, i * 3.1);
      parts.push(colored(ni(cone), i % 2 ? '#2f4a2a' : '#35532d', 0.18, i + 5));
    }
  } else {
    const trunk = new THREE.CylinderGeometry(0.16, 0.3, 3.0, near ? 7 : 4, 1); trunk.translate(0, 1.5, 0);
    parts.push(colored(ni(trunk), '#5a4231', 0.1, 3));
    const blobs = near ? [[0, 4.4, 0, 2.1], [1.1, 3.8, 0.4, 1.4], [-1.0, 3.9, -0.5, 1.5], [0.3, 5.3, -0.4, 1.4], [-0.4, 3.6, 1.0, 1.3]] : [[0, 4.3, 0, 2.4], [0.4, 5.1, 0.2, 1.5]];
    blobs.forEach(([x, y, z, r], i) => {
      const s = new THREE.IcosahedronGeometry(r, near ? 2 : 0); s.translate(x, y, z);
      if (near) displace(s, 0.25, 1.8, i * 1.7);
      parts.push(colored(ni(s), i % 2 ? '#3d5c26' : '#4b6a2c', 0.2, i + 11));
    });
  }
  const g = mergeGeometries(parts);
  g.computeBoundingSphere();
  return g;
}

export function rockGeometry(detail = 1, seed = 1) {
  const g = new THREE.IcosahedronGeometry(1, detail);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(p, i);
    const n = 1 + 0.28 * Math.sin(v.x * 3.1 + seed) * Math.cos(v.y * 2.7 - seed) + 0.12 * Math.sin(v.z * 7 + seed * 2);
    v.multiplyScalar(n); v.y *= 0.6; p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}
