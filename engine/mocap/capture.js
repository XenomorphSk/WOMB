import * as THREE from 'three';
import { MocapSolver, toWomb, POSE_EDGES } from './solver.js';

/**
 * Video motion capture powered by MediaPipe Pose Landmarker (runs locally in the browser, WebGL/WASM).
 * The Womb hub serves the library at /vendor/mediapipe/ and downloads the pose models on first use.
 */
let _vision = null;
const _landmarkers = new Map();

export async function loadPoseLandmarker({ model = 'full', mode = 'VIDEO', base = '/vendor/mediapipe', gpu = true } = {}) {
  const key = model + mode;
  if (_landmarkers.has(key)) return _landmarkers.get(key);
  const p = (async () => {
    const lib = await import(/* @vite-ignore */ `${base}/vision_bundle.mjs`);
    _vision ??= await lib.FilesetResolver.forVisionTasks(`${base}/wasm`);
    const make = delegate => lib.PoseLandmarker.createFromOptions(_vision, {
      baseOptions: { modelAssetPath: `${base}/models/pose_landmarker_${model}.task`, delegate },
      runningMode: mode, numPoses: 1, minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
    });
    try { return await make(gpu ? 'GPU' : 'CPU'); } catch (e) { if (!gpu) throw e; console.warn('[womb mocap] GPU indisponível, usando CPU', e); return make('CPU'); }
  })();
  _landmarkers.set(key, p);
  p.catch(() => _landmarkers.delete(key));
  return p;
}

const once = (el, ev) => new Promise((res, rej) => {
  const ok = () => { el.removeEventListener('error', bad); res(); };
  const bad = () => { el.removeEventListener(ev, ok); rej(new Error('falha ao carregar o vídeo')); };
  el.addEventListener(ev, ok, { once: true }); el.addEventListener('error', bad, { once: true });
});

/**
 * Analyse a video file frame by frame (seek-accurate, so results don't depend on playback speed).
 *   const cap = await analyzeVideo('assets/video/dance.mp4', { fps: 30, model: 'full', onProgress: p => ... });
 *   cap = { fps, duration, width, height, aspect, frames: [{ t, world: [33], image: [33] } | null] }
 * `source` can be a URL, a File/Blob or an HTMLVideoElement.
 */
export async function analyzeVideo(source, { fps = 30, model = 'full', start = 0, end = Infinity, onProgress, signal, base } = {}) {
  let video = source, url = null;
  if (!(source instanceof HTMLVideoElement)) {
    video = document.createElement('video');
    url = typeof source === 'string' ? source : URL.createObjectURL(source);
    video.src = url;
  }
  video.muted = true; video.playsInline = true; video.preload = 'auto';
  if (video.readyState < 1) await once(video, 'loadedmetadata');
  const landmarker = await loadPoseLandmarker({ model, mode: 'VIDEO', base });
  const duration = Math.min(end, video.duration || 0), w = video.videoWidth, h = video.videoHeight;
  const frames = [];
  const total = Math.max(1, Math.floor((duration - start) * fps) + 1);
  let ts = performance.now();
  for (let i = 0; i < total; i++) {
    if (signal?.aborted) throw new DOMException('cancelado', 'AbortError');
    const t = start + i / fps;
    if (Math.abs(video.currentTime - t) > 1e-4) { video.currentTime = t; await once(video, 'seeked'); }
    ts += 1000 / fps;                                    // timestamps must be strictly increasing
    const r = landmarker.detectForVideo(video, Math.round(ts));
    frames.push(r.worldLandmarks?.[0] ? { t: t - start, world: plain(r.worldLandmarks[0]), image: plain(r.landmarks[0]) } : null);
    onProgress?.((i + 1) / total, frames[frames.length - 1], i);
  }
  if (url && typeof source !== 'string') URL.revokeObjectURL(url);
  const found = frames.filter(Boolean).length;
  return { version: 1, fps, start, duration: duration - start, width: w, height: h, aspect: w / h, found, frames };
}
const plain = arr => arr.map(l => ({ x: +l.x.toFixed(5), y: +l.y.toFixed(5), z: +l.z.toFixed(5), visibility: +(l.visibility ?? 1).toFixed(3) }));

/**
 * Real-time puppeteering from the webcam (or any playing video): drives a rig every frame.
 *   const live = new LiveMocap(hero, { video: myVideoEl });   // or { camera: true } to open the webcam
 *   await live.start();  ...  in your update loop: live.update(dt);   ...  live.stop();
 * One-Euro filtering keeps it responsive but stable. Pass { mirror: true } for selfie-style control.
 */
