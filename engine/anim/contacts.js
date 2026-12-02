import * as THREE from 'three';
import { AnimSkeleton, ClipSampler } from './skeleton.js';
import { Pose } from './pose.js';
import { TwoBoneIK, setWorldQuaternion } from './ik.js';

const LEGS = [
  { upper: 'LeftUpLeg', lower: 'LeftLeg', foot: 'LeftFoot', toe: 'LeftToeBase' },
  { upper: 'RightUpLeg', lower: 'RightLeg', foot: 'RightFoot', toe: 'RightToeBase' },
];

/**
 * Ground-contact pass for any humanoid clip (procedural, keyframed or motion capture). Removes the two classic bugs:
 * feet sinking into or floating above the floor, and feet sliding.
 *  1. Grounding: moves the hips vertically so the soles touch y = 0 ('lowest': the lowest foot always touches,
 *     for cycles and idles; 'auto': a global floor estimate that keeps jumps, for mocap).
 *  2. Contact detection: per-foot contact weights from sole height (and foot speed in 'auto').
 *  3. Root reconstruction: the root XZ trajectory is rebuilt so the planted foot stays still, so the root motion
 *     matches the legs exactly.
 *  4. Foot locking: two-bone IK pins each planted ankle to its contact position, blending in and out.
 *
 *   const { clip, speed, contacts } = groundClip(walkClip, humanoidInRestPose, { loop: true });
 * The model must be in its rest pose. Returns a new clip (leg, hips and root tracks resampled at `fps`).
 */
