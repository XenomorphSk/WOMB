import * as THREE from 'three';
import { RenderPipeline, deepMerge } from './pipeline.js';
import { SkySystem } from './sky.js';
import { CascadedShadows } from './shadows.js';
import { QUALITY, detectQuality, PerfHUD, DistanceCuller } from './perf.js';

/**
 * World3D: renderer + scene + camera + lighting presets, PBR environment, shadows, fog, sky and optional post FX.
 *   const world = new World3D(game, { sky: true, shadows: true, fog: [20, 120], bloom: { strength: 0.4 } });   // classic
 *   const world = new World3D(game, { graphics: 'auto', time: 17.5 });   // realistic: HDR pipeline, physical sky +
 *     time of day, sky IBL, cascaded shadows, AO, bloom, sun shafts, height fog, eye adaptation, AgX, dynamic resolution.
 *     graphics: 'auto' | 'low' | 'medium' | 'high' | 'ultra';  post: { …RenderPipeline settings overrides };
 *     world.setQuality('ultra')  world.sky.time = 6.5  world.sky.timeScale = 1/60  world.stats(true)
 *   world.add(mesh);  world.colliders.push(mesh) (ground for raycasts / controllers)
 *   world.raycastDown(x, z) -> { point, normal, object } | null
 * Rendering happens automatically in game.onRender.
 */
export class World3D {
  constructor(game, {
    background = '#a9c4e8', sky = true, skyColors = ['#3f7fd6', '#bcd8f5', '#e9e1d6'], fog = [30, 160], shadows = true, shadowSize = 40,
    exposure = 1.0, environment = true, pixelRatio = Math.min(window.devicePixelRatio, 2), antialias = true,
    fov = 55, near = 0.05, far = 1000, sun = { color: '#fff4e0', intensity: 2.6, position: [12, 22, 8] }, hemi = { sky: '#cfe3ff', ground: '#4b3f36', intensity: 0.9 },
    bloom = null, ssao = false, graphics = false, post = {}, time = 15.5, timeScale = 0, skyOptions = {}, targetFps = 60,
  } = {}) {
    this.game = game;
    if (graphics) {                       // realistic stack: post handles AA, sky replaces the gradient, fog is volumetric
      antialias = false; fog = false; sky = false; environment = false;
      if (far === 1000) far = 3000;
    }
    const r = this.renderer = new THREE.WebGLRenderer({ canvas: game.canvas, antialias, powerPreference: 'high-performance', stencil: false });
    r.setPixelRatio(pixelRatio);
    r.setSize(game.canvas.clientWidth, game.canvas.clientHeight, false);
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = exposure;
    r.shadowMap.enabled = !!shadows; r.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(background);
    if (fog) this.scene.fog = new THREE.Fog(new THREE.Color(skyColors[1] || background), fog[0], fog[1]);
    this.camera = new THREE.PerspectiveCamera(fov, game.canvas.clientWidth / game.canvas.clientHeight, near, far);
    this.camera.position.set(0, 3, 8);

    if (hemi) { this.hemi = new THREE.HemisphereLight(hemi.sky, hemi.ground, hemi.intensity); this.scene.add(this.hemi); }
    if (sun) {
      const s = this.sun = new THREE.DirectionalLight(sun.color, sun.intensity);
      s.position.set(...sun.position); s.castShadow = !!shadows;
      s.shadow.mapSize.set(2048, 2048); s.shadow.bias = -0.0004; s.shadow.normalBias = 0.03;
      const c = s.shadow.camera; c.left = c.bottom = -shadowSize / 2; c.right = c.top = shadowSize / 2; c.near = 0.5; c.far = 120;
      this.sunOffset = new THREE.Vector3(...sun.position);
      this.scene.add(s, s.target);
    }
    if (environment) this._env();
    if (sky) this.sky = makeSky(skyColors, far * 0.9), this.scene.add(this.sky);

    this.colliders = [];
    this.terrains = [];
    this.raycaster = new THREE.Raycaster();
    this.mixers = [];
    this.updaters = [];
    this.composer = null;
    this.culler = new DistanceCuller(this.camera);
    if (bloom || ssao) this.enablePost({ bloom, ssao });
    if (graphics) this._initGraphics(graphics, { post, time, timeScale, skyOptions, targetFps });
    const resize = () => {
      const w = game.canvas.clientWidth, h = game.canvas.clientHeight;
      r.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
      this.composer?.setSize(w, h); this.pipeline?.setSize(w, h); this.csm?.resize();
    };
    this._resize = resize;
    window.addEventListener('resize', resize);
    this._last = performance.now();
    game.onUpdate(dt => {
      for (const m of this.mixers) m.update(dt);
      for (const u of this.updaters) u(dt, this);
      this.culler.update(dt);
    });
    game.onRender(() => this.render());
  }

