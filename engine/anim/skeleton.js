import * as THREE from 'three';
import { Pose } from './pose.js';

/** Normalise bone names across rigs: 'mixamorig:LeftArm', 'mixamorigLeftArm', 'Left_Arm' -> 'leftarm'. */
export function normalizeBoneName(name) {
  return String(name).replace(/^mixamorig\d*[:_]?/i, '').replace(/^.*[:|]/, '').replace(/^(bip0?1|def|org|armature)[_ .-]?/i, '').toLowerCase().replace(/[\s_.\-]/g, '');
}

/** Common aliases so clips from different rigs find the right bone. */
const ALIASES = {
  pelvis: 'hips', hip: 'hips', spine01: 'spine', spine02: 'spine1', spine03: 'spine2', chest: 'spine2', upperchest: 'spine2',
  neck01: 'neck', clavicleleft: 'leftshoulder', claviclel: 'leftshoulder', clavicleright: 'rightshoulder', clavicler: 'rightshoulder',
  upperarml: 'leftarm', upperarmleft: 'leftarm', leftupperarm: 'leftarm', lowerarml: 'leftforearm', leftlowerarm: 'leftforearm', handl: 'lefthand',
  upperarmr: 'rightarm', upperarmright: 'rightarm', rightupperarm: 'rightarm', lowerarmr: 'rightforearm', rightlowerarm: 'rightforearm', handr: 'righthand',
  thighl: 'leftupleg', leftupperleg: 'leftupleg', leftthigh: 'leftupleg', calfl: 'leftleg', leftlowerleg: 'leftleg', leftshin: 'leftleg', footl: 'leftfoot', balll: 'lefttoebase', lefttoes: 'lefttoebase',
  thighr: 'rightupleg', rightupperleg: 'rightupleg', rightthigh: 'rightupleg', calfr: 'rightleg', rightlowerleg: 'rightleg', rightshin: 'rightleg', footr: 'rightfoot', ballr: 'righttoebase', righttoes: 'righttoebase',
};
export const canonicalBone = name => { const n = normalizeBoneName(name); return ALIASES[n] || n; };

/**
 * AnimSkeleton: flat, indexable view of a model's bone hierarchy with its rest pose.
 * Built from any Object3D (a loaded glTF scene, an FBX, or a Humanoid).
 */
