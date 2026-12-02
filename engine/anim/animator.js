import * as THREE from 'three';
import { Emitter } from '../core/events.js';
import { AnimSkeleton, canonicalBone } from './skeleton.js';
import { Pose, blendPoses, applyAdditive } from './pose.js';
import { StateMachine, PoseNode, toNode } from './nodes.js';

/**
 * Animator — the per-character animation runtime.
 *
 *   const anim = new Animator(model, { clips: gltf.animations, rootMotion: true });
 *   // simplest: anim.play('Run', { fade: 0.2 })
 *   // full graph:
 *   anim.setGraph(new StateMachine({...}));
 *   anim.addLayer({ name: 'upper', node: 'Wave', mask: ['Spine1'], weight: 0 }).fadeTo(1, 0.3);
 *   anim.addLayer({ name: 'lean', node: new BlendSpace1D('turn', [...additive clips]), mode: 'additive' });
 *   anim.addPost(new FootIK({...}), new LookAtIK({...}), new SpringBones(...));
 *   anim.set('speed', 2.1); anim.trigger('jump'); anim.on('footstep', e => ...)
 *   game.onUpdate(dt => { anim.update(dt); controller.move(anim.rootMotion); });
 *
 * Pipeline per frame: graph/layers -> (override | additive, bone masks) -> inertialization -> bones -> post (IK, springs).
 */
export class Animator extends Emitter {
  constructor(model, { clips = [], rootBone = 'auto', rootMotion = false, rootMotionY = false, applyRootMotion = false, eventThreshold = 0.3, debug = false } = {}) {
    super();
    this.model = model;
    this.skeleton = new AnimSkeleton(model);
    this.n = this.skeleton.n;
    this.clips = new Map();
    this.addClips(clips.length ? clips : (model.animations || []));
    this.rootMotionEnabled = rootMotion; this.rootMotionY = rootMotionY; this.applyRootMotion = applyRootMotion;
    this.debug = debug;
    this.params = {};
    this.triggerTimers = new Map();
    this.layers = [];
    this.post = [];
    this.rootMotion = new THREE.Vector3();
    this.rootIndex = this._findRoot(rootBone);
    this.pose = new Pose(this.n);
    this._prev = new Pose(this.n); this._prev2 = new Pose(this.n); this._hasPrev = 0; this._prevDt = 1 / 60;
    this._inert = null;
    this.enabled = true;
    const self = this;
    this.ctx = {
      skeleton: this.skeleton, animator: this, params: this.params, triggers: new Set(), rootMotion: new Float64Array(3),
      eventThreshold, rootIndex: this.rootIndex,
      clip: name => self.clip(name), clipNames: () => [...self.clips.keys()].filter(k => !k.startsWith('~')),
      emit: (name, data) => self.emit(name, data),
      requestInertialization: d => { self._pendingInert = Math.max(self._pendingInert || 0, d); },
    };
  }

  _findRoot(spec) {
    const sk = this.skeleton;
    if (spec !== 'auto' && spec != null) return sk.find(spec);
    for (let i = 0; i < sk.n; i++) if (canonicalBone(sk.bones[i].name) === 'root') return i;
    for (let i = 0; i < sk.n; i++) if (canonicalBone(sk.bones[i].name) === 'hips') return i;
    return 0;
  }

  addClips(clips) { for (const c of clips) { this.clips.set(c.name, c); this.clips.set('~' + c.name.toLowerCase(), c); } return this; }
  clip(name) { return this.clips.get(name) || this.clips.get('~' + String(name).toLowerCase()) || [...this.clips.values()].find(c => c.name.toLowerCase().endsWith('|' + String(name).toLowerCase())); }
  get clipNames() { return this.ctx.clipNames(); }
  bone(name) { return this.skeleton.bone(name); }
  mask(spec, opts) { return this.skeleton.mask(spec, opts); }

  // ---- parameters
  set(name, value) { this.params[name] = value; return this; }
  get(name) { return this.params[name]; }
  /** One-shot trigger consumed by the first transition that uses it (expires after `ttl` seconds). */
  trigger(name, ttl = 0.3) { this.ctx.triggers.add(name); this.triggerTimers.set(name, ttl); return this; }
  resetTrigger(name) { this.ctx.triggers.delete(name); this.triggerTimers.delete(name); }

