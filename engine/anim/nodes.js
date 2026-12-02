import { Pose, blendPoses, accumulate, normalizeAccum, makeAdditive } from './pose.js';
import { ClipSampler } from './skeleton.js';

/**
 * Animation graph nodes. Every node implements:
 *   bind(ctx)                         once, lazily
 *   update(ctx, dt, weight, mute)     advance time; `weight` = influence on the final pose (root motion / events)
 *   evaluate(ctx, out)                write the local pose
 *   duration, normalizedTime          (normalizedTime counts loops: 2.5 = middle of the 3rd cycle)
 *   reset()
 * Nodes can be nested freely: a StateMachine state can be a BlendSpace, whose points can be StateMachines, etc.
 */
export class AnimNode {
  bind(ctx) { this._bound = true; this.n = ctx.skeleton.n; }
  ensure(ctx) { if (!this._bound) this.bind(ctx); }
  reset() {}
  update() {}
  evaluate(ctx, out) { out.copy(ctx.skeleton.rest); }
  get duration() { return 1; }
  get normalizedTime() { return 0; }
  get additive() { return false; }
}

/** Resolve user input (clip name, AnimationClip, node, or { clip, ...opts }) into a node. */
export function toNode(x, opts) {
  if (x instanceof AnimNode) return x;
  if (x && typeof x === 'object' && !x.tracks && (x.clip || x.node)) { const { clip, node, ...rest } = x; return node ? toNode(node) : new ClipNode(clip, rest); }
  return new ClipNode(x, opts);
}

const _a = new Float64Array(3), _b = new Float64Array(3), _c = new Float64Array(3), _d = new Float64Array(3);

/**
 * Plays one AnimationClip.
 *   new ClipNode('Walk', { loop: true, speed: 1, rootMotion: true,
 *     events: [{ at: 0.0, name: 'footstep', data: { foot: 'L' } }, { at: 0.5, name: 'footstep', data: { foot: 'R' } }],
 *     additive: false | 'firstFrame' | 'rest' })
 * `at` is normalised (0..1), or use `time` in seconds.
 * Root motion: looping clips extract the average linear velocity of the root bone (keeps sway),
 * one-shot clips extract the full root translation.
 */
export class ClipNode extends AnimNode {
  constructor(clip, { loop = true, speed = 1, rootMotion = null, events = [], additive = false, startTime = 0, name = null } = {}) {
    super();
    this.clipRef = clip; this.loop = loop; this.speed = speed; this.rootMotion = rootMotion;
    this.events = events; this.additiveMode = additive; this.startTime = startTime; this.name = name || (typeof clip === 'string' ? clip : clip?.name);
    this.time = startTime; this.cycles = 0; this.finished = false;
  }
  bind(ctx) {
    super.bind(ctx);
    const clip = typeof this.clipRef === 'string' ? ctx.clip(this.clipRef) : this.clipRef;
    if (!clip) throw new Error(`[womb] clip não encontrado: ${this.clipRef}. Disponíveis: ${ctx.clipNames().join(', ')}`);
    this.clip = clip;
    this.sampler = new ClipSampler(clip, ctx.skeleton);
    if (this.sampler.missing.length && ctx.animator.debug) console.warn(`[womb] ${clip.name}: bones sem correspondência`, this.sampler.missing);
    if (this.rootMotion === null) this.rootMotion = ctx.animator.rootMotionEnabled;
    this.root = ctx.rootIndex;
    this.hasRootTrack = this.root >= 0 && this.sampler.samplePosition(this.root, 0, _a);
    if (this.hasRootTrack) {
      this.rootStart = Float64Array.from(_a);
      this.sampler.samplePosition(this.root, this.duration, _b);
      this.rootEnd = Float64Array.from(_b);
    }
    if (this.additiveMode) {
      this.refPose = new Pose(this.n);
      if (this.additiveMode === 'rest') this.refPose.copy(ctx.skeleton.rest); else this.sampler.sample(0, this.refPose);
      this.tmp = new Pose(this.n);
    }
    this.evs = this.events.map(e => ({ ...e, t: e.time ?? (e.at ?? 0) * this.duration }));
  }
  get duration() { return this.clip ? this.clip.duration || 0.0001 : 1; }
  get normalizedTime() { return this.cycles + this.time / this.duration; }
  get additive() { return !!this.additiveMode; }
  get useRootMotion() { return this.rootMotion && this.hasRootTrack; }
  reset() { this.time = this.startTime; this.cycles = 0; this.finished = false; }

