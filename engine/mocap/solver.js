import * as THREE from 'three';
import { AnimSkeleton } from '../anim/skeleton.js';
import { groundClip, gaussian1D } from '../anim/contacts.js';

/** MediaPipe BlazePose landmark indices (33 points). L/R = the person's left/right. */
export const LM = {
  nose: 0, leftEye: 2, rightEye: 5, leftEar: 7, rightEar: 8, mouthL: 9, mouthR: 10,
  leftShoulder: 11, rightShoulder: 12, leftElbow: 13, rightElbow: 14, leftWrist: 15, rightWrist: 16,
  leftPinky: 17, rightPinky: 18, leftIndex: 19, rightIndex: 20, leftThumb: 21, rightThumb: 22,
  leftHip: 23, rightHip: 24, leftKnee: 25, rightKnee: 26, leftAnkle: 27, rightAnkle: 28,
  leftHeel: 29, rightHeel: 30, leftFoot: 31, rightFoot: 32,
};
export const POSE_EDGES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28],
  [27, 29], [29, 31], [27, 31], [28, 30], [30, 32], [28, 32], [15, 19], [15, 17], [17, 19], [16, 20], [16, 18], [18, 20], [0, 7], [0, 8]];

const V = () => new THREE.Vector3();
const _m = new THREE.Matrix4();
/** Rotation whose X axis = x and whose XY plane contains yHint. */
function frameXY(x, yHint, out = new THREE.Quaternion()) {
  const X = x.clone().normalize(), Z = V().crossVectors(X, yHint).normalize(), Y = V().crossVectors(Z, X);
  return out.setFromRotationMatrix(_m.makeBasis(X, Y, Z));
}
/** Rotation whose X axis = x and whose XZ plane contains zHint. */
function frameXZ(x, zHint, out = new THREE.Quaternion()) {
  const X = x.clone().normalize(), Y = V().crossVectors(zHint, X).normalize(), Z = V().crossVectors(X, Y);
  return out.setFromRotationMatrix(_m.makeBasis(X, Y, Z));
}
const perp = (v, axis) => v.clone().sub(axis.clone().multiplyScalar(v.dot(axis)));
const mid = (a, b) => a.clone().add(b).multiplyScalar(0.5);

/**
 * Converts 3D body landmarks into bone rotations for any humanoid rig (Womb Humanoid, Mixamo, most T/A-pose rigs).
 * Each bone gets a frame built from the landmarks (bone direction + a bend or twist reference). It's compared with
 * the same frame measured on the rig's rest pose, so the rig's own axes and rest pose (T or A) don't matter.
 *
 *   const solver = new MocapSolver(model);           // model in rest pose
 *   solver.solve(points);                            // points: 33 THREE.Vector3 (meters, y up, facing +z = towards the camera)
 *   solver.applyTo(model)                            // pose the bones
 */
export class MocapSolver {
  constructor(model, { headPitch = 12 } = {}) {
    this.model = model;
    const sk = this.sk = new AnimSkeleton(model);
    sk.resetPose(); model.updateMatrixWorld(true);
    const b = n => sk.bone(n);
    const P = n => { const o = b(n); return o ? o.getWorldPosition(V()) : null; };
    const inv = model.matrixWorld.clone().invert();
    const Pm = n => { const p = P(n); return p ? p.applyMatrix4(inv) : null; };       // model space
    this.bones = {};
    const need = ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'LeftShoulder', 'RightShoulder', 'LeftArm', 'RightArm', 'LeftForeArm', 'RightForeArm',
      'LeftHand', 'RightHand', 'LeftUpLeg', 'RightUpLeg', 'LeftLeg', 'RightLeg', 'LeftFoot', 'RightFoot', 'LeftToeBase', 'RightToeBase'];
    for (const n of need) this.bones[n] = b(n);
    const miss = ['Hips', 'LeftArm', 'RightArm', 'LeftForeArm', 'RightForeArm', 'LeftUpLeg', 'RightUpLeg', 'LeftLeg', 'RightLeg', 'LeftFoot', 'RightFoot'].filter(n => !this.bones[n]);
    if (miss.length) throw new Error('[womb mocap] rig sem ossos humanoides: ' + miss.join(', '));
    const modelQ = model.getWorldQuaternion(new THREE.Quaternion()).invert();
    this.restWorld = {};
    for (const [n, o] of Object.entries(this.bones)) if (o) this.restWorld[n] = modelQ.clone().multiply(o.getWorldQuaternion(new THREE.Quaternion()));

