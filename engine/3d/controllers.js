import * as THREE from 'three';
import { damp, dampAngle, clamp } from '../core/math.js';

const _v = new THREE.Vector3(), _o = new THREE.Vector3(), _d = new THREE.Vector3(), _n = new THREE.Vector3();

/**
 * Third-person orbit camera with collision, zoom, shoulder offset and smoothing.
 *   const cam = new ThirdPersonCamera(world, hero, { distance: 4.5, height: 1.6 });
 *   game.onUpdate(dt => cam.update(dt, game.input));
 *   cam.yaw -> use for camera-relative movement.
 * Mouse: click the canvas to lock the pointer (or hold right button). Wheel zooms. Gamepad: right stick.
 */
export class ThirdPersonCamera {
  constructor(world, target, { distance = 4.5, minDistance = 1.5, maxDistance = 12, height = 1.55, shoulder = 0.0, yaw = Math.PI, pitch = 0.25,
    minPitch = -0.9, maxPitch = 1.2, sensitivity = 0.0025, smoothing = 14, collision = true, lockOnClick = true } = {}) {
    Object.assign(this, { world, target, distance, minDistance, maxDistance, height, shoulder, yaw, pitch, minPitch, maxPitch, sensitivity, smoothing, collision });
    this.camera = world.camera; this._dist = distance; this._pivot = new THREE.Vector3(); this._init = false;
    if (lockOnClick) world.game.canvas.addEventListener('click', () => world.game.input.lockPointer());
  }
  update(dt, input) {
    const m = input.mouse;
    if (m.locked || input.isDown('mouse:2')) { this.yaw -= m.dx * this.sensitivity; this.pitch += m.dy * this.sensitivity; }
    for (const p of input.pads) if (p) {
      const rx = Math.abs(p.axes[2]) > 0.15 ? p.axes[2] : 0, ry = Math.abs(p.axes[3]) > 0.15 ? p.axes[3] : 0;
      this.yaw -= rx * 2.6 * dt; this.pitch += ry * 2 * dt;
    }
    if (m.wheel) this.distance = clamp(this.distance * (1 + m.wheel * 0.1), this.minDistance, this.maxDistance);
    this.pitch = clamp(this.pitch, this.minPitch, this.maxPitch);

    const tp = this.target.isVector3 ? this.target : this.target.getWorldPosition(_v);
    const pivotTarget = _o.set(tp.x, tp.y + this.height, tp.z);
    if (!this._init) { this._pivot.copy(pivotTarget); this._init = true; }
    const k = 1 - Math.exp(-this.smoothing * dt);
    this._pivot.lerp(pivotTarget, k);
    this._pivot.y = damp(this._pivot.y, pivotTarget.y, this.smoothing * 0.6, dt);

    const dir = _d.set(Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), Math.cos(this.yaw) * Math.cos(this.pitch));
    const right = _n.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const pivot = this._pivot.clone().addScaledVector(right, -this.shoulder);
    let dist = this.distance;
    if (this.collision && this.world.colliders.length) {
      const hit = this.world.raycast(pivot, dir, this.distance + 0.3);
      if (hit) dist = Math.max(this.minDistance * 0.4, hit.distance - 0.3);
    }
    this._dist = dist < this._dist ? dist : damp(this._dist, dist, 4, dt);
    this.camera.position.copy(pivot).addScaledVector(dir, this._dist);
    this.camera.lookAt(pivot);
  }
  /** Camera-relative movement vector on the XZ plane from input x/y (-1..1). */
  moveVector(x, y, out = new THREE.Vector3()) {
    const f = { x: -Math.sin(this.yaw), z: -Math.cos(this.yaw) }, r = { x: Math.cos(this.yaw), z: -Math.sin(this.yaw) };
    return out.set(f.x * y + r.x * x, 0, f.z * y + r.z * x);
  }
}

