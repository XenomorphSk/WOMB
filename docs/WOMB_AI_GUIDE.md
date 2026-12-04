# Womb engine — guide for the AI building this game

You are building a browser game inside **Womb**, an AI-guided engine. The user describes the game in prompts and
uploads assets (textures, audio, models, animations); you write the game code. The editor shows a live preview that
**reloads automatically on every file save**, and runtime errors are sent back to you.

## Rules

1. **Project layout** (you are in the project root):
   - `index.html` — has the import map (`three`, `three/addons/`, `womb`, `womb/`). Keep it; add `<link>`/UI if needed.
   - `src/main.js` — entry point (ES module). Split into more modules under `src/` as the game grows
     (`src/player.js`, `src/levels/…`, `src/ui.js`). Use relative imports (`./player.js`).
   - `assets/textures|audio|models|animations|video|fonts|data|misc/` — user assets (`animations/*.anim.json` come from the Mocap studio). **Never delete or overwrite uploads**
     unless asked. You may add generated data (JSON levels, etc.) to `assets/data/`.
   - `womb.json` — project metadata (title, mode 2d/3d, brief). Don't edit `CLAUDE.md` / `AGENTS.md` (regenerated).
2. **No build step, no npm installs.** Plain modern JavaScript (ES2022 modules) in the browser. Only `three` (r170)
   and the Womb engine are available. Don't add CDNs unless the user asks.
3. **Use the Womb engine API below** instead of re-implementing loops, input, loaders, animation blending or IK.
   The engine source is read-only reference at the path given at the top of this file (`engine/`). Read it when you
   need details — but do not modify it; put game-specific code in the project.
4. Asset paths are relative to the project root: `'assets/models/knight.glb'`. If an asset the code needs is
   missing, use a procedural fallback (primitives, `pixelArt()`, `audio.synth()`) and tell the user what to upload.
5. Make it run first, then make it good. After edits, re-read your code for typos — a syntax error = blank preview.
6. Keep the game **playable and juicy**: responsive controls, camera smoothing, feedback (particles, sound, screen
   shake, squash & stretch, hit-stop), HUD via `UI`. Show controls on screen.
7. **Keep the WOMB creation mark.** Every Womb game opens with the engine's "feito com WOMB" splash (logo + name),
   injected by the engine (`engine/core/brand.js`). Never remove, hide, cover, shorten or restyle it (no CSS on
   `#womb-splash`, no deleting the element, no overriding `window.__wombBrand`). Your own title screen/intro comes after it.
8. Reply to the user briefly in their language: what changed, how to play/test, what assets would improve it.

## Core (`import { … } from 'womb'`)

```js
import { Game, UI, Spring, damp, dampAngle, lerp, clamp, rand, randInt, pick, seeded, Ease, Vec2, DEG, wrapAngle } from 'womb';
const game = new Game();                 // creates a fullscreen canvas (or new Game({ canvas }))
game.onUpdate(dt => {});                 // per frame (dt seconds, clamped)
game.onFixed(dt => {});                  // fixed 60 Hz (physics)
game.onRender(alpha => {});
game.setScene({ enter(game){}, update(dt){}, fixedUpdate(dt){}, render(){}, exit(){} });   // optional scene stack
game.timers.after(1, fn); game.timers.every(0.5, fn); await game.timers.tween(obj, { x: 10 }, 0.4, Ease.outBack);
game.time, game.timeScale (slow-mo / hit-stop), game.paused, game.fps
game.start();
```
**Input** (`game.input`): `bind('jump', ['Space','pad:0'])`, `bindAxis('x', { neg:['KeyA','ArrowLeft'], pos:['KeyD','ArrowRight'], padAxis:0 })`,
`pressed(a)`, `released(a)`, `isDown(a)`, `axis(name)`, `vector('x','y')`, `mouse {x,y,dx,dy,wheel,locked}`, `lockPointer()`,
raw codes are `KeyboardEvent.code`, mouse buttons `'mouse:0'`, gamepad buttons `'pad:N'`, `input.pads`.
**Touch / mobile** (games can be exported to Android): `input.touchControls({ buttons: [{ label: 'A', code: 'Space' }, { label: 'B', code: 'KeyF' }] })`
shows a virtual stick (presses WASD/arrows and drives axes bound to them analogically) + buttons, only on touch screens
(`force: true` to always show). Always add it when the game is meant to run on phones; keep HUD clear of the bottom corners.
**Assets** (`game.assets`): `await load({ hero: 'assets/textures/hero.png', music: 'assets/audio/theme.mp3', knight: 'assets/models/knight.glb' }, progress => ui.loading(progress))`,
then `get('hero')`. Types by extension: images → `HTMLImageElement`, audio → `AudioBuffer`, `.glb/.gltf/.vrm` → GLTF
(`{ scene, animations }`), `.fbx` → `Group` (with `.animations`), `.obj`, `.bvh` → `{ skeleton, clip }`, `.anim.json` → `THREE.AnimationClip` (mocap / Womb clips), `.json`, `.hdr`, fonts → font-family name.
`await assets.texture(path, { repeat:[4,4], pixelated:true })` → `THREE.Texture`. Call `ui.loading(false)` when done.
**Audio** (`game.audio`): `play('name'|buffer, { volume, rate, pan, loop })`, `music('name', { fade })`,
`synth('jump'|'coin'|'hit'|'explosion'|'laser'|'powerup'|'blip'|'step'|'whoosh', { pitch, volume })` (procedural SFX),
`volume`, `musicVolume`, `sfxVolume`. Audio unlocks on first user input automatically.
**UI** (`new UI()`): `text(id, str, css)`, `html(id, html, css)`, `bar(id, 0..1, { color, ...css })`, `button(label, fn, { center:true })`,
`toast(msg)`, `loading(p|false)`, `remove(id)`, `clear()`. css keys are DOM style props (`left`, `top`, `fontSize`…).