  update(ctx, dt, weight = 1, mute = false) { this.ensure(ctx); this.advanceTo(ctx, this.time + dt * this.speed, weight, mute); }
  /** Used by synced blend spaces: jump to a phase (0..1) of the cycle. */
  setPhase(ctx, phase, weight = 1, mute = false) {
    this.ensure(ctx);
    const target = phase * this.duration;
    this.advanceTo(ctx, target < this.time - 1e-6 ? target + this.duration : target, weight, mute);
  }

  advanceTo(ctx, t, weight, mute) {
    const d = this.duration, t0 = this.time;
    let wraps = 0;
    if (this.loop) { while (t >= d) { t -= d; wraps++; } while (t < 0) { t += d; wraps--; } }
    else if (t >= d) { t = d; if (!this.finished) { this.finished = true; ctx.emit('clipEnd', { clip: this.name }); } }
    else if (t < 0) t = 0;
    // events
    if (!mute && weight >= ctx.eventThreshold && this.evs.length) {
      for (const e of this.evs) {
        const hit = wraps > 0 ? (e.t > t0 || e.t <= t) : wraps < 0 ? (e.t < t0 || e.t >= t) : (t > t0 ? e.t > t0 && e.t <= t : false);
        if (hit) ctx.emit(e.name, { ...(e.data || {}), clip: this.name, weight });
      }
    }
    // root motion
    if (this.useRootMotion && weight > 0) {
      if (this.loop) {
        const elapsed = (t + wraps * d) - t0;
        for (let k = 0; k < 3; k++) if (k !== 1 || ctx.animator.rootMotionY) ctx.rootMotion[k] += (this.rootEnd[k] - this.rootStart[k]) / d * elapsed * weight;
      } else {
        this.sampler.samplePosition(this.root, t0, _a); this.sampler.samplePosition(this.root, t, _b);
        for (let k = 0; k < 3; k++) if (k !== 1 || ctx.animator.rootMotionY) ctx.rootMotion[k] += (_b[k] - _a[k]) * weight;
      }
    }
    this.cycles += wraps;
    this.time = t;
  }

  evaluate(ctx, out) {
    this.ensure(ctx);
    if (this.additiveMode) { this.sampler.sample(this.time, this.tmp); makeAdditive(this.tmp, this.refPose, out); return out; }
    this.sampler.sample(this.time, out);
    if (this.useRootMotion) {
      const j = this.root * 3, rest = ctx.skeleton.rest.p;
      const yToo = ctx.animator.rootMotionY;
      if (this.loop) {
        const f = this.time / this.duration;
        for (let k = 0; k < 3; k++) if (k !== 1 || yToo) out.p[j + k] -= this.rootStart[k] + (this.rootEnd[k] - this.rootStart[k]) * f - rest[j + k];
      } else {
        for (let k = 0; k < 3; k++) if (k !== 1 || yToo) out.p[j + k] = rest[j + k];
      }
    }
    return out;
  }
}

/** Static pose (e.g. rest pose or a single frame), handy as a blend-space point. */
export class PoseNode extends AnimNode {
  constructor(clip = null, time = 0) { super(); this.clipRef = clip; this.t = time; }
  bind(ctx) {
    super.bind(ctx); this.pose = new Pose(this.n);
    if (this.clipRef) new ClipSampler(typeof this.clipRef === 'string' ? ctx.clip(this.clipRef) : this.clipRef, ctx.skeleton).sample(this.t, this.pose);
    else this.pose.copy(ctx.skeleton.rest);
  }
  evaluate(ctx, out) { this.ensure(ctx); return out.copy(this.pose); }
}