    const handTip = S => { const h = this.bones[S + 'Hand']; const c = h.children.find(x => x.isBone); return c ? Pm(c.name) : Pm(S + 'Hand').add(Pm(S + 'Hand').sub(Pm(S + 'ForeArm')).multiplyScalar(0.4)); };
    const toe = S => (this.bones[S + 'ToeBase'] ? Pm(S + 'ToeBase') : Pm(S + 'Foot').add(new THREE.Vector3(0, -0.05, 0.12)));
    const chestTop = this.bones.Neck ? Pm('Neck') : mid(Pm('LeftArm'), Pm('RightArm'));
    const FWD = new THREE.Vector3(0, 0, 1), UP = new THREE.Vector3(0, 1, 0);
    const rf = {};
    rf.hips = frameXY(Pm('LeftUpLeg').sub(Pm('RightUpLeg')), chestTop.clone().sub(Pm('Hips')));
    rf.chest = frameXY(Pm('LeftArm').sub(Pm('RightArm')), chestTop.clone().sub(Pm('Hips')));
    rf.head = frameXZ(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, -Math.sin(headPitch * Math.PI / 180), Math.cos(headPitch * Math.PI / 180)));
    for (const S of ['Left', 'Right']) {
      rf[S + 'Arm'] = frameXY(Pm(S + 'ForeArm').sub(Pm(S + 'Arm')), FWD);
      rf[S + 'ForeArm'] = frameXY(Pm(S + 'Hand').sub(Pm(S + 'ForeArm')), FWD);
      rf[S + 'Hand'] = frameXY(handTip(S).sub(Pm(S + 'Hand')), FWD);
      rf[S + 'UpLeg'] = frameXY(Pm(S + 'Leg').sub(Pm(S + 'UpLeg')), FWD.clone().negate());
      rf[S + 'Leg'] = frameXY(Pm(S + 'Foot').sub(Pm(S + 'Leg')), FWD);
      rf[S + 'Foot'] = frameXY(toe(S).sub(Pm(S + 'Foot')), UP);
    }
    this.restFrames = rf;
    this.restInv = Object.fromEntries(Object.entries(rf).map(([k, q]) => [k, q.clone().invert()]));
    this.legLength = Pm('LeftUpLeg').distanceTo(Pm('LeftLeg')) + Pm('LeftLeg').distanceTo(Pm('LeftFoot'));
    this.hipHeight = Pm('Hips').y;
    this.world = {};             // solved model-space rotations per bone
    this._prevRef = {};
  }

  /** Solve bone rotations from 33 landmarks (THREE.Vector3, model space orientation). */
  solve(p) {
    const R = {}, rf = this.restFrames, ri = this.restInv;
    const delta = (k, q) => q.multiply(ri[k]);
    const hipC = mid(p[LM.leftHip], p[LM.rightHip]), shC = mid(p[LM.leftShoulder], p[LM.rightShoulder]);
    const up = shC.clone().sub(hipC);
    R.hips = delta('hips', frameXY(p[LM.leftHip].clone().sub(p[LM.rightHip]), up));
    R.chest = delta('chest', frameXY(p[LM.leftShoulder].clone().sub(p[LM.rightShoulder]), up));
    const earC = mid(p[LM.leftEar], p[LM.rightEar]);
    R.head = delta('head', frameXZ(p[LM.leftEar].clone().sub(p[LM.rightEar]), p[LM.nose].clone().sub(earC)));
    const chestFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(R.chest);
    for (const [S, s] of [['Left', 'left'], ['Right', 'right']]) {
      const sh = p[LM[s + 'Shoulder']], el = p[LM[s + 'Elbow']], wr = p[LM[s + 'Wrist']];
      const idx = p[LM[s + 'Index']], pk = p[LM[s + 'Pinky']];
      const hip = p[LM[s + 'Hip']], kn = p[LM[s + 'Knee']], an = p[LM[s + 'Ankle']], heel = p[LM[s + 'Heel']], ft = p[LM[s + 'Foot']];
      const upper = el.clone().sub(sh).normalize(), fore = wr.clone().sub(el).normalize();
      const palm = idx.clone().sub(pk);
      // upper arm: bend plane from the forearm, falls back to the chest forward when the arm is straight
      const armRef = this._stable(S + 'Arm', perp(fore, upper), perp(chestFwd, upper));
      R[S + 'Arm'] = delta(S + 'Arm', frameXY(upper, armRef));
      R[S + 'ForeArm'] = delta(S + 'ForeArm', frameXY(fore, this._stable(S + 'ForeArm', perp(palm, fore), perp(armRef, fore))));
      const handDir = mid(idx, pk).sub(wr);
      R[S + 'Hand'] = delta(S + 'Hand', frameXY(handDir, perp(palm, handDir.clone().normalize())));
      const thigh = kn.clone().sub(hip).normalize(), shin = an.clone().sub(kn).normalize();
      const footFwd = ft.clone().sub(heel);
      R[S + 'UpLeg'] = delta(S + 'UpLeg', frameXY(thigh, this._stable(S + 'UpLeg', perp(shin, thigh), perp(footFwd.clone().negate(), thigh))));
      R[S + 'Leg'] = delta(S + 'Leg', frameXY(shin, perp(footFwd, shin)));
      R[S + 'Foot'] = delta(S + 'Foot', frameXY(ft.clone().sub(an), kn.clone().sub(an)));
    }
    // distribute along the spine / neck
    const W = this.world;
    const set = (n, q) => { if (this.bones[n]) W[n] = q.clone().multiply(this.restWorld[n]); };
    set('Hips', R.hips);
    set('Spine', R.hips.clone().slerp(R.chest, 0.35));
    set('Spine1', R.hips.clone().slerp(R.chest, 0.7));
    set('Spine2', R.chest);
    set('LeftShoulder', R.chest); set('RightShoulder', R.chest);
    set('Neck', R.chest.clone().slerp(R.head, 0.45));
    set('Head', R.head);
    for (const S of ['Left', 'Right']) {
      set(S + 'Arm', R[S + 'Arm']); set(S + 'ForeArm', R[S + 'ForeArm']); set(S + 'Hand', R[S + 'Hand']);
      set(S + 'UpLeg', R[S + 'UpLeg']); set(S + 'Leg', R[S + 'Leg']); set(S + 'Foot', R[S + 'Foot']); set(S + 'ToeBase', R[S + 'Foot']);
    }
    return W;
  }
  /** Reference vector that degrades gracefully: when the primary is too short (straight limb) use the fallback. */
  _stable(key, primary, fallback) {
    const l = primary.length(), k = Math.min(1, l / 0.25);
    const r = primary.normalize().multiplyScalar(k).add(fallback.normalize().multiplyScalar(1 - k));
    const prev = this._prevRef[key];
    if (prev && r.dot(prev) < 0 && k < 0.6) r.negate();          // avoid flips near singularities
    this._prevRef[key] = r.clone();
    return r;
  }

  /** Write the solved rotations into a rig (model space -> local), parents first. */
  applyTo(model = this.model, sk = model === this.model ? this.sk : new AnimSkeleton(model)) {
    const modelQ = model.getWorldQuaternion(new THREE.Quaternion());
    for (const bone of sk.bones) {
      const name = Object.keys(this.bones).find(n => this.bones[n]?.name === bone.name);
      if (!name || !this.world[name]) continue;
      const parentW = bone.parent.getWorldQuaternion(new THREE.Quaternion());
      const w = modelQ.clone().multiply(this.world[name]);
      bone.quaternion.copy(parentW.invert().multiply(w));
      bone.updateMatrixWorld(true);
    }
  }
}