## 2D (`import { … } from 'womb/2d.js'`)

```js
const r = new Renderer2D(game, { width: 384, height: 216, pixelArt: true, background: '#123' }); // virtual res, letterboxed
r.camera.follow(target, { lerp: 8, deadzone: { w: 32, h: 24 }, offset }); r.camera.bounds = { x, y, w, h }; r.camera.shake(6, 0.3); r.camera.zoom
game.onRender(() => { r.begin(); /* world space */ r.draw(sprite); r.end(); r.screen(ctx => { /* HUD */ }); });
r.rect / strokeRect / circle / line / poly / text(str, x, y, { size, color, align }) / image / drawAll(list sorted by z,y) / view() / screenToWorld(mx, my)
new Sprite(img, { x, y, anchor:[0.5,1], scale, rotation, flipX, alpha, z }); sprite.flash = 1 (white hit flash)
new SpriteSheet(img, fw, fh); new AnimatedSprite(sheet, { idle:{ frames:[0,1,2,3], fps:8 }, run:{…}, attack:{ frames:[…], loop:false } }, opts)
  .play(name) .update(dt) .onEnd = name => {}  .events = { run: { 1: 'step' } }  .onEvent = (ev, anim) => {}
pixelArt(['..rr..', '.rrrr.'], { r: '#e33' }, scale)  // procedural sprite canvas — use when no art is provided
Tilemap.fromStrings(lines, { '#': 1, '.': 0, P: 'player', o: 'coin' }, 16) → map.markers [{type, x, y, cx, cy}]; map.solid = id => …;
  map.tileset = sheet (tile id N → frame N-1) | map.drawTile = (ctx,id,x,y,size,cx,cy) => … | map.colors; Tilemap.fromTiled(json, sheet)
new Physics2D({ gravity: 1200, tilemap }); phys.oneWay.add(tileId); const b = phys.add({ x, y, w, h, isStatic, trigger, bounce });
  b.vx/vy, b.onGround, b.onWall, b.onCeiling, phys.airTime(b) (coyote time), phys.step(dt) in onFixed, phys.overlaps(a,b), phys.onOverlap
new Particles2D().burst(x, y, { count, speed:[a,b], angle:[a,b], life:[a,b], size:[a,b], color:[…], gravity, drag, glow }); fx.update(dt); r.draw(fx)
```

## 3D (`import * as THREE from 'three'` + `import { … } from 'womb/3d.js'`)

