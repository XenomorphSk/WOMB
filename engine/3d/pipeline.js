import * as THREE from 'three';
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js';

/**
 * Womb HDR render pipeline (WebGL2). One scene pass into a half-float target (MSAA on high/ultra), then cheap
 * full-screen passes at reduced resolution:
 *   depth-only ambient occlusion (half res, bilateral blur) · physically-based bloom (13-tap down / tent up mip chain)
 *   · volumetric sun shafts (quarter res radial blur) · eye adaptation (log-luminance mip, temporal) · exponential
 *   height fog with sun in-scattering (aerial perspective) · AgX/ACES tone mapping · colour grading (white balance,
 *   contrast, saturation, lift/gamma/gain) · vignette, grain, chromatic aberration · FXAA · dynamic resolution.
 *
 *   world.pipeline.settings.bloom.strength = 0.06;  world.pipeline.settings.fog.density = 0.02;
 *   world.pipeline.settings.grading.saturation = 1.1;  world.pipeline.targetFps = 60;
 */
export const DEFAULT_SETTINGS = () => ({
  resolutionScale: 1, dynamicResolution: true, minScale: 0.6, maxScale: 1, msaa: 4, fxaa: false,
  ao: { enabled: true, radius: 1.2, intensity: 1.1, bias: 0.05, samples: 12, strength: 0.85 },
  bloom: { enabled: true, strength: 0.045, radius: 0.85, threshold: 0.0, levels: 6 },
  rays: { enabled: true, intensity: 0.3, decay: 0.965, density: 0.9, samples: 40 },
  exposure: { auto: true, value: 1, compensation: 0, min: 0.03, max: 2.5, speedUp: 2.5, speedDown: 1.2, key: 0.16 },
  fog: { enabled: true, density: 0.0022, heightFalloff: 0.06, height: 0, start: 5, max: 0.97, sunScatter: 1, sunPower: 12, skyDistance: 4000 },
  tonemap: 'agx',            // 'agx' | 'aces' | 'neutral' | 'none'
  grading: { temperature: 0, tint: 0, contrast: 1.08, saturation: 1.08, vibrance: 0.1, lift: [0, 0, 0], gamma: [1, 1, 1], gain: [1, 1, 1] },
  vignette: 0.28, grain: 0.025, chromatic: 0.0, dither: true,
});