export function groundClip(clip, model, {
  fps = 40, ground = 'lowest', loop = true, lockFeet = true, rootFromContacts = true, extraY = null,
  contactHeight = 0.035, contactSpeed = 0.7, name = clip.name, legs = LEGS, smoothGround = 1.5,
} = {}) {
  const m = cloneBones(model);
  m.position.set(0, 0, 0); m.quaternion.identity(); m.updateMatrixWorld(true);
  const sk = new AnimSkeleton(m);
  sk.resetPose(); m.updateMatrixWorld(true);
  const sampler = new ClipSampler(clip, sk);
  const rootIdx = sk.find('Root'), hipsIdx = sk.find('Hips');
  const motionIdx = rootIdx >= 0 ? rootIdx : hipsIdx;
  const motionBone = sk.bones[motionIdx], hipsBone = sk.bones[hipsIdx];
  const L = legs.map(l => ({
    upper: sk.bone(l.upper), lower: sk.bone(l.lower), foot: sk.bone(l.foot), toe: sk.bone(l.toe),
  })).filter(l => l.upper && l.lower && l.foot);
  if (!L.length || hipsIdx < 0) return { clip, speed: 0, contacts: [] };

  // sole points (ankle and toe) in each bone's local space, measured from the rest pose
  const v = new THREE.Vector3(), q = new THREE.Quaternion();
  const soleOffset = bone => {
    const p = bone.getWorldPosition(new THREE.Vector3());
    bone.getWorldQuaternion(q);
    return { bone, off: bone.worldToLocal(p.clone().setY(0)) };
  };
  for (const l of L) { l.points = [soleOffset(l.foot)]; if (l.toe) l.points.push(soleOffset(l.toe)); }

  const dur = clip.duration;
  const N = Math.max(2, Math.round(dur * fps) + 1);
  const times = Array.from({ length: N }, (_, i) => Math.min(dur, (i / (N - 1)) * dur));
  const pose = new Pose(sk.n);
  const restMotion = new THREE.Vector3().fromArray(sk.rest.p, motionIdx * 3);
  const origMotion = [], minSole = new Float64Array(N);
  const F = L.map(() => ({ h: new Float64Array(N), hAnkle: new Float64Array(N), pivot: [], ankle: [] }));

  const posePlain = i => {
    sampler.sample(times[i], pose);
    const j = motionIdx * 3;
    origMotion[i] = new THREE.Vector3(pose.p[j], pose.p[j + 1], pose.p[j + 2]);
    pose.p[j] = restMotion.x; pose.p[j + 2] = restMotion.z;        // strip horizontal motion: measure in character space
    sk.apply(pose); m.updateMatrixWorld(true);
  };
  for (let i = 0; i < N; i++) {
    posePlain(i);
    let lo = Infinity;
    L.forEach((l, k) => {
      const pts = l.points.map(p => p.bone.localToWorld(v.copy(p.off)).clone());
      const ymin = Math.min(...pts.map(p => p.y));
      let sw = 0; const piv = new THREE.Vector3();
      for (const p of pts) { const w = Math.exp(-(p.y - ymin) / 0.006); piv.addScaledVector(p, w); sw += w; }
      F[k].pivot[i] = piv.multiplyScalar(1 / sw);
      F[k].h[i] = ymin; F[k].hAnkle[i] = pts[0].y;
      F[k].ankle[i] = l.foot.getWorldPosition(new THREE.Vector3());
      lo = Math.min(lo, ymin);
    });
    minSole[i] = lo;
  }

  // 1) grounding
  // character-space pivot speed of each foot (the swing foot moves much faster than the planted one)
  const cs = F.map(f => Float64Array.from({ length: N }, (_, i) => {
    const a = Math.max(0, i - 1), b = Math.min(N - 1, Math.max(i, 1));
    return Math.hypot(f.pivot[b].x - f.pivot[a].x, f.pivot[b].z - f.pivot[a].z) * fps / (b - a || 1);
  }));
  // 'lowest' mode: the supporting foot is the one moving slowest in character space (not simply the lowest one)
  const wv = F.map((_, k) => Float64Array.from({ length: N }, (_, i) => Math.exp(-Math.max(0, cs[k][i] - Math.min(...cs.map(c => c[i]))) / 0.25)));
  const dy = new Float64Array(N);
  if (ground === 'lowest') for (let i = 0; i < N; i++) {
    let a = 0, b = 0;
    for (let k = 0; k < F.length; k++) { a += wv[k][i] * F[k].h[i]; b += wv[k][i]; }
    dy[i] = -a / b;
  }
  else {
    const sorted = [...minSole].sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length * 0.1)];
    for (let i = 0; i < N; i++) dy[i] = Math.max(-floor, -minSole[i]);
    gaussian1D(dy, smoothGround);
    for (let i = 0; i < N; i++) dy[i] = Math.max(dy[i], -minSole[i]);   // never penetrate after smoothing
  }
  if (extraY) for (let i = 0; i < N; i++) dy[i] += extraY(times[i] / dur);

  // 2) contacts
  const motionScale = motionBone.parent ? motionBone.parent.getWorldScale(new THREE.Vector3()).x : 1;
  const origWorld = origMotion.map(p => p.clone().multiplyScalar(motionScale));
  const contact = F.map(() => new Float64Array(N)), pin = F.map(() => new Float64Array(N));
  for (let k = 0; k < F.length; k++) for (let i = 0; i < N; i++) {
    const h = F[k].h[i] + dy[i], ha = F[k].hAnkle[i] + dy[i];
    let w, wp;
    if (ground === 'lowest') {
      w = clamp01(1 - h / 0.015) * wv[k][i]; wp = clamp01(1 - ha / 0.012) * wv[k][i];
    } else {
      w = clamp01(1 - h / contactHeight); wp = clamp01(1 - ha / (contactHeight * 0.5));
      const a = i > 0 ? i - 1 : i, b = i > 0 ? i : Math.min(N - 1, 1);
      const pa = F[k].pivot[a].clone().add(origWorld[a]), pb = F[k].pivot[b].clone().add(origWorld[b]);
      const ws = clamp01(1 - Math.hypot(pb.x - pa.x, pb.z - pa.z) * fps / contactSpeed);
      w *= ws; wp *= ws;
    }
    contact[k][i] = w; pin[k][i] = wp;
  }

  // 3) root reconstruction from planted feet
  const root = [new THREE.Vector3(origWorld[0].x, 0, origWorld[0].z)];
  for (let i = 1; i < N; i++) {
    const orig = new THREE.Vector3(origWorld[i].x - origWorld[i - 1].x, 0, origWorld[i].z - origWorld[i - 1].z);
    let W = 0; const d = new THREE.Vector3();
    for (let k = 0; k < F.length; k++) {
      const w = Math.min(contact[k][i], contact[k][i - 1]);
      if (w <= 0) continue;
      d.x -= (F[k].pivot[i].x - F[k].pivot[i - 1].x) * w; d.z -= (F[k].pivot[i].z - F[k].pivot[i - 1].z) * w; W += w;
    }
    let step = orig;
    if (rootFromContacts && W > 1e-3) { d.multiplyScalar(1 / W); const s = clamp01(W / 0.5); step = d.multiplyScalar(s).add(orig.multiplyScalar(1 - s)); }
    root[i] = root[i - 1].clone().add(step);
  }

  // 4) foot locking with IK, then bake
  const iks = L.map(l => { const ik = new TwoBoneIK({}); ik.root = l.upper; ik.mid = l.lower; ik.end = l.foot; return ik; });
  const locks = F.map((f, k) => {
    const out = new Array(N).fill(null);
    if (!lockFeet) return out;
    let i = 0;
    while (i < N) {
      if (pin[k][i] < 0.5) { i++; continue; }
      let j = i; const acc = new THREE.Vector3();
      while (j < N && pin[k][j] >= 0.5) { acc.add(new THREE.Vector3(f.ankle[j].x + root[j].x, f.ankle[j].y + dy[j], f.ankle[j].z + root[j].z)); j++; }
      acc.multiplyScalar(1 / (j - i));
      for (let x = Math.max(0, i - 3); x < Math.min(N, j + 3); x++) out[x] = acc;
      i = j;
    }
    return out;
  });
  const legBones = L.flatMap(l => [l.upper, l.lower, l.foot]);
  const legQ = legBones.map(() => new Float32Array(N * 4));
  const motionP = new Float32Array(N * 3), hipsP = new Float32Array(N * 3);
  const fwd = new THREE.Vector3(0, 0, 1), pole = new THREE.Vector3(), footQ = new THREE.Quaternion();
  for (let i = 0; i < N; i++) {
    posePlain(i);
    // motion bone XZ (character trajectory) and hips height
    motionBone.position.x = root[i].x / motionScale; motionBone.position.z = root[i].z / motionScale;
    const hipsParent = hipsBone.parent; hipsParent.updateWorldMatrix(true, false);
    const dLocal = new THREE.Vector3(0, dy[i], 0).applyMatrix4(new THREE.Matrix4().copy(hipsParent.matrixWorld).invert().setPosition(0, 0, 0));
    hipsBone.position.add(dLocal);
    m.updateMatrixWorld(true);
    L.forEach((l, k) => {
      const lock = locks[k][i];
      if (!lock) return;
      const w = smooth01(clamp01(pin[k][i] * 1.4 - 0.1)) * edgeRamp(locks[k], i);
      if (w <= 0.001) return;
      l.foot.getWorldQuaternion(footQ);
      pole.copy(l.lower.getWorldPosition(new THREE.Vector3())).add(fwd);
      iks[k].solveTo(lock, pole, w);
      setWorldQuaternion(l.foot, footQ);
    });
    // clearance: lift any foot that goes through the floor
    L.forEach((l, k) => {
      const lo = Math.min(...l.points.map(p => p.bone.localToWorld(v.copy(p.off)).y));
      if (lo >= -1e-4) return;
      l.foot.getWorldQuaternion(footQ);
      const target = l.foot.getWorldPosition(new THREE.Vector3()); target.y -= lo;
      pole.copy(l.lower.getWorldPosition(new THREE.Vector3())).add(fwd);
      iks[k].solveTo(target, pole, 1);
      setWorldQuaternion(l.foot, footQ);
    });
    legBones.forEach((b, j) => b.quaternion.toArray(legQ[j], i * 4));
    motionBone.position.toArray(motionP, i * 3);
    hipsBone.position.toArray(hipsP, i * 3);
  }

  const replaced = new Set([...legBones.map(b => b.name + '.quaternion'), motionBone.name + '.position', hipsBone.name + '.position']);
  const tracks = clip.tracks.filter(t => {
    const p = THREE.PropertyBinding.parseTrackName(t.name);
    const b = sk.bone(p.nodeName);
    return !(b && replaced.has(b.name + '.' + p.propertyName));
  }).map(t => t.clone());
  const T = Float32Array.from(times);
  legBones.forEach((b, j) => tracks.push(new THREE.QuaternionKeyframeTrack(`${b.name}.quaternion`, T, legQ[j])));
  tracks.push(new THREE.VectorKeyframeTrack(`${motionBone.name}.position`, T, motionP));
  if (hipsBone !== motionBone) tracks.push(new THREE.VectorKeyframeTrack(`${hipsBone.name}.position`, T, hipsP));
  const out = new THREE.AnimationClip(name, dur, tracks);
  const travel = root[N - 1].clone().sub(root[0]);
  out.userData = { ...(clip.userData || {}), speed: travel.length() / dur, grounded: true, loop };
  return { clip: out, speed: out.userData.speed, contacts: contact.map(c => Array.from(c)) };
}