// ---------------------------------------------------------------- blend spaces
class BlendSpaceBase extends AnimNode {
  constructor(points, { sync = true, smoothing = 0.08 } = {}) {
    super();
    this.points = points.map(p => ({ ...p, node: toNode(p.node ?? p.clip, p.options) }));
    this.sync = sync; this.smoothing = smoothing; this.phase = 0; this.cycles = 0;
    this.weights = new Float32Array(points.length); this._dur = 1;
  }
  bind(ctx) { super.bind(ctx); this.points.forEach(p => p.node.ensure(ctx)); this.tmp = new Pose(this.n); this.acc = new Pose(this.n); }
  reset() { this.phase = 0; this.cycles = 0; this.points.forEach(p => p.node.reset()); this._init = false; }
  get duration() { return this._dur; }
  get normalizedTime() { return this.cycles + this.phase; }
  get additive() { return this.points[0]?.node.additive; }
  computeWeights() {}
  update(ctx, dt, weight = 1, mute = false) {
    this.ensure(ctx);
    this.computeWeights(ctx, dt);
    const w = this.weights;
    let maxI = 0; for (let i = 1; i < w.length; i++) if (w[i] > w[maxI]) maxI = i;
    if (this.sync) {
      let D = 0; for (let i = 0; i < w.length; i++) D += w[i] * this.points[i].node.duration / Math.max(1e-4, this.points[i].node.speed ?? 1);
      this._dur = Math.max(1e-4, D);
      this.phase += dt / this._dur;
      while (this.phase >= 1) { this.phase -= 1; this.cycles++; }
      this.points.forEach((p, i) => {
        if (p.node.setPhase) p.node.setPhase(ctx, this.phase, weight * w[i], mute || i !== maxI);
        else p.node.update(ctx, dt, weight * w[i], mute || i !== maxI);
      });
    } else {
      this._dur = this.points[maxI].node.duration;
      this.points.forEach((p, i) => p.node.update(ctx, dt, weight * w[i], mute || i !== maxI));
    }
  }
  evaluate(ctx, out) {
    this.ensure(ctx);
    const w = this.weights;
    let first = true, count = 0, single = -1;
    for (let i = 0; i < w.length; i++) if (w[i] > 1e-4) { count++; single = i; }
    if (count <= 1) return this.points[Math.max(0, single)].node.evaluate(ctx, out);
    for (let i = 0; i < w.length; i++) {
      if (w[i] <= 1e-4) continue;
      this.points[i].node.evaluate(ctx, this.tmp);
      accumulate(this.acc, this.tmp, w[i], first); first = false;
    }
    return out.copy(normalizeAccum(this.acc));
  }
}

/**
 * 1D blend space (e.g. idle/walk/run by speed). Points are sorted by value.
 *   new BlendSpace1D('speed', [{ clip: 'Idle', value: 0 }, { clip: 'Walk', value: 1.4 }, { clip: 'Run', value: 3.5 }])
 * With sync (default) all cycles share one normalised phase, so feet stay in step while blending.
 */
export class BlendSpace1D extends BlendSpaceBase {
  constructor(param, points, opts) { super([...points].sort((a, b) => a.value - b.value), opts); this.param = param; this.value = null; }
  computeWeights(ctx, dt) {
    const target = +ctx.params[this.param] || 0;
    this.value = this.value === null || !this.smoothing ? target : this.value + (target - this.value) * (1 - Math.exp(-dt / this.smoothing));
    const v = this.value, p = this.points, w = this.weights; w.fill(0);
    if (v <= p[0].value) { w[0] = 1; return; }
    if (v >= p[p.length - 1].value) { w[p.length - 1] = 1; return; }
    for (let i = 0; i < p.length - 1; i++) if (v >= p[i].value && v <= p[i + 1].value) {
      const t = (v - p[i].value) / (p[i + 1].value - p[i].value || 1); w[i] = 1 - t; w[i + 1] = t; return;
    }
  }
}

