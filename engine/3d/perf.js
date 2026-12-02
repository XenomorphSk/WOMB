import * as THREE from 'three';

/**
 * Quality presets for the Womb graphics stack. 'auto' picks one from the GPU / device.
 * Every value can be overridden: new World3D(game, { graphics: 'high', post: { bloom: { strength: 0.08 } } }).
 */
export const QUALITY = {
  low: {
    pixelRatio: 1, msaa: 0, fxaa: true, shadows: { type: 'single', size: 1024, distance: 60 },
    post: { resolutionScale: 0.75, minScale: 0.5, maxScale: 0.85, ao: { enabled: false }, bloom: { enabled: true, levels: 4 }, rays: { enabled: false }, grain: 0, chromatic: 0 },
    envResolution: 64, foliageDensity: 0.35, drawDistance: 0.6, anisotropy: 2,
  },
  medium: {
    pixelRatio: 1, msaa: 0, fxaa: true, shadows: { type: 'csm', cascades: 2, size: 1024, distance: 120 },
    post: { resolutionScale: 0.9, minScale: 0.6, maxScale: 1, ao: { enabled: true, samples: 8 }, bloom: { enabled: true, levels: 5 }, rays: { enabled: true, samples: 24 } },
    envResolution: 128, foliageDensity: 0.6, drawDistance: 0.8, anisotropy: 4,
  },
  high: {
    pixelRatio: 1.25, msaa: 4, fxaa: false, shadows: { type: 'csm', cascades: 3, size: 2048, distance: 220 },
    post: { resolutionScale: 1, minScale: 0.65, maxScale: 1, ao: { enabled: true, samples: 12 }, bloom: { enabled: true, levels: 6 }, rays: { enabled: true, samples: 40 } },
    envResolution: 128, foliageDensity: 1, drawDistance: 1, anisotropy: 8,
  },
  ultra: {
    pixelRatio: 2, msaa: 4, fxaa: false, shadows: { type: 'csm', cascades: 4, size: 4096, distance: 400 },
    post: { resolutionScale: 1, minScale: 0.7, maxScale: 1, ao: { enabled: true, samples: 16, radius: 1.5 }, bloom: { enabled: true, levels: 7 }, rays: { enabled: true, samples: 64 } },
    envResolution: 256, foliageDensity: 1.6, drawDistance: 1.4, anisotropy: 16,
  },
};

/** Pick a preset from the hardware (mobile/integrated → medium/low, discrete → high). */
export function detectQuality(renderer) {
  const gl = renderer.getContext();
  let gpu = '';
  try { const ext = gl.getExtension('WEBGL_debug_renderer_info'); gpu = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); } catch { /* blocked */ }
  gpu = String(gpu).toLowerCase();
  const mobile = /android|iphone|ipad|mobile/i.test(navigator.userAgent) || matchMedia('(pointer: coarse)').matches;
  const cores = navigator.hardwareConcurrency || 4;
  let q = 'high';
  if (/swiftshader|llvmpipe|software|basic render/.test(gpu)) q = 'low';
  else if (mobile) q = /adreno \(tm\) (7|8)\d\d|apple gpu|mali-g7[1-9]|immortalis/.test(gpu) ? 'medium' : 'low';
  else if (/intel|uhd|iris|vega \d|radeon\(tm\) graphics|mali|adreno/.test(gpu) && !/arc/.test(gpu)) q = 'medium';
  else if (/rtx (30|40|50)[6-9]0|rx (6|7|9)[789]\d\d|radeon pro|m[234] (pro|max|ultra)/.test(gpu) && cores >= 8) q = 'ultra';
  return { quality: q, gpu, mobile };
}

/**
 * Performance HUD: fps, frame time, draw calls, triangles, resolution scale, quality. Toggle with world.stats(true).
 */
export class PerfHUD {
  constructor(world) {
    this.world = world;
    const el = this.el = document.createElement('div');
    el.style.cssText = 'position:fixed;left:8px;top:8px;z-index:10000;font:11px/1.35 ui-monospace,monospace;color:#cfe;background:#0009;padding:6px 8px;border-radius:6px;pointer-events:none;white-space:pre';
    document.body.append(el);
    this.t = 0; this.frames = 0; this.ms = 0;
  }
  update(dt) {
    this.frames++; this.t += dt; this.ms += dt * 1000;
    if (this.t < 0.5) return;
    const w = this.world, info = w.renderer.info, p = w.pipeline;
    const fps = this.frames / this.t;
    this.el.textContent = `${fps.toFixed(0)} fps  ${(this.ms / this.frames).toFixed(1)} ms\n` +
      `draws ${info.render.calls}  tris ${(info.render.triangles / 1000).toFixed(0)}k\n` +
      `geo ${info.memory.geometries}  tex ${info.memory.textures}\n` +
      (p ? `res ${(p.currentScale * 100).toFixed(0)}%  ${p.sceneRT.width}×${p.sceneRT.height}\n` : '') +
      `quality ${w.quality || 'classic'}` + (w.sky ? `  ${fmtTime(w.sky.time)}` : '');
    this.t = 0; this.frames = 0; this.ms = 0;
  }
  dispose() { this.el.remove(); }
}
const fmtTime = h => `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`;