  // ---- graph & layers
  /** Base layer graph (node, clip name, AnimationClip or StateMachine). */
  setGraph(node) {
    const base = { name: 'base', node: toNode(node), weight: 1, target: 1, speed: 0, mask: null, mode: 'override', pose: this.pose };
    if (this.layers[0]?.name === 'base') this.layers[0] = base; else this.layers.unshift(base);
    base.node.ensure(this.ctx);
    return base.node;
  }
  get graph() { return this.layers[0]?.node; }

  /**
   * Extra layer on top of the base. mode 'override' blends towards its pose, 'additive' adds its deltas.
   * mask: bone list / weight map / Float32Array (see AnimSkeleton.mask). Returns a handle with fadeTo(w, sec).
   */
  addLayer({ name, node, weight = 1, mask = null, mode = 'override', maskChildren = true }) {
    const m = mask instanceof Float32Array ? mask : mask ? this.skeleton.mask(mask, { includeChildren: maskChildren }) : null;
    const layer = { name, node: toNode(node, mode === 'additive' ? { additive: 'firstFrame' } : undefined), weight, target: weight, speed: 0, mask: m, mode, pose: new Pose(this.n) };
    layer.fadeTo = (w, sec = 0.25) => { layer.target = w; layer.speed = sec > 0 ? Math.abs(w - layer.weight) / sec : Infinity; return layer; };
    layer.node.ensure(this.ctx);
    if (!this.layers.length) this.setGraph(new PoseNode());
    this.layers.push(layer);
    return layer;
  }
  layer(name) { return this.layers.find(l => l.name === name); }
  removeLayer(name) { this.layers = this.layers.filter(l => l.name !== name || l.name === 'base'); }

  /** Simple mode: crossfade to a clip without building a graph. */
  play(name, { fade = 0.2, mode = 'crossfade', loop = true, speed = 1, restart = false } = {}) {
    let sm = this.graph;
    if (!(sm instanceof StateMachine) || !sm._simple) { sm = new StateMachine({ name: 'simple' }); sm._simple = true; this.setGraph(sm); }
    if (!sm.states[name]) sm.addState(name, { clip: name, loop, speed });
    sm.go(name, { duration: fade, mode, restart });
    return this;
  }

  addPost(...solvers) { for (const s of solvers) { s.init?.(this); this.post.push(s); } return this; }
  removePost(solver) { this.post = this.post.filter(s => s !== solver); }

  // ---- frame
  update(dt) {
    if (!this.enabled || !this.layers.length) return;
    const ctx = this.ctx;
    ctx.dt = dt;
    for (const [k, t] of this.triggerTimers) { const r = t - dt; if (r <= 0) { this.triggerTimers.delete(k); ctx.triggers.delete(k); } else this.triggerTimers.set(k, r); }
    ctx.rootMotion.fill(0);

    // layer weights
    for (const l of this.layers) if (l.weight !== l.target) {
      const step = l.speed === Infinity ? 1 : l.speed * dt;
      l.weight += Math.sign(l.target - l.weight) * Math.min(step, Math.abs(l.target - l.weight));
    }
    // update (root motion only from the base layer)
    const base = this.layers[0];
    base.node.update(ctx, dt, 1, false);
    const rm = Float64Array.from(ctx.rootMotion);
    for (let i = 1; i < this.layers.length; i++) { const l = this.layers[i]; if (l.weight > 0) l.node.update(ctx, dt, l.weight, l.weight < 0.5); }
    ctx.rootMotion.set(rm);

    // evaluate
    const out = this.pose;
    base.node.evaluate(ctx, out);
    for (let i = 1; i < this.layers.length; i++) {
      const l = this.layers[i];
      if (l.weight <= 0) continue;
      l.node.evaluate(ctx, l.pose);
      if (l.mode === 'additive') applyAdditive(out, l.pose, l.weight, out, l.mask);
      else blendPoses(out, l.pose, l.weight, out, l.mask);
    }

    // inertialization
    if (this._pendingInert && this._hasPrev >= 1) this._startInertialization(this._pendingInert, out);
    this._pendingInert = 0;
    if (this._inert) this._applyInertialization(dt, out);
    this._prev2.copy(this._prev); this._prev.copy(out); this._hasPrev = Math.min(2, this._hasPrev + 1); this._prevDt = dt;

    // apply
    this.skeleton.apply(out);
    this._resolveRootMotion();
    this.model.updateMatrixWorld(true);
    for (const s of this.post) if (s.enabled !== false) s.solve(dt, this);
  }