// ---------------------------------------------------------------- offline pipeline
/** MediaPipe world landmarks (y down, z away) -> Womb space (y up, subject facing +z). */
export function toWomb(l) { return new THREE.Vector3(l.x, -l.y, -l.z); }

/**
 * Turn a captured landmark sequence into a production-ready AnimationClip for a rig.
 *   frames: [{ t, world: [{x,y,z,visibility}×33], image: [{x,y,z,visibility}×33] }]   (from analyzeVideo)
 *   const { clip, info } = solveSequence(frames, humanoid, { name: 'Dance', fps: 30, loop: true });
 * Steps: gap filling → zero-lag gaussian smoothing → bone-length normalisation → per-frame rotation solve →
 * root trajectory (perspective depth from body size + image position) → facing alignment → ground-contact pass
 * (floor, contacts, root from planted feet, IK foot lock) → optional seamless loop.
 */
export function solveSequence(frames, model, {
  name = 'Mocap', fps = 30, smoothing = 1.2, rootSmoothing = 3, aspect = 16 / 9, fov = 45, rootMotion = true, alignFacing = true,
  lockFeet = true, rootFromContacts = false, loop = false, trimStart = 0, trimEnd = Infinity, minVisibility = 0.35, headPitch = 12,
} = {}) {
  // keep the timeline: interior frames without a person become fully-occluded frames (gap-filled below)
  let fr = frames.filter(f => !f || (f.t >= trimStart && f.t <= trimEnd));
  while (fr.length && !fr[0]?.world) fr.shift();
  while (fr.length && !fr[fr.length - 1]?.world) fr.pop();
  let last = null;
  fr = fr.map(f => {
    if (f?.world) return (last = f);
    const hide = l => ({ ...l, visibility: 0 });
    return { t: last.t + 1 / fps, world: last.world.map(hide), image: last.image?.map(hide), missing: true };
  });
  if (fr.length < 3) throw new Error('Poucos quadros com pessoa detectada.');
  const N = fr.length, J = 33;
  // ---- landmark tracks with gap filling
  const P = Array.from({ length: J }, () => ({ x: new Float64Array(N), y: new Float64Array(N), z: new Float64Array(N) }));
  for (let j = 0; j < J; j++) {
    const good = [];
    for (let i = 0; i < N; i++) { const l = fr[i].world[j]; if ((l.visibility ?? 1) >= minVisibility) good.push(i); }
    for (let i = 0; i < N; i++) {
      let l = fr[i].world[j];
      if ((l.visibility ?? 1) < minVisibility && good.length) {
        let a = -1, b = -1; for (const g of good) { if (g < i) a = g; else { b = g; break; } }
        const la = fr[a >= 0 ? a : b].world[j], lb = fr[b >= 0 ? b : a].world[j], t = a >= 0 && b >= 0 ? (i - a) / (b - a) : 0;
        l = { x: la.x + (lb.x - la.x) * t, y: la.y + (lb.y - la.y) * t, z: la.z + (lb.z - la.z) * t };
      }
      const v = toWomb(l); P[j].x[i] = v.x; P[j].y[i] = v.y; P[j].z[i] = v.z;
    }
    if (smoothing > 0) { median3(P[j].x); median3(P[j].y); median3(P[j].z); gaussian1D(P[j].x, smoothing); gaussian1D(P[j].y, smoothing); gaussian1D(P[j].z, smoothing); }
  }
  const pts = i => Array.from({ length: J }, (_, j) => new THREE.Vector3(P[j].x[i], P[j].y[i], P[j].z[i]));

  // ---- actor leg length (for scaling the trajectory to the rig)
  const legLens = [];
  for (let i = 0; i < N; i++) {
    const w = pts(i);
    legLens.push(w[23].distanceTo(w[25]) + w[25].distanceTo(w[27]), w[24].distanceTo(w[26]) + w[26].distanceTo(w[28]));
  }
  legLens.sort((a, b) => a - b);
  const actorLeg = legLens[legLens.length >> 1] || 0.85;

  // ---- rotations per frame
  const solver = new MocapSolver(model, { headPitch });
  const scale = solver.legLength / actorLeg;
  const names = Object.keys(solver.bones).filter(n => solver.bones[n]);
  const Q = Object.fromEntries(names.map(n => [n, []]));
  for (let i = 0; i < N; i++) { const W = solver.solve(pts(i)); for (const n of names) Q[n].push((W[n] || solver.restWorld[n]).clone()); }

  // ---- root trajectory: full-perspective translation fit (the 3D body vs its 2D projection, rotation known)
  const root = [];
  const hasImg = !!fr[0].image;
  const f = 0.5 / Math.tan((fov * Math.PI / 180) / 2);        // vertical fov -> focal length in image-height units
  let lastT = null;
  for (let i = 0; i < N; i++) {
    const T = hasImg && rootMotion ? fitTranslation(fr[i], f, aspect, minVisibility) : null;
    if (T) lastT = T;
    const t = T || lastT || [0, 0, 1];
    root.push(new THREE.Vector3(t[0], -t[1], -t[2]));          // camera (x right, y down, z forward) -> Womb
  }
  const rx = Float64Array.from(root, v => v.x), ry = Float64Array.from(root, v => v.y), rz = Float64Array.from(root, v => v.z);
  gaussian1D(rx, rootSmoothing); gaussian1D(ry, rootSmoothing * 0.6); gaussian1D(rz, rootSmoothing * 1.5);
  for (let i = 0; i < N; i++) root[i].set((rx[i] - rx[0]) * scale, (ry[i] - median(ry)) * scale, (rz[i] - rz[0]) * scale);

  // ---- facing alignment: rotate everything so the actor's average facing is +Z
  if (alignFacing) {
    let sx = 0, sz = 0;
    for (const q of Q.Hips) { const d = new THREE.Vector3(0, 0, 1).applyQuaternion(q.clone().multiply(solver.restWorld.Hips.clone().invert())); sx += d.x; sz += d.z; }
    const yaw = Math.atan2(sx, sz), fix = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -yaw);
    for (const n of names) for (const q of Q[n]) q.premultiply(fix);
    for (const r of root) r.applyQuaternion(fix);
  }

  // ---- seamless loop
  let range = [0, N - 1];
  if (loop && N > fps) range = makeLoop(Q, names, root, fps);

  // ---- bake local rotations
  const sk = new AnimSkeleton(model);
  const idx = Object.fromEntries(names.map(n => [n, sk.bones.indexOf(solver.bones[n])]));
  const [a, b] = range, M = b - a + 1;
  const times = Float32Array.from({ length: M }, (_, i) => i / fps);
  const tracks = [];
  const parentOf = n => { let p = solver.bones[n].parent; while (p && !names.some(k => solver.bones[k] === p)) p = p.parent; return names.find(k => solver.bones[k] === p) || null; };
  const baseQ = n => { // model-space rotation of the non-solved ancestors
    let p = solver.bones[n].parent; const chain = [];
    while (p && p !== model && !names.some(k => solver.bones[k] === p)) { chain.unshift(p); p = p.parent; }
    const q = new THREE.Quaternion(); for (const c of chain) q.multiply(c.quaternion); return q;
  };
  for (const n of names) {
    const vals = new Float32Array(M * 4), par = parentOf(n), bq = baseQ(n);
    let prev = null;
    for (let i = 0; i < M; i++) {
      const fi = a + i;
      const parentW = par ? Q[par][fi].clone().multiply(bq) : bq.clone();
      const local = parentW.invert().multiply(Q[n][fi]);
      if (prev && prev.dot(local) < 0) local.set(-local.x, -local.y, -local.z, -local.w);
      local.toArray(vals, i * 4); prev = local;
    }
    tracks.push(new THREE.QuaternionKeyframeTrack(`${solver.bones[n].name}.quaternion`, times, vals));
  }
  // hips / root translation
  const hips = solver.bones.Hips, rootBone = sk.bone('Root');
  const hipsRest = hips.position.clone();
  const hv = new Float32Array(M * 3), rv = new Float32Array(M * 3);
  const hipsParentScale = hips.parent ? hips.parent.getWorldScale(V()).x : 1;
  for (let i = 0; i < M; i++) {
    const r = root[a + i].clone().sub(new THREE.Vector3(root[a].x, 0, root[a].z));
    if (rootBone) { rv[i * 3] = r.x; rv[i * 3 + 2] = r.z; hv.set([hipsRest.x, hipsRest.y + r.y / hipsParentScale, hipsRest.z], i * 3); }
    else hv.set([hipsRest.x + r.x / hipsParentScale, hipsRest.y + r.y / hipsParentScale, hipsRest.z + r.z / hipsParentScale], i * 3);
  }
  tracks.push(new THREE.VectorKeyframeTrack(`${hips.name}.position`, times, hv));
  if (rootBone) tracks.push(new THREE.VectorKeyframeTrack(`${rootBone.name}.position`, times, rv));
  let clip = new THREE.AnimationClip(name, (M - 1) / fps, tracks);
  // ---- floor, contacts, root from planted feet, foot locking
  const g = groundClip(clip, model, { ground: 'auto', loop, lockFeet, rootFromContacts: rootMotion && rootFromContacts, fps, name });
  clip = g.clip;
  if (!rootMotion) stripRootXZ(clip, rootBone ? rootBone.name : hips.name);
  clip.userData = { ...clip.userData, mocap: true, loop, source: { frames: N, fps, actorLegLength: actorLeg } };
  return { clip, info: { frames: N, range, scale, speed: clip.userData.speed, contacts: g.contacts } };
}

