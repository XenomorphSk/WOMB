// Womb 3D starter — a playable showcase of the animation system.
// Controls: WASD/arrows move · Shift walk · Space jump · C crouch · E wave · F punch · click = mouse look · F1 debug
import * as THREE from 'three';
import { Game, UI, clamp, damp, wrapAngle } from 'womb';
import {
  World3D, Blocks, gridTexture, ThirdPersonCamera, CharacterController, Humanoid,
  Animator, StateMachine, BlendSpace1D, ClipNode, FootIK, LookAtIK, SpringBones,
} from 'womb/3d.js';

const game = new Game();
const ui = new UI();
const world = new World3D(game, { fog: [25, 140], bloom: { strength: 0.35, threshold: 0.9 } });

// ------------------------------------------------------------------ level (greybox)
const ground = new THREE.Mesh(new THREE.PlaneGeometry(160, 160), new THREE.MeshStandardMaterial({ map: gridTexture({ repeat: 40 }), roughness: 0.9 }));
ground.rotation.x = -Math.PI / 2;
world.addCollider(ground);
world.addCollider(Blocks.stairs(7, { position: [4, 0, 4], width: 2.4 }));
world.addCollider(Blocks.box(2.4, 7 * 0.18, 3, { position: [4, 7 * 0.18 / 2, 4 + 7 * 0.35 + 1.5 - 0.175], color: '#b0a89c' }));
world.addCollider(Blocks.ramp(3, 1.2, 6, { position: [-5, 0, 3] }));
world.addCollider(Blocks.box(3, 1.2, 3, { position: [-5, 0.6, 10.5], color: '#a3988a' }));
for (let i = 0; i < 18; i++) {           // scattered rocks for foot IK
  const r = new THREE.Mesh(new THREE.DodecahedronGeometry(0.25 + Math.random() * 0.35), new THREE.MeshStandardMaterial({ color: '#7d756c', roughness: 1 }));
  r.position.set((Math.random() - 0.5) * 30, -0.1, -6 - Math.random() * 14); r.scale.y = 0.45;
  world.addCollider(r);
}
for (let i = 0; i < 6; i++) world.addCollider(Blocks.box(1.2, 3 + Math.random() * 4, 1.2, { position: [-14 + i * 5.5, 1.5, 18], color: '#8f98a3' }));

// glowing orb the character looks at
const orb = new THREE.Mesh(new THREE.SphereGeometry(0.22, 32, 16), new THREE.MeshStandardMaterial({ color: '#ff7aa2', emissive: '#ff3d7f', emissiveIntensity: 3 }));
const orbLight = new THREE.PointLight('#ff6f9c', 6, 8); orb.add(orbLight);
world.add(orb);

// ------------------------------------------------------------------ hero + animation graph
const hero = new Humanoid();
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
const feet = new FootIK({ ground: world.colliders });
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
  .bind('wave', ['KeyE', 'pad:3']).bind('punch', ['KeyF', 'pad:2']).bind('debug', ['F1', 'Backquote']);
// on phones/tablets (Android export): virtual stick + buttons (does nothing on desktop)
input.touchControls({ buttons: [{ label: '⤒', code: 'Space' }, { label: '👊', code: 'KeyF' }, { label: '⇩', code: 'KeyC' }, { label: '👋', code: 'KeyE' }] });

let speed = 0, crouching = false, waving = false, showDebug = false, lastYaw = hero.rotation.y, turn = 0;
const airVel = new THREE.Vector3(), move = new THREE.Vector3();

game.onUpdate(dt => {
  const t = game.time;
  orb.position.set(Math.sin(t * 0.5) * 6, 1.7 + Math.sin(t * 1.3) * 0.6, Math.cos(t * 0.4) * 6 + 2);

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
  look.target = orb.position.distanceTo(hero.position) < 9 ? orb : null;
  feet.weight = cc.grounded && !sm.is('jump') ? 1 : 0;
  anim.update(dt);
  if (cc.grounded && !sm.is('jump')) cc.move(anim.rootMotion);
  else { airVel.lerp(move.clone().multiplyScalar(Math.max(speed, 1.5)), 1 - Math.exp(-1.5 * dt)); cc.move(airVel.clone().multiplyScalar(dt)); }
  const wasAir = !cc.grounded;
  cc.update(dt);
  if (wasAir && cc.justLanded) game.audio.synth('step', { volume: 0.35, pitch: 0.6 });

  cam.update(dt, input);
  world.followShadow(hero.position);

  ui.text('help', 'WASD mover · Shift andar · Espaço pular · C agachar · E acenar · F soco · clique = câmera · F1 debug', { left: '16px', bottom: '14px', fontSize: '13px', opacity: 0.8 });
  ui.text('fps', `${game.fps} fps`, { right: '16px', top: '12px', fontSize: '12px', opacity: 0.6 });
  if (showDebug) ui.text('debug', anim.debugInfo(), { left: '16px', top: '12px', fontSize: '12px', fontFamily: 'monospace', fontWeight: '400' });
  else ui.remove('debug');
});

game.start();
