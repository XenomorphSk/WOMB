import * as THREE from 'three';

const V = () => new THREE.Vector3();
const _a = V(), _b = V(), _c = V(), _t = V(), _p = V(), _ac = V(), _ab = V(), _at = V(), _ax0 = V(), _ax1 = V(), _u = V(), _v1 = V(), _v2 = V(), _tmp = V();
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _qw = new THREE.Quaternion(), _qp = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

const clamp1 = x => Math.max(-1, Math.min(1, x));
function resolveBone(animator, b) { if (!b) return null; if (b.isObject3D) return b; const o = animator?.bone(b); if (!o) throw new Error(`[womb] IK: osso não encontrado: ${b}`); return o; }
function toWorld(target, out) {
  if (!target) return null;
  if (target.isVector3) return out.copy(target);
  if (target.isObject3D) return target.getWorldPosition(out);
  if (Array.isArray(target)) return out.fromArray(target);
  return out.set(target.x, target.y, target.z);
}
/** Set a bone's world rotation (keeps its parent). */
export function setWorldQuaternion(bone, qWorld) {
  if (bone.parent) { bone.parent.getWorldQuaternion(_qp); bone.quaternion.copy(_qp.invert().multiply(qWorld)); }
  else bone.quaternion.copy(qWorld);
  bone.updateMatrixWorld(true);
}
function rotateWorld(bone, qDelta) { bone.getWorldQuaternion(_qw); setWorldQuaternion(bone, _q2.copy(qDelta).multiply(_qw)); }

/**
 * Analytic two-bone IK (arms, legs). Keeps the bend plane (or follows `pole`).
 *   const handIK = new TwoBoneIK({ root: 'RightArm', mid: 'RightForeArm', end: 'RightHand', target: doorHandle, pole: elbowHint, weight: 1 });
 *   animator.addPost(handIK);   handIK.weight = 0..1 (fade it in/out)
 * target / pole: Vector3 (world), Object3D or [x,y,z]. `matchRotation: true` copies the target's world rotation to the end bone.
 */
