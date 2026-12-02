import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';

const DEG = Math.PI / 180;
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Physical sky + time of day. Drives the sun (and moon) light colour/intensity from atmospheric transmittance,
 * regenerates image-based lighting (scene.environment) from the sky itself, and fades in stars at night.
 *   const sky = new SkySystem(world, { time: 16.5, timeScale: 0 });   // world.sky when World3D({ graphics })
 *   sky.time = 6.2;  sky.timeScale = 1 / 60  (1 game hour per real minute)   sky.turbidity = 4  sky.cloudiness = 0.3
 * Colours exposed for other systems: sky.sunColor, sky.sunIntensity, sky.ambientColor, sky.fogColor, sky.sunDirection,
 * sky.daylight (0 night .. 1 day).
 */
export class SkySystem {
  constructor(world, {
    time = 15.5, timeScale = 0, latitude = 38, season = 0.3 /* -1 winter .. 1 summer */, northOffset = 30,
    turbidity = 3.2, rayleigh = 1.4, mieCoefficient = 0.004, mieDirectionalG = 0.82,
    sunIntensity = 7, moonIntensity = 0.15, envIntensity = 0.38, stars = true, envResolution = 128, envUpdateAngle = 0.6,
    groundAlbedo = '#5b5546',
  } = {}) {
    Object.assign(this, { world, time, timeScale, latitude, season, northOffset, sunIntensityBase: sunIntensity, moonIntensity, envIntensity, envUpdateAngle });
    this.groundAlbedo = new THREE.Color(groundAlbedo);
    const sky = this.mesh = new Sky();
    sky.name = 'Sky'; sky.scale.setScalar(world.camera.far * 0.9); sky.frustumCulled = false;
    sky.material.depthWrite = false;
    this.uniforms = sky.material.uniforms;
    Object.assign(this, { turbidity, rayleigh, mieCoefficient, mieDirectionalG });
    world.scene.add(sky);
    if (stars) { this.stars = makeStars(world.camera.far * 0.85); world.scene.add(this.stars); }

    // lights
    this.sun = world.sun;
    this.moon = new THREE.DirectionalLight('#9fb5ff', 0); this.moon.castShadow = false;
    world.scene.add(this.moon, this.moon.target);
    this.hemi = world.hemi;

    // image based lighting from the sky
    this.pmrem = new THREE.PMREMGenerator(world.renderer);
    this.envScene = new THREE.Scene();
    this.envSky = new Sky(); this.envSky.scale.setScalar(50); this.envSky.material = sky.material;
    this.envGround = new THREE.Mesh(new THREE.SphereGeometry(40, 24, 12, 0, Math.PI * 2, Math.PI / 2 + 0.02, Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x333333, side: THREE.BackSide }));
    this.envScene.add(this.envSky, this.envGround);
    this.envRT = null; this._lastEnvDir = new THREE.Vector3(0, -2, 0); this._envTimer = 0;