/**
 * 2D blend space (freeform cartesian, gradient band interpolation) — strafing, aim offsets, leaning.
 *   new BlendSpace2D('moveX', 'moveY', [{ clip: 'Idle', x: 0, y: 0 }, { clip: 'WalkFwd', x: 0, y: 1 }, { clip: 'StrafeL', x: -1, y: 0 }, ...])
 */
export class BlendSpace2D extends BlendSpaceBase {
  constructor(paramX, paramY, points, opts) { super(points, opts); this.paramX = paramX; this.paramY = paramY; this.vx = null; this.vy = null; }
  computeWeights(ctx, dt) {
    const tx = +ctx.params[this.paramX] || 0, ty = +ctx.params[this.paramY] || 0;
    const k = this.smoothing ? 1 - Math.exp(-dt / this.smoothing) : 1;
    this.vx = this.vx === null ? tx : this.vx + (tx - this.vx) * k;
    this.vy = this.vy === null ? ty : this.vy + (ty - this.vy) * k;
    const p = this.points, w = this.weights; let sum = 0;
    for (let i = 0; i < p.length; i++) {
      let wi = 1;
      const ax = this.vx - p[i].x, ay = this.vy - p[i].y;
      for (let j = 0; j < p.length && wi > 0; j++) {
        if (i === j) continue;
        const bx = p[j].x - p[i].x, by = p[j].y - p[i].y, l2 = bx * bx + by * by || 1;
        wi = Math.min(wi, Math.max(0, 1 - (ax * bx + ay * by) / l2));
      }
      w[i] = wi; sum += wi;
    }
    if (sum > 0) for (let i = 0; i < p.length; i++) w[i] /= sum; else w[0] = 1;
  }
}

// ---------------------------------------------------------------- state machine
const OPS = { '>': (a, b) => a > b, '<': (a, b) => a < b, '>=': (a, b) => a >= b, '<=': (a, b) => a <= b, '==': (a, b) => a == b, '!=': (a, b) => a != b }; // eslint-disable-line eqeqeq

function compileCondition(when) {
  if (when == null) return () => ({ ok: true });
  if (typeof when === 'function') return (ctx, sm) => ({ ok: !!when(ctx.params, sm, ctx) });
  if (typeof when === 'object') { const op = OPS[when.op || '>']; return ctx => ({ ok: op(ctx.params[when.param], when.value) }); }
  const s = String(when).trim();
  const m = s.match(/^(\w+)\s*(>=|<=|==|!=|>|<)\s*(.+)$/);
  if (m) { const v = isNaN(+m[3]) ? (m[3] === 'true' ? true : m[3] === 'false' ? false : m[3]) : +m[3]; return ctx => ({ ok: OPS[m[2]](ctx.params[m[1]], v) }); }
  if (s.startsWith('!')) { const k = s.slice(1); return ctx => ({ ok: !ctx.params[k] }); }
  // bare name: a trigger (consumed when the transition fires) or a boolean param
  return ctx => (ctx.triggers.has(s) ? { ok: true, trigger: s } : { ok: !!ctx.params[s] });
}

/**
 * Hierarchical state machine with crossfade or inertialized transitions.
 *   new StateMachine({
 *     initial: 'locomotion',
 *     states: { locomotion: blendSpace, jump: 'JumpUp', fall: { clip: 'Fall' }, land: { clip: 'Land', loop: false } },
 *     transitions: [
 *       { from: 'locomotion', to: 'jump', when: 'jump', duration: 0.12, mode: 'inertial' },   // 'jump' = trigger
 *       { from: 'jump', to: 'fall', exitTime: 0.9 },                                          // after 90% of the clip
 *       { from: 'fall', to: 'land', when: 'grounded' },
 *       { from: 'land', to: 'locomotion', exitTime: 0.7, duration: 0.25 },
 *       { from: '*', to: 'hit', when: p => p.hp < p.lastHp, duration: 0.05 },
 *     ],
 *   })
 * `when`: trigger/bool name, '!name', 'speed > 0.1', { param, op, value } or (params, sm) => bool.
 * `mode`: 'crossfade' (default, smoothstep curve) or 'inertial' (Bollo-style inertialization, AAA-smooth).
 */