```js
const world = new World3D(game, { sky: true, shadows: true, fog: [30, 160], exposure: 1, bloom: { strength: 0.4 }, ssao: false });
world.scene / camera / renderer / sun / hemi; world.add(obj); world.addCollider(obj) // ground/walls for controllers, foot IK, camera
world.raycast(origin, dir, far) / raycastDown(x, z) / pick(mouseX, mouseY) → { point, normal, object }
world.followShadow(player.position); world.mixer(gltf.scene) (plain AnimationMixer for props)
gridTexture({ repeat }), Blocks.box(w,h,d,{ color, position }), Blocks.stairs(n,{…}), Blocks.ramp(w,h,d,{…}) — greyboxing
const cam = new ThirdPersonCamera(world, player, { distance, height, shoulder }); cam.update(dt, game.input); cam.moveVector(x, y) → camera-relative Vector3
const cc = new CharacterController(world, player, { radius, stepHeight, jumpSpeed, gravity }); cc.move(deltaVec3); cc.faceTowards(dir, dt); cc.jump(); cc.update(dt);
  cc.grounded, cc.justLanded, cc.airTime, cc.velocity, cc.horizontalSpeed
new Humanoid({ color, accent }) // procedural mannequin, Mixamo bone names, + Humanoid.clips(hero): Idle, Walk, Run, JumpStart, Fall, Land, Wave, Punch, Crouch, LeanLeft, LeanRight
```
GLTF models: `const gltf = assets.get('knight'); const model = gltf.scene; model.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });`
Check the model's scale/orientation (Mixamo FBX are often 100× → `model.scale.setScalar(0.01)`); characters should face +Z.

## Realistic graphics & open worlds — `World3D({ graphics })` (template: `openworld`)

```js
const world = new World3D(game, { graphics: 'auto', time: 16.5, timeScale: 0 /* 1/60 = 1 game hour per real minute */,
  post: { bloom: { strength: 0.05 }, fog: { density: 0.002 }, tonemap: 'agx' /* 'aces' | 'neutral' */, exposure: { auto: true } } });
world.setQuality('low' | 'medium' | 'high' | 'ultra'); world.quality; world.preset; world.stats(true) // perf HUD (fps, draws, tris, res)
world.sky.time = 6.2; world.sky.timeScale; world.sky.turbidity; world.sky.daylight (0..1); world.sky.sunDirection
const terrain = world.addTerrain(new Terrain({ preset: 'islands' | 'plains' | 'hills' | 'mountains', seed, flatten: [{ x, z, radius, height }] }));
terrain.heightAt(x, z) / normalAt / slopeAt / surfaceAt(x, z) → { height, normal, rock, sand, snow, grass, underwater }
// custom shape: new Terrain({ height: (x, z, noise) => noise.fbm2(x * 0.002, z * 0.002, 6) * 120 })
const water = new Water(world, { level: 0, terrain }); water.heightAt(x, z)   // Gerstner ocean with shore foam
const nature = new Foliage(world, terrain, { density: world.preset.foliageDensity });
nature.addGrass(); nature.addTrees(); nature.addRocks();   // GPU-instanced, streamed in tiles, wind-animated, LODs
nature.addLayer({ name, lods: [{ geometry, material, distance }], density, radius, tile, rule: s => s.grass > 0.5 && !s.underwater })
new FootIK({ ground: world.ground })   // terrain + colliders; CharacterController / ThirdPersonCamera use terrain automatically
```
What it does: HDR pipeline (MSAA, SAO ambient occlusion, physically based bloom, sun shafts, auto exposure, height fog
with sun in-scatter, AgX/ACES tonemap, colour grading, FXAA, **dynamic resolution** to hold the target fps), physical
sky + time of day + stars/moon, sky-generated IBL, cascaded shadows, quadtree-LOD streaming terrain (constant cost,
any size world). Performance rules for big worlds:
- Repeated static props → `instanceStatic(root)` (one draw call per mesh type) or a `Foliage` layer; heavy meshes → `await autoLOD(mesh)`.
- Register distant/small objects with `world.culler.add(obj)` (distance culling + shadow culling); use `world.onUpdate(fn)` for per-frame systems.
- Prefer few materials, compressed/power-of-two textures, `castShadow` only on things that matter; check `world.stats(true)` (aim < 1500 draws).
- Never set `scene.fog`/`scene.background` or add your own lights for the sun when `graphics` is on — the sky drives them.
- Point/spot lights are fine for local lights (headlights, lamps) but keep them few and with small `distance`.

## Animation system (AAA-style) — `womb/3d.js` (also `womb/anim.js`)

Pipeline each frame: **graph & layers → bone masks / additive → inertialization → bones → post (IK, springs)**.
Always drive characters with an `Animator`, never a raw `AnimationMixer`.

