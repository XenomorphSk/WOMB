import * as THREE from 'three';
import { AnimSkeleton, ClipSampler } from './skeleton.js';
import { Pose } from './pose.js';
import { TwoBoneIK, setWorldQuaternion } from './ik.js';
import { cloneBones } from './contacts.js';

const TAU = Math.PI * 2, DEG = Math.PI / 180;
const smooth = t => t * t * (3 - 2 * t);
const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);

/**
 * Procedural gait generator driven by foot trajectories. Feet slide zero by construction: during stance the
 * planted foot moves backwards at exactly the root speed. Legs are solved with two-bone IK, the hips height comes
 * from the leg reach, and there's heel strike, foot flat, heel-off/toe roll, swing clearance and a flight phase for runs.
 *
 *   const walk = gaitClip(model, { name: 'Walk', speed: 1.4, cycle: 1.05, duty: 0.62 });
 *   const run  = gaitClip(model, { name: 'Run',  speed: 3.6, cycle: 0.7,  duty: 0.36, upperBody: runArms });
 * `upperBody` is an optional ClipBuilder-like function (b) => b.rotate(...) that adds the arms/spine/head motion.
 * Works with Mixamo-named rigs (Hips, LeftUpLeg, LeftLeg, LeftFoot, LeftToeBase...). The model faces +Z, in rest pose.
 */
