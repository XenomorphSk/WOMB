import * as THREE from 'three';
import { CSM } from 'three/addons/csm/CSM.js';

const LIT = m => m && (m.isMeshStandardMaterial || m.isMeshPhysicalMaterial || m.isMeshLambertMaterial || m.isMeshPhongMaterial || m.isMeshToonMaterial);

/**
 * Cascaded shadow maps: sharp shadows near the camera, stable soft shadows up to `maxFar` (hundreds of metres).
 * Wraps three's CSM and makes it safe for a dynamic game: every lit material in the scene is set up automatically
 * (also glTFs added later), and custom onBeforeCompile hooks (wind, terrain splatting…) are preserved.
 */
export class CascadedShadows {
  constructor(world, { cascades = 3, maxFar = 220, size = 2048, lightMargin = 120, fade = true, bias = -0.00015, normalBias = 0.035 } = {}) {
    this.world = world;
    this.csm = new CSM({ camera: world.camera, parent: world.scene, cascades, maxFar, mode: 'practical', shadowMapSize: size, lightDirection: new THREE.Vector3(-1, -1, -1).normalize(), lightIntensity: 3, lightNear: 1, lightFar: maxFar * 6, lightMargin });
    this.csm.fade = fade;
    for (const l of this.csm.lights) { l.shadow.bias = bias; l.shadow.normalBias = normalBias * (1 + l.shadow.camera.right / 50); l.castShadow = true; }
    this.cascades = cascades;
    this._done = new WeakSet();
    this._scanTimer = 0;
  }
  /** Patch one material (idempotent). */
  setupMaterial(m) {
    if (!LIT(m) || this._done.has(m)) return;
    this._done.add(m);
    const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey;
    const own = Object.prototype.hasOwnProperty.call(m, 'onBeforeCompile') ? prev : null;
    this.csm.setupMaterial(m);
    const csmHook = m.onBeforeCompile;
    m.onBeforeCompile = function (shader, renderer) { own?.call(this, shader, renderer); csmHook.call(this, shader, renderer); };
    const key = 'csm' + this.cascades;
    m.customProgramCacheKey = function () { return (prevKey ? prevKey.call(this) : '') + key; };
    m.needsUpdate = true;
  }
  scan(root = this.world.scene) {
    root.traverse(o => {
      if (!o.isMesh && !o.isSkinnedMesh && !o.isInstancedMesh) return;
      if (Array.isArray(o.material)) o.material.forEach(m => this.setupMaterial(m)); else this.setupMaterial(o.material);
    });
  }
  update(dt, sunDirection, color, intensity) {
    this._scanTimer -= dt;
    if (this._scanTimer <= 0) { this.scan(); this._scanTimer = 0.5; }
    this.csm.lightDirection.copy(sunDirection).negate();
    for (const l of this.csm.lights) { l.color.copy(color); l.intensity = intensity; l.visible = intensity > 1e-3; }
    this.csm.update();
  }
  resize() { this.csm.updateFrustums(); }
  dispose() { this.csm.remove(); this.csm.dispose(); }
}