export class TwoBoneIK {
  constructor({ root, mid, end, target = null, pole = null, weight = 1, matchRotation = false, softness = 0.0 } = {}) {
    Object.assign(this, { rootName: root, midName: mid, endName: end, target, pole, weight, matchRotation, softness });
    this.enabled = true;
  }
  init(animator) {
    this.root = resolveBone(animator, this.rootName); this.mid = resolveBone(animator, this.midName); this.end = resolveBone(animator, this.endName);
  }
  solve() {
    if (this.weight <= 0 || !this.target) return;
    const t = toWorld(this.target, _t);
    this.solveTo(t, this.pole ? toWorld(this.pole, _p) : null, this.weight);
    if (this.matchRotation && this.target.isObject3D) { this.target.getWorldQuaternion(_q); this.end.getWorldQuaternion(_qw); setWorldQuaternion(this.end, _qw.slerp(_q, this.weight)); }
  }
  /** Solve towards a world position (used by FootIK). */
  solveTo(target, pole, weight = 1) {
    const { root, mid, end } = this;
    const q0 = root.quaternion.clone(), q1 = mid.quaternion.clone();
    root.getWorldPosition(_a); mid.getWorldPosition(_b); end.getWorldPosition(_c);
    const lab = _b.distanceTo(_a), lcb = _b.distanceTo(_c);
    const maxLen = (lab + lcb) * (1 - 1e-4 - this.softness * 0.02);
    const lat = Math.max(1e-4, Math.min(_tmp.subVectors(target, _a).length(), maxLen));

    _ac.subVectors(_c, _a).normalize(); _ab.subVectors(_b, _a).normalize(); _at.subVectors(target, _a).normalize();
    const ac_ab_0 = Math.acos(clamp1(_ac.dot(_ab)));
    const ba_bc_0 = Math.acos(clamp1(_v1.subVectors(_a, _b).normalize().dot(_v2.subVectors(_c, _b).normalize())));
    const ac_at_0 = Math.acos(clamp1(_ac.dot(_at)));
    const ac_ab_1 = Math.acos(clamp1((lcb * lcb - lab * lab - lat * lat) / (-2 * lab * lat)));
    const ba_bc_1 = Math.acos(clamp1((lat * lat - lab * lab - lcb * lcb) / (-2 * lab * lcb)));

    _ax0.crossVectors(_ac, _ab);
    if (_ax0.lengthSq() < 1e-8) {               // straight limb: derive bend plane from pole / default
      if (pole) _ax0.crossVectors(_ac, _tmp.subVectors(pole, _a)); else _ax0.set(1, 0, 0);
      if (_ax0.lengthSq() < 1e-8) _ax0.set(1, 0, 0);
    }
    _ax0.normalize();
    _ax1.crossVectors(_ac, _at);
    const hasSwing = _ax1.lengthSq() > 1e-10; if (hasSwing) _ax1.normalize();

    // 1) bend: root and mid around the plane normal (keeps the a->c direction)
    rotateWorld(root, _q.setFromAxisAngle(_ax0, ac_ab_1 - ac_ab_0));
    rotateWorld(mid, _q.setFromAxisAngle(_ax0, ba_bc_1 - ba_bc_0));
    // 2) swing: a->c onto a->target
    if (hasSwing) rotateWorld(root, _q.setFromAxisAngle(_ax1, ac_at_0));
    // 3) pole: twist the chain around a->target so the mid joint points at the pole
    if (pole) {
      mid.getWorldPosition(_b);
      _u.subVectors(target, _a).normalize();
      _v1.subVectors(_b, _a); _v1.sub(_tmp.copy(_u).multiplyScalar(_v1.dot(_u)));
      _v2.subVectors(pole, _a); _v2.sub(_tmp.copy(_u).multiplyScalar(_v2.dot(_u)));
      if (_v1.lengthSq() > 1e-8 && _v2.lengthSq() > 1e-8) {
        _v1.normalize(); _v2.normalize();
        const ang = Math.atan2(_tmp.crossVectors(_v1, _v2).dot(_u), _v1.dot(_v2));
        rotateWorld(root, _q.setFromAxisAngle(_u, ang));
      }
    }
    if (weight < 1) {
      root.quaternion.copy(q0.slerp(root.quaternion, weight)); mid.quaternion.copy(q1.slerp(mid.quaternion, weight));
      root.updateMatrixWorld(true);
    }
  }
}

/**
 * Cyclic Coordinate Descent IK for arbitrary chains (tails, tentacles, spines, cranes).
 *   new CCDIK({ chain: ['Tail1','Tail2','Tail3','Tail4'], target, iterations: 8, maxAngle: 0.4 })
 * The last bone of the chain is the effector.
 */
export class CCDIK {
  constructor({ chain, target, iterations = 10, tolerance = 0.001, maxAngle = Math.PI, weight = 1 }) { Object.assign(this, { chainNames: chain, target, iterations, tolerance, maxAngle, weight }); this.enabled = true; }
  init(animator) { this.chain = this.chainNames.map(b => resolveBone(animator, b)); }
  solve() {
    if (this.weight <= 0 || !this.target) return;
    const t = toWorld(this.target, _t), eff = this.chain[this.chain.length - 1];
    const orig = this.chain.map(b => b.quaternion.clone());
    for (let it = 0; it < this.iterations; it++) {
      for (let i = this.chain.length - 2; i >= 0; i--) {
        const j = this.chain[i];
        j.getWorldPosition(_a); eff.getWorldPosition(_c);
        _v1.subVectors(_c, _a).normalize(); _v2.subVectors(t, _a).normalize();
        let ang = Math.acos(clamp1(_v1.dot(_v2)));
        if (ang < 1e-5) continue;
        ang = Math.min(ang, this.maxAngle);
        _ax0.crossVectors(_v1, _v2).normalize();
        rotateWorld(j, _q.setFromAxisAngle(_ax0, ang));
      }
      eff.getWorldPosition(_c);
      if (_c.distanceTo(t) < this.tolerance) break;
    }
    if (this.weight < 1) { this.chain.forEach((b, i) => b.quaternion.copy(orig[i].slerp(b.quaternion, this.weight))); this.chain[0].updateMatrixWorld(true); }
  }
}

