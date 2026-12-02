// Womb open-world starter — realistic graphics stack + the full character animation system.
// Controls: WASD move · Shift walk · Space jump · C crouch · E wave · F punch · mouse = camera
//           T fast-forward time · G graphics quality · F3 performance stats · F1 animation debug
import * as THREE from 'three';
import { Game, UI, clamp, damp, wrapAngle } from 'womb';
import {
  World3D, Terrain, Foliage, Water, ThirdPersonCamera, CharacterController, Humanoid,
  Animator, StateMachine, BlendSpace1D, ClipNode, FootIK, LookAtIK, SpringBones,
} from 'womb/3d.js';

const game = new Game();
const ui = new UI();
// graphics: 'auto' picks low/medium/high/ultra from the GPU; dynamic resolution keeps the frame rate up
const world = new World3D(game, { graphics: 'auto', time: 16.8, timeScale: 0 });

// ------------------------------------------------------------------ world: streamed terrain, ocean, vegetation
const terrain = world.addTerrain(new Terrain({ preset: 'islands', seed: 4 }));
const water = new Water(world, { level: 0, terrain });
const nature = new Foliage(world, terrain, { density: world.preset.foliageDensity });
nature.addGrass();
nature.addTrees();
nature.addRocks();

// spawn on dry, flat land near the centre
const spawn = new THREE.Vector3();
for (let r = 0; r < 900; r += 5) {
  const a = r * 0.37, x = Math.cos(a) * r, z = Math.sin(a) * r;
  if (terrain.heightAt(x, z) > 4 && terrain.slopeAt(x, z) < 0.08) { spawn.set(x, terrain.heightAt(x, z), z); break; }
}

// ------------------------------------------------------------------ hero + animation graph
const hero = new Humanoid();
hero.position.copy(spawn);
world.add(hero);
const anim = new Animator(hero, { clips: Humanoid.clips(hero), rootMotion: true });

const steps = Humanoid.footsteps;
const locomotion = new BlendSpace1D('speed', [
  { clip: 'Idle', value: 0 },
  { node: new ClipNode('Walk', { events: steps }), value: 1.4 },
  { node: new ClipNode('Run', { events: steps }), value: 3.6 },
]);

const sm = anim.setGraph(new StateMachine({
  initial: 'move',
  states: {
    move: locomotion,
    crouch: 'Crouch',
    jump: { clip: 'JumpStart', loop: false },
    fall: 'Fall',
    land: { clip: 'Land', loop: false },
  },
  transitions: [
    { from: ['move', 'crouch'], to: 'jump', when: 'jump', duration: 0.12, mode: 'inertial' },
    { from: 'jump', to: 'fall', exitTime: 0.95, duration: 0.2 },
    { from: ['move', 'crouch'], to: 'fall', when: 'airborne', duration: 0.3 },
    { from: ['fall', 'jump'], to: 'land', when: 'grounded', duration: 0.1, mode: 'inertial' },
    { from: 'land', to: 'move', when: p => p.speed > 2, duration: 0.25, mode: 'inertial' },
    { from: 'land', to: 'move', exitTime: 0.6, duration: 0.3 },
    { from: 'move', to: 'crouch', when: 'crouch', duration: 0.3 },
    { from: 'crouch', to: 'move', when: '!crouch', duration: 0.3 },
  ],
}));

// layers: masked upper-body actions + additive leaning into turns
const wave = anim.addLayer({ name: 'wave', node: 'Wave', mask: { Spine2: 0.25, RightShoulder: 1 }, weight: 0 });
const punchNode = new ClipNode('Punch', { loop: false });
const punch = anim.addLayer({ name: 'punch', node: punchNode, mask: { Spine: 0.5, Spine1: 1 }, weight: 0 });
const leanL = anim.addLayer({ name: 'leanL', node: new ClipNode('LeanLeft', { additive: 'rest' }), mode: 'additive', weight: 0 });
const leanR = anim.addLayer({ name: 'leanR', node: new ClipNode('LeanRight', { additive: 'rest' }), mode: 'additive', weight: 0 });

// procedural post-processing: foot IK on uneven ground, head look-at, ponytail physics
const feet = new FootIK({ ground: world.ground });       // terrain + colliders
const look = new LookAtIK({ bones: [['Spine2', 0.15], ['Neck', 0.3], ['Head', 0.75]], maxAngle: 75 });
const hair = new SpringBones({
  chains: [{ bones: ['Hair1', 'Hair2', 'Hair3'], stiffness: 0.9, drag: 0.3, gravity: 0.5, radius: 0.03 }],
  colliders: [{ bone: 'Head', offset: [0, 0.1, 0], radius: 0.12 }, { bone: 'Spine2', offset: [0, 0.05, -0.02], radius: 0.16 }],
});
anim.addPost(feet, look, hair);

anim.on('footstep', e => game.audio.synth('step', { volume: 0.12 * e.weight, pitch: 0.8 + Math.random() * 0.4 }));
anim.on('clipEnd', e => { if (e.clip === 'Punch') punch.fadeTo(0, 0.2); });