  // ---------------------------------------------------------------- realistic graphics stack
  _initGraphics(graphics, { post, time, timeScale, skyOptions, targetFps }) {
    let q = graphics === true ? 'auto' : graphics;
    if (q === 'auto') { const d = detectQuality(this.renderer); q = d.quality; this.gpu = d.gpu; }
    this.quality = q;
    const P = this.preset = deepMerge(structuredClone(QUALITY[q] || QUALITY.high), {});
    this._userPost = post;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, P.pixelRatio));
    this.renderer.shadowMap.enabled = true; this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.scene.background = null; this.scene.fog = null;
    if (!this.hemi) { this.hemi = new THREE.HemisphereLight('#cfe3ff', '#4b3f36', 0.2); this.scene.add(this.hemi); }
    if (!this.sun) { this.sun = new THREE.DirectionalLight('#fff', 3); this.sunOffset = new THREE.Vector3(30, 60, 20); this.scene.add(this.sun, this.sun.target); }
    this.sky = new SkySystem(this, { time, timeScale, envResolution: P.envResolution, ...skyOptions });
    this._setupShadows(P.shadows);
    this.pipeline = new RenderPipeline(this.renderer, this.scene, this.camera, { sky: this.sky, settings: deepMerge({ msaa: P.msaa, fxaa: P.fxaa, ...P.post }, post) });
    this.pipeline.targetFps = targetFps;
    this.culler.scale = P.drawDistance;
  }
  _setupShadows(cfg) {
    this.csm?.dispose(); this.csm = null;
    const sun = this.sun;
    if (cfg.type === 'csm') {
      this.csm = new CascadedShadows(this, { cascades: cfg.cascades, size: cfg.size, maxFar: cfg.distance });
      this.csm.scan();
      sun.castShadow = false;
    } else {
      sun.castShadow = true; sun.shadow.mapSize.set(cfg.size, cfg.size);
      const c = sun.shadow.camera, half = cfg.distance / 2;
      c.left = c.bottom = -half; c.right = c.top = half; c.near = 1; c.far = 400; c.updateProjectionMatrix();
      sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.04; sun.shadow.map?.dispose(); sun.shadow.map = null;
      this._shadowDistance = cfg.distance;
    }
  }
  /** Switch preset at runtime ('low' | 'medium' | 'high' | 'ultra'). */
  setQuality(q) {
    if (!this.pipeline) return this._initGraphics(q, { post: {}, time: 15.5, timeScale: 0, skyOptions: {}, targetFps: 60 });
    if (q === 'auto') q = detectQuality(this.renderer).quality;
    this.quality = q;
    const P = this.preset = structuredClone(QUALITY[q]);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, P.pixelRatio));
    const old = this.pipeline; const target = old.targetFps;
    this.pipeline = new RenderPipeline(this.renderer, this.scene, this.camera, { sky: this.sky, settings: deepMerge({ msaa: P.msaa, fxaa: P.fxaa, ...P.post }, this._userPost || {}) });
    this.pipeline.targetFps = target; old.dispose();
    this._setupShadows(P.shadows);
    this.culler.scale = P.drawDistance;
    this._resize();
    return q;
  }
  /** Performance overlay (fps, ms, draw calls, triangles, resolution scale). */
  stats(on = true) { if (on && !this.hud) this.hud = new PerfHUD(this); else if (!on && this.hud) { this.hud.dispose(); this.hud = null; } return this; }
  /** Run a function every frame (terrain streaming, foliage, water…). */
  onUpdate(fn) { this.updaters.push(fn); return fn; }
  /** Register a Terrain: it becomes ground for raycasts, controllers and foot IK (analytic, no triangle raycasts). */
  addTerrain(t) { this.terrains.push(t); this.scene.add(t.group || t); t.attach?.(this); return t; }
  /** FootIK-compatible ground function: new FootIK({ ground: world.ground }). */
  get ground() {
    return this._groundFn ||= (x, z, fromY = 100, dist = 200) => {
      const h = this.raycast(_go.set(x, fromY, z), _gd.set(0, -1, 0), dist);
      return h ? { y: h.point.y, normal: h.normal } : null;
    };
  }

  _updateSingleShadow() {
    const s = this.sun; if (!s || !s.castShadow || this.csm) return;
    const cam = this.camera, d = this._shadowDistance || 60;
    const center = cam.getWorldDirection(_sv).multiplyScalar(d * 0.35).add(cam.position);
    const dir = this.sky ? this.sky.sunDirection : _sv2.copy(this.sunOffset).normalize();
    // snap to shadow texels so the shadows don't shimmer when the camera moves
    const texel = d / s.shadow.mapSize.x;
    _sq.setFromUnitVectors(_up, dir); const inv = _sq.clone().invert();
    center.applyQuaternion(inv); center.x = Math.round(center.x / texel) * texel; center.z = Math.round(center.z / texel) * texel; center.applyQuaternion(_sq);
    s.target.position.copy(center); s.position.copy(center).addScaledVector(dir, 150);
    s.shadow.camera.far = 300;
  }

  async _env() {
    const { RoomEnvironment } = await import('three/addons/environments/RoomEnvironment.js');
    const pm = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.45;
  }

  /** Optional post-processing: bloom (strength/radius/threshold) and SSAO. */
  async enablePost({ bloom = null, ssao = false } = {}) {
    const [{ EffectComposer }, { RenderPass }, { OutputPass }] = await Promise.all([
      import('three/addons/postprocessing/EffectComposer.js'), import('three/addons/postprocessing/RenderPass.js'), import('three/addons/postprocessing/OutputPass.js'),
    ]);
    const c = new EffectComposer(this.renderer);
    c.addPass(new RenderPass(this.scene, this.camera));
    if (ssao) { const { SAOPass } = await import('three/addons/postprocessing/SAOPass.js'); const p = new SAOPass(this.scene, this.camera); p.params.saoIntensity = 0.02; c.addPass(p); }
    if (bloom) {
      const { UnrealBloomPass } = await import('three/addons/postprocessing/UnrealBloomPass.js');
      const b = typeof bloom === 'object' ? bloom : {};
      c.addPass(new UnrealBloomPass(new THREE.Vector2(256, 256), b.strength ?? 0.35, b.radius ?? 0.4, b.threshold ?? 0.85));
    }
    c.addPass(new OutputPass());
    c.setSize(this.game.canvas.clientWidth, this.game.canvas.clientHeight);
    this.composer = c;
  }

  add(...objs) { for (const o of objs) { this.scene.add(o); this.csm?.scan(o); } return objs[0]; }
  remove(...objs) { for (const o of objs) { this.scene.remove(o); this.colliders = this.colliders.filter(c => c !== o); } }
  /** Add objects that cast/receive shadows and count as ground/walls for controllers & foot IK. */
  addCollider(...objs) { for (const o of objs) { o.traverse(m => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } }); this.scene.add(o); this.csm?.scan(o); this.colliders.push(o); } return objs[0]; }

  /** Play a glTF's own animations the simple way (no Animator): returns the AnimationMixer. */
  mixer(root) { const m = new THREE.AnimationMixer(root); this.mixers.push(m); return m; }

  /** Keep the shadow camera centred on a target (call each frame for big worlds). */
  followShadow(target) {
    if (!this.sun || this.pipeline) return;              // the realistic stack places shadows around the camera itself
    const p = target.isVector3 ? target : target.position;
    this.sun.target.position.copy(p); this.sun.position.copy(p).add(this.sunOffset);
  }

  raycast(origin, dir, far = 100, objects = this.colliders) {
    let best = null;
    if (objects.length) {
      this.raycaster.set(origin, dir); this.raycaster.far = far;
      const h = this.raycaster.intersectObjects(objects, true)[0];
      if (h) best = { point: h.point, normal: h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : new THREE.Vector3(0, 1, 0), object: h.object, distance: h.distance };
    }
    for (const t of this.terrains) {
      const h = t.raycast(origin, dir, best ? best.distance : far);
      if (h && (!best || h.distance < best.distance)) best = h;
    }
    return best;
  }
  raycastDown(x, z, fromY = 100, far = 200) { return this.raycast(new THREE.Vector3(x, fromY, z), new THREE.Vector3(0, -1, 0), far); }
  /** Raycast from the mouse / screen point (pixels) into the scene. */
  pick(sx, sy, objects = this.scene.children) {
    const ndc = new THREE.Vector2((sx / this.game.canvas.clientWidth) * 2 - 1, -(sy / this.game.canvas.clientHeight) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera); this.raycaster.far = Infinity;
    return this.raycaster.intersectObjects(objects, true)[0] || null;
  }

  render() {
    const now = performance.now(), dt = Math.min(0.1, (now - this._last) / 1000); this._last = now;
    this.renderer.info.autoReset = false; this.renderer.info.reset();
    if (this.pipeline) {
      this.camera.updateMatrixWorld();
      this.sky.update(dt);
      if (this.csm) { this.csm.update(dt, this.sky.sunDirection, this.sky.sunColor, this.sky.sunIntensity); this.sun.visible = false; }
      else this._updateSingleShadow();
      this.pipeline.render(dt);
      this.hud?.update(dt);
      return;
    }
    if (this.composer) this.composer.render(); else this.renderer.render(this.scene, this.camera);
    this.hud?.update(dt);
  }
}

