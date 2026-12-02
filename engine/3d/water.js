import * as THREE from 'three';
import { WIND } from './foliage.js';

/**
 * Infinite ocean / lake surface: Gerstner waves (vertex), procedural ripples (fragment), sky reflections through the
 * PBR environment, sun glints, depth-based colour & transparency and shoreline foam from the terrain height.
 *   const water = new Water(world, { level: 0, terrain });  water.waves = [...]  water.level = 2
 * `water.heightAt(x, z)` returns the animated surface height (for boats / buoyancy).
 */
export class Water {
  constructor(world, {
    level = 0, terrain = null, size = 6000, segments = 320, shallow = '#3fa7a2', deep = '#0a2a3a', foam = '#f2f6f6', opacity = 0.92,
    waves = [
      { dir: [1, 0.2], length: 38, amplitude: 0.42, steepness: 0.5, speed: 1 },
      { dir: [0.7, 0.8], length: 21, amplitude: 0.22, steepness: 0.45, speed: 1 },
      { dir: [-0.3, 1], length: 11, amplitude: 0.1, steepness: 0.4, speed: 1 },
      { dir: [0.9, -0.5], length: 6, amplitude: 0.05, steepness: 0.35, speed: 1 },
    ],
    depthTexSize = 128, depthRange = 600,
  } = {}) {
    Object.assign(this, { world, terrain, waves, depthTexSize, depthRange });
    // radial-density grid: vertices concentrate near the camera
    const g = new THREE.PlaneGeometry(2, 2, segments, segments); g.rotateX(-Math.PI / 2);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), z = p.getZ(i), r = Math.max(Math.abs(x), Math.abs(z));
      const k = r > 0 ? Math.pow(r, 2.6) / r : 0;
      p.setXYZ(i, x * k * size / 2, 0, z * k * size / 2);
    }
    g.computeBoundingSphere(); g.boundingSphere.radius = size;
    this.uniforms = {
      wTime: WIND.time, wLevel: { value: level }, wWaves: { value: [] }, wCount: { value: 0 },
      wShallow: { value: new THREE.Color(shallow) }, wDeep: { value: new THREE.Color(deep) }, wFoam: { value: new THREE.Color(foam) }, wOpacity: { value: opacity },
      tDepth: { value: null }, depthOrigin: { value: new THREE.Vector2() }, depthRange: { value: depthRange }, hasDepth: { value: false },
    };
    const mat = this.material = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.05, metalness: 0, transparent: true, depthWrite: true });
    mat.onBeforeCompile = shader => this._patch(shader);
    mat.customProgramCacheKey = () => 'womb-water';
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.name = 'Water'; this.mesh.frustumCulled = false; this.mesh.receiveShadow = true; this.mesh.renderOrder = 1;
    world.add(this.mesh);
    this.level = level;
    this._syncWaves();
    if (terrain) this._initDepth();
    world.onUpdate(dt => this.update(dt));
  }
  get level() { return this.uniforms.wLevel.value; }
  set level(v) { this.uniforms.wLevel.value = v; this.mesh.position.y = 0; if (this.terrain) this.terrain.waterLevel = v; }
  _syncWaves() {
    // pack as vec4 pairs
    const arr = [];
    for (const w of this.waves.slice(0, 6)) {
      const d = new THREE.Vector2(...w.dir).normalize(), k = 2 * Math.PI / w.length, c = Math.sqrt(9.8 / k) * (w.speed ?? 1);
      arr.push(new THREE.Vector4(d.x, d.y, k, c), new THREE.Vector4(w.amplitude, w.steepness, 0, 0));
    }
    while (arr.length < 12) arr.push(new THREE.Vector4());
    this.uniforms.wWaves.value = arr; this.uniforms.wCount.value = Math.min(6, this.waves.length);
  }
  /** Analytic surface height (same Gerstner sum as the shader, vertical part). */
  heightAt(x, z) {
    let y = this.level; const t = WIND.time.value;
    for (const w of this.waves) {
      const d = new THREE.Vector2(...w.dir).normalize(), k = 2 * Math.PI / w.length, c = Math.sqrt(9.8 / k) * (w.speed ?? 1);
      y += w.amplitude * Math.sin(k * (d.x * x + d.y * z) - k * c * t);
    }
    return y;
  }
  _initDepth() {
    const N = this.depthTexSize;
    this._depthData = [new Float32Array(N * N), new Float32Array(N * N)];
    this.depthTex = new THREE.DataTexture(this._depthData[0], N, N, THREE.RedFormat, THREE.FloatType);
    this.depthTex.magFilter = this.depthTex.minFilter = THREE.LinearFilter; this.depthTex.wrapS = this.depthTex.wrapT = THREE.ClampToEdgeWrapping;
    this.uniforms.tDepth.value = this.depthTex;
    this._bake = null; this._origin = new THREE.Vector2(1e9, 1e9);
  }
  /** Terrain height around the camera, baked a few rows per frame (no hitches). */
  _updateDepth() {
    const cam = this.world.camera.position, R = this.depthRange, N = this.depthTexSize;
    if (!this._bake && Math.hypot(cam.x - this._origin.x, cam.z - this._origin.y) > R * 0.15) {
      const step = R / N;
      const ox = Math.round(cam.x / step) * step - R / 2, oz = Math.round(cam.z / step) * step - R / 2;
      this._bake = { ox, oz, row: 0, data: this._depthData[1] };
    }
    const b = this._bake; if (!b) return;
    const step = R / N, first = !this.uniforms.hasDepth.value;
    const rows = first ? N : 12;
    for (let r = 0; r < rows && b.row < N; r++, b.row++) for (let i = 0; i < N; i++) b.data[b.row * N + i] = this.terrain.heightAt(b.ox + (i + 0.5) * step, b.oz + (b.row + 0.5) * step);
    if (b.row >= N) {
      this._depthData.reverse();
      this.depthTex.image.data = this._depthData[0]; this.depthTex.needsUpdate = true;
      this.uniforms.depthOrigin.value.set(b.ox, b.oz); this.uniforms.hasDepth.value = true;
      this._origin.set(b.ox + R / 2, b.oz + R / 2); this._bake = null;
    }
  }
  update() {
    const cam = this.world.camera.position, snap = 8;
    this.mesh.position.set(Math.round(cam.x / snap) * snap, 0, Math.round(cam.z / snap) * snap);
    if (this.terrain) this._updateDepth();
  }

  _patch(shader) {
    Object.assign(shader.uniforms, this.uniforms);
    const waveFns = /* glsl */`
uniform float wTime; uniform float wLevel; uniform vec4 wWaves[12]; uniform int wCount;
varying vec3 vWPos; varying vec3 vWaveN; varying float vCrest;
void gerstner(vec2 p, float fade, out vec3 disp, out vec3 nrm, out float crest){
  disp = vec3(0.0); vec3 n = vec3(0.0, 1.0, 0.0); crest = 0.0;
  for (int i = 0; i < 6; i++) {
    if (i >= wCount) break;
    vec4 a = wWaves[i * 2], b = wWaves[i * 2 + 1];
    vec2 d = a.xy; float k = a.z, c = a.w, A = b.x * fade;
    float Q = b.y / max(k * A * float(wCount), 1e-4);            // steepness, normalised so crests never loop
    float th = k * (dot(d, p) - c * wTime), s = sin(th), co = cos(th);
    disp += vec3(Q * A * d.x * co, A * s, Q * A * d.y * co);
    n -= vec3(d.x * k * A * co, Q * k * A * s, d.y * k * A * co);
    crest += max(s, 0.0) * A * k;
  }
  nrm = normalize(n);
}`;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + waveFns)
      .replace('#include <beginnormal_vertex>', `
  vec3 wp0 = (modelMatrix * vec4(position, 1.0)).xyz;
  float fade = 1.0 - smoothstep(250.0, 900.0, distance(wp0.xz, cameraPosition.xz));
  vec3 wDisp, wN; float wCrest;
  gerstner(wp0.xz, fade, wDisp, wN, wCrest);
  vec3 objectNormal = wN;
  vWaveN = wN; vCrest = wCrest;
#ifdef USE_TANGENT
  vec3 objectTangent = vec3(1.0, 0.0, 0.0);
#endif`)
      .replace('#include <begin_vertex>', `vec3 transformed = position + wDisp + vec3(0.0, wLevel, 0.0);
  vWPos = wp0 + wDisp + vec3(0.0, wLevel, 0.0);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float wTime; uniform float wLevel; uniform vec3 wShallow, wDeep, wFoam; uniform float wOpacity;
uniform sampler2D tDepth; uniform vec2 depthOrigin; uniform float depthRange; uniform bool hasDepth;
varying vec3 vWPos; varying vec3 vWaveN; varying float vCrest;
float wh(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float wn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(wh(i), wh(i + vec2(1, 0)), f.x), mix(wh(i + vec2(0, 1)), wh(i + vec2(1, 1)), f.x), f.y); }
vec3 ripples(vec2 p, float t, float fade){
  vec2 g = vec2(0.0);
  const vec2 D[6] = vec2[6](vec2(0.95, 0.31), vec2(-0.6, 0.8), vec2(0.2, -0.98), vec2(-0.9, -0.4), vec2(0.5, 0.86), vec2(0.99, -0.12));
  float f = 0.7, a = 0.035;
  for (int i = 0; i < 6; i++) { float th = dot(D[i], p) * f + t * (1.5 + float(i) * 0.6); g += D[i] * cos(th) * f * a; f *= 1.55; a *= 0.72; }
  g *= fade;
  return normalize(vec3(-g.x, 1.0, -g.y));
}
float wDepthVal = 100.0; float wFoamAmt = 0.0;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  float terrainH = -1e4;
  vec2 duv = (vWPos.xz - depthOrigin) / depthRange;
  if (hasDepth && all(greaterThan(duv, vec2(0.002))) && all(lessThan(duv, vec2(0.998)))) terrainH = texture2D(tDepth, duv).r;
  wDepthVal = max(0.0, wLevel - terrainH);
  float absorb = 1.0 - exp(-wDepthVal * 0.18);
  vec3 col = mix(wShallow, wDeep, absorb);
  // foam: shoreline band + wave crests, broken up with noise
  float n = wn(vWPos.xz * 0.9 + wTime * 0.3) * 0.6 + wn(vWPos.xz * 3.1 - wTime * 0.5) * 0.4;
  float shore = smoothstep(1.4, 0.0, wDepthVal) * smoothstep(0.25, 0.75, n + 0.25 * sin(wDepthVal * 6.0 - wTime * 2.0));
  float crest = smoothstep(0.35, 0.6, vCrest) * smoothstep(0.45, 0.8, n);
  wFoamAmt = clamp(shore + crest, 0.0, 1.0);
  diffuseColor.rgb = mix(col, wFoam, wFoamAmt);
  diffuseColor.a = mix(mix(0.25, wOpacity, smoothstep(0.0, 3.5, wDepthVal)), 1.0, wFoamAmt);
}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  float fadeR = 1.0 - smoothstep(25.0, 220.0, length(vWPos - cameraPosition));
  vec3 rn = ripples(vWPos.xz, wTime, fadeR);
  vec3 N = normalize(vWaveN + vec3(rn.x, 0.0, rn.z));
  normal = normalize((viewMatrix * vec4(N, 0.0)).xyz);
}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(0.04, 0.6, wFoamAmt);')
      .replace('#include <opaque_fragment>', `{
  float fres = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 5.0);
  diffuseColor.a = mix(diffuseColor.a, 1.0, fres * 0.9);
}
#include <opaque_fragment>`);
  }
  dispose() { this.world.remove(this.mesh); this.mesh.geometry.dispose(); this.material.dispose(); this.depthTex?.dispose(); }
}