// ------------------------------------------------------------------ control
const cam = new ThirdPersonCamera(world, hero, { distance: 4.2, height: 1.45 });
const cc = new CharacterController(world, hero, { radius: 0.32 });
const input = game.input;
input.bindAxis('x', { neg: ['KeyA', 'ArrowLeft'], pos: ['KeyD', 'ArrowRight'], padAxis: 0 });
input.bindAxis('y', { neg: ['KeyS', 'ArrowDown'], pos: ['KeyW', 'ArrowUp'] });
input.bind('jump', ['Space', 'pad:0']).bind('walk', ['ShiftLeft', 'ShiftRight']).bind('crouch', ['KeyC', 'pad:1'])
  .bind('wave', ['KeyE', 'pad:3']).bind('punch', ['KeyF', 'pad:2']).bind('debug', ['F1', 'Backquote'])
  .bind('time', ['KeyT']).bind('quality', ['KeyG']).bind('stats', ['F3']);
// on phones/tablets (Android export): virtual stick + buttons (does nothing on desktop)
input.touchControls({ buttons: [{ label: '⤒', code: 'Space' }, { label: '👊', code: 'KeyF' }, { label: '⇩', code: 'KeyC' }, { label: '👋', code: 'KeyE' }] });

let speed = 0, crouching = false, waving = false, showDebug = false, lastYaw = hero.rotation.y, turn = 0;
const airVel = new THREE.Vector3(), move = new THREE.Vector3();

game.onUpdate(dt => {
  const t = game.time;
  // time of day / quality / stats
  if (input.isDown('time')) world.sky.time = (world.sky.time + dt * 1.5) % 24;
  if (input.pressed('quality')) { const q = ['low', 'medium', 'high', 'ultra']; ui.toast('Gráficos: ' + world.setQuality(q[(q.indexOf(world.quality) + 1) % 4])); }
  if (input.pressed('stats')) world.stats(!world.hud);

  // intent
  cam.moveVector(input.axis('x'), input.axis('y'), move);
  const amount = Math.min(1, move.length());
  if (amount > 0) move.normalize();
  if (input.pressed('crouch')) crouching = !crouching;
  if (input.pressed('wave')) { waving = !waving; wave.fadeTo(waving ? 1 : 0, 0.35); }
  if (input.pressed('punch')) { punchNode.reset(); punch.fadeTo(1, 0.08); game.audio.synth('whoosh', { volume: 0.2 }); }
  if (input.pressed('debug')) showDebug = !showDebug;

  const maxSpeed = crouching ? 0 : input.isDown('walk') ? 1.4 : 3.6;
  speed = damp(speed, amount * maxSpeed, 6, dt);
  anim.set('speed', speed).set('grounded', cc.grounded).set('airborne', !cc.grounded && cc.airTime > 0.18).set('crouch', crouching);
  if (input.pressed('jump') && cc.grounded) { anim.trigger('jump'); cc.jump(6.5); airVel.copy(move).multiplyScalar(speed); game.audio.synth('jump', { volume: 0.15 }); }

  // facing + lean into turns (additive layers)
  if (amount > 0.05 && !crouching) cc.faceTowards(move, dt, cc.grounded ? 10 : 3);
  const yawRate = wrapAngle(hero.rotation.y - lastYaw) / Math.max(dt, 1e-4); lastYaw = hero.rotation.y;
  turn = damp(turn, clamp(yawRate / 4, -1, 1) * clamp(speed / 3, 0, 1), 6, dt);
  leanL.fadeTo(Math.max(0, turn), 0); leanR.fadeTo(Math.max(0, -turn), 0);

  // animation (root motion drives the character on the ground)
  look.target = null;
  feet.weight = cc.grounded && !sm.is('jump') ? 1 : 0;
  anim.update(dt);
  if (cc.grounded && !sm.is('jump')) cc.move(anim.rootMotion);
  else { airVel.lerp(move.clone().multiplyScalar(Math.max(speed, 1.5)), 1 - Math.exp(-1.5 * dt)); cc.move(airVel.clone().multiplyScalar(dt)); }
  const wasAir = !cc.grounded;
  cc.update(dt);
  if (wasAir && cc.justLanded) game.audio.synth('step', { volume: 0.35, pitch: 0.6 });

  cam.update(dt, input);

  ui.text('help', 'WASD mover · Shift andar · Espaço pular · C agachar · E acenar · F soco · T acelera o tempo · G qualidade · F3 desempenho · F1 debug', { left: '16px', bottom: '14px', fontSize: '13px', opacity: 0.8 });
  ui.text('fps', `${game.fps} fps`, { right: '16px', top: '12px', fontSize: '12px', opacity: 0.6 });
  if (showDebug) ui.text('debug', anim.debugInfo(), { left: '16px', top: '12px', fontSize: '12px', fontFamily: 'monospace', fontWeight: '400' });
  else ui.remove('debug');
});

game.start();
