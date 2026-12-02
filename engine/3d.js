/**
 * WOMB 3D module (three.js based) + the animation system.
 *   import * as THREE from 'three';
 *   import { World3D, Humanoid, Animator, StateMachine, BlendSpace1D, FootIK, ... } from 'womb/3d.js';
 */
export { World3D, gridTexture, Blocks } from './3d/world3d.js';
export { ThirdPersonCamera, CharacterController } from './3d/controllers.js';
export { Humanoid, humanoidClips } from './3d/humanoid.js';
export * from './anim.js';
