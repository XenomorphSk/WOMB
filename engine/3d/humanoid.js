import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ClipBuilder } from '../anim/clipbuilder.js';
import { AnimSkeleton } from '../anim/skeleton.js';
import { groundClip } from '../anim/contacts.js';
import { gaitClip } from '../anim/gait.js';

/**
 * Procedural humanoid mannequin with a Mixamo-compatible skeleton (Root, Hips, Spine, Spine1, Spine2, Neck, Head,
 * Left/Right Shoulder, Arm, ForeArm, Hand, UpLeg, Leg, Foot, ToeBase) + a ponytail chain (Hair1..Hair4) for spring bones.
 * Faces +Z, T-pose rest with identity bone rotations, ~1.75 m tall.
 *
 *   const hero = new Humanoid({ color: '#d9d4cc', accent: '#e4577c' });
 *   const anim = new Animator(hero, { clips: Humanoid.clips(hero), rootMotion: true });
 * Mixamo / other humanoid clips can be retargeted onto it with retargetClip().
 */
export class Humanoid extends THREE.Group {
  constructor({ color = '#d8d3cb', accent = '#e4577c', dark = '#1b1822', scale = 1, hair = true, castShadow = true } = {}) {
    super();
    this.name = 'Humanoid';
    const B = {};
    const bone = (name, parent, x, y, z) => { const b = new THREE.Bone(); b.name = name; b.position.set(x, y, z); (parent ? B[parent] : this).add(b); B[name] = b; return b; };
    bone('Root', null, 0, 0, 0);
    bone('Hips', 'Root', 0, 0.95, 0);
    bone('Spine', 'Hips', 0, 0.1, 0);
    bone('Spine1', 'Spine', 0, 0.12, 0);
    bone('Spine2', 'Spine1', 0, 0.12, 0);
    bone('Neck', 'Spine2', 0, 0.17, 0);
    bone('Head', 'Neck', 0, 0.08, 0);
    bone('HeadTop_End', 'Head', 0, 0.22, 0);
    if (hair) {
      bone('Hair1', 'Head', 0, 0.15, -0.11);
      bone('Hair2', 'Hair1', 0, -0.07, -0.05);
      bone('Hair3', 'Hair2', 0, -0.09, -0.02);
      bone('Hair4', 'Hair3', 0, -0.09, 0);
    }
    for (const [S, s] of [['Left', 1], ['Right', -1]]) {
      bone(`${S}Shoulder`, 'Spine2', 0.06 * s, 0.13, 0);
      bone(`${S}Arm`, `${S}Shoulder`, 0.12 * s, 0, 0);
      bone(`${S}ForeArm`, `${S}Arm`, 0.28 * s, 0, 0);
      bone(`${S}Hand`, `${S}ForeArm`, 0.25 * s, 0, 0);
      bone(`${S}HandEnd`, `${S}Hand`, 0.11 * s, 0, 0);
      bone(`${S}UpLeg`, 'Hips', 0.1 * s, -0.05, 0);
      bone(`${S}Leg`, `${S}UpLeg`, 0, -0.42, 0);
      bone(`${S}Foot`, `${S}Leg`, 0, -0.4, 0);
      bone(`${S}ToeBase`, `${S}Foot`, 0, -0.05, 0.12);
      bone(`${S}Toe_End`, `${S}ToeBase`, 0, 0, 0.07);
    }
    this.bonesByName = B;
    this.updateMatrixWorld(true);
    const bones = []; B.Root.traverse(o => o.isBone && bones.push(o));
    const index = new Map(bones.map((b, i) => [b.name, i]));
    const wp = n => B[n].getWorldPosition(new THREE.Vector3());

    const parts = { body: [], accent: [], dark: [] };
    const add = (mat, geo, b0, b1 = null) => parts[mat].push(skin(geo, index.get(b0), b1 ? index.get(b1) : null));
    // capsule from a to b, skinned to bone (blending into `next` near the end for smooth joints)
    const limb = (mat, from, to, r, b, next = null, prev = null) => {
      const a = wp(from), c = wp(to), len = a.distanceTo(c);
      const g = new THREE.CapsuleGeometry(r, Math.max(0.001, len - r * 0.6), 6, 14);
      orient(g, a, c);
      parts[mat].push(skinBlend(g, a, c, index.get(b), next ? index.get(next) : null, prev ? index.get(prev) : null));
    };
    const ball = (mat, at, r, b, offset = [0, 0, 0], sx = 1, sy = 1, sz = 1) => {
      const g = new THREE.SphereGeometry(r, 20, 14); g.scale(sx, sy, sz);
      const p = wp(at).add(new THREE.Vector3(...offset)); g.translate(p.x, p.y, p.z); add(mat, g, b);
    };
    const box = (mat, w, h, d, center, b, r = 0.02) => {
      const g = roundedBox(w, h, d, r); g.translate(center.x, center.y, center.z); add(mat, g, b);
    };
    // torso
    ball('body', 'Hips', 0.16, 'Hips', [0, 0.02, 0], 1.0, 0.75, 0.75);
    limb('body', 'Spine', 'Spine1', 0.13, 'Spine', 'Spine1', 'Hips');
    ball('body', 'Spine2', 0.17, 'Spine2', [0, 0.02, 0.01], 1.05, 0.95, 0.72);
    ball('accent', 'Spine1', 0.12, 'Spine1', [0, 0.04, 0.05], 0.9, 0.7, 0.6);
    limb('dark', 'Neck', 'Head', 0.05, 'Neck', 'Head');
    // head
    ball('body', 'Head', 0.12, 'Head', [0, 0.1, 0], 0.92, 1.08, 1);
    ball('dark', 'Head', 0.085, 'Head', [0, 0.11, 0.065], 1.15, 0.55, 0.6);     // visor
    ball('accent', 'Head', 0.03, 'Head', [0, 0.235, -0.02]);                    // crest
    if (hair) {
      limb('accent', 'Hair1', 'Hair2', 0.035, 'Hair1');
      limb('accent', 'Hair2', 'Hair3', 0.032, 'Hair2');
      limb('accent', 'Hair3', 'Hair4', 0.027, 'Hair3');
      ball('accent', 'Hair4', 0.024, 'Hair4');
    }
    for (const S of ['Left', 'Right']) {
      ball('accent', `${S}Arm`, 0.065, `${S}Arm`);
      limb('body', `${S}Arm`, `${S}ForeArm`, 0.052, `${S}Arm`, `${S}ForeArm`, `${S}Shoulder`);
      ball('dark', `${S}ForeArm`, 0.048, `${S}ForeArm`);
      limb('body', `${S}ForeArm`, `${S}Hand`, 0.045, `${S}ForeArm`, `${S}Hand`, `${S}Arm`);
      const h0 = wp(`${S}Hand`), h1 = wp(`${S}HandEnd`);
      box('dark', Math.abs(h1.x - h0.x) + 0.02, 0.035, 0.085, h0.clone().lerp(h1, 0.5), `${S}Hand`);
      ball('accent', `${S}UpLeg`, 0.08, `${S}UpLeg`);
      limb('body', `${S}UpLeg`, `${S}Leg`, 0.075, `${S}UpLeg`, `${S}Leg`, 'Hips');
      ball('dark', `${S}Leg`, 0.06, `${S}Leg`);
      limb('body', `${S}Leg`, `${S}Foot`, 0.06, `${S}Leg`, `${S}Foot`, `${S}UpLeg`);
      const f = wp(`${S}Foot`), t = wp(`${S}Toe_End`);
      box('dark', 0.1, 0.07, t.z - f.z + 0.07, new THREE.Vector3(f.x, 0.04, (f.z + t.z) / 2 - 0.01), `${S}Foot`, 0.03);
    }

    this.skeleton = new THREE.Skeleton(bones);
    const mats = {
      body: new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.05 }),
      accent: new THREE.MeshStandardMaterial({ color: accent, roughness: 0.35, metalness: 0.1, emissive: accent, emissiveIntensity: 0.15 }),
      dark: new THREE.MeshStandardMaterial({ color: dark, roughness: 0.25, metalness: 0.4 }),
    };
    this.materials = mats;
    this.meshes = [];
    for (const [k, list] of Object.entries(parts)) {
      if (!list.length) continue;
      const mesh = new THREE.SkinnedMesh(mergeGeometries(list), mats[k]);
      mesh.name = `Humanoid_${k}`;
      mesh.castShadow = castShadow; mesh.receiveShadow = true; mesh.frustumCulled = false;
      mesh.bind(this.skeleton);
      this.add(mesh); this.meshes.push(mesh);
    }
    this.scale.setScalar(scale);
  }

  /** The built-in procedural clip library (see Humanoid.clips). */
  static clips(target) { return humanoidClips(target); }
}