/**
 * Merge every repeated static mesh (same geometry + material) under `root` into InstancedMeshes: thousands of props
 * become a handful of draw calls. Returns the created InstancedMeshes. Only use on things that don't move.
 */
export function instanceStatic(root, { minCount = 4, castShadow = true, receiveShadow = true } = {}) {
  root.updateMatrixWorld(true);
  const groups = new Map();
  root.traverse(o => {
    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || Array.isArray(o.material) || o.userData.dynamic) return;
    const k = o.geometry.uuid + '|' + o.material.uuid;
    (groups.get(k) || groups.set(k, []).get(k)).push(o);
  });
  const out = [];
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  for (const list of groups.values()) {
    if (list.length < minCount) continue;
    const im = new THREE.InstancedMesh(list[0].geometry, list[0].material, list.length);
    im.castShadow = castShadow; im.receiveShadow = receiveShadow;
    list.forEach((m, i) => { im.setMatrixAt(i, _m.multiplyMatrices(inv, m.matrixWorld)); m.parent.remove(m); });
    im.instanceMatrix.needsUpdate = true; im.computeBoundingSphere(); im.name = 'instanced:' + (list[0].name || list[0].geometry.type);
    root.add(im); out.push(im);
  }
  return out;
}
const _m = new THREE.Matrix4();

/**
 * Level of detail from one mesh: simplified copies (SimplifyModifier) swapped by distance. Run at load time.
 *   world.add(await autoLOD(treeMesh, { levels: [[0, 1], [40, 0.4], [120, 0.12]] }));
 */
export async function autoLOD(mesh, { levels = [[0, 1], [35, 0.45], [100, 0.15]], hysteresis = 0.1 } = {}) {
  const { SimplifyModifier } = await import('three/addons/modifiers/SimplifyModifier.js');
  const { mergeVertices } = await import('three/addons/utils/BufferGeometryUtils.js');
  const lod = new THREE.LOD(); lod.name = (mesh.name || 'mesh') + '_LOD';
  const simp = new SimplifyModifier();
  const base = mergeVertices(mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry);
  const count = base.attributes.position.count;
  for (const [dist, ratio] of levels) {
    const geo = ratio >= 1 ? mesh.geometry : simp.modify(base, Math.floor(count * (1 - ratio)));
    if (ratio < 1) geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, mesh.material); m.castShadow = mesh.castShadow; m.receiveShadow = mesh.receiveShadow;
    lod.addLevel(m, dist, hysteresis);
  }
  lod.position.copy(mesh.position); lod.quaternion.copy(mesh.quaternion); lod.scale.copy(mesh.scale);
  return lod;
}

/**
 * Hide objects past a per-object distance (o.userData.cullDistance, or by size): cheap culling for big worlds.
 * Shadow casting is also dropped earlier than visibility (shadowDistance).
 */
export class DistanceCuller {
  constructor(camera, { scale = 1, sizeFactor = 120, shadowFactor = 0.5, interval = 0.2 } = {}) {
    Object.assign(this, { camera, scale, sizeFactor, shadowFactor, interval }); this.objects = new Set(); this.t = 0;
  }
  add(...objs) {
    for (const o of objs) {
      if (o.userData.cullDistance == null) {
        const b = new THREE.Box3().setFromObject(o), s = b.getSize(new THREE.Vector3()).length();
        o.userData.cullDistance = Math.max(30, s * this.sizeFactor);
      }
      o.userData._cast = o.castShadow;
      this.objects.add(o);
    }
  }
  remove(o) { this.objects.delete(o); }
  update(dt) {
    this.t -= dt; if (this.t > 0) return; this.t = this.interval;
    const c = this.camera.position;
    for (const o of this.objects) {
      const d = o.position.distanceTo(c), max = o.userData.cullDistance * this.scale;
      o.visible = d < max;
      if (o.userData._cast !== undefined) o.castShadow = o.userData._cast && d < max * this.shadowFactor;
    }
  }
}
