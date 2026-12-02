/**
 * WOMB engine — core entry.
 *   import { Game } from 'womb';               // core (no three.js)
 *   import { Renderer2D, Sprite, ... } from 'womb/2d.js';
 *   import { World3D, Animator, ... } from 'womb/3d.js';
 */
import { installDevBridge } from './core/devbridge.js';
installDevBridge();

export { Game } from './core/game.js';
export { Input } from './core/input.js';
export { Assets } from './core/assets.js';
export { AudioSystem } from './audio/audio.js';
export { Emitter, Timers } from './core/events.js';
export * from './core/math.js';
export { UI } from './core/ui.js';
export const VERSION = '0.1.0';