/** Find the most similar pair of frames (pose + velocity) and crossfade so the clip loops seamlessly. */
export function makeLoop(Q, names, root, fps, { minLen = 0.6, blend = 0.25 } = {}) {
  const N = Q[names[0]].length, minF = Math.round(minLen * fps), B = Math.max(2, Math.round(blend * fps));
  const dist = (i, j) => { let d = 0; for (const n of names) d += 1 - Math.abs(Q[n][i].dot(Q[n][j])); return d; };
  let best = [0, N - 1], bestD = Infinity;
  const step = Math.max(1, Math.floor(N / 120));
  for (let i = B; i < N - minF; i += step) for (let j = i + minF; j < N; j += step) {
    const d = dist(i, j) + 0.5 * (dist(Math.max(0, i - 2), Math.max(0, j - 2)));
    const score = d - 0.0005 * (j - i);   // prefer longer loops when similar
    if (score < bestD) { bestD = score; best = [i, j]; }
  }
  const [a, b] = best;
  // crossfade the end into the frames just before the start
  for (let k = 0; k <= B; k++) {
    const f = b - B + k, src = a - B + k;
    if (f < 0 || src < 0) continue;
    const w = (k / B) ** 2 * (3 - 2 * (k / B));
    for (const n of names) Q[n][f].slerp(Q[n][src], w);
    root[f].y += (root[src].y - root[f].y) * w;
  }
  return best;
}