export function gaitClip(model, {
  name = 'Walk', speed = 1.4, cycle = 1.0, duty = 0.6, fps = 40,
  stepWidth = 0.09, clearance = 0.07, heelStrike = 14, toeOff = 32, rollStart = 0.62,
  hipDrop = 0.03, bob = 0.025, flight = 0.0, strideOffset = 0.04, hipSway = 0.02, hipYaw = 6, hipRoll = 3,
  upperBody = null, ClipBuilder = null, debug = null,
} = {}) {
  const m = cloneBones(model);
  m.position.set(0, 0, 0); m.quaternion.identity(); m.updateMatrixWorld(true);
  const sk = new AnimSkeleton(m);
  const B = n => sk.bone(n);
  const hips = B('Hips'), root = B('Root');
  const legs = ['Left', 'Right'].map((S, k) => ({
    S, sgn: k ? -1 : 1, phase: k ? 0.5 : 0,
    upper: B(`${S}UpLeg`), lower: B(`${S}Leg`), foot: B(`${S}Foot`), toe: B(`${S}ToeBase`),
  }));
  const v3 = () => new THREE.Vector3();
  const hipRest = hips.getWorldPosition(v3());
  for (const l of legs) {
    l.ankleRest = l.foot.getWorldPosition(v3());
    l.toeRest = l.toe ? l.toe.getWorldPosition(v3()) : l.ankleRest.clone().add(new THREE.Vector3(0, -0.05, 0.12));
    l.hipJoint = l.upper.getWorldPosition(v3());
    l.legLen = l.hipJoint.distanceTo(l.lower.getWorldPosition(v3())) + l.lower.getWorldPosition(v3()).distanceTo(l.ankleRest);
    l.ankleH = l.ankleRest.y;                                                   // ankle height when the foot is flat
    l.heel = new THREE.Vector3(l.ankleRest.x, 0, l.ankleRest.z - 0.05);
    l.ik = new TwoBoneIK({}); l.ik.root = l.upper; l.ik.mid = l.lower; l.ik.end = l.foot;
    l.restFootQ = l.foot.getWorldQuaternion(new THREE.Quaternion());
  }
  const stanceLen = speed * cycle * duty;                                        // distance the planted foot travels backwards

  /** char-space ankle position and foot pitch (deg, + = toes down) for a leg at cycle time u */
  const footAt = (l, u) => {
    const p = ((u + l.phase) % 1 + 1) % 1;
    const x = l.sgn * stepWidth;
    let z, y, pitch;
    if (p < duty) {                                                              // stance
      const s = p / duty;
      z = strideOffset + stanceLen / 2 - s * stanceLen;
      y = l.ankleH; pitch = 0;
      if (s < 0.15) pitch = -heelStrike * (1 - smooth(s / 0.15));               // heel strike -> foot flat
      if (s > rollStart) pitch = toeOff * smooth((s - rollStart) / (1 - rollStart)); // heel-off, roll over the toe
    } else {                                                                     // swing
      const s = (p - duty) / (1 - duty);
      // Hermite: leave and land with the same backwards velocity as the stance foot (ground-speed matching)
      const m = -speed * cycle * (1 - duty), s2 = s * s, s3 = s2 * s;
      z = (2 * s3 - 3 * s2 + 1) * (strideOffset - stanceLen / 2) + (s3 - 2 * s2 + s) * m + (-2 * s3 + 3 * s2) * (strideOffset + stanceLen / 2) + (s3 - s2) * m;
      y = l.ankleH + clearance * Math.sin(Math.PI * Math.min(1, s * 1.1)) ** 1.3;
      pitch = toeOff * (1 - smooth(clamp01(s / 0.35))) - heelStrike * smooth(clamp01((s - 0.55) / 0.45));
    }
    // rotate the foot about the right contact point (toe while rolling, heel while striking)
    const ankle = new THREE.Vector3(x, y, z);
    if (pitch > 0) {
      const toeOffset = new THREE.Vector3(0, l.toeRest.y - l.ankleRest.y, l.toeRest.z - l.ankleRest.z);
      const toe = ankle.clone().add(toeOffset); toe.y = Math.max(toe.y, l.toeRest.y + (y - l.ankleH));
      ankle.copy(toe).sub(toeOffset.applyAxisAngle(new THREE.Vector3(1, 0, 0), pitch * DEG));
    } else if (pitch < 0) {
      const heelOffset = new THREE.Vector3(0, -l.ankleH, l.heel.z - l.ankleRest.z);
      const heel = ankle.clone().add(heelOffset);
      ankle.copy(heel).sub(heelOffset.applyAxisAngle(new THREE.Vector3(1, 0, 0), pitch * DEG));
    }
    return { ankle, pitch, stance: p < duty };
  };

  // base clip: upper body + hips rotation (legs are overwritten by IK)
  if (!ClipBuilder) throw new Error('gaitClip needs ClipBuilder');
  const b = new ClipBuilder(name, cycle, { loop: true, fps });
  b.rotate('Hips', u => [2, -hipYaw * Math.cos(u * TAU), hipRoll * Math.cos(TAU * (u - duty / 2)) * 0.5]);
  if (upperBody) upperBody(b);
  const base = b.build(sk);
  const sampler = new ClipSampler(base, sk);

  const N = Math.round(cycle * fps) + 1;
  const times = Float32Array.from({ length: N }, (_, i) => (i / (N - 1)) * cycle);
  const pose = new Pose(sk.n);
  const legBones = legs.flatMap(l => [l.upper, l.lower, l.foot]);
  const legQ = legBones.map(() => new Float32Array(N * 4));
  const hipsP = new Float32Array(N * 3), rootP = new Float32Array(N * 3);
  const fwd = new THREE.Vector3(0, 0, 1), xAxis = new THREE.Vector3(1, 0, 0);
  for (let i = 0; i < N; i++) {
    const u = times[i] / cycle;
    sampler.sample(times[i], pose); sk.apply(pose);
    const feet = legs.map(l => footAt(l, u));
    // hips: bob (lowest at mid-stance), sway over the support foot, flight lift, clamped by leg reach
    const bobY = -bob * Math.cos(TAU * 2 * (u - duty / 2));
    const fph = ((u % 0.5) - duty) / (0.5 - duty);
    const flightY = flight > 0 && duty < 0.5 && fph >= 0 && fph <= 1 ? flight * Math.sin(Math.PI * fph) : 0;
    let hy = hipRest.y - hipDrop + bobY + flightY;
    const hx = hipSway * Math.cos(TAU * (u - duty / 2));
    for (const [k, l] of legs.entries()) {
      const a = feet[k].ankle;
      const dx = (l.hipJoint.x - hipRest.x + hx) - a.x, dz = 0 - a.z;
      const reach = l.legLen * 0.995;
      const maxY = a.y + Math.sqrt(Math.max(0, reach * reach - dx * dx - dz * dz)) - (l.hipJoint.y - hipRest.y);
      hy = Math.min(hy, maxY);
    }
    hips.position.copy(hips.parent.worldToLocal(new THREE.Vector3(hipRest.x + hx, hy, hipRest.z)));
    m.updateMatrixWorld(true);
    legs.forEach((l, k) => {
      const f = feet[k];
      const pole = l.lower.getWorldPosition(v3()).add(fwd);
      l.ik.solveTo(f.ankle, pole, 1);
      setWorldQuaternion(l.foot, new THREE.Quaternion().setFromAxisAngle(xAxis, f.pitch * DEG).multiply(l.restFootQ));
      if (debug) debug.push({ i, k, target: f.ankle.clone(), got: l.foot.getWorldPosition(v3()), hy });
    });
    legBones.forEach((bn, j) => bn.quaternion.toArray(legQ[j], i * 4));
    hips.position.toArray(hipsP, i * 3);
    rootP[i * 3 + 2] = speed * times[i];
    if (!root) {                                    // rigs without a Root bone: root motion lives in the hips
      const w = hips.parent.localToWorld(hips.position.clone()); w.z += speed * times[i];
      hips.parent.worldToLocal(w).toArray(hipsP, i * 3);
    }  }
  const replaced = new Set([...legBones.map(x => x.name + '.quaternion'), hips.name + '.position', root?.name + '.position']);
  const tracks = base.tracks.filter(t => !replaced.has(t.name));
  legBones.forEach((bn, j) => tracks.push(new THREE.QuaternionKeyframeTrack(`${bn.name}.quaternion`, times, legQ[j])));
  tracks.push(new THREE.VectorKeyframeTrack(`${hips.name}.position`, times, hipsP));
  if (root) tracks.push(new THREE.VectorKeyframeTrack(`${root.name}.position`, times, rootP));
  const clip = new THREE.AnimationClip(name, cycle, tracks);
  clip.userData = { speed, grounded: true, loop: true, footsteps: [{ at: 0, name: 'footstep', data: { foot: 'L' } }, { at: 0.5, name: 'footstep', data: { foot: 'R' } }] };
  return clip;
}