/**
 * Kinematic character controller: gravity, jumping, ground snapping, steps, slopes, wall sliding.
 * Works with input-driven velocity or with root motion from an Animator.
 *   const cc = new CharacterController(world, hero, { radius: 0.35 });
 *   game.onUpdate(dt => {
 *     cc.move(anim.rootMotion);            // or cc.move(dir.multiplyScalar(speed * dt))
 *     cc.faceTowards(moveDir, dt);
 *     if (jump && cc.grounded) cc.jump();
 *     cc.update(dt);
 *   });
 */
export class CharacterController {
  constructor(world, object, { radius = 0.35, height = 1.8, stepHeight = 0.45, gravity = 24, jumpSpeed = 7, maxSlope = 50, turnSpeed = 12, snapDistance = 0.35 } = {}) {
    Object.assign(this, { world, object, radius, height, stepHeight, gravity, jumpSpeed, turnSpeed, snapDistance });
    this.maxSlopeCos = Math.cos(maxSlope * Math.PI / 180);
    this.velocity = new THREE.Vector3(); this.grounded = false; this.groundNormal = new THREE.Vector3(0, 1, 0);
    this.yaw = object.rotation.y; this.airTime = 0; this.justLanded = false; this.horizontalSpeed = 0;
    this._last = object.position.clone();
  }
  get position() { return this.object.position; }
  /** Horizontal displacement (world units) with wall collision & sliding. */
  move(delta) {
    _d.set(delta.x, 0, delta.z);
    let len = _d.length();
    if (len < 1e-6) return;
    const p = this.object.position;
    for (let iter = 0; iter < 3 && len > 1e-6; iter++) {
      _n.copy(_d).normalize();
      let best = null;
      for (const h of [this.stepHeight + 0.05, this.height * 0.5, this.height * 0.9]) {
        const hit = this.world.raycast(_o.set(p.x, p.y + h, p.z), _n, len + this.radius);
        if (hit && hit.normal.y < this.maxSlopeCos && (!best || hit.distance < best.distance)) best = hit;
      }
      if (!best) { p.addScaledVector(_n, len); return; }
      const allowed = Math.max(0, best.distance - this.radius);
      p.addScaledVector(_n, allowed);
      // slide along the wall
      const wn = _v.copy(best.normal).setY(0).normalize();
      _d.copy(_n).multiplyScalar(len - allowed);
      _d.addScaledVector(wn, -_d.dot(wn));
      len = _d.length();
    }
  }
  jump(speed = this.jumpSpeed) { this.velocity.y = speed; this.grounded = false; this.airTime = 0.0001; }
  /** Smoothly rotate the object towards a horizontal direction. */
  faceTowards(dir, dt, speed = this.turnSpeed) {
    if (dir.x * dir.x + dir.z * dir.z < 1e-6) return;
    this.yaw = dampAngle(this.yaw, Math.atan2(dir.x, dir.z), speed, dt);
    this.object.rotation.y = this.yaw;
  }
  update(dt) {
    const p = this.object.position;
    this.justLanded = false;
    const prevY = p.y;
    this.velocity.y -= this.gravity * dt;
    p.y += this.velocity.y * dt;
    // cast from above the previous height, so a long frame (or a fast fall) can never tunnel through the ground
    const top = Math.max(prevY, p.y) + this.stepHeight + 0.1;
    const hit = this.world.raycast(_o.set(p.x, top, p.z), _v.set(0, -1, 0), top - p.y + (this.grounded ? this.snapDistance : 0.05));
    if (hit && this.velocity.y <= 0 && hit.normal.y >= this.maxSlopeCos) {
      if (!this.grounded) this.justLanded = true;
      p.y = hit.point.y; this.velocity.y = 0; this.grounded = true; this.groundNormal.copy(hit.normal); this.airTime = 0;
    } else { this.grounded = false; this.airTime += dt; }
    const dx = p.x - this._last.x, dz = p.z - this._last.z;
    this.horizontalSpeed = dt > 0 ? Math.hypot(dx, dz) / dt : 0;
    this._last.copy(p);
  }
}
