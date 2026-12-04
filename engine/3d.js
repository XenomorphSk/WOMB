/**
 * WOMB 3D module (three.js based) + the animation system + the realistic open-world graphics stack.
 *   import * as THREE from 'three';
 *   import { World3D, Humanoid, Terrain, Foliage, Water, Animator, ... } from 'womb/3d.js';
 */
import { installBrand } from './core/brand.js';
installBrand();
export { World3D, gridTexture, Blocks } from './3d/world3d.js';
export { ThirdPersonCamera, CharacterController } from './3d/controllers.js';
export { Humanoid, humanoidClips } from './3d/humanoid.js';
export { RenderPipeline, DEFAULT_SETTINGS as PIPELINE_DEFAULTS } from './3d/pipeline.js';
export { SkySystem } from './3d/sky.js';
export { CascadedShadows } from './3d/shadows.js';
export { Terrain, TERRAIN_PRESETS } from './3d/terrain.js';
export { Foliage, WIND, windMaterial, treeGeometry, rockGeometry } from './3d/foliage.js';
export { Water } from './3d/water.js';
export { Noise, hash2 } from './3d/noise.js';
export { QUALITY, detectQuality, PerfHUD, instanceStatic, autoLOD, DistanceCuller } from './3d/perf.js';
export * from './anim.js';
