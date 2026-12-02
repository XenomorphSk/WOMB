import * as THREE from 'three';
import { AnimSkeleton } from './skeleton.js';

const DEG = Math.PI / 180;

/**
 * Author keyframe/procedural animation clips in code — for rigs without animation assets,
 * or to add custom moves (emotes, attacks, hit reactions) to any humanoid.
 * Rotations are Euler degrees (XYZ order) applied ON TOP of the rest pose; positions are offsets from rest.
 *
 *   const wave = new ClipBuilder('Wave', 1.6, { loop: true })
 *     .rotate('RightArm', u => [0, 0, -20 + 5 * Math.sin(u * 2 * Math.PI)])           // function of u = 0..1
 *     .keys('RightForeArm', [[0, [0, 20, -90]], [0.25, [0, 20, -60]], [0.5, [0, 20, -100]], [1, [0, 20, -90]]])
 *     .moveKeys('Hips', [[0, [0, 0, 0]], [0.5, [0, -0.03, 0]], [1, [0, 0, 0]]])
 *     .build(model);                                                                     // -> THREE.AnimationClip
 *
 * keys(): [u, [x,y,z], ease?] with Catmull-Rom interpolation; ease 'linear' | 'step' | 'smooth' per segment.
 * For a looping clip make the first and last keys equal.
 */
export class ClipBuilder {
  constructor(name, duration, { fps = 30, loop = true } = {}) { this.name = name; this.duration = duration; this.fps = fps; this.loop = loop; this.rot = []; this.pos = []; this.scl = []; }
  rotate(bone, fn) { this.rot.push({ bone, fn }); return this; }
  move(bone, fn) { this.pos.push({ bone, fn }); return this; }
  scale(bone, fn) { this.scl.push({ bone, fn }); return this; }
  keys(bone, keys) { return this.rotate(bone, keyFn(keys, this.loop)); }
  moveKeys(bone, keys) { return this.move(bone, keyFn(keys, this.loop)); }
  scaleKeys(bone, keys) { return this.scale(bone, keyFn(keys, this.loop)); }
  /** Mirror all left/right rotation channels (e.g. build 'RightPunch' from 'LeftPunch'). */
  static mirrorName(n) { return n.replace(/Left|Right/g, m => (m === 'Left' ? 'Right' : 'Left')); }

  build(target) {
    const sk = target instanceof AnimSkeleton ? target : target.skeleton instanceof AnimSkeleton ? target.skeleton : new AnimSkeleton(target);
    const frames = Math.max(2, Math.round(this.duration * this.fps) + 1);
    const times = new Float32Array(frames);
    for (let f = 0; f < frames; f++) times[f] = (f / (frames - 1)) * this.duration;
    const tracks = [];
    const e = new THREE.Euler(), q = new THREE.Quaternion(), rq = new THREE.Quaternion(), v = new THREE.Vector3();
    const grouped = (list) => { const m = new Map(); for (const x of list) { if (!m.has(x.bone)) m.set(x.bone, []); m.get(x.bone).push(x.fn); } return m; };
    for (const [bone, fns] of grouped(this.rot)) {
      const i = sk.find(bone); if (i < 0) { console.warn(`[womb] ClipBuilder: bone ${bone} not found`); continue; }
      rq.fromArray(sk.rest.q, i * 4);
      const values = new Float32Array(frames * 4);
      for (let f = 0; f < frames; f++) {
        const u = times[f] / this.duration;
        q.copy(rq);
        for (const fn of fns) { const r = fn(u, times[f]); e.set(r[0] * DEG, r[1] * DEG, r[2] * DEG, 'XYZ'); q.multiply(new THREE.Quaternion().setFromEuler(e)); }
        q.toArray(values, f * 4);
      }
      tracks.push(new THREE.QuaternionKeyframeTrack(`${sk.bones[i].name}.quaternion`, times, values));
    }
    for (const [list, prop] of [[this.pos, 'position'], [this.scl, 'scale']]) {
      for (const [bone, fns] of grouped(list)) {
        const i = sk.find(bone); if (i < 0) continue;
        const values = new Float32Array(frames * 3);
        const base = prop === 'position' ? sk.rest.p : sk.rest.s;
        for (let f = 0; f < frames; f++) {
          const u = times[f] / this.duration;
          v.fromArray(base, i * 3);
          for (const fn of fns) { const r = fn(u, times[f]); if (prop === 'position') v.add({ x: r[0], y: r[1], z: r[2] }); else v.multiply({ x: r[0], y: r[1], z: r[2] }); }
          v.toArray(values, f * 3);
        }
        tracks.push(new THREE.VectorKeyframeTrack(`${sk.bones[i].name}.${prop}`, times, values));
      }
    }
    return new THREE.AnimationClip(this.name, this.duration, tracks);
  }
}

function keyFn(keys, loop) {
  const k = [...keys].sort((a, b) => a[0] - b[0]);
  return u => {
    if (u <= k[0][0]) return k[0][1];
    if (u >= k[k.length - 1][0]) return k[k.length - 1][1];
    let i = 0; while (i < k.length - 2 && u > k[i + 1][0]) i++;
    const a = k[i], b = k[i + 1];
    let t = (u - a[0]) / (b[0] - a[0] || 1);
    const ease = b[2] || 'cubic';
    if (ease === 'step') return a[1];
    if (ease === 'linear') return a[1].map((x, j) => x + (b[1][j] - x) * t);
    if (ease === 'smooth') { t = t * t * (3 - 2 * t); return a[1].map((x, j) => x + (b[1][j] - x) * t); }
    const p0 = k[i - 1]?.[1] ?? (loop ? k[k.length - 2]?.[1] : a[1]) ?? a[1];
    const p3 = k[i + 2]?.[1] ?? (loop ? k[1]?.[1] : b[1]) ?? b[1];
    const t2 = t * t, t3 = t2 * t;
    return a[1].map((p1, j) => {
      const p2 = b[1][j], m0 = (p2 - p0[j]) * 0.5, m1 = (p3[j] - p1) * 0.5;
      return (2 * t3 - 3 * t2 + 1) * p1 + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * p2 + (t3 - t2) * m1;
    });
  };
}