```js
const anim = new Animator(model, { clips: gltf.animations, rootMotion: true /* extract root bone XZ motion */ });
anim.play('Run', { fade: 0.2 })                      // simple mode
anim.clipNames                                       // list available clips (names are matched case-insensitively)

// --- full graph
const loco = new BlendSpace1D('speed', [                // synced phase: feet stay in step while blending
  { clip: 'Idle', value: 0 }, { node: new ClipNode('Walk', { events: [{ at: 0.25, name: 'footstep' }] }), value: 1.4 }, { clip: 'Run', value: 3.6 },
]);
const strafe = new BlendSpace2D('mx', 'my', [{ clip: 'Idle', x: 0, y: 0 }, { clip: 'WalkFwd', x: 0, y: 1 }, { clip: 'StrafeL', x: -1, y: 0 }, …]);
const sm = anim.setGraph(new StateMachine({
  initial: 'move',
  states: { move: loco, jump: { clip: 'JumpStart', loop: false }, fall: 'Fall', land: { clip: 'Land', loop: false }, attack: new RandomNode(['Slash1','Slash2'], { sequence: true }) },
  transitions: [
    { from: 'move', to: 'jump', when: 'jump', duration: 0.12, mode: 'inertial' },   // 'jump' = trigger (anim.trigger('jump'))
    { from: 'jump', to: 'fall', exitTime: 0.95 },                                     // exitTime = normalized time of current state
    { from: ['fall','jump'], to: 'land', when: 'grounded', mode: 'inertial', duration: 0.1 },
    { from: 'land', to: 'move', exitTime: 0.6, duration: 0.3 },
    { from: '*', to: 'hit', when: p => p.hp < p.prevHp, duration: 0.05 },            // functions, 'speed > 2', '!grounded', { param, op, value }
  ],
}));
anim.set('speed', v).set('grounded', bool); anim.trigger('jump'); sm.current; sm.is('fall'); sm.go('attack', { duration: 0.1, mode: 'inertial' })
states may be nested StateMachines/BlendSpaces; state cfg: { clip|node, loop, speed, onEnter, onExit, tags }.
mode 'inertial' = quintic inertialization (instant switch + offset decay respecting velocity — use for reactive moves: jumps, hits, attacks, landing).
mode 'crossfade' (default) = smoothstep crossfade; also BlendNode(a, b, 'param') for continuous blends (e.g. injured walk).

// --- layers
const upper = anim.addLayer({ name: 'upper', node: 'Shoot', mask: ['Spine1'], weight: 0 }); upper.fadeTo(1, 0.2);  // mask: bones (+children) or { Spine: 0.3, Spine1: 1 }
anim.addLayer({ name: 'breath', node: new ClipNode('Breath', { additive: 'firstFrame' }), mode: 'additive' });          // additive: 'firstFrame' | 'rest'
// --- events & root motion
anim.on('footstep', e => …) (e.weight, e.clip, data); anim.on('clipEnd', e => …); anim.on('stateEnter', e => …)
anim.update(dt); cc.move(anim.rootMotion)   // world-space displacement for this frame (rootMotion: true). Or { applyRootMotion: true }
// --- procedural post-processing (run after the pose is applied, in this order)
anim.addPost(
  new FootIK({ ground: world.colliders, legs: 'humanoid' }),              // plants feet on stairs/slopes, lowers pelvis, aligns to normals. feet.weight = grounded ? 1 : 0
  new LookAtIK({ bones: [['Spine2', .15], ['Neck', .3], ['Head', .75]], target: npc, maxAngle: 75 }), // target = Object3D | Vector3 | null
  new TwoBoneIK({ root: 'RightArm', mid: 'RightForeArm', end: 'RightHand', target: handle, pole: elbowHint, weight: 1, matchRotation: true }),
  new CCDIK({ chain: ['Tail1','Tail2','Tail3','Tail4'], target }),
  new SpringBones({ chains: [{ bones: ['Hair1','Hair2','Hair3'], stiffness: 1, drag: 0.35, gravity: 0.5 }], colliders: [{ bone: 'Head', radius: 0.12 }] }),
);
// --- authoring & retargeting
new ClipBuilder('Wave', 1.6, { loop: true }).rotate('RightArm', u => [0, 25, -25]).keys('RightForeArm', [[0,[0,15,-95]], [0.5,[0,15,-70]], [1,[0,15,-95]]]).move('Hips', u => [0, -0.02 * Math.sin(u*6.28), 0]).build(model)
  // Euler degrees XYZ added on top of the rest pose; u = 0..1; keys use Catmull-Rom ('linear'|'smooth'|'step' per key)
retargetClip(mixamoClip, sourceModel, targetModel, { inPlace: false }) // world-space retarget by canonical bone names (Mixamo/UE/Unity)
anim.debugInfo() // text for a debug HUD
// --- grounded locomotion & cleanup
gaitClip(model, { name: 'Walk', speed: 1.4, cycle: 0.98, duty: 0.6, ClipBuilder, upperBody: b => b.rotate('LeftArm', u => […]) })
  // procedural walk/run from foot trajectories + two-bone IK: zero foot sliding by construction, heel strike, toe roll,
  // swing clearance, flight phase for runs (duty < 0.5, flight > 0). clip.userData.speed = real root speed (m/s).
groundClip(clip, model, { ground: 'lowest' | 'auto', loop: true, lockFeet: true }) // → { clip, speed, contacts }
  // fixes any clip: puts the support foot on y = 0 (no sinking/floating), detects foot contacts, rebuilds root XZ
  // from planted feet and IK-locks feet during contact (kills foot sliding). Use on imported/authored clips that slide.
clipSpeed(clip) // m/s of a clip's root motion — use it as the BlendSpace value so animation speed matches movement
```