/**
 * Look-at / aim distributed along a chain (spine -> neck -> head), with angle limits and smoothing.
 *   const look = new LookAtIK({ bones: [['Spine1', 0.15], ['Spine2', 0.2], ['Neck', 0.3], ['Head', 0.6]], target: enemy, maxAngle: 80 });
 *   look.target = null  -> smoothly returns to the animation.
 * `forward` = the bone-space axis that points where the character looks; auto-detected from the model's facing (+Z) at rest.
 */
export class LookAtIK {
  constructor({ bones, target = null, maxAngle = 75, weight = 1, smoothing = 8, forward = null, modelForward = [0, 0, 1] }) {
    Object.assign(this, { boneSpec: bones, target, maxAngle: maxAngle * Math.PI / 180, weight, smoothing, forward, modelForward: new THREE.Vector3(...modelForward) });
    this.enabled = true; this._w = 0; this._dir = null;
  }
  init(animator) {
    this.model = animator.model;
    this.chain = this.boneSpec.map(s => { const [name, w] = Array.isArray(s) ? s : [s, 1 / this.boneSpec.length]; return { bone: resolveBone(animator, name), w }; });
    // forward axis of each bone in its own space, measured in the rest pose
    animator.skeleton.resetPose(); animator.model.updateMatrixWorld(true);
    const fwdWorld = this.modelForward.clone().transformDirection(this.model.matrixWorld);
    for (const c of this.chain) {
      c.bone.getWorldQuaternion(_q);
      c.fwd = this.forward ? new THREE.Vector3(...this.forward) : fwdWorld.clone().applyQuaternion(_q.invert()).normalize();
    }
  }
  solve(dt) {
    const want = this.target ? this.weight : 0;
    this._w += (want - this._w) * (1 - Math.exp(-this.smoothing * dt));
    if (this._w < 0.001) return;
    const head = this.chain[this.chain.length - 1].bone;
    if (this.target) {
      const t = toWorld(this.target, _t);
      head.getWorldPosition(_a);
      const d = _v1.subVectors(t, _a).normalize();
      // clamp relative to body facing
      const facing = _v2.copy(this.modelForward).transformDirection(this.model.matrixWorld);
      const ang = Math.acos(clamp1(d.dot(facing)));
      if (ang > this.maxAngle) { _ax0.crossVectors(facing, d).normalize(); d.copy(facing).applyAxisAngle(_ax0, this.maxAngle); }
      if (!this._dir) this._dir = d.clone(); else this._dir.lerp(d, 1 - Math.exp(-this.smoothing * dt)).normalize();
    }
    if (!this._dir) return;
    for (const c of this.chain) {
      c.bone.getWorldQuaternion(_qw);
      const cur = _v1.copy(c.fwd).applyQuaternion(_qw).normalize();
      _q.setFromUnitVectors(cur, this._dir);
      _q2.identity().slerp(_q, c.w * this._w);
      setWorldQuaternion(c.bone, _q2.multiply(_qw));
    }
  }
}

/**
 * Foot IK: plants feet on uneven ground (stairs, slopes, rocks), lowers the pelvis, aligns feet to the surface normal.
 *   const feet = new FootIK({ ground: [terrainMesh, stairs], legs: 'humanoid' });   // or legs: [{ upper, lower, foot }, ...]
 *   animator.addPost(feet);   feet.weight = grounded ? 1 : 0;
 * `ground` = array of meshes (raycast) or a function (x, z, fromY) => ({ y, normal: Vector3 }) | null.
 */