  _resolveRootMotion() {
    const r = this.ctx.rootMotion;
    const v = this.rootMotion.set(r[0], r[1], r[2]);
    if (v.lengthSq() > 0) {
      const parent = this.skeleton.bones[this.rootIndex]?.parent;
      if (parent) { parent.updateWorldMatrix(true, false); v.transformDirection(parent.matrixWorld).multiplyScalar(Math.hypot(r[0], r[1], r[2]) * parentScale(parent)); }
    }
    if (this.applyRootMotion) this.model.position.add(v);
  }

  // Bollo-style quintic inertialization: decays the offset between the last displayed pose and the new
  // target pose, respecting the previous velocity. Transitions look continuous even with abrupt switches.
  _startInertialization(duration, cur) {
    const n = this.n, prev = this._prev, prev2 = this._prev2, dt = Math.max(1e-4, this._prevDt), useVel = this._hasPrev >= 2;
    const I = this._inert || (this._inert = { rAxis: new Float32Array(n * 3), pDir: new Float32Array(n * 3), rC: new Float32Array(n * 7), pC: new Float32Array(n * 7) });
    I.t = 0; I.duration = duration;
    const q = new Float32Array(4), qp = new Float32Array(4);
    for (let i = 0; i < n; i++) {
      const i3 = i * 3, i4 = i * 4;
      // rotation offset = prev * inv(cur)
      mulInv(prev.q, i4, cur.q, i4, q);
      if (q[3] < 0) { q[0] = -q[0]; q[1] = -q[1]; q[2] = -q[2]; q[3] = -q[3]; }
      const s = Math.hypot(q[0], q[1], q[2]);
      let x0 = 2 * Math.atan2(s, q[3]), ax = 0, ay = 0, az = 0;
      if (s > 1e-6) { ax = q[0] / s; ay = q[1] / s; az = q[2] / s; } else x0 = 0;
      let v0 = 0;
      if (useVel && x0 > 0) {
        mulInv(prev2.q, i4, cur.q, i4, qp);
        if (qp[3] < 0) { qp[0] = -qp[0]; qp[1] = -qp[1]; qp[2] = -qp[2]; qp[3] = -qp[3]; }
        const xm1 = 2 * Math.atan2(qp[0] * ax + qp[1] * ay + qp[2] * az, qp[3]);
        v0 = (x0 - xm1) / dt;
      }
      I.rAxis[i3] = ax; I.rAxis[i3 + 1] = ay; I.rAxis[i3 + 2] = az;
      coefficients(x0, v0, duration, I.rC, i * 7);
      // translation offset
      const ox = prev.p[i3] - cur.p[i3], oy = prev.p[i3 + 1] - cur.p[i3 + 1], oz = prev.p[i3 + 2] - cur.p[i3 + 2];
      const px0 = Math.hypot(ox, oy, oz);
      let dx = 0, dy = 0, dz = 0, pv0 = 0;
      if (px0 > 1e-6) {
        dx = ox / px0; dy = oy / px0; dz = oz / px0;
        if (useVel) { const xm1 = (prev2.p[i3] - cur.p[i3]) * dx + (prev2.p[i3 + 1] - cur.p[i3 + 1]) * dy + (prev2.p[i3 + 2] - cur.p[i3 + 2]) * dz; pv0 = (px0 - xm1) / dt; }
      }
      I.pDir[i3] = dx; I.pDir[i3 + 1] = dy; I.pDir[i3 + 2] = dz;
      coefficients(px0, pv0, duration, I.pC, i * 7);
    }
  }

  _applyInertialization(dt, out) {
    const I = this._inert;
    I.t += dt;
    if (I.t >= I.duration) { this._inert = null; return; }
    const t = I.t, q = new Float32Array(4);
    for (let i = 0; i < this.n; i++) {
      const i3 = i * 3, i4 = i * 4;
      const xr = evalPoly(I.rC, i * 7, t);
      if (xr !== 0) {
        const h = xr * 0.5, s = Math.sin(h);
        q[0] = I.rAxis[i3] * s; q[1] = I.rAxis[i3 + 1] * s; q[2] = I.rAxis[i3 + 2] * s; q[3] = Math.cos(h);
        mul(q, 0, out.q, i4, out.q, i4);
      }
      const xp = evalPoly(I.pC, i * 7, t);
      if (xp !== 0) { out.p[i3] += I.pDir[i3] * xp; out.p[i3 + 1] += I.pDir[i3 + 1] * xp; out.p[i3 + 2] += I.pDir[i3 + 2] * xp; }
    }
  }