export class AnimSkeleton {
  constructor(root) {
    this.root = root;
    let bones = [];
    root.traverse(o => { if (o.isBone) bones.push(o); });
    if (!bones.length) root.traverse(o => { if (o !== root && o.name) bones.push(o); });
    // dedupe (several SkinnedMeshes may share bones) keeping traversal order (parents first)
    bones = [...new Set(bones)];
    this.bones = bones;
    this.n = bones.length;
    this.index = new Map();
    this.canon = new Map();
    bones.forEach((b, i) => {
      this.index.set(b.name, i);
      this.index.set(THREE.PropertyBinding.sanitizeNodeName(b.name), i);
      const c = canonicalBone(b.name);
      if (!this.canon.has(c)) this.canon.set(c, i);
    });
    this.parents = new Int16Array(this.n).fill(-1);
    bones.forEach((b, i) => { let p = b.parent; while (p && p !== root) { if (this.index.has(p.name) && bones[this.index.get(p.name)] === p) { this.parents[i] = this.index.get(p.name); break; } p = p.parent; } });
    this.rest = new Pose(this.n);
    this.capture(this.rest);
  }
  /** Bone index by exact name, sanitised name or canonical name (-1 if missing). */
  find(name) {
    if (typeof name === 'number') return name;
    if (name?.isObject3D) return this.bones.indexOf(name);
    if (this.index.has(name)) return this.index.get(name);
    const c = canonicalBone(name);
    return this.canon.has(c) ? this.canon.get(c) : -1;
  }
  bone(name) { const i = this.find(name); return i >= 0 ? this.bones[i] : null; }
  /** All descendants of a bone (including itself). */
  descendants(name) {
    const r = this.find(name); if (r < 0) return [];
    const out = [r];
    for (let i = r + 1; i < this.n; i++) { let p = this.parents[i]; while (p >= 0 && p !== r) p = this.parents[p]; if (p === r) out.push(i); }
    return out;
  }
  /**
   * Per-bone weight mask. spec: ['Spine1', 'LeftArm'] (bones + their children),
   * { Spine: 0.3, Spine1: 0.6, Spine2: 1 } (each bone + children with weight), or a function (bone, index) => weight.
   */
  mask(spec, { includeChildren = true } = {}) {
    const m = new Float32Array(this.n);
    if (typeof spec === 'function') { this.bones.forEach((b, i) => (m[i] = spec(b, i))); return m; }
    const entries = Array.isArray(spec) ? spec.map(n => [n, 1]) : Object.entries(spec);
    for (const [name, w] of entries) {
      const ids = includeChildren ? this.descendants(name) : [this.find(name)];
      if (ids[0] === -1 || !ids.length) console.warn(`[womb] mask: bone "${name}" not found`);
      for (const i of ids) if (i >= 0) m[i] = w;
    }
    return m;
  }
  capture(pose) {
    this.bones.forEach((b, i) => { b.position.toArray(pose.p, i * 3); b.quaternion.toArray(pose.q, i * 4); b.scale.toArray(pose.s, i * 3); });
    return pose;
  }
  apply(pose) {
    const bones = this.bones;
    for (let i = 0; i < this.n; i++) {
      const b = bones[i];
      b.position.fromArray(pose.p, i * 3); b.quaternion.fromArray(pose.q, i * 4); b.scale.fromArray(pose.s, i * 3);
    }
  }
  /** Reset bones to their rest (bind) pose. */
  resetPose() { this.apply(this.rest); }
}

/**
 * Binds a THREE.AnimationClip to a skeleton and samples it into Pose buffers.
 * Track node names are matched by exact, sanitised, then canonical bone names (Mixamo-friendly).
 */
export class ClipSampler {
  constructor(clip, skeleton) {
    this.clip = clip; this.skeleton = skeleton; this.duration = clip.duration || 0.0001;
    this.tracks = [];
    this.missing = [];
    for (const track of clip.tracks) {
      const parsed = THREE.PropertyBinding.parseTrackName(track.name);
      const idx = skeleton.find(parsed.nodeName);
      const prop = parsed.propertyName;
      const type = prop === 'position' ? 0 : prop === 'quaternion' ? 1 : prop === 'scale' ? 2 : -1;
      if (idx < 0 || type < 0) { if (type >= 0) this.missing.push(parsed.nodeName); continue; }
      this.tracks.push({ idx, type, interp: track.createInterpolant() });
    }
  }
  sample(t, out) {
    out.copy(this.skeleton.rest);
    for (const tr of this.tracks) {
      const v = tr.interp.evaluate(t);
      if (tr.type === 1) { const j = tr.idx * 4; out.q[j] = v[0]; out.q[j + 1] = v[1]; out.q[j + 2] = v[2]; out.q[j + 3] = v[3]; }
      else { const j = tr.idx * 3, a = tr.type === 0 ? out.p : out.s; a[j] = v[0]; a[j + 1] = v[1]; a[j + 2] = v[2]; }
    }
    return out;
  }
  /** Sample only one bone's position (used for root-motion extraction). */
  samplePosition(boneIdx, t, out3) {
    for (const tr of this.tracks) if (tr.idx === boneIdx && tr.type === 0) { const v = tr.interp.evaluate(t); out3[0] = v[0]; out3[1] = v[1]; out3[2] = v[2]; return true; }
    return false;
  }
  sampleRotation(boneIdx, t, out4) {
    for (const tr of this.tracks) if (tr.idx === boneIdx && tr.type === 1) { const v = tr.interp.evaluate(t); out4[0] = v[0]; out4[1] = v[1]; out4[2] = v[2]; out4[3] = v[3]; return true; }
    return false;
  }
}