export class FootIK {
  constructor({ ground, legs = 'humanoid', pelvis = 'Hips', weight = 1, maxStepUp = 0.5, maxStepDown = 0.6, footSmoothing = 20, pelvisSmoothing = 10, alignToGround = 1, maxFootAngle = 35 } = {}) {
    Object.assign(this, { ground, legSpec: legs, pelvisName: pelvis, weight, maxStepUp, maxStepDown, footSmoothing, pelvisSmoothing, alignToGround, maxFootAngle: maxFootAngle * Math.PI / 180 });
    this.enabled = true; this._w = weight; this.pelvisOffset = 0; this.raycaster = new THREE.Raycaster();
  }
  init(animator) {
    this.model = animator.model;
    const spec = this.legSpec === 'humanoid'
      ? [{ upper: 'LeftUpLeg', lower: 'LeftLeg', foot: 'LeftFoot' }, { upper: 'RightUpLeg', lower: 'RightLeg', foot: 'RightFoot' }]
      : this.legSpec;
    this.pelvis = resolveBone(animator, this.pelvisName);
    animator.skeleton.resetPose(); this.model.updateMatrixWorld(true);
    const modelY = this.model.getWorldPosition(_a).y;
    this.legs = spec.map(l => {
      const ik = new TwoBoneIK({ root: resolveBone(animator, l.upper), mid: resolveBone(animator, l.lower), end: resolveBone(animator, l.foot) });
      ik.root = ik.rootName; ik.mid = ik.midName; ik.end = ik.endName;
      return { ik, foot: ik.end, footHeight: ik.end.getWorldPosition(_b).y - modelY, offset: 0, normal: UP.clone(), grounded: false };
    });
  }
  _query(x, z, fromY, dist) {
    if (typeof this.ground === 'function') return this.ground(x, z, fromY, dist);
    this.raycaster.set(_tmp.set(x, fromY, z), _v2.set(0, -1, 0)); this.raycaster.far = dist;
    const hit = this.raycaster.intersectObjects(this.ground, true)[0];
    if (!hit) return null;
    const n = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : UP.clone();
    return { y: hit.point.y, normal: n };
  }
  solve(dt) {
    this._w += (this.weight - this._w) * (1 - Math.exp(-10 * dt));
    if (this._w < 0.001 || !this.ground) { this.pelvisOffset = 0; return; }
    const kF = 1 - Math.exp(-this.footSmoothing * dt), kP = 1 - Math.exp(-this.pelvisSmoothing * dt);
    const modelY = this.model.getWorldPosition(_a).y;
    let minOff = 0;
    for (const leg of this.legs) {
      const p = leg.foot.getWorldPosition(_b);
      const lift = Math.max(0, p.y - modelY - leg.footHeight);
      const hit = this._query(p.x, p.z, modelY + this.maxStepUp, this.maxStepUp + this.maxStepDown);
      leg.grounded = !!hit;
      const desired = hit ? hit.y + leg.footHeight + lift - p.y : 0;
      leg.offset += (desired - leg.offset) * kF;
      if (hit) leg.normal.lerp(hit.normal, kF).normalize(); else leg.normal.lerp(UP, kF).normalize();
      minOff = Math.min(minOff, leg.offset);
    }
    this.pelvisOffset += (minOff - this.pelvisOffset) * kP;
    const w = this._w;
    // move pelvis down
    if (this.pelvis.parent) {
      this.pelvis.getWorldPosition(_c); _c.y += this.pelvisOffset * w;
      this.pelvis.position.copy(this.pelvis.parent.worldToLocal(_c));
    }
    this.pelvis.updateMatrixWorld(true);
    const fwd = _u.set(0, 0, 1).transformDirection(this.model.matrixWorld);
    for (const leg of this.legs) {
      const p = leg.foot.getWorldPosition(_b);
      const target = _t.copy(p); target.y += (leg.offset - this.pelvisOffset) * w;
      const knee = leg.ik.mid.getWorldPosition(_c);
      const pole = _p.copy(knee).addScaledVector(fwd, 1);
      leg.foot.getWorldQuaternion(_qw); const footQ = _qw.clone();
      leg.ik.solveTo(target, pole, 1);
      // align foot to ground normal
      let ang = Math.acos(clamp1(leg.normal.dot(UP)));
      _q.setFromUnitVectors(UP, leg.normal);
      if (ang > this.maxFootAngle) _q.identity().slerp(_q2.setFromUnitVectors(UP, leg.normal), this.maxFootAngle / ang);
      _q2.identity().slerp(_q, this.alignToGround * w);
      setWorldQuaternion(leg.foot, _q2.multiply(footQ));
    }
  }
}