  /** Readable state for HUD/debug overlays. */
  debugInfo() {
    const lines = [];
    const walk = (node, depth) => {
      if (node instanceof StateMachine) {
        lines.push(`${'  '.repeat(depth)}[${node.name}] ${node.current}${node.blends.length > 1 ? ` (blend ${node.blends.map(b => `${b.name}:${b.w?.toFixed(2)}`).join(' ')})` : ''}`);
        walk(node.currentNode, depth + 1);
      } else if (node?.weights) {
        lines.push(`${'  '.repeat(depth)}blend ${node.points.map((p, i) => `${p.node.name || i}:${node.weights[i].toFixed(2)}`).join(' ')}`);
      }
    };
    for (const l of this.layers) { lines.push(`layer ${l.name} w=${l.weight.toFixed(2)} ${l.mode}`); walk(l.node, 1); }
    if (this._inert) lines.push(`inertialization ${(this._inert.t / this._inert.duration * 100).toFixed(0)}%`);
    lines.push('params ' + Object.entries(this.params).map(([k, v]) => `${k}=${typeof v === 'number' ? v.toFixed(2) : v}`).join(' '));
    return lines.join('\n');
  }
}

function parentScale(o) { const s = new THREE.Vector3(); o.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), s); return (Math.abs(s.x) + Math.abs(s.y) + Math.abs(s.z)) / 3; }

function coefficients(x0, v0, blend, C, o) {
  if (x0 <= 1e-7) { C[o] = 0; C[o + 1] = 0; C[o + 2] = 0; C[o + 3] = 0; C[o + 4] = 0; C[o + 5] = 0; C[o + 6] = 0; return; }
  if (v0 > 0) v0 = 0;                              // moving away: don't overshoot
  let tf = blend;
  if (v0 < 0) tf = Math.min(tf, -5 * x0 / v0);
  tf = Math.max(tf, 1e-3);
  const tf2 = tf * tf, tf3 = tf2 * tf, tf4 = tf3 * tf, tf5 = tf4 * tf;
  const a0 = Math.max(0, (-8 * v0 * tf - 20 * x0) / tf2);
  C[o] = -(a0 * tf2 + 6 * v0 * tf + 12 * x0) / (2 * tf5);     // A
  C[o + 1] = (3 * a0 * tf2 + 16 * v0 * tf + 30 * x0) / (2 * tf4); // B
  C[o + 2] = -(3 * a0 * tf2 + 12 * v0 * tf + 20 * x0) / (2 * tf3); // C
  C[o + 3] = a0 / 2; C[o + 4] = v0; C[o + 5] = x0; C[o + 6] = tf;
}
function evalPoly(C, o, t) {
  if (C[o + 5] === 0 || t >= C[o + 6]) return 0;
  return (((((C[o] * t + C[o + 1]) * t + C[o + 2]) * t + C[o + 3]) * t + C[o + 4]) * t) + C[o + 5];
}
function mul(a, ai, b, bi, o, oi) {
  const ax = a[ai], ay = a[ai + 1], az = a[ai + 2], aw = a[ai + 3], bx = b[bi], by = b[bi + 1], bz = b[bi + 2], bw = b[bi + 3];
  o[oi] = ax * bw + aw * bx + ay * bz - az * by; o[oi + 1] = ay * bw + aw * by + az * bx - ax * bz;
  o[oi + 2] = az * bw + aw * bz + ax * by - ay * bx; o[oi + 3] = aw * bw - ax * bx - ay * by - az * bz;
}
function mulInv(a, ai, b, bi, o) {
  const ax = a[ai], ay = a[ai + 1], az = a[ai + 2], aw = a[ai + 3], bx = -b[bi], by = -b[bi + 1], bz = -b[bi + 2], bw = b[bi + 3];
  o[0] = ax * bw + aw * bx + ay * bz - az * by; o[1] = ay * bw + aw * by + az * bx - ax * bz;
  o[2] = az * bw + aw * bz + ax * by - ay * bx; o[3] = aw * bw - ax * bx - ay * by - az * bz;
}