/**
 * Camera-space position of the hips centre. For each landmark: u·(Z + wz) = f·(X + wx), v·(Z + wz) = f·(Y + wy),
 * which is linear in (X, Y, Z): a 3x3 least-squares solve (perspective-correct, unlike a "body size" depth guess).
 */
function fitTranslation(frame, f, aspect, minVis) {
  const W = frame.world, I = frame.image;
  if (!W || !I) return null;
  const A = [0, 0, 0, 0, 0, 0, 0, 0, 0], r = [0, 0, 0];
  const add = (row, rhs, w) => { for (let a = 0; a < 3; a++) { r[a] += row[a] * rhs * w; for (let b = 0; b < 3; b++) A[a * 3 + b] += row[a] * row[b] * w; } };
  let n = 0;
  for (let j = 11; j < 33; j++) {
    if (j >= 17 && j <= 22) continue;                       // finger points are noisy
    const w = W[j], im = I[j], vis = Math.min(w.visibility ?? 1, im.visibility ?? 1);
    if (vis < minVis) continue;
    const u = (im.x - 0.5) * aspect, v = im.y - 0.5;
    add([f, 0, -u], u * w.z - f * w.x, vis);
    add([0, f, -v], v * w.z - f * w.y, vis);
    n++;
  }
  if (n < 6) return null;
  const m = new THREE.Matrix3().set(...A);
  if (Math.abs(m.determinant()) < 1e-9) return null;
  const x = new THREE.Vector3(...r).applyMatrix3(m.invert());
  return x.z > 0.2 ? [x.x, x.y, x.z] : null;
}

function stripRootXZ(clip, boneName) {
  const t = clip.tracks.find(x => x.name === `${boneName}.position`);
  if (!t) return;
  for (let i = 0; i < t.values.length; i += 3) { t.values[i] = t.values[0]; t.values[i + 2] = t.values[2]; }
  clip.userData.speed = 0;
}
function median(a) { const s = Array.from(a).sort((x, y) => x - y); return s[s.length >> 1]; }
function median3(a) { const src = Float64Array.from(a); for (let i = 1; i < a.length - 1; i++) { const x = src[i - 1], y = src[i], z = src[i + 1]; a[i] = Math.max(Math.min(x, y), Math.min(Math.max(x, y), z)); } }

/** Serialize/parse a clip as Womb's .anim.json asset (keeps userData such as speed and mocap info). */
export function clipToJSON(clip) { return { womb: 'anim', version: 1, userData: clip.userData || {}, clip: THREE.AnimationClip.toJSON(clip) }; }
export function clipFromJSON(json) {
  const c = THREE.AnimationClip.parse(json.clip || json);
  c.userData = json.userData || {};
  return c;
}