/** Average root speed (m/s) of a clip: stored by groundClip/mocap, or measured from its root/hips track. */
export function clipSpeed(clip) {
  if (clip?.userData?.speed != null) return clip.userData.speed;
  const t = clip.tracks.find(t => /(^|[.:|])(root|hips)\.position$/i.test(t.name.replace(/^mixamorig/i, '')));
  if (!t) return 0;
  const n = t.values.length;
  return Math.hypot(t.values[n - 3] - t.values[0], t.values[n - 1] - t.values[2]) / (clip.duration || 1);
}

/** Copy of a model's bone hierarchy only (with intermediate transforms like an Armature node), no meshes. */
export function cloneBones(model) {
  const root = new THREE.Group(); root.scale.copy(model.scale);
  const map = new Map([[model, root]]);
  const ensure = o => {
    if (map.has(o)) return map.get(o);
    const parent = ensure(o.parent);
    const c = o.isBone ? new THREE.Bone() : new THREE.Object3D();
    c.name = o.name; c.position.copy(o.position); c.quaternion.copy(o.quaternion); c.scale.copy(o.scale);
    parent.add(c); map.set(o, c); return c;
  };
  model.traverse(o => { if (o.isBone) ensure(o); });
  return root;
}

const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth01 = x => x * x * (3 - 2 * x);
function edgeRamp(list, i) {
  let a = 0; while (a < 3 && list[i - a - 1] === list[i]) a++;
  let b = 0; while (b < 3 && list[i + b + 1] === list[i]) b++;
  return Math.min(1, (Math.min(a, b) + 1) / 3.5);
}
/** In-place zero-phase gaussian smoothing of a 1D array. */
export function gaussian1D(arr, sigma) {
  if (!(sigma > 0)) return arr;
  const r = Math.ceil(sigma * 3), k = [];
  for (let i = -r; i <= r; i++) k.push(Math.exp(-(i * i) / (2 * sigma * sigma)));
  const src = Float64Array.from(arr), n = arr.length;
  for (let i = 0; i < n; i++) {
    let s = 0, w = 0;
    for (let j = -r; j <= r; j++) { const x = i + j; if (x < 0 || x >= n) continue; s += src[x] * k[j + r]; w += k[j + r]; }
    arr[i] = s / w;
  }
  return arr;
}