// three's tone mapping curves, renamed so they never clash with the renderer's own injected chunk
const TONEMAP = THREE.ShaderChunk.tonemapping_pars_fragment.replace(/toneMappingExposure/g, 'wombExposure').replace(/\b(\w+)ToneMapping\s*\(/g, 'womb$1TM(');
const VS = /* glsl */`varying vec2 vUv; void main(){ vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const COMMON = /* glsl */`
uniform float cameraNear; uniform float cameraFar; uniform mat4 projInv;
float viewZFromDepth(float d){ return (cameraNear * cameraFar) / ((cameraFar - cameraNear) * d - cameraFar); }
vec3 viewPosFrom(vec2 uv, float viewZ){ vec4 v = projInv * vec4(uv * 2.0 - 1.0, -1.0, 1.0); v.xyz /= v.w; return v.xyz * (viewZ / v.z); }
float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
float lum(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
`;

class FullscreenPass {
  constructor(fragmentShader, uniforms = {}, { defines = {}, blending = THREE.NoBlending } = {}) {
    this.material = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader, uniforms, defines, depthTest: false, depthWrite: false, blending, glslVersion: null, toneMapped: false });
    if (blending === THREE.AdditiveBlending) Object.assign(this.material, { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation });
    this.u = this.material.uniforms;
  }
}
const _tri = new THREE.BufferGeometry();
_tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
const _fsMesh = new THREE.Mesh(_tri); _fsMesh.frustumCulled = false;
const _fsScene = new THREE.Scene(); _fsScene.add(_fsMesh);
const _fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

const rt = (w, h, o = {}) => new THREE.WebGLRenderTarget(Math.max(1, w), Math.max(1, h), { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, ...o });

export class RenderPipeline {
  constructor(renderer, scene, camera, { settings = {}, sky = null } = {}) {
    this.renderer = renderer; this.scene = scene; this.camera = camera; this.sky = sky;
    this.settings = deepMerge(DEFAULT_SETTINGS(), settings);
    this.targetFps = 60; this.time = 0; this.frame = 0;
    this.sunDirection = new THREE.Vector3(0.3, 0.8, 0.2).normalize(); this.sunColor = new THREE.Color(1, 0.95, 0.85); this.sunIntensity = 3;
    this.fogColor = new THREE.Color('#9fb3cc');
    this._scaleTimer = 0; this._fpsAvg = 60; this.currentScale = this.settings.resolutionScale;
    this._buildPasses();
    this.setSize(renderer.domElement.clientWidth, renderer.domElement.clientHeight);
  }

  _buildPasses() {
    const S = this.settings;
    // ---------------- AO
    this.aoPass = new FullscreenPass(/* glsl */`
      ${COMMON}
      uniform sampler2D tDepth; uniform vec2 resolution; uniform float radius; uniform float intensity; uniform float bias; uniform float projScale; uniform float aspect;
      varying vec2 vUv;
      vec3 P(vec2 uv){ return viewPosFrom(uv, viewZFromDepth(texture2D(tDepth, uv).x)); }
      void main(){
        float d = texture2D(tDepth, vUv).x;
        if (d >= 0.99999) { gl_FragColor = vec4(1.0); return; }
        vec3 p = viewPosFrom(vUv, viewZFromDepth(d));
        vec2 px = 1.0 / resolution;
        vec3 pr = P(vUv + vec2(px.x, 0.0)), pl = P(vUv - vec2(px.x, 0.0)), pu = P(vUv + vec2(0.0, px.y)), pd = P(vUv - vec2(0.0, px.y));
        vec3 dx = abs(pr.z - p.z) < abs(p.z - pl.z) ? pr - p : p - pl;
        vec3 dy = abs(pu.z - p.z) < abs(p.z - pd.z) ? pu - p : p - pd;
        vec3 n = normalize(cross(dx, dy));
        float ssr = radius * projScale / -p.z;                   // radius in uv (height) units
        if (ssr < 1.5 * px.y) { gl_FragColor = vec4(1.0); return; }
        ssr = min(ssr, 0.25);
        float ang = ign(gl_FragCoord.xy) * 6.2831853, occ = 0.0, wsum = 0.0;
        for (int i = 0; i < SAMPLES; i++) {
          float t = (float(i) + 0.5) / float(SAMPLES);
          float a = ang + float(i) * 2.3999632;      // golden-angle spiral
          vec2 off = vec2(cos(a) / aspect, sin(a)) * ssr * t;
          vec3 s = P(vUv + off);
          vec3 v = s - p; float vv = dot(v, v);
          float f = max(0.0, 1.0 - vv / (radius * radius));
          occ += f * max(0.0, dot(v * inversesqrt(vv + 1e-6), n) - bias);
          wsum += 1.0;
        }
        float ao = clamp(1.0 - intensity * occ / wsum * 1.6, 0.0, 1.0);
        gl_FragColor = vec4(ao, ao, ao, 1.0);
      }`, { tDepth: { value: null }, resolution: { value: new THREE.Vector2() }, radius: { value: 1 }, intensity: { value: 1 }, bias: { value: 0.05 }, projScale: { value: 1 }, aspect: { value: 1 },
      cameraNear: { value: 0.1 }, cameraFar: { value: 1000 }, projInv: { value: new THREE.Matrix4() } }, { defines: { SAMPLES: S.ao.samples } });
    this.aoBlur = new FullscreenPass(/* glsl */`
      ${COMMON}
      uniform sampler2D tAO; uniform sampler2D tDepth; uniform vec2 dir; varying vec2 vUv;
      void main(){
        float z0 = viewZFromDepth(texture2D(tDepth, vUv).x);
        float s = 0.0, w = 0.0;
        for (int i = -3; i <= 3; i++) {
          vec2 uv = vUv + dir * float(i);
          float z = viewZFromDepth(texture2D(tDepth, uv).x);
          float wi = exp(-float(i * i) / 8.0) * exp(-abs(z - z0) / (abs(z0) * 0.04 + 0.05));
          s += texture2D(tAO, uv).r * wi; w += wi;
        }
        gl_FragColor = vec4(vec3(s / w), 1.0);
      }`, { tAO: { value: null }, tDepth: { value: null }, dir: { value: new THREE.Vector2() }, cameraNear: { value: 0.1 }, cameraFar: { value: 1000 }, projInv: { value: new THREE.Matrix4() } });

    // ---------------- bloom
    this.bloomDown = new FullscreenPass(/* glsl */`
      uniform sampler2D tSrc; uniform vec2 texel; uniform float threshold; uniform bool first; varying vec2 vUv;
      vec3 t(vec2 o){ return texture2D(tSrc, vUv + texel * o).rgb; }
      float karis(vec3 c){ return 1.0 / (1.0 + dot(c, vec3(0.2126, 0.7152, 0.0722))); }
      void main(){
        vec3 a = t(vec2(-2, 2)), b = t(vec2(0, 2)), c = t(vec2(2, 2)), d = t(vec2(-2, 0)), e = t(vec2(0)), f = t(vec2(2, 0)),
             g = t(vec2(-2, -2)), h = t(vec2(0, -2)), i = t(vec2(2, -2)), j = t(vec2(-1, 1)), k = t(vec2(1, 1)), l = t(vec2(-1, -1)), m = t(vec2(1, -1));
        vec3 o;
        if (first) {   // Karis average on the first mip kills fireflies (sun glints)
          vec3 g0 = (a + b + d + e) * 0.25, g1 = (b + c + e + f) * 0.25, g2 = (d + e + g + h) * 0.25, g3 = (e + f + h + i) * 0.25, g4 = (j + k + l + m) * 0.25;
          float w0 = karis(g0), w1 = karis(g1), w2 = karis(g2), w3 = karis(g3), w4 = karis(g4);
          o = (g0 * w0 * 0.125 + g1 * w1 * 0.125 + g2 * w2 * 0.125 + g3 * w3 * 0.125 + g4 * w4 * 0.5) / (w0 * 0.125 + w1 * 0.125 + w2 * 0.125 + w3 * 0.125 + w4 * 0.5);
          float br = max(o.r, max(o.g, o.b));
          o *= max(br - threshold, 0.0) / max(br, 1e-4);
          o = min(o, vec3(48.0));
        } else {
          o = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
        }
        gl_FragColor = vec4(o, 1.0);
      }`, { tSrc: { value: null }, texel: { value: new THREE.Vector2() }, threshold: { value: 0 }, first: { value: false } });
    this.bloomUp = new FullscreenPass(/* glsl */`
      uniform sampler2D tSrc; uniform vec2 texel; uniform float weight; varying vec2 vUv;
      vec3 t(vec2 o){ return texture2D(tSrc, vUv + texel * o).rgb; }
      void main(){
        vec3 u = t(vec2(0)) * 4.0 + (t(vec2(0, 1)) + t(vec2(-1, 0)) + t(vec2(1, 0)) + t(vec2(0, -1))) * 2.0 + t(vec2(-1, 1)) + t(vec2(1, 1)) + t(vec2(-1, -1)) + t(vec2(1, -1));
        gl_FragColor = vec4(u / 16.0 * weight, 1.0);
      }`, { tSrc: { value: null }, texel: { value: new THREE.Vector2() }, weight: { value: 1 } }, { blending: THREE.AdditiveBlending });

    // ---------------- sun shafts
    this.raysMask = new FullscreenPass(/* glsl */`
      ${COMMON}
      uniform sampler2D tDepth; uniform sampler2D tScene; uniform mat4 camWorld; uniform vec3 sunDir; varying vec2 vUv;
      void main(){
        float d = texture2D(tDepth, vUv).x;
        if (d < 0.99999) { gl_FragColor = vec4(0.0); return; }
        vec3 rd = normalize((camWorld * vec4(viewPosFrom(vUv, -1.0), 0.0)).xyz);
        float s = max(dot(rd, sunDir), 0.0);
        float m = pow(s, 200.0) * 1.2 + pow(s, 16.0) * 0.12;
        vec3 c = min(texture2D(tScene, vUv).rgb, vec3(2.0));
        gl_FragColor = vec4(c * m, 1.0);
      }`, { tDepth: { value: null }, tScene: { value: null }, camWorld: { value: new THREE.Matrix4() }, sunDir: { value: new THREE.Vector3() }, cameraNear: { value: 0.1 }, cameraFar: { value: 1000 }, projInv: { value: new THREE.Matrix4() } });
    this.raysBlur = new FullscreenPass(/* glsl */`
      uniform sampler2D tSrc; uniform vec2 sunUv; uniform float density; uniform float decay; uniform float stepScale; varying vec2 vUv;
      void main(){
        vec2 delta = (vUv - sunUv) * density * stepScale / float(SAMPLES);
        vec2 uv = vUv; float w = 1.0; vec3 acc = vec3(0.0); float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
        uv -= delta * jitter;
        for (int i = 0; i < SAMPLES; i++) { uv -= delta; acc += texture2D(tSrc, uv).rgb * w; w *= decay; }
        gl_FragColor = vec4(acc / float(SAMPLES) * 2.0, 1.0);
      }`, { tSrc: { value: null }, sunUv: { value: new THREE.Vector2() }, density: { value: 1 }, decay: { value: 0.96 }, stepScale: { value: 1 } }, { defines: { SAMPLES: Math.max(8, Math.round(S.rays.samples / 2)) } });

    // ---------------- eye adaptation
    this.lumPass = new FullscreenPass(/* glsl */`
      uniform sampler2D tScene; varying vec2 vUv;
      void main(){
        vec3 c = texture2D(tScene, vUv).rgb;
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        vec2 q = vUv - 0.5; float w = 1.0 - dot(q, q) * 1.6;      // centre weighted
        gl_FragColor = vec4(log2(max(l, 1e-4)) * w, w, 0.0, 1.0);
      }`, { tScene: { value: null } });
    this.adaptPass = new FullscreenPass(/* glsl */`
      uniform sampler2D tLum; uniform sampler2D tPrev; uniform float dt; uniform float key; uniform float comp; uniform float minE; uniform float maxE; uniform float up; uniform float down; uniform float lod; uniform bool reset;
      varying vec2 vUv;
      void main(){
        vec2 a = textureLod(tLum, vec2(0.5), lod).rg;
        float avgLog = a.x / max(a.y, 1e-3);
        float target = clamp(key / exp2(avgLog) * exp2(comp), minE, maxE);
        float prev = texture2D(tPrev, vec2(0.5)).r;
        if (reset || prev <= 0.0) { gl_FragColor = vec4(target, 0, 0, 1); return; }
        float lt = log2(target), lp = log2(prev);
        float speed = lt > lp ? up : down;
        gl_FragColor = vec4(exp2(lp + (lt - lp) * (1.0 - exp(-dt * speed))), 0.0, 0.0, 1.0);
      }`, { tLum: { value: null }, tPrev: { value: null }, dt: { value: 0 }, key: { value: 0.18 }, comp: { value: 0 }, minE: { value: 0.03 }, maxE: { value: 8 }, up: { value: 2 }, down: { value: 1 }, lod: { value: 7 }, reset: { value: true } });

    // ---------------- composite
    this.composite = new FullscreenPass(/* glsl */`
      ${THREE.ShaderChunk.common}
      ${TONEMAP}
      ${COMMON}
      uniform sampler2D tScene; uniform sampler2D tDepth; uniform sampler2D tAO; uniform sampler2D tBloom; uniform sampler2D tRays; uniform sampler2D tExposure;
      uniform bool useAO; uniform bool useBloom; uniform bool useRays; uniform bool useFog; uniform bool autoExposure;
      uniform float skyIntensity; uniform float aoStrength; uniform float bloomStrength; uniform float raysIntensity; uniform float exposure;
      uniform mat4 camWorld; uniform vec3 camPos; uniform vec3 sunDir; uniform vec3 sunColor; uniform float sunIntensity; uniform vec3 fogColor;
      uniform float fogDensity; uniform float fogFalloff; uniform float fogHeight; uniform float fogStart; uniform float fogMax; uniform float fogSunScatter; uniform float fogSunPower; uniform float fogSkyDistance;
      uniform int tonemap; uniform vec3 wb; uniform float contrast; uniform float saturation; uniform float vibrance; uniform vec3 lift; uniform vec3 gammaV; uniform vec3 gain;
      uniform float vignette; uniform float grain; uniform float chromatic; uniform float time; uniform vec2 resolution; uniform bool dither;
      varying vec2 vUv;
      vec3 toSRGB(vec3 c){ return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }
      void main(){
        vec2 uv = vUv;
        vec3 col;
        if (chromatic > 0.0) {
          vec2 dir = (uv - 0.5) * chromatic * 0.012;
          col = vec3(texture2D(tScene, uv + dir).r, texture2D(tScene, uv).g, texture2D(tScene, uv - dir).b);
        } else col = texture2D(tScene, uv).rgb;
        float d = texture2D(tDepth, uv).x;
        bool sky = d >= 0.99999;
        if (sky) col *= skyIntensity;
        if (useAO && !sky) col *= mix(1.0, texture2D(tAO, uv).r, aoStrength);
        // aerial perspective: exponential height fog + sun in-scattering
        if (useFog) {
          vec3 vp = viewPosFrom(uv, sky ? -fogSkyDistance : viewZFromDepth(d));
          vec3 wp = (camWorld * vec4(vp, 1.0)).xyz;
          vec3 ray = wp - camPos; float dist = length(ray); vec3 rd = ray / max(dist, 1e-4);
          float camF = fogDensity * exp(-fogFalloff * (camPos.y - fogHeight));
          float fall = fogFalloff * ray.y;
          float line = abs(fall) > 0.01 ? (1.0 - exp(-fall)) / fall : 1.0 - 0.5 * fall;
          float amt = clamp(1.0 - exp(-camF * line * max(dist - fogStart, 0.0)), 0.0, fogMax);
          if (sky) amt *= 0.85;
          float sunAmt = pow(max(dot(rd, sunDir), 0.0), fogSunPower);
          vec3 inscatter = fogColor + sunColor * sunIntensity * 0.03 * sunAmt * fogSunScatter;
          col = mix(col, inscatter, amt);
        }
        if (useBloom) col += texture2D(tBloom, uv).rgb * bloomStrength;
        if (useRays) col += texture2D(tRays, uv).rgb * sunColor * raysIntensity;
        float e = autoExposure ? texture2D(tExposure, vec2(0.5)).r : 1.0;
        col *= e * exposure;
        // white balance (approx, in linear)
        col *= wb;
        if (tonemap == 1) col = wombAgXTM(col);
        else if (tonemap == 2) col = wombACESFilmicTM(col);
        else if (tonemap == 3) col = wombNeutralTM(col);
        else col = clamp(col, 0.0, 1.0);
        // grading in display-ish space
        float l = lum(col);
        col = mix(vec3(l), col, saturation);
        float sat = max(col.r, max(col.g, col.b)) - min(col.r, min(col.g, col.b));
        col = mix(vec3(lum(col)), col, 1.0 + vibrance * (1.0 - sat));
        col = clamp((col - 0.18) * contrast + 0.18, 0.0, 1.0);
        col = pow(max(col * gain + lift * (1.0 - col), 0.0), 1.0 / gammaV);
        // vignette
        vec2 q = uv - 0.5; q.x *= resolution.x / resolution.y;
        col *= mix(1.0, smoothstep(1.05, 0.25, length(q)), vignette);
        vec3 outc = toSRGB(clamp(col, 0.0, 1.0));
        if (grain > 0.0) outc += (fract(sin(dot(gl_FragCoord.xy + time * 61.0, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * grain;
        if (dither) outc += (ign(gl_FragCoord.xy + time) - 0.5) / 255.0;
        gl_FragColor = vec4(outc, 1.0);
      }`, {
      tScene: { value: null }, tDepth: { value: null }, tAO: { value: null }, tBloom: { value: null }, tRays: { value: null }, tExposure: { value: null },
      useAO: { value: true }, useBloom: { value: true }, useRays: { value: true }, useFog: { value: true }, autoExposure: { value: true },
      skyIntensity: { value: 1 }, aoStrength: { value: 1 }, bloomStrength: { value: 0.05 }, raysIntensity: { value: 0.5 }, exposure: { value: 1 }, wombExposure: { value: 1 },
      camWorld: { value: new THREE.Matrix4() }, camPos: { value: new THREE.Vector3() }, sunDir: { value: new THREE.Vector3() }, sunColor: { value: new THREE.Color() }, sunIntensity: { value: 3 }, fogColor: { value: new THREE.Color() },
      fogDensity: { value: 0.002 }, fogFalloff: { value: 0.05 }, fogHeight: { value: 0 }, fogStart: { value: 0 }, fogMax: { value: 1 }, fogSunScatter: { value: 1 }, fogSunPower: { value: 8 }, fogSkyDistance: { value: 3000 },
      tonemap: { value: 1 }, wb: { value: new THREE.Vector3(1, 1, 1) }, contrast: { value: 1 }, saturation: { value: 1 }, vibrance: { value: 0 }, lift: { value: new THREE.Vector3() }, gammaV: { value: new THREE.Vector3(1, 1, 1) }, gain: { value: new THREE.Vector3(1, 1, 1) },
      vignette: { value: 0.3 }, grain: { value: 0.02 }, chromatic: { value: 0 }, time: { value: 0 }, resolution: { value: new THREE.Vector2() }, dither: { value: true },
      cameraNear: { value: 0.1 }, cameraFar: { value: 1000 }, projInv: { value: new THREE.Matrix4() },
    });
    this.fxaa = new FullscreenPass(FXAAShader.fragmentShader, THREE.UniformsUtils.clone(FXAAShader.uniforms));
  }

  setSize(w, h) {
    this.width = Math.max(1, w); this.height = Math.max(1, h);
    this._allocate();
  }
  _allocate() {
    const S = this.settings, pr = this.renderer.getPixelRatio();
    const W = Math.round(this.width * pr), H = Math.round(this.height * pr);
    this.outW = W; this.outH = H;
    const sw = Math.max(16, Math.round(W * this.currentScale)), sh = Math.max(16, Math.round(H * this.currentScale));
    const same = this.sceneRT && this.sceneRT.width === sw && this.sceneRT.height === sh && this._samples === S.msaa;
    if (!same) {
      this.sceneRT?.dispose();
      this.sceneRT = rt(sw, sh, { depthBuffer: true, samples: S.msaa, depthTexture: new THREE.DepthTexture(sw, sh, THREE.UnsignedIntType) });
      this.sceneRT.depthTexture.minFilter = this.sceneRT.depthTexture.magFilter = THREE.NearestFilter;
      this._samples = S.msaa;
      for (const t of [this.aoRT, this.aoRT2, this.raysRT, this.raysRT2, ...(this.bloomMips || [])]) t?.dispose();
      const hw = sw >> 1, hh = sh >> 1;
      this.aoRT = rt(hw, hh, { type: THREE.UnsignedByteType }); this.aoRT2 = rt(hw, hh, { type: THREE.UnsignedByteType });
      this.raysRT = rt(sw >> 2, sh >> 2); this.raysRT2 = rt(sw >> 2, sh >> 2);
      this.bloomMips = [];
      let bw = hw, bh = hh;
      for (let i = 0; i < S.bloom.levels && bw > 2 && bh > 2; i++) { this.bloomMips.push(rt(bw, bh)); bw >>= 1; bh >>= 1; }
    }
    if (!this.lumRT) {
      this.lumRT = rt(128, 128, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
      this.expRT = [rt(1, 1, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }), rt(1, 1, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter })];
    }
    if (S.fxaa) {
      if (!this.ldrRT || this.ldrRT.width !== W || this.ldrRT.height !== H) { this.ldrRT?.dispose(); this.ldrRT = rt(W, H, { type: THREE.UnsignedByteType }); }
    }
  }

  _draw(pass, target) {
    _fsMesh.material = pass.material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(_fsScene, _fsCam);
  }

  /** Dynamic resolution: keep the frame rate near targetFps by scaling the 3D render (UI stays sharp). */
  _adaptResolution(dt) {
    const S = this.settings;
    if (!S.dynamicResolution || dt <= 0) return;
    this._fpsAvg += (1 / dt - this._fpsAvg) * Math.min(1, dt * 3);
    this._scaleTimer += dt;
    if (this._scaleTimer < 0.75) return;
    this._scaleTimer = 0;
    let s = this.currentScale;
    if (this._fpsAvg < this.targetFps * 0.9) s -= 0.08;
    else if (this._fpsAvg > this.targetFps * 0.98 && s < S.maxScale) s += 0.04;
    s = Math.min(S.maxScale, Math.max(S.minScale, s));
    if (Math.abs(s - this.currentScale) > 0.01) { this.currentScale = s; this._allocate(); }
  }

  render(dt = 1 / 60) {
    const r = this.renderer, S = this.settings, cam = this.camera;
    this.time += dt; this.frame++;
    if (!S.dynamicResolution && this.currentScale !== S.resolutionScale) { this.currentScale = S.resolutionScale; this._allocate(); }
    this._adaptResolution(dt);
    if (this.sky) { this.sunDirection.copy(this.sky.sunDirection); this.sunColor.copy(this.sky.sunColor); this.sunIntensity = this.sky.sunIntensity; this.fogColor.copy(this.sky.fogColor); }
    const prevTarget = r.getRenderTarget(), prevAuto = r.autoClear;
    const toneMapping = r.toneMapping; r.toneMapping = THREE.NoToneMapping;
    // 1) scene
    r.setRenderTarget(this.sceneRT); r.autoClear = true;
    r.render(this.scene, cam);
    const depth = this.sceneRT.depthTexture, color = this.sceneRT.texture;
    const near = cam.near, far = cam.far;
    cam.updateMatrixWorld();
    const projInv = cam.projectionMatrixInverse;
    const setCam = u => { u.cameraNear.value = near; u.cameraFar.value = far; u.projInv.value.copy(projInv); };
    // 2) AO
    const ao = S.ao.enabled;
    if (ao) {
      const u = this.aoPass.u; setCam(u);
      u.tDepth.value = depth; u.resolution.value.set(this.aoRT.width, this.aoRT.height);
      u.radius.value = S.ao.radius; u.intensity.value = S.ao.intensity; u.bias.value = S.ao.bias;
      u.projScale.value = cam.projectionMatrix.elements[5] * 0.5; u.aspect.value = this.aoRT.width / this.aoRT.height;
      this._draw(this.aoPass, this.aoRT);
      const b = this.aoBlur.u; setCam(b); b.tDepth.value = depth;
      b.tAO.value = this.aoRT.texture; b.dir.value.set(1 / this.aoRT.width, 0); this._draw(this.aoBlur, this.aoRT2);
      b.tAO.value = this.aoRT2.texture; b.dir.value.set(0, 1 / this.aoRT.height); this._draw(this.aoBlur, this.aoRT);
    }
    // 3) bloom
    const bloom = S.bloom.enabled && this.bloomMips.length;
    if (bloom) {
      const d = this.bloomDown.u, mips = this.bloomMips;
      let src = color, sw = this.sceneRT.width, sh = this.sceneRT.height;
      for (let i = 0; i < mips.length; i++) {
        d.tSrc.value = src; d.texel.value.set(1 / sw, 1 / sh); d.first.value = i === 0; d.threshold.value = S.bloom.threshold;
        this._draw(this.bloomDown, mips[i]);
        src = mips[i].texture; sw = mips[i].width; sh = mips[i].height;
      }
      const up = this.bloomUp.u;
      r.autoClear = false;
      for (let i = mips.length - 1; i > 0; i--) {
        up.tSrc.value = mips[i].texture; up.texel.value.set(1 / mips[i].width, 1 / mips[i].height); up.weight.value = S.bloom.radius;
        this._draw(this.bloomUp, mips[i - 1]);
      }
      r.autoClear = true;
    }
    // 4) sun shafts
    let rays = false;
    if (S.rays.enabled && this.sunIntensity > 0.01) {
      const sp = _v.copy(this.sunDirection).multiplyScalar(1000).add(cam.position).project(cam);
      const fwd = cam.getWorldDirection(_v2);
      const facing = fwd.dot(this.sunDirection);
      if (facing > 0.05 && Math.abs(sp.x) < 1.6 && Math.abs(sp.y) < 1.6) {
        rays = true;
        const m = this.raysMask.u; setCam(m);
        m.tDepth.value = depth; m.tScene.value = color; m.camWorld.value.copy(cam.matrixWorld); m.sunDir.value.copy(this.sunDirection);
        this._draw(this.raysMask, this.raysRT);
        const b = this.raysBlur.u;
        b.sunUv.value.set(sp.x * 0.5 + 0.5, sp.y * 0.5 + 0.5); b.density.value = S.rays.density; b.decay.value = S.rays.decay;
        b.tSrc.value = this.raysRT.texture; b.stepScale.value = 1; this._draw(this.raysBlur, this.raysRT2);
        b.tSrc.value = this.raysRT2.texture; b.stepScale.value = 0.35; this._draw(this.raysBlur, this.raysRT);
        this._raysFade = Math.min(1, (facing - 0.05) * 4) * Math.max(0, 1 - Math.max(Math.abs(sp.x), Math.abs(sp.y)) / 1.6);
      }
    }
    // 5) eye adaptation
    if (S.exposure.auto) {
      this.lumPass.u.tScene.value = color; this._draw(this.lumPass, this.lumRT);
      const a = this.adaptPass.u, [prev, next] = this.expRT;
      a.tLum.value = this.lumRT.texture; a.tPrev.value = prev.texture; a.dt.value = Math.min(dt, 0.1);
      a.key.value = S.exposure.key; a.comp.value = S.exposure.compensation; a.minE.value = S.exposure.min; a.maxE.value = S.exposure.max;
      a.up.value = S.exposure.speedUp; a.down.value = S.exposure.speedDown; a.reset.value = this.frame < 3;
      this._draw(this.adaptPass, next);
      this.expRT.reverse();
    }
    // 6) composite
    const c = this.composite.u; setCam(c);
    c.tScene.value = color; c.tDepth.value = depth; c.tAO.value = this.aoRT.texture; c.tBloom.value = this.bloomMips[0]?.texture || null;
    c.tRays.value = this.raysRT.texture; c.tExposure.value = this.expRT[0].texture;
    c.useAO.value = ao; c.useBloom.value = !!bloom; c.useRays.value = rays; c.useFog.value = S.fog.enabled; c.autoExposure.value = S.exposure.auto;
    c.skyIntensity.value = this.sky ? 0.1 + 0.9 * this.sky.daylight : 1;
    c.aoStrength.value = S.ao.strength; c.bloomStrength.value = S.bloom.strength; c.raysIntensity.value = S.rays.intensity * (this._raysFade || 0) * Math.min(1, this.sunIntensity / 2);
    c.exposure.value = S.exposure.auto ? 1 : S.exposure.value;
    c.camWorld.value.copy(cam.matrixWorld); c.camPos.value.copy(cam.position); c.sunDir.value.copy(this.sunDirection); c.sunColor.value.copy(this.sunColor); c.sunIntensity.value = this.sunIntensity; c.fogColor.value.copy(this.fogColor);
    const F = S.fog;
    c.fogDensity.value = F.density; c.fogFalloff.value = F.heightFalloff; c.fogHeight.value = F.height; c.fogStart.value = F.start; c.fogMax.value = F.max;
    c.fogSunScatter.value = F.sunScatter; c.fogSunPower.value = F.sunPower; c.fogSkyDistance.value = Math.min(F.skyDistance, far * 0.95);
    c.tonemap.value = { agx: 1, aces: 2, neutral: 3, none: 0 }[S.tonemap] ?? 1;
    const G = S.grading;
    c.wb.value.set(1 + G.temperature * 0.1 + G.tint * 0.02, 1 - G.tint * 0.06, 1 - G.temperature * 0.1 + G.tint * 0.02);
    c.contrast.value = G.contrast; c.saturation.value = G.saturation; c.vibrance.value = G.vibrance;
    c.lift.value.fromArray(G.lift); c.gammaV.value.fromArray(G.gamma); c.gain.value.fromArray(G.gain);
    c.vignette.value = S.vignette; c.grain.value = S.grain; c.chromatic.value = S.chromatic; c.time.value = this.time % 100; c.dither.value = S.dither;
    c.resolution.value.set(this.outW, this.outH);
    if (S.fxaa && this.ldrRT) {
      this._draw(this.composite, this.ldrRT);
      this.fxaa.u.tDiffuse.value = this.ldrRT.texture; this.fxaa.u.resolution.value.set(1 / this.outW, 1 / this.outH);
      this._draw(this.fxaa, prevTarget);
    } else this._draw(this.composite, prevTarget);
    r.autoClear = prevAuto; r.toneMapping = toneMapping;
  }

  /** Current average exposure (for debugging HUDs). */
  get exposureValue() { return this.settings.exposure.auto ? NaN : this.settings.exposure.value; }

  dispose() {
    for (const t of [this.sceneRT, this.aoRT, this.aoRT2, this.raysRT, this.raysRT2, this.lumRT, this.ldrRT, ...(this.expRT || []), ...(this.bloomMips || [])]) t?.dispose();
    for (const p of [this.aoPass, this.aoBlur, this.bloomDown, this.bloomUp, this.raysMask, this.raysBlur, this.lumPass, this.adaptPass, this.composite, this.fxaa]) p.material.dispose();
  }
}
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3();

export function deepMerge(base, over) {
  for (const [k, v] of Object.entries(over || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) deepMerge(base[k], v);
    else base[k] = v;
  }
  return base;
}
