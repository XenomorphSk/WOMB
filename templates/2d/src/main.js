// Womb 2D starter — a small platformer. Arrows/WASD move · Space/W jump · R restart
import { Game, UI, damp, clamp } from 'womb';
import { Renderer2D, Tilemap, Physics2D, Particles2D, SpriteSheet, AnimatedSprite, pixelArt } from 'womb/2d.js';

const game = new Game();
const ui = new UI();
const r = new Renderer2D(game, { width: 384, height: 216, pixelArt: true, background: '#1a1426' });

// ------------------------------------------------------------------ level ('#' solid, '=' one-way, 'o' coin, 'P' player, '^' spikes)
const LEVEL = [
  '                                                                      ',
  '                                                                      ',
  '                                            o o o                     ',
  '                       o                   =======                    ',
  '                      ===        o o                        o   o     ',
  '              o                 #####              ###     ===  ===   ',
  '            =====                                                     ',
  '   P                    o    ^^          o o o        ^^              ',
  '#########     ######  ######################   ####################  #',
  '#########^^^^^######  ######################^^^####################^^#',
  '######################################################################',
];
const T = 16;
const map = Tilemap.fromStrings(LEVEL, { '#': 1, '=': 2, '^': 3, ' ': 0, o: 'coin', P: 'player' }, T);
map.solid = id => id === 1;
map.drawTile = (ctx, id, x, y, s, cx, cy) => {
  if (id === 1) {
    const top = map.get(cx, cy - 1) !== 1;
    ctx.fillStyle = '#3b2f55'; ctx.fillRect(x, y, s, s);
    ctx.fillStyle = '#4a3b6b'; ctx.fillRect(x + 1, y + 1, s - 2, s - 2);
    if (top) { ctx.fillStyle = '#e4577c'; ctx.fillRect(x, y, s, 3); ctx.fillStyle = '#ff8fb0'; ctx.fillRect(x, y, s, 1); }
  } else if (id === 2) { ctx.fillStyle = '#c9a0ff'; ctx.fillRect(x, y, s, 3); ctx.fillStyle = '#7b5aa6'; ctx.fillRect(x, y + 3, s, 2); }
  else if (id === 3) { ctx.fillStyle = '#ddd'; for (let i = 0; i < 4; i++) { ctx.beginPath(); ctx.moveTo(x + i * 4, y + s); ctx.lineTo(x + i * 4 + 2, y + 8); ctx.lineTo(x + i * 4 + 4, y + s); ctx.fill(); } }
};

const phys = new Physics2D({ gravity: 1100, tilemap: map });
phys.oneWay.add(2);

// ------------------------------------------------------------------ procedural pixel-art player sheet (4 frames idle, 4 run, 1 jump, 1 fall)
const pal = { k: '#1a1426', w: '#f4eee6', p: '#e4577c', d: '#b03a60', e: '#1a1426' };
const body = (legs, bob = 0) => [
  ...Array(bob).fill('            '),
  '    pppp    ', '   pppppp   ', '   pwwwwp   ', '   wweewp   ', '   wwwwww   ', '    wwww    ',
  '   dppppd   ', '   pppppp   ', '   pppppp   ', '    pppp    ', ...legs,
].slice(0, 14).concat(Array(Math.max(0, 14 - (11 + bob + legs.length))).fill('            '));
const L = { stand: ['    w  w    ', '    k  k    ', '   kk  kk   '], runA: ['   w    w   ', '  k      k  ', '  kk    kk  '], runB: ['    ww      ', '    kk      ', '    kkk     '], tuck: ['   ww  ww   ', '   kk  kk   '] };
const frames = [body(L.stand), body(L.stand, 1), body(L.stand), body(L.stand, 1), body(L.runA), body(L.runB), body(L.runA), body(L.runB), body(L.tuck), body(L.runA)];
const sheetCanvas = document.createElement('canvas'); sheetCanvas.width = 12 * frames.length; sheetCanvas.height = 14;
frames.forEach((f, i) => sheetCanvas.getContext('2d').drawImage(pixelArt(f, pal), i * 12, 0));
const sheet = new SpriteSheet(sheetCanvas, 12, 14);

const coinImg = pixelArt(['  yy  ', ' yYYy ', 'yYyyYy', 'yYyyYy', ' yYYy ', '  yy  '], { y: '#ffcf4a', Y: '#fff3b0' });

// ------------------------------------------------------------------ entities
let player, body2d, coins, score, deaths = 0;
const fx = new Particles2D();

function reset() {
  const start = map.markers.find(m => m.type === 'player');
  body2d && phys.remove(body2d);
  body2d = phys.add({ x: start.x, y: start.y, w: 9, h: 13 });
  player = new AnimatedSprite(sheet, {
    idle: { frames: [0, 1, 2, 3], fps: 5 }, run: { frames: [4, 5, 6, 7], fps: 12 }, jump: { frames: [8], loop: false }, fall: { frames: [9], loop: false },
  }, { anchor: [0.5, 1] });
  player.events = { run: { 1: 'step', 3: 'step' } };
  player.onEvent = () => { game.audio.synth('step', { volume: 0.08 }); fx.burst(player.x, player.y, { count: 2, speed: [10, 30], angle: [-Math.PI, 0], life: [0.2, 0.35], color: '#6b5a8a', size: [1, 2] }); };
  coins = map.markers.filter(m => m.type === 'coin').map(m => ({ ...m, taken: false, t: Math.random() * 6 }));
  score = 0;
  r.camera.follow(body2d, { lerp: 7, deadzone: { w: 24, h: 30 }, offset: { x: 0, y: -10 } });
  r.camera.bounds = { x: 0, y: 0, w: map.width, h: map.height };
  r.camera.x = body2d.x; r.camera.y = body2d.y;
}
reset();