    this.sunDirection = new THREE.Vector3(0, 1, 0);
    this.sunColor = new THREE.Color(); this.ambientColor = new THREE.Color(); this.fogColor = new THREE.Color();
    this.sunIntensity = 0; this.daylight = 1;
    this.update(0, true);
  }
  get turbidity() { return this.uniforms.turbidity.value; } set turbidity(v) { this.uniforms.turbidity.value = v; this._dirtyEnv = true; }
  get rayleigh() { return this.uniforms.rayleigh.value; } set rayleigh(v) { this.uniforms.rayleigh.value = v; this._dirtyEnv = true; }
  get mieCoefficient() { return this.uniforms.mieCoefficient.value; } set mieCoefficient(v) { this.uniforms.mieCoefficient.value = v; this._dirtyEnv = true; }
  get mieDirectionalG() { return this.uniforms.mieDirectionalG.value; } set mieDirectionalG(v) { this.uniforms.mieDirectionalG.value = v; }

  /** Sun direction for the current time (simple solar model: hour angle, latitude, declination by season). */
  sunDir(time = this.time, out = new THREE.Vector3()) {
    const H = (time - 12) / 24 * Math.PI * 2, lat = this.latitude * DEG, dec = 23.44 * DEG * this.season;
    const el = Math.asin(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(H));
    let az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(lat) - Math.tan(dec) * Math.cos(lat));
    az += this.northOffset * DEG;
    return out.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).normalize();
  }

  update(dt, force = false) {
    if (this.timeScale) this.time = ((this.time + dt * this.timeScale) % 24 + 24) % 24;
    const d = this.sunDir(this.time, this.sunDirection);
    this.uniforms.sunPosition.value.copy(d);
    const el = Math.asin(d.y);
    // Kasten-Young air mass + per-channel optical depth (Rayleigh ~ λ^-4 + aerosols from turbidity)
    const zen = Math.max(0, 90 - el / DEG);
    const m = 1 / (Math.cos(Math.min(zen, 90) * DEG) + 0.50572 * Math.pow(96.07995 - Math.min(zen, 90), -1.6364));
    const aer = 0.035 * this.turbidity;
    const T = [Math.exp(-(0.045 * this.rayleigh / 1.4 + aer) * m), Math.exp(-(0.098 * this.rayleigh / 1.4 + aer * 1.08) * m), Math.exp(-(0.23 * this.rayleigh / 1.4 + aer * 1.2) * m)];
    const max = Math.max(...T, 1e-6);
    this.sunColor.setRGB(T[0] / max, T[1] / max, T[2] / max);
    const horizonFade = smooth(-0.035, 0.05, d.y);
    this.daylight = smooth(-0.12, 0.25, d.y);
    this.sunIntensity = this.sunIntensityBase * horizonFade * Math.pow(max, 0.6);
    if (this.sun) {
      this.sun.color.copy(this.sunColor); this.sun.intensity = this.sunIntensity;
      this.world.sunOffset?.copy(d).multiplyScalar(60);
      this.sun.visible = this.sunIntensity > 1e-3;
    }
    // moon: opposite side of the sky, cool and dim
    const moonUp = smooth(-0.05, 0.15, -d.y);
    this.moon.intensity = this.moonIntensity * moonUp;
    this.moon.position.copy(d).multiplyScalar(-60).add(this.world.camera.position);
    this.moon.target.position.copy(this.world.camera.position);
    // ambient / fog colours (approximate sky radiance)
    const day = this.daylight, dusk = smooth(0.35, 0.02, d.y) * smooth(-0.15, 0.02, d.y);
    this.ambientColor.setRGB(0.42, 0.56, 0.85).multiplyScalar(0.2 + 0.8 * day).lerp(new THREE.Color(0.9, 0.5, 0.35), dusk * 0.6).multiplyScalar(Math.max(0.015, day));
    this.fogColor.setRGB(0.62, 0.72, 0.86).lerp(new THREE.Color(1.0, 0.62, 0.42), dusk * 0.75).multiplyScalar(0.03 + 0.97 * day);
    const night = 1 - smooth(-0.2, 0.0, d.y);
    this.fogColor.lerp(new THREE.Color(0.012, 0.018, 0.035), night);
    if (this.hemi) {
      this.hemi.color.copy(this.ambientColor); this.hemi.groundColor.copy(this.groundAlbedo).multiplyScalar(0.25 * day + 0.01);
      this.hemi.intensity = this.world.envReady ? 0.15 : 0.9;
    }
    if (this.stars) { this.stars.material.uniforms.opacity.value = smooth(-0.1, -0.24, d.y); this.stars.material.uniforms.time.value += dt; this.stars.visible = this.stars.material.uniforms.opacity.value > 0.01; }
    if (this.mesh.material.uniforms.up) this.mesh.material.uniforms.up.value.set(0, 1, 0);
    // follow the camera so the sky never clips
    this.mesh.position.copy(this.world.camera.position);
    if (this.stars) this.stars.position.copy(this.world.camera.position);
    // re-bake IBL when the sun moved enough
    this._envTimer += dt;
    if (force || this._dirtyEnv || (this._lastEnvDir.angleTo(d) > this.envUpdateAngle * DEG && this._envTimer > 0.25)) this.bakeEnvironment();
  }

  bakeEnvironment() {
    const d = this.sunDirection;
    this._lastEnvDir.copy(d); this._envTimer = 0; this._dirtyEnv = false;
    // ground bounce: albedo lit by sun + sky
    const g = this.groundAlbedo.clone().multiply(this.sunColor).multiplyScalar(Math.max(0, d.y) * this.sunIntensity * 0.06).add(this.ambientColor.clone().multiplyScalar(0.2));
    this.envGround.material.color.copy(g);
    const prev = this.envRT;
    this.envRT = this.pmrem.fromScene(this.envScene, 0, 0.1, 200);
    const s = this.world.scene;
    s.environment = this.envRT.texture;
    s.environmentIntensity = this.envIntensity * (0.35 + 0.65 * this.daylight) + 0.02;
    this.world.envReady = true;
    prev?.dispose();
  }
  dispose() { this.envRT?.dispose(); this.pmrem.dispose(); this.world.scene.remove(this.mesh, this.stars, this.moon); }
}

function makeStars(radius, count = 2500) {
  const pos = new Float32Array(count * 3), size = new Float32Array(count);
  let s = 7;
  const r = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  for (let i = 0; i < count; i++) {
    const u = r() * 2 - 1, t = r() * Math.PI * 2, q = Math.sqrt(1 - u * u);
    pos.set([q * Math.cos(t) * radius, Math.abs(u) * radius, q * Math.sin(t) * radius], i * 3);
    size[i] = 0.6 + Math.pow(r(), 6) * 3.2;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('size', new THREE.BufferAttribute(size, 1));
  const m = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    uniforms: { opacity: { value: 0 }, time: { value: 0 } },
    vertexShader: `attribute float size; uniform float time; varying float vTw;
      void main(){ vTw = 0.7 + 0.3 * sin(time * 2.0 + position.x * 0.013 + position.z * 0.021);
        vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = size; }`,
    fragmentShader: `uniform float opacity; varying float vTw;
      void main(){ float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.0, d); gl_FragColor = vec4(vec3(9.0, 9.5, 11.0) * vTw, a * opacity); }`,
  });
  const p = new THREE.Points(g, m); p.frustumCulled = false; p.renderOrder = -1; p.name = 'Stars';
  return p;
}