const _go = new THREE.Vector3(), _gd = new THREE.Vector3(), _sv = new THREE.Vector3(), _sv2 = new THREE.Vector3(), _sq = new THREE.Quaternion(), _up = new THREE.Vector3(0, 1, 0);

function makeSky([top, horizon, bottom], radius) {
  const geo = new THREE.SphereGeometry(radius, 32, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color(top) }, horizon: { value: new THREE.Color(horizon) }, bottom: { value: new THREE.Color(bottom) } },
    vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }',
    fragmentShader: `uniform vec3 top; uniform vec3 horizon; uniform vec3 bottom; varying vec3 vP;
      void main(){ float h = vP.y; vec3 c = h > 0. ? mix(horizon, top, pow(h, .6)) : mix(horizon, bottom, pow(-h, .4));
      gl_FragColor = vec4(c, 1.);
      #include <colorspace_fragment>
      }`,
  });
  const m = new THREE.Mesh(geo, mat); m.name = 'Sky'; m.renderOrder = -1; m.frustumCulled = false;
  return m;
}

/** Procedural checker/grid texture for prototyping ground and blocks. */
export function gridTexture({ size = 512, cells = 8, a = '#8d939c', b = '#7f858e', line = '#6b7079', repeat = 1 } = {}) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'), s = size / cells;
  for (let y = 0; y < cells; y++) for (let x = 0; x < cells; x++) { g.fillStyle = (x + y) % 2 ? a : b; g.fillRect(x * s, y * s, s, s); }
  g.strokeStyle = line; g.lineWidth = 2; for (let i = 0; i <= cells; i++) { g.beginPath(); g.moveTo(i * s, 0); g.lineTo(i * s, size); g.moveTo(0, i * s); g.lineTo(size, i * s); g.stroke(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat, repeat); t.anisotropy = 8;
  return t;
}