export class StateMachine extends AnimNode {
  constructor({ states = {}, initial = null, transitions = [], defaultDuration = 0.2, defaultMode = 'crossfade', name = 'sm' } = {}) {
    super();
    this.name = name; this.states = {}; this.transitions = [];
    for (const [k, v] of Object.entries(states)) this.addState(k, v);
    for (const t of transitions) this.addTransition(t);
    this.initial = initial || Object.keys(this.states)[0];
    this.defaultDuration = defaultDuration; this.defaultMode = defaultMode;
    this.current = null; this.blends = []; this.stateTime = 0; this.previous = null;
  }
  addState(name, def) {
    const isCfg = def && typeof def === 'object' && !def.tracks && !(def instanceof AnimNode) && ('clip' in def || 'node' in def);
    const cfg = isCfg ? def : {};
    this.states[name] = { name, node: toNode(def), onEnter: cfg.onEnter, onExit: cfg.onExit, tags: cfg.tags || [] };
    if (this._bound) this.states[name].node.ensure(this._ctx);
    return this;
  }
  addTransition(t) {
    this.transitions.push({ ...t, from: [].concat(t.from ?? '*'), check: compileCondition(t.when) });
    return this;
  }
  bind(ctx) {
    super.bind(ctx); this._ctx = ctx;
    for (const s of Object.values(this.states)) s.node.ensure(ctx);
    this.tmp = new Pose(this.n);
    if (!this.current && this.initial) this._enter(ctx, this.initial, 0, 'crossfade');
  }
  get currentNode() { return this.states[this.current]?.node; }
  get duration() { return this.currentNode?.duration ?? 1; }
  get normalizedTime() { return this.currentNode?.normalizedTime ?? 0; }
  get additive() { return this.currentNode?.additive ?? false; }
  is(name) { return this.current === name; }
  hasTag(tag) { return this.states[this.current]?.tags.includes(tag); }
  reset() { this.current = null; this.blends = []; if (this._bound) this._enter(this._ctx, this.initial, 0); }

  /** Force a transition from code. */
  go(name, { duration = this.defaultDuration, mode = this.defaultMode, restart = false } = {}) {
    if (!this.states[name]) throw new Error(`[womb] estado inexistente: ${name}`);
    if (this.current === name && !restart) return;
    if (!this._bound) { this.initial = name; return; }
    this._enter(this._ctx, name, duration, mode);
  }

  _enter(ctx, name, duration, mode) {
    const prev = this.current;
    if (prev) { this.states[prev].onExit?.(ctx); ctx.emit('stateExit', { machine: this.name, state: prev }); }
    const st = this.states[name];
    st.node.reset();
    this.previous = prev; this.current = name; this.stateTime = 0;
    if (!prev || duration <= 0) this.blends = [{ name, t: 1, dur: 0 }];
    else if (mode === 'inertial') { this.blends = [{ name, t: 1, dur: 0 }]; ctx.requestInertialization(duration); }
    else {
      this.blends = this.blends.filter(b => b.name !== name);
      this.blends.push({ name, t: 0, dur: duration });
    }
    st.onEnter?.(ctx);
    ctx.emit('stateEnter', { machine: this.name, state: name, from: prev });
  }

  update(ctx, dt, weight = 1, mute = false) {
    this.ensure(ctx);
    // transitions (priority = declaration order)
    for (const tr of this.transitions) {
      if (tr.to === this.current && !tr.allowSelf) continue;
      if (!tr.from.includes('*') && !tr.from.includes(this.current)) continue;
      if (tr.exitTime != null && this.normalizedTime < tr.exitTime) continue;
      if (tr.minTime != null && this.stateTime < tr.minTime) continue;
      const r = tr.check(ctx, this);
      if (!r.ok) continue;
      if (r.trigger) ctx.triggers.delete(r.trigger);
      this._enter(ctx, tr.to, tr.duration ?? this.defaultDuration, tr.mode ?? this.defaultMode);
      break;
    }
    this.stateTime += dt;
    for (const b of this.blends) if (b.t < 1) b.t = Math.min(1, b.t + dt / (b.dur || 1e-4));
    const last = this.blends.length - 1;
    if (this.blends[last].t >= 1) this.blends = [this.blends[last]];
    // effective weights: newest on top
    let rem = 1;
    for (let i = this.blends.length - 1; i >= 0; i--) {
      const b = this.blends[i];
      const e = i === 0 ? 1 : smooth(b.t);
      b.w = rem * e; rem *= 1 - e;
    }
    for (const b of this.blends) this.states[b.name].node.update(ctx, dt, weight * b.w, mute || b.w < 0.5);
  }

