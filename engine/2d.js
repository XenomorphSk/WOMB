/** WOMB 2D module: import { Renderer2D, Sprite, ... } from 'womb/2d.js' */
import { installBrand } from './core/brand.js';
installBrand();
export { Renderer2D, Camera2D } from './2d/renderer2d.js';
export { Sprite, SpriteSheet, AnimatedSprite, pixelArt } from './2d/sprite.js';
export { Tilemap } from './2d/tilemap.js';
export { Physics2D } from './2d/physics2d.js';
export { Particles2D } from './2d/particles2d.js';
