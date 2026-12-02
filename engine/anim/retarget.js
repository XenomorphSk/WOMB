import * as THREE from 'three';
import { AnimSkeleton, ClipSampler, canonicalBone } from './skeleton.js';
import { Pose } from './pose.js';

/**
 * Retarget a clip between different rigs (e.g. Mixamo animation -> custom character, or -> Womb Humanoid).
 * Works in world space using each rig's rest pose, so bones with different local axes still match.
 *   const clip = retargetClip(mixamoGltf.animations[0], mixamoGltf.scene, myCharacter, { fps: 30 });
 *   animator.addClips([clip]);
 * Bones are matched by canonical names (Mixamo / UE / Unity / Blender rigify-ish); pass `map: { targetBone: 'sourceBone' }` to override.
 * Both models must be in their bind/rest pose (T or A pose) when calling.
 */
export function retargetClip(clip, source, target, { fps = 30, map = {}, name = clip.name, hipsBone = 'hips', scaleTranslation = 'auto', inPlace = false } = {}) {
  const S = source instanceof AnimSkeleton ? source : new AnimSkeleton(source);
  const T = target instanceof AnimSkeleton ? target : new AnimSkeleton(target);
  const sampler = new ClipSampler(clip, S);

  // dst index -> src index
  const pairs = new Int32Array(T.n).fill(-1);
  const customMap = Object.fromEntries(Object.entries(map).map(([t, s]) => [canonicalBone(t), s]));
  for (let i = 0; i < T.n; i++) {
    const c = canonicalBone(T.bones[i].name);
    pairs[i] = customMap[c] ? S.find(customMap[c]) : S.canon.has(c) ? S.canon.get(c) : -1;
  }
  const restWorldS = worldRotations(S, S.rest), restWorldT = worldRotations(T, T.rest);
  const sHips = S.canon.get(hipsBone) ?? 0, tHips = T.canon.get(hipsBone) ?? 0;
  const sHipsRestW = worldPositions(S, S.rest)[sHips], tHipsRestW = worldPositions(T, T.rest)[tHips];
  const scale = scaleTranslation === 'auto' ? (Math.abs(tHipsRestW.y) > 1e-4 && Math.abs(sHipsRestW.y) > 1e-4 ? tHipsRestW.y / sHipsRestW.y : 1) : scaleTranslation;

  const frames = Math.max(2, Math.round(clip.duration * fps) + 1);
  const times = new Float32Array(frames);
  const qv = new Float32Array(frames * 4 * T.n), hp = new Float32Array(frames * 3);
  const pose = new Pose(S.n);
  const qW = new THREE.Quaternion(), qL = new THREE.Quaternion(), tmp = new THREE.Quaternion(), v = new THREE.Vector3();
  const tWorld = Array.from({ length: T.n }, () => new THREE.Quaternion());
  const tParentBase = T.bones.map((b, i) => (T.parents[i] < 0 ? baseWorldQuat(T, i) : null));

  for (let f = 0; f < frames; f++) {
    const t = (times[f] = (f / (frames - 1)) * clip.duration);
    sampler.sample(t, pose);
    const sWorld = worldRotations(S, pose);
    for (let i = 0; i < T.n; i++) {
      const p = T.parents[i];
      const parentW = p >= 0 ? tWorld[p] : tParentBase[i];
      const s = pairs[i];
      if (s >= 0) {
        // world delta of the source bone from its rest, applied to the target rest
        qW.copy(sWorld[s]).multiply(tmp.copy(restWorldS[s]).invert()).multiply(restWorldT[i]);
        tWorld[i].copy(qW);
        qL.copy(parentW).invert().multiply(qW);
      } else {
        qL.fromArray(T.rest.q, i * 4);
        tWorld[i].copy(parentW).multiply(qL);
      }
      qL.toArray(qv, (f * T.n + i) * 4);
    }
    // hips translation (model space), scaled to the target's proportions
    const sPos = worldPositions(S, pose)[sHips];
    v.copy(sPos).sub(sHipsRestW).multiplyScalar(scale);
    if (inPlace) { v.x = 0; v.z = 0; }
    v.add(tHipsRestW);
    const tb = T.bones[tHips];
    const parentInv = parentModelMatrix(T, tHips).invert();
    v.applyMatrix4(parentInv).toArray(hp, f * 3);
  }
  const tracks = [];
  for (let i = 0; i < T.n; i++) {
    if (pairs[i] < 0) continue;
    const vals = new Float32Array(frames * 4);
    for (let f = 0; f < frames; f++) for (let k = 0; k < 4; k++) vals[f * 4 + k] = qv[(f * T.n + i) * 4 + k];
    tracks.push(new THREE.QuaternionKeyframeTrack(`${T.bones[i].name}.quaternion`, times, vals));
  }
  tracks.push(new THREE.VectorKeyframeTrack(`${T.bones[tHips].name}.position`, times, hp));
  return new THREE.AnimationClip(name, clip.duration, tracks);
}

// ---- helpers: forward kinematics in "model space" (relative to the AnimSkeleton root object)
function parentModelMatrix(sk, i) {
  // matrix of the bone's parent relative to the skeleton root (non-bone ancestors included, e.g. Armature scale/rotation)
  const m = new THREE.Matrix4();
  const chain = [];
  let o = sk.bones[i].parent;
  while (o && o !== sk.root) { chain.unshift(o); o = o.parent; }
  for (const c of chain) { c.updateMatrix(); m.multiply(c.matrix); }
  return m;
}
function baseWorldQuat(sk, i) {
  const q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
  parentModelMatrix(sk, i).decompose(p, q, s); return q;
}
function worldRotations(sk, pose) {
  const out = [];
  for (let i = 0; i < sk.n; i++) {
    const p = sk.parents[i];
    const local = new THREE.Quaternion().fromArray(pose.q, i * 4);
    out[i] = (p >= 0 ? out[p].clone() : baseWorldQuat(sk, i)).multiply(local);
  }
  return out;
}
function worldPositions(sk, pose) {
  const mats = [], out = [];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), pp = new THREE.Vector3(), sc = new THREE.Vector3();
  for (let i = 0; i < sk.n; i++) {
    const p = sk.parents[i];
    m.compose(pp.fromArray(pose.p, i * 3), q.fromArray(pose.q, i * 4), sc.fromArray(pose.s, i * 3));
    mats[i] = (p >= 0 ? mats[p].clone() : parentModelMatrix(sk, i)).multiply(m);
    out[i] = new THREE.Vector3().setFromMatrixPosition(mats[i]);
  }
  return out;
}