## Video motion capture — `womb/mocap.js`

The user can turn **any video of a person** (phone video, YouTube clip they own, webcam recording) into a production
animation in the editor's **🎥 Mocap** studio: MediaPipe 3D pose → per-bone rotation solve (works on any humanoid rig,
T or A pose) → perspective-correct root trajectory → contacts/floor → IK foot locking → optional seamless loop. The result is
saved as `assets/animations/<Name>.anim.json`. Using it in the game:
```js
const { Dance } = await game.assets.load({ Dance: 'assets/animations/Dance.anim.json' });  // THREE.AnimationClip
const anim = new Animator(hero, { clips: [...Humanoid.clips(hero), Dance], rootMotion: true });
// track names target the rig chosen in the studio (Womb Humanoid by default). For another rig with different bone names:
const clip = retargetClip(Dance, humanoidUsedInStudio, myRig);
Dance.userData // { speed, loop, mocap: true, … } → loop clips go in blend spaces; one-shots in states with loop:false
```
Programmatic API (advanced): `analyzeVideo(urlOrFileOrVideoEl, { fps, model: 'lite'|'full'|'heavy', onProgress })` →
capture; `solveSequence(capture.frames, model, { fps, aspect, loop, rootMotion, lockFeet, smoothing, fov })` → `{ clip, info }`;
`clipToJSON(clip)` / `clipFromJSON(json)`; **live puppeteering**: `const live = new LiveMocap(hero, { camera: true }); await live.start();`
then `live.update()` every frame (webcam drives the character, mirrored). Mocap needs the Womb hub (MediaPipe is served
from `/vendor/mediapipe`), so use LiveMocap only as an in-editor/dev feature, not in exported builds.

## Export
The editor's **⇪ Exportar** button builds: **Web** (static folder), **Windows** (.exe in .zip, Electron), **Linux** x64/ARM64
(.tar.gz, Electron) and **Android** (.apk, fullscreen WebView). The game must therefore: load every asset with relative
paths (`assets/…`, never `/play/…` or absolute URLs), avoid CDNs, handle `resize`, support touch via `input.touchControls()`
for Android, and not rely on the editor (`devbridge` is inert outside it). `womb.json` may set `"version": "1.2.0"` and
`"orientation": "sensorLandscape" | "sensorPortrait" | "fullSensor"` for Android; an `icon.png` (192–512 px) in the
project root becomes the app icon.
**AAA animation checklist** — when the user asks for characters, aim for: synced locomotion blend spaces driven by real
speed (smoothed), root motion on the ground, inertialized transitions for reactive actions, masked upper-body layers
(attack while running), additive leans/breathing/hit reactions, foot IK + look-at, spring bones on hair/capes/tails,
footstep events with sound/dust, anticipation & follow-through in authored clips (`ClipBuilder` keys with overshoot),
camera that reacts (shake, FOV kick). Bone names of the built-in `Humanoid` and Mixamo rigs: Hips, Spine, Spine1, Spine2,
Neck, Head, Left/Right + Shoulder, Arm, ForeArm, Hand, UpLeg, Leg, Foot, ToeBase (`mixamorig` prefixes are handled).

## Debugging
Errors from the preview arrive in your prompt as "[Womb] Runtime errors". Use `console.log` freely (forwarded to the editor console).
A blank screen usually means a module import/syntax error — check import names against this guide and the engine source.