// ------------------------------------------------------------------ controls & feel
const input = game.input;
input.bindAxis('x', { neg: ['KeyA', 'ArrowLeft'], pos: ['KeyD', 'ArrowRight'], padAxis: 0 });
input.bind('jump', ['Space', 'KeyW', 'ArrowUp', 'pad:0']).bind('restart', ['KeyR']);
input.touchControls({ buttons: [{ label: 'A', code: 'Space' }, { label: 'R', code: 'KeyR' }] });   // only shows on touch screens
const RUN = 110, ACCEL = 14, AIR_ACCEL = 7, JUMP = 330, COYOTE = 0.09, BUFFER = 0.12;
let jumpBuffer = 0, squash = 1, wasGround = true;

game.onFixed(dt => {
  const ax = input.axis('x');
  body2d.vx = damp(body2d.vx, ax * RUN, body2d.onGround ? ACCEL : AIR_ACCEL, dt);
  jumpBuffer -= dt;
  if (jumpBuffer > 0 && phys.airTime(body2d) < COYOTE && body2d.vy >= -1) {
    body2d.vy = -JUMP; jumpBuffer = 0; squash = 0.7;
    game.audio.synth('jump', { volume: 0.2 });
    fx.burst(body2d.x, body2d.y + 6, { count: 8, speed: [20, 60], angle: [Math.PI * 0.9, Math.PI * 2.1], life: [0.2, 0.4], color: '#8d7bb0', size: [1, 3] });
  }
  if (!input.isDown('jump') && body2d.vy < -120) body2d.vy = -120;          // variable jump height
  body2d.gravityScale = body2d.vy > 0 ? 1.5 : 1;                             // snappier fall
  phys.step(dt);
  if (body2d.onGround && !wasGround) { squash = 1.35; fx.burst(body2d.x, body2d.y + 6, { count: 6, speed: [15, 50], angle: [Math.PI, Math.PI * 2], life: [0.15, 0.3], color: '#8d7bb0' }); }
  wasGround = body2d.onGround;
});

game.onUpdate(dt => {
  if (input.pressed('jump')) jumpBuffer = BUFFER;
  if (input.pressed('restart')) reset();

  // hazards
  const feet = map.worldToCell(body2d.x, body2d.y + 6);
  if (map.get(feet.cx, feet.cy) === 3 || body2d.y > map.height + 40) {
    deaths++; r.camera.shake(6, 0.35); game.audio.synth('hit', { volume: 0.3 });
    fx.burst(body2d.x, body2d.y, { count: 30, speed: [40, 160], life: [0.3, 0.8], color: ['#e4577c', '#f4eee6'], gravity: 300 });
    const start = map.markers.find(m => m.type === 'player'); body2d.x = start.x; body2d.y = start.y; body2d.vx = body2d.vy = 0;
  }
  // coins
  for (const c of coins) {
    c.t += dt;
    if (!c.taken && Math.abs(c.x - body2d.x) < 10 && Math.abs(c.y - body2d.y) < 12) {
      c.taken = true; score++; game.audio.synth('coin', { volume: 0.2 });
      fx.burst(c.x, c.y, { count: 14, speed: [30, 90], life: [0.25, 0.5], color: ['#ffcf4a', '#fff3b0'], glow: true });
      if (coins.every(k => k.taken)) { ui.toast('Todas as moedas! 🎉'); game.audio.synth('powerup', { volume: 0.25 }); }
    }
  }
  // sprite state
  player.x = body2d.x; player.y = body2d.y + body2d.h / 2;
  if (Math.abs(body2d.vx) > 8) player.flipX = body2d.vx < 0;
  player.play(!body2d.onGround ? (body2d.vy < 0 ? 'jump' : 'fall') : Math.abs(body2d.vx) > 15 ? 'run' : 'idle');
  player.update(dt);
  squash = damp(squash, 1, 14, dt);
  player.scaleY = squash; player.scaleX = 1 / squash;
  fx.update(dt);
});

game.onRender(() => {
  r.begin();
  const v = r.view();
  // parallax background
  const ctx = r.ctx;
  for (let i = 0; i < 40; i++) { const x = (i * 97) % (map.width + 200) - r.camera.x * 0.3 + r.camera.x - 100, y = (i * 53) % 120 + 4; ctx.fillStyle = i % 3 ? '#2a2140' : '#3a2d58'; ctx.fillRect(x, y, 2, 2); }
  map.draw(ctx, v);
  for (const c of coins) if (!c.taken) { ctx.save(); ctx.translate(c.x, c.y + Math.sin(c.t * 4) * 2); ctx.scale(Math.abs(Math.cos(c.t * 3)) * 0.8 + 0.2, 1); ctx.drawImage(coinImg, -3, -3); ctx.restore(); }
  r.draw(player);
  r.draw(fx);
  r.end();
  r.screen(() => {
    r.text(`moedas ${score}/${coins.length}`, 8, 6, { size: 10 });
    r.text(`quedas ${deaths}`, r.width - 8, 6, { size: 10, align: 'right' });
  });
});

ui.text('help', 'Setas/WASD · Espaço pular · R reiniciar', { left: '12px', bottom: '10px', fontSize: '12px', opacity: 0.7 });
game.start();