/** Quick primitives: box/ramp/stairs with standard material (great for greyboxing levels). */
export const Blocks = {
  box(w, h, d, { color = '#9aa3ad', map = null, position = [0, 0, 0], rotation = [0, 0, 0] } = {}) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial({ color, map, roughness: 0.8 }));
    m.position.set(...position); m.rotation.set(...rotation); m.castShadow = m.receiveShadow = true; return m;
  },
  stairs(steps = 6, { width = 2, stepH = 0.18, stepD = 0.35, color = '#b0a89c', position = [0, 0, 0], rotationY = 0 } = {}) {
    const g = new THREE.Group();
    for (let i = 0; i < steps; i++) {
      const s = Blocks.box(width, stepH * (i + 1), stepD, { color });
      s.position.set(0, stepH * (i + 1) / 2, i * stepD); g.add(s);
    }
    g.position.set(...position); g.rotation.y = rotationY; return g;
  },
  ramp(w, h, d, { color = '#a3988a', position = [0, 0, 0], rotationY = 0 } = {}) {
    const shape = new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(d, 0), new THREE.Vector2(d, h)]);
    const geo = new THREE.ExtrudeGeometry(shape, { depth: w, bevelEnabled: false });
    geo.rotateY(-Math.PI / 2); geo.translate(w / 2, 0, 0);
    const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color, roughness: 0.85 }));
    m.position.set(...position); m.rotation.y = rotationY; m.castShadow = m.receiveShadow = true; return m;
  },
};