  evaluate(ctx, out) {
    this.ensure(ctx);
    this.states[this.blends[0].name].node.evaluate(ctx, out);
    for (let i = 1; i < this.blends.length; i++) {
      const b = this.blends[i];
      this.states[b.name].node.evaluate(ctx, this.tmp);
      blendPoses(out, this.tmp, smooth(b.t), out);
    }
    return out;
  }
}
const smooth = t => t * t * (3 - 2 * t);

/**
 * Plays one of several clips at random each time the current one ends (idle variations, attack combos with `sequence: true`).
 *   new RandomNode(['Idle', 'IdleLookAround', 'IdleStretch'], { weights: [6, 1, 1], blend: 0.3 })
 */
export class RandomNode extends AnimNode {
  constructor(clips, { weights = null, blend = 0.25, sequence = false } = {}) {
    super();
    this.sm = new StateMachine({ states: Object.fromEntries(clips.map((c, i) => [String(i), toNode(c, { loop: false })])), defaultDuration: blend });
    this.count = clips.length; this.weights = weights || clips.map(() => 1); this.sequence = sequence; this.i = 0;
  }
  bind(ctx) { super.bind(ctx); this.sm.ensure(ctx); }
  get duration() { return this.sm.duration; }
  get normalizedTime() { return this.sm.normalizedTime; }
  reset() { this.i = 0; this.sm.reset(); }
  update(ctx, dt, w, mute) {
    this.ensure(ctx);
    const node = this.sm.currentNode;
    if (node && node.normalizedTime >= 1 - this.sm.defaultDuration / node.duration) {
      let next;
      if (this.sequence) next = (this.i + 1) % this.count;
      else { const sum = this.weights.reduce((a, b) => a + b, 0); let r = Math.random() * sum; next = 0; while ((r -= this.weights[next]) > 0) next++; }
      this.i = next;
      this.sm.go(String(next), { restart: true });
    }
    this.sm.update(ctx, dt, w, mute);
  }
  evaluate(ctx, out) { return this.sm.evaluate(ctx, out); }
}

/** Blend two nodes by a parameter (0..1) — e.g. 'injured' walk, aim weight. */
export class BlendNode extends AnimNode {
  constructor(a, b, param, { smoothing = 0.1 } = {}) { super(); this.a = toNode(a); this.b = toNode(b); this.param = param; this.smoothing = smoothing; this.w = null; }
  bind(ctx) { super.bind(ctx); this.a.ensure(ctx); this.b.ensure(ctx); this.tmp = new Pose(this.n); }
  get duration() { return this.a.duration; }
  get normalizedTime() { return this.a.normalizedTime; }
  reset() { this.a.reset(); this.b.reset(); }
  update(ctx, dt, weight = 1, mute = false) {
    this.ensure(ctx);
    const t = Math.max(0, Math.min(1, +ctx.params[this.param] || 0));
    this.w = this.w === null || !this.smoothing ? t : this.w + (t - this.w) * (1 - Math.exp(-dt / this.smoothing));
    this.a.update(ctx, dt, weight * (1 - this.w), mute || this.w > 0.5);
    this.b.update(ctx, dt, weight * this.w, mute || this.w <= 0.5);
  }
  evaluate(ctx, out) {
    if (this.w <= 0.001) return this.a.evaluate(ctx, out);
    if (this.w >= 0.999) return this.b.evaluate(ctx, out);
    this.a.evaluate(ctx, out); this.b.evaluate(ctx, this.tmp);
    return blendPoses(out, this.tmp, this.w, out);
  }
}
