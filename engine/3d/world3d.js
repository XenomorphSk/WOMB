import * as THREE from 'three';

/**
 * World3D: renderer + scene + camera + lighting presets, PBR environment, shadows, fog, sky and optional post FX.
 *   const world = new World3D(game, { sky: true, shadows: true, fog: [20, 120], bloom: { strength: 0.4 } });
 *   world.add(mesh);  world.colliders.push(mesh) (ground for raycasts / controllers)
 *   world.raycastDown(x, z) -> { point, normal, object } | null
 * Rendering happens automatically in game.onRender.
 */
export class World3D {
  constructor(game, {
    background = '#a9c4e8', sky = true, skyColors = ['#3f7fd6', '#bcd8f5', '#e9e1d6'], fog = [30, 160], shadows = true, shadowSize = 40,
    exposure = 1.0, environment = true, pixelRatio = Math.min(window.devicePixelRatio, 2), antialias = true,
    fov = 55, near = 0.05, far = 1000, sun = { color: '#fff4e0', intensity: 2.6, position: [12, 22, 8] }, hemi = { sky: '#cfe3ff', ground: '#4b3f36', intensity: 0.9 },
    bloom = null, ssao = false,
  } = {}) {
    this.game = game;
    const r = this.renderer = new THREE.WebGLRenderer({ canvas: game.canvas, antialias, powerPreference: 'high-performance' });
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
    this.raycaster = new THREE.Raycaster();
    this.mixers = [];
    this.composer = null;
    if (bloom || ssao) this.enablePost({ bloom, ssao });
    const resize = () => {
      const w = game.canvas.clientWidth, h = game.canvas.clientHeight;
      r.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
      this.composer?.setSize(w, h);
    };
    window.addEventListener('resize', resize);
    game.onUpdate(dt => { for (const m of this.mixers) m.update(dt); });
    game.onRender(() => this.render());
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

  add(...objs) { for (const o of objs) this.scene.add(o); return objs[0]; }
  remove(...objs) { for (const o of objs) { this.scene.remove(o); this.colliders = this.colliders.filter(c => c !== o); } }
  /** Add objects that cast/receive shadows and count as ground/walls for controllers & foot IK. */
  addCollider(...objs) { for (const o of objs) { o.traverse(m => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } }); this.scene.add(o); this.colliders.push(o); } return objs[0]; }

  /** Play a glTF's own animations the simple way (no Animator): returns the AnimationMixer. */
  mixer(root) { const m = new THREE.AnimationMixer(root); this.mixers.push(m); return m; }

  /** Keep the shadow camera centred on a target (call each frame for big worlds). */
  followShadow(target) {
    if (!this.sun) return;
    const p = target.isVector3 ? target : target.position;
    this.sun.target.position.copy(p); this.sun.position.copy(p).add(this.sunOffset);
  }

  raycast(origin, dir, far = 100, objects = this.colliders) {
    this.raycaster.set(origin, dir); this.raycaster.far = far;
    const h = this.raycaster.intersectObjects(objects, true)[0];
    if (!h) return null;
    const normal = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
    return { point: h.point, normal, object: h.object, distance: h.distance };
  }
  raycastDown(x, z, fromY = 100, far = 200) { return this.raycast(new THREE.Vector3(x, fromY, z), new THREE.Vector3(0, -1, 0), far); }
  /** Raycast from the mouse / screen point (pixels) into the scene. */
  pick(sx, sy, objects = this.scene.children) {
    const ndc = new THREE.Vector2((sx / this.game.canvas.clientWidth) * 2 - 1, -(sy / this.game.canvas.clientHeight) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera); this.raycaster.far = Infinity;
    return this.raycaster.intersectObjects(objects, true)[0] || null;
  }

  render() { if (this.composer) this.composer.render(); else this.renderer.render(this.scene, this.camera); }
}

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