// ---------------------------------------------------------------- geometry helpers
function orient(g, a, b) {
  const dir = new THREE.Vector3().subVectors(b, a), len = dir.length();
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()));
  const mid = a.clone().add(b).multiplyScalar(0.5); g.translate(mid.x, mid.y, mid.z);
  return len;
}
function skin(g, b0, b1 = null) {
  const n = g.attributes.position.count, si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) { si[i * 4] = b0; sw[i * 4] = 1; if (b1 !== null) { si[i * 4 + 1] = b1; } }
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4)); g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
  return g;
}
/** Skin a limb to its bone, blending 50/50 with the next/previous bone near the joints for smooth bends. */
function skinBlend(g, a, c, b, next, prev) {
  const pos = g.attributes.position, n = pos.count, si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
  const ax = new THREE.Vector3().subVectors(c, a), L2 = ax.lengthSq(), v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(pos, i).sub(a);
    const t = v.dot(ax) / L2;
    let wn = next !== null ? smooth(0.78, 1.08, t) * 0.5 : 0;
    let wp = prev !== null ? (1 - smooth(-0.08, 0.22, t)) * 0.5 : 0;
    si[i * 4] = b; si[i * 4 + 1] = next ?? b; si[i * 4 + 2] = prev ?? b;
    sw[i * 4] = 1 - wn - wp; sw[i * 4 + 1] = wn; sw[i * 4 + 2] = wp;
  }
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4)); g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
  return g;
}
const smooth = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
function roundedBox(w, h, d, r) {
  const g = new THREE.BoxGeometry(w, h, d, 3, 3, 3);
  const p = g.attributes.position, v = new THREE.Vector3(), hw = w / 2 - r, hh = h / 2 - r, hd = d / 2 - r;
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const c = new THREE.Vector3(Math.max(-hw, Math.min(hw, v.x)), Math.max(-hh, Math.min(hh, v.y)), Math.max(-hd, Math.min(hd, v.z)));
    const dlt = v.clone().sub(c); if (dlt.lengthSq() > 0) v.copy(c.add(dlt.normalize().multiplyScalar(r)));
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

// ---------------------------------------------------------------- procedural clip library
const S = Math.sin, C = Math.cos, TAU = Math.PI * 2;
const bump = (x, c, w) => { let d = ((x - c + Math.PI) % TAU + TAU) % TAU - Math.PI; return Math.exp(-(d * d) / (2 * w * w)); };
const pos = x => Math.max(0, x);

/**
 * Idle, Walk, Run, JumpStart, Fall, Land, Wave, LeanLeft, LeanRight, Crouch, Punch.
 * Walk/Run carry root motion on the Root bone (1.4 m/s and 3.6 m/s) and footstep timings are in Humanoid.footsteps.
 */
export function humanoidClips(target) {
  const sk = target instanceof AnimSkeleton ? target : new AnimSkeleton(target);
  const model = target instanceof AnimSkeleton ? target.root : target;
  const clips = [];
  // ground-contact pass: hips height from leg geometry, root motion from planted feet, IK foot locking
  const G = (clip, opts = {}) => groundClip(clip, model, opts).clip;

  // ---- locomotion: foot-trajectory gait (zero foot sliding by construction) + expressive upper body
  const upper = o => bb => {
    const c = u => Math.cos(u * TAU);
    for (const [side, sgn] of [['Left', 1], ['Right', -1]]) {
      bb.rotate(`${side}Arm`, u => [sgn * o.armSwing * c(u) - o.armFwd, 0, -sgn * o.armDown]);
      bb.rotate(`${side}ForeArm`, u => [0, -sgn * (o.elbow + o.elbowSwing * pos(-sgn * c(u))), 0]);
      bb.rotate(`${side}Hand`, () => [0, 0, -sgn * 8]);
      bb.rotate(`${side}Shoulder`, u => [0, -sgn * 3 * c(u), 0]);
    }
    for (const sp of ['Spine', 'Spine1', 'Spine2']) bb.rotate(sp, u => [o.lean / 3 + o.breath * C(TAU * 2 * u), o.counter * c(u), 0]);
    bb.rotate('Neck', () => [-o.lean * 0.4, 0, 0]);
    bb.rotate('Head', u => [-o.lean * 0.3 + o.headBob * C(TAU * 2 * u), -o.counter * 1.5 * c(u), 0]);
  };
  clips.push(gaitClip(model, {
    name: 'Walk', speed: 1.4, cycle: 0.98, duty: 0.6, clearance: 0.06, bob: 0.016, hipDrop: 0.03, strideOffset: -0.02, rollStart: 0.5, ClipBuilder,
    upperBody: upper({ armSwing: 18, armFwd: 4, armDown: 74, elbow: 14, elbowSwing: 12, lean: 4, breath: 0.6, counter: 3, headBob: 1 }),
  }));
  clips.push(gaitClip(model, {
    name: 'Run', speed: 3.6, cycle: 0.66, duty: 0.32, clearance: 0.2, bob: 0.025, flight: 0.06, hipDrop: 0.035, heelStrike: 4, toeOff: 40,
    stepWidth: 0.06, strideOffset: -0.12, rollStart: 0.4, hipYaw: 9, hipRoll: 4, ClipBuilder,
    upperBody: upper({ armSwing: 40, armFwd: 12, armDown: 66, elbow: 80, elbowSwing: 15, lean: 12, breath: 1.2, counter: 5, headBob: 2 }),
  }));

  // ---- idle (breathing, weight shift, glance around)
  clips.push(G(new ClipBuilder('Idle', 4, { loop: true })
    .move('Hips', u => [0.012 * S(u * TAU), -0.012 + 0.004 * S(u * TAU * 2), 0])
    .rotate('Hips', u => [0, 2 * S(u * TAU), -1.2 * S(u * TAU)])
    .rotate('Spine', u => [1 + 1.2 * S(u * TAU * 2), -1 * S(u * TAU), 0.6 * S(u * TAU)])
    .rotate('Spine1', u => [0.8 * S(u * TAU * 2 - 0.4), 0, 0.4 * S(u * TAU)])
    .rotate('Spine2', u => [1.4 * S(u * TAU * 2 - 0.8), 0, 0])
    .rotate('Head', u => [-2 + 2 * S(u * TAU * 2 - 1), 12 * S(u * TAU) * smoothPulse(u), 0])
    .rotate('LeftShoulder', u => [0, 0, 1.5 * S(u * TAU * 2 - 1)])
    .rotate('RightShoulder', u => [0, 0, -1.5 * S(u * TAU * 2 - 1)])
    .rotate('LeftArm', u => [-4, 0, -76 + 1.5 * S(u * TAU * 2 - 1.2)])
    .rotate('RightArm', u => [-4, 0, 76 - 1.5 * S(u * TAU * 2 - 1.2)])
    .rotate('LeftForeArm', u => [0, -14, 0]).rotate('RightForeArm', u => [0, 14, 0])
    .rotate('LeftHand', u => [0, 0, -6]).rotate('RightHand', u => [0, 0, 6])
    .rotate('LeftUpLeg', u => [-3, -4, 2]).rotate('RightUpLeg', u => [-2, 4, -2])
    .rotate('LeftLeg', u => [6 + 2 * S(u * TAU), 0, 0]).rotate('RightLeg', u => [5 - 2 * S(u * TAU), 0, 0])
    .rotate('LeftFoot', u => [-3 - 2 * S(u * TAU), 4, 0]).rotate('RightFoot', u => [-3 + 2 * S(u * TAU), -4, 0])
    .move('Root', () => [0, 0, 0])
    .build(sk), {}));

  // ---- jump set
  clips.push(G(new ClipBuilder('JumpStart', 0.28, { loop: false })
    .moveKeys('Hips', [[0, [0, -0.12, 0]], [0.6, [0, -0.02, 0.02]], [1, [0, 0.03, 0.02]]])
    .keys('LeftUpLeg', [[0, [-50, 0, 0]], [1, [-15, 0, 0]]]).keys('RightUpLeg', [[0, [-45, 0, 0]], [1, [5, 0, 0]]])
    .keys('LeftLeg', [[0, [80, 0, 0]], [1, [25, 0, 0]]]).keys('RightLeg', [[0, [75, 0, 0]], [1, [10, 0, 0]]])
    .keys('LeftFoot', [[0, [-30, 0, 0]], [1, [20, 0, 0]]]).keys('RightFoot', [[0, [-30, 0, 0]], [1, [30, 0, 0]]])
    .keys('Spine', [[0, [18, 0, 0]], [1, [-4, 0, 0]]])
    .move('Root', () => [0, 0, 0])
    .rotate('LeftArm', u => [30 - 110 * u, 0, -60]).rotate('RightArm', u => [30 - 110 * u, 0, 60])
    .build(sk), { loop: false }));
  clips.push(new ClipBuilder('Fall', 0.9, { loop: true })
    .rotate('LeftUpLeg', u => [-40 + 6 * S(u * TAU), 0, 3]).rotate('LeftLeg', u => [60 + 8 * S(u * TAU), 0, 0]).rotate('LeftFoot', () => [15, 0, 0])
    .rotate('RightUpLeg', u => [-12 - 6 * S(u * TAU), 0, -3]).rotate('RightLeg', u => [35 - 8 * S(u * TAU), 0, 0]).rotate('RightFoot', () => [20, 0, 0])
    .rotate('LeftArm', u => [-25, 0, -35 + 8 * S(u * TAU)]).rotate('RightArm', u => [-25, 0, 35 - 8 * S(u * TAU + 1)])
    .rotate('LeftForeArm', () => [0, -30, 0]).rotate('RightForeArm', () => [0, 30, 0])
    .rotate('Spine', u => [-4 + 2 * S(u * TAU), 0, 0]).rotate('Head', () => [-6, 0, 0])
    .move('Hips', () => [0, 0, 0]).move('Root', () => [0, 0, 0])
    .build(sk));
  clips.push(G(new ClipBuilder('Land', 0.45, { loop: false })
    .moveKeys('Hips', [[0, [0, -0.02, 0]], [0.25, [0, -0.2, 0.02], 'smooth'], [1, [0, -0.012, 0], 'smooth']])
    .keys('LeftUpLeg', [[0, [-25, 0, 0]], [0.25, [-60, 0, 0]], [1, [-3, 0, 0]]]).keys('RightUpLeg', [[0, [-15, 0, 0]], [0.25, [-55, 0, 0]], [1, [-2, 0, 0]]])
    .keys('LeftLeg', [[0, [30, 0, 0]], [0.25, [100, 0, 0]], [1, [6, 0, 0]]]).keys('RightLeg', [[0, [25, 0, 0]], [0.25, [95, 0, 0]], [1, [5, 0, 0]]])
    .keys('LeftFoot', [[0, [0, 0, 0]], [0.25, [-40, 0, 0]], [1, [-3, 0, 0]]]).keys('RightFoot', [[0, [0, 0, 0]], [0.25, [-40, 0, 0]], [1, [-3, 0, 0]]])
    .keys('Spine', [[0, [5, 0, 0]], [0.3, [25, 0, 0]], [1, [1, 0, 0]]]).keys('Head', [[0, [0, 0, 0]], [0.3, [-15, 0, 0]], [1, [-2, 0, 0]]])
    .keys('LeftArm', [[0, [-30, 0, -40]], [0.3, [-20, 0, -55]], [1, [-4, 0, -76]]]).keys('RightArm', [[0, [-30, 0, 40]], [0.3, [-20, 0, 55]], [1, [-4, 0, 76]]])
    .rotate('LeftForeArm', () => [0, -20, 0]).rotate('RightForeArm', () => [0, 20, 0])
    .move('Root', () => [0, 0, 0])
    .build(sk), { loop: false }));

  // ---- upper-body actions (use as masked layers)
  clips.push(new ClipBuilder('Wave', 1.6, { loop: true })
    .rotate('RightShoulder', () => [0, 0, -12])
    .rotate('RightArm', u => [0, 25, -25 + 4 * S(u * TAU)])
    .rotate('RightForeArm', u => [0, 10, -62 + 20 * S(u * TAU * 2)])
    .rotate('RightHand', u => [0, 0, -10 + 14 * S(u * TAU * 2 - 0.6)])
    .rotate('Spine2', () => [0, -4, 3]).rotate('Head', u => [0, -6, -6])
    .build(sk));
  clips.push(new ClipBuilder('Punch', 0.55, { loop: false })
    .keys('Spine1', [[0, [0, 0, 0]], [0.3, [0, -35, 0]], [0.5, [5, 30, 0], 'linear'], [1, [0, 0, 0]]])
    .keys('RightArm', [[0, [-10, 0, 74]], [0.3, [-10, 30, 60]], [0.5, [-85, -5, 5], 'linear'], [1, [-10, 0, 74]]])
    .keys('RightForeArm', [[0, [0, 20, 0]], [0.3, [0, 120, 0]], [0.5, [0, 5, 0], 'linear'], [1, [0, 20, 0]]])
    .keys('LeftArm', [[0, [-10, 0, -74]], [0.3, [-60, 0, -60]], [0.5, [-30, 0, -70]], [1, [-10, 0, -74]]])
    .keys('LeftForeArm', [[0, [0, -20, 0]], [0.3, [0, -120, 0]], [1, [0, -20, 0]]])
    .build(sk));
  clips.push(G(new ClipBuilder('Crouch', 1.5, { loop: true })
    .move('Hips', u => [0, -0.32 + 0.006 * S(u * TAU), 0.02])
    .rotate('LeftUpLeg', () => [-70, -6, 4]).rotate('RightUpLeg', () => [-70, 6, -4])
    .rotate('LeftLeg', () => [110, 0, 0]).rotate('RightLeg', () => [110, 0, 0])
    .rotate('LeftFoot', () => [-40, 0, 0]).rotate('RightFoot', () => [-40, 0, 0])
    .rotate('Spine', u => [22 + S(u * TAU), 0, 0]).rotate('Head', () => [-18, 0, 0])
    .rotate('LeftArm', () => [-30, 0, -70]).rotate('RightArm', () => [-30, 0, 70])
    .rotate('LeftForeArm', () => [0, -40, 0]).rotate('RightForeArm', () => [0, 40, 0])
    .move('Root', () => [0, 0, 0])
    .build(sk), {}));

  // ---- additive leans (use with additive: 'rest')
  const lean = (name, s) => new ClipBuilder(name, 1, { loop: true })
    .rotate('Hips', () => [0, 0, -3 * s]).rotate('Spine', () => [0, 0, -6 * s]).rotate('Spine1', () => [0, 0, -5 * s]).rotate('Spine2', () => [0, 0, -4 * s])
    .rotate('Head', () => [0, 0, 8 * s]).rotate('LeftArm', () => [0, 0, 6 * s]).rotate('RightArm', () => [0, 0, 6 * s])
    .build(sk);
  clips.push(lean('LeanLeft', 1), lean('LeanRight', -1));
  return clips;
}
const smoothPulse = u => 0.5 - 0.5 * C(u * TAU);

/** Footstep event timings (normalised) for the procedural cycles. */
Humanoid.footsteps = [{ at: 0.0, name: 'footstep', data: { foot: 'L' } }, { at: 0.5, name: 'footstep', data: { foot: 'R' } }];
