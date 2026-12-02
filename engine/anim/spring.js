import * as THREE from 'three';

const _h = new THREE.Vector3(), _n = new THREE.Vector3(), _f = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();
const _qp = new THREE.Quaternion(), _qb = new THREE.Quaternion(), _qd = new THREE.Quaternion();

/**
 * Spring bones (VRM-style verlet): hair, ponytails, capes, tails, ears, antennas, cloth strips, jiggle.
 *   const springs = new SpringBones({
 *     chains: [{ bones: ['Hair1','Hair2','Hair3'], stiffness: 1.2, drag: 0.35, gravity: 0.6, radius: 0.03 }],
 *     colliders: [{ bone: 'Head', offset: [0, 0.08, 0], radius: 0.11 }, { bone: 'Spine2', radius: 0.15 }],
 *   });
 *   animator.addPost(springs);    // run it after IK
 *   springs.reset()  after teleporting the character.
 */
export class SpringBones {
  constructor({ chains = [], colliders = [], substep = 1 / 90, wind = null } = {}) {
    this.chainSpec = chains; this.colliderSpec = colliders; this.substep = substep; this.wind = wind; // wind: Vector3 or (time)=>Vector3
    this.enabled = true; this._acc = 0; this._time = 0;
  }
  init(animator) {
    const get = n => (n?.isObject3D ? n : animator.bone(n));
    this.joints = [];
    for (const ch of this.chainSpec) {
      const bones = ch.bones.map(get).filter(Boolean);
      bones.forEach((bone, i) => {
        const child = bones[i + 1] || bone.children.find(c => c.isBone || c.isObject3D);
        const localTail = child ? child.position.clone() : bone.position.clone().normalize().multiplyScalar(0.07);
        if (localTail.lengthSq() < 1e-10) localTail.set(0, 0.05, 0);
        this.joints.push({
          bone, axis: localTail.clone().normalize(), length: localTail.length() * worldScale(bone),
          stiffness: ch.stiffness ?? 1, drag: ch.drag ?? 0.4, gravity: ch.gravity ?? 0, gravityDir: new THREE.Vector3(...(ch.gravityDir || [0, -1, 0])),
          radius: ch.radius ?? 0.02, tail: null, prev: null, baseLocal: new THREE.Quaternion(),
        });
      });
    }
    this.colliders = this.colliderSpec.map(c => ({ bone: get(c.bone), offset: new THREE.Vector3(...(c.offset || [0, 0, 0])), radius: c.radius ?? 0.1, world: new THREE.Vector3() }));
  }
  reset() { for (const j of this.joints || []) j.tail = null; }
  solve(dt) {
    if (!this.joints) return;
    for (const j of this.joints) j.baseLocal.copy(j.bone.quaternion);   // animated pose = spring rest
    this._acc += Math.min(dt, 0.1);
    let steps = 0;
    while (this._acc >= this.substep && steps < 6) { this._step(this.substep); this._acc -= this.substep; steps++; }
    if (!steps) this._step(0, true);
  }
  _step(dt, applyOnly = false) {
    this._time += dt;
    for (const c of this.colliders) c.world.copy(c.offset).applyMatrix4(c.bone.matrixWorld);
    const wind = typeof this.wind === 'function' ? this.wind(this._time) : this.wind;
    for (const j of this.joints) {
      const b = j.bone;
      b.parent.getWorldQuaternion(_qp);
      _qb.copy(_qp).multiply(j.baseLocal);                 // world rotation the animation wants
      b.getWorldPosition(_h);
      const restDir = _d.copy(j.axis).applyQuaternion(_qb);
      if (!j.tail) { j.tail = _h.clone().addScaledVector(restDir, j.length); j.prev = j.tail.clone(); }
      if (!applyOnly) {
        _n.copy(j.tail).sub(j.prev).multiplyScalar(1 - j.drag);               // inertia
        _n.add(j.tail);
        _n.addScaledVector(restDir, j.stiffness * dt);                          // pull back to animated pose
        _n.addScaledVector(j.gravityDir, j.gravity * dt);
        if (wind) _n.addScaledVector(wind, dt);
        _n.sub(_h).normalize().multiplyScalar(j.length).add(_h);              // keep length
        for (const c of this.colliders) {                                     // sphere colliders
          const r = c.radius + j.radius, dist = _f.subVectors(_n, c.world).length();
          if (dist < r) { _n.copy(c.world).addScaledVector(_f.normalize(), r); _n.sub(_h).normalize().multiplyScalar(j.length).add(_h); }
        }
        j.prev.copy(j.tail); j.tail.copy(_n);
      }
      _f.subVectors(j.tail, _h).normalize();
      _qd.setFromUnitVectors(restDir.normalize(), _f);
      const world = _qd.multiply(_qb);
      b.quaternion.copy(_qp.invert().multiply(world));
      b.updateMatrixWorld(true);
    }
  }
}

function worldScale(o) { o.updateWorldMatrix(true, false); _c.setFromMatrixScale(o.matrixWorld); return (_c.x + _c.y + _c.z) / 3; }