export class LiveMocap {
  constructor(model, { video = null, camera = false, model: modelVariant = 'lite', mirror = true, minCutoff = 1.2, beta = 0.6, base } = {}) {
    this.target = model; this.video = video; this.camera = camera; this.variant = modelVariant; this.mirror = mirror; this.base = base;
    this.solver = new MocapSolver(model);
    this.filters = Array.from({ length: 33 }, () => [0, 1, 2].map(() => new OneEuro(minCutoff, beta)));
    this.detected = false; this.landmarks = null; this.image = null;
  }
  async start() {
    if (!this.video) { this.video = document.createElement('video'); this.video.playsInline = true; this.video.muted = true; }
    if (this.camera && !this.video.srcObject) {
      this.stream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 }, audio: false });
      this.video.srcObject = this.stream;
    }
    await this.video.play().catch(() => {});
    this.landmarker = await loadPoseLandmarker({ model: this.variant, mode: 'VIDEO', base: this.base });
    this.running = true;
    return this;
  }
  stop() { this.running = false; this.stream?.getTracks().forEach(t => t.stop()); this.stream = null; }
  /** Call once per frame. Returns true when a person was found this frame. */
  update() {
    if (!this.running || !this.landmarker || this.video.readyState < 2) return false;
    const now = performance.now();
    if (now <= (this._last || 0)) return this.detected;
    this._last = now;
    const r = this.landmarker.detectForVideo(this.video, now);
    const w = r.worldLandmarks?.[0];
    this.detected = !!w;
    if (!w) return false;
    this.image = r.landmarks[0];
    const pts = w.map((l, j) => {
      const v = toWomb(l), f = this.filters[j];
      if (this.mirror) v.x = -v.x;
      return new THREE.Vector3(f[0].filter(v.x, now), f[1].filter(v.y, now), f[2].filter(v.z, now));
    });
    if (this.mirror) for (const [a, b] of MIRROR_PAIRS) { const t = pts[a]; pts[a] = pts[b]; pts[b] = t; }
    this.landmarks = pts;
    this.solver.solve(pts);
    this.solver.applyTo(this.target);
    return true;
  }
}
const MIRROR_PAIRS = [[1, 4], [2, 5], [3, 6], [7, 8], [9, 10], [11, 12], [13, 14], [15, 16], [17, 18], [19, 20], [21, 22], [23, 24], [25, 26], [27, 28], [29, 30], [31, 32]];

/** One-Euro filter (Casiez et al. 2012): low jitter when still, low lag when moving fast. */
export class OneEuro {
  constructor(minCutoff = 1, beta = 0.5, dCutoff = 1) { Object.assign(this, { minCutoff, beta, dCutoff }); this.x = null; this.dx = 0; this.t = 0; }
  filter(x, tMs) {
    if (this.x === null) { this.x = x; this.t = tMs; return x; }
    const dt = Math.max(1e-3, (tMs - this.t) / 1000); this.t = tMs;
    const a = c => 1 / (1 + 1 / (2 * Math.PI * c * dt));
    const dx = (x - this.x) / dt;
    this.dx += a(this.dCutoff) * (dx - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += a(cutoff) * (x - this.x);
    return this.x;
  }
}

/** Draw the 2D skeleton over a video/canvas (for previews). */
export function drawLandmarks(ctx, image, { color = '#ff5c8a', w = ctx.canvas.width, h = ctx.canvas.height, edges = POSE_EDGES } = {}) {
  if (!image) return;
  ctx.lineWidth = Math.max(2, w / 400); ctx.strokeStyle = color; ctx.fillStyle = '#fff';
  for (const [a, b] of edges) {
    const p = image[a], q = image[b];
    if ((p.visibility ?? 1) < 0.3 || (q.visibility ?? 1) < 0.3) continue;
    ctx.beginPath(); ctx.moveTo(p.x * w, p.y * h); ctx.lineTo(q.x * w, q.y * h); ctx.stroke();
  }
  for (let j = 11; j < 33; j++) { const p = image[j]; if ((p.visibility ?? 1) < 0.3) continue; ctx.beginPath(); ctx.arc(p.x * w, p.y * h, ctx.lineWidth * 1.3, 0, 7); ctx.fill(); }
}
