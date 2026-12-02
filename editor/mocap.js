import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Humanoid } from 'womb/3d/humanoid.js';
import { analyzeVideo, solveSequence, clipToJSON, LiveMocap, drawLandmarks, loadPoseLandmarker } from 'womb/mocap.js';

const $ = s => document.querySelector(s);
const project = new URLSearchParams(location.search).get('project');
const P = encodeURIComponent(project || '');
const status = t => { $('#status').textContent = t; };
async function api(path, opts = {}) {
  const r = await fetch('/api' + path, opts);
  const d = r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw new Error(d?.error || r.statusText);
  return d;
}
const fileUrl = rel => `/play/${P}/${rel.split('/').map(encodeURIComponent).join('/')}`;
const S = { capture: null, clip: null, videoRel: null, live: null, rec: null };

if (!project) { document.body.innerHTML = '<p style="padding:40px">Abra o estúdio de mocap a partir do editor (com um projeto aberto).</p>'; throw new Error('sem projeto'); }
$('#projName').textContent = project;
$('#backLink').href = `/#p=${P}`;

// ------------------------------------------------------------------ 3D view
const view = $('#view3d');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.shadowMap.enabled = true;
view.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color('#120c17');
scene.fog = new THREE.Fog('#120c17', 12, 40);
const cam = new THREE.PerspectiveCamera(40, 1, 0.05, 200);
cam.position.set(2.6, 1.6, 4.2);
const orbit = new OrbitControls(cam, renderer.domElement);
orbit.target.set(0, 0.95, 0); orbit.enableDamping = true;
scene.add(new THREE.HemisphereLight('#ffe9f2', '#2a1830', 1.4));
const sun = new THREE.DirectionalLight('#ffffff', 2.2);
sun.position.set(3, 6, 4); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6 });
scene.add(sun, sun.target);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.MeshStandardMaterial({ color: '#1d1424', roughness: 0.95 }));
ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
const grid = new THREE.GridHelper(200, 200, '#4a2c55', '#2a1c33'); grid.position.y = 0.001; scene.add(grid);
new ResizeObserver(() => {
  const w = view.clientWidth, h = view.clientHeight;
  renderer.setSize(w, h); cam.aspect = w / Math.max(1, h); cam.updateProjectionMatrix();
}).observe(view);

let character = null, mixer = null, action = null;
async function setCharacter(rel) {
  if (character) scene.remove(character);
  if (!rel) character = new Humanoid();
  else {
    status('carregando personagem…');
    const ext = rel.split('.').pop().toLowerCase();
    if (ext === 'fbx') { const { FBXLoader } = await import('three/addons/loaders/FBXLoader.js'); character = await new FBXLoader().loadAsync(fileUrl(rel)); }
    else { const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js'); character = (await new GLTFLoader().loadAsync(fileUrl(rel))).scene; }
    const box = new THREE.Box3().setFromObject(character), h = box.max.y - box.min.y;
    if (h > 10) character.scale.setScalar(1.75 / h);            // centimetre rigs
    status('');
  }
  character.traverse(o => { if (o.isMesh) { o.castShadow = true; o.frustumCulled = false; } });
  scene.add(character);
  remember(character);
  mixer = new THREE.AnimationMixer(character); action = null;
  if (S.capture) solve();
}

// ------------------------------------------------------------------ video + overlay
const video = $('#video'), overlay = $('#overlay'), octx = overlay.getContext('2d');
video.addEventListener('loadedmetadata', () => {
  overlay.width = video.videoWidth; overlay.height = video.videoHeight;
  $('#optEnd').placeholder = video.duration.toFixed(1);
  $('#analyzeBtn').disabled = false;
  syncTimeline();
});
function frameAt(t) {
  const c = S.capture; if (!c) return null;
  const i = Math.round((t - c.start) * c.fps);
  return c.frames[Math.max(0, Math.min(c.frames.length - 1, i))];
}
function drawOverlay(image) {
  octx.clearRect(0, 0, overlay.width, overlay.height);
  if (image) drawLandmarks(octx, image);
}

async function loadVideoList(select) {
  const meta = await api(`/projects/${P}`);
  const vids = meta.files.filter(f => /\.(mp4|webm|mov|m4v|mkv)$/i.test(f.path));
  const rigs = meta.files.filter(f => /^assets\/.*\.(glb|gltf|vrm|fbx)$/i.test(f.path));
  $('#videoSelect').innerHTML = '<option value="">— escolha um vídeo do projeto —</option>' + vids.map(v => `<option>${v.path}</option>`).join('');
  const cur = $('#rigSelect').value;
  $('#rigSelect').innerHTML = '<option value="">Humanoid do Womb</option>' + rigs.map(v => `<option>${v.path}</option>`).join('');
  $('#rigSelect').value = cur;
  if (select) { $('#videoSelect').value = select; openVideo(select); }
}
async function openVideo(rel) {
  stopLive();
  S.videoRel = rel; S.capture = null; S.clip = null;
  $('#solveBtn').disabled = $('#saveBtn').disabled = true; $('#info').textContent = '';
  drawOverlay(null);
  if (!rel) return;
  video.srcObject = null; video.src = fileUrl(rel);
  $('#optName').value = rel.split('/').pop().replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '_');
  // cached analysis?
  try {
    const cached = await fetch(`/api/projects/${P}/file?path=${encodeURIComponent(cacheName(rel))}`);
    if (cached.ok) { S.capture = await cached.json(); status(`análise em cache (${S.capture.found} quadros com pessoa)`); solve(); }
  } catch { /* no cache */ }
}
const cacheName = rel => `.womb/mocap/${rel.replace(/[^\w.-]+/g, '_')}.json`;

$('#videoSelect').onchange = e => openVideo(e.target.value);
$('#rigSelect').onchange = e => setCharacter(e.target.value).catch(err => status('erro: ' + err.message));
$('#uploadVid').onclick = () => $('#vidFile').click();
$('#vidFile').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  status('enviando vídeo…');
  const r = await api(`/projects/${P}/assets?name=${encodeURIComponent(f.name)}&folder=video`, { method: 'POST', body: f });
  status(''); e.target.value = '';
  await loadVideoList(r.path);
};

// ------------------------------------------------------------------ analysis
let abort = null;
$('#analyzeBtn').onclick = async () => {
  if (abort) { abort.abort(); return; }
  if (!S.videoRel) return;
  abort = new AbortController();
  $('#analyzeBtn').textContent = '✖ cancelar';
  video.pause();
  const t0 = performance.now();
  try {
    status('carregando MediaPipe (o modelo é baixado só na 1ª vez)…');
    await loadPoseLandmarker({ model: $('#optModel').value });
    const end = parseFloat($('#optEnd').value);
    S.capture = await analyzeVideo(video, {
      fps: +$('#optFps').value || 30, model: $('#optModel').value, start: +$('#optStart').value || 0, end: Number.isFinite(end) ? end : Infinity, signal: abort.signal,
      onProgress: (p, fr) => { $('#prog').style.width = (p * 100).toFixed(1) + '%'; status(`analisando… ${(p * 100).toFixed(0)}%`); drawOverlay(fr?.image); },
    });
    status(`análise pronta em ${((performance.now() - t0) / 1000).toFixed(1)}s · pessoa em ${S.capture.found}/${S.capture.frames.length} quadros`);
    fetch(`/api/projects/${P}/file?path=${encodeURIComponent(cacheName(S.videoRel))}`, { method: 'PUT', body: JSON.stringify(S.capture) });
    solve();
  } catch (e) {
    status(e.name === 'AbortError' ? 'cancelado' : 'erro: ' + e.message); console.error(e);
  } finally { abort = null; $('#analyzeBtn').textContent = '🔬 Analisar vídeo'; }
};

function solve() {
  if (!S.capture || !character) return;
  stopLive();
  try {
    character.position.set(0, 0, 0); character.quaternion.identity();
    mixer.stopAllAction(); mixer.uncacheRoot(character);
    resetPose(character);
    const t0 = performance.now();
    const { clip, info } = solveSequence(S.capture.frames, character, {
      name: $('#optName').value || 'Mocap', fps: S.capture.fps, aspect: S.capture.aspect, smoothing: +$('#optSmooth').value, fov: +$('#optFov').value,
      rootMotion: $('#optRoot').checked, lockFeet: $('#optFeet').checked, loop: $('#optLoop').checked, alignFacing: $('#optFace').checked,
    });
    S.clip = clip; S.info = info;
    action = mixer.clipAction(clip); action.play();
    $('#solveBtn').disabled = false; $('#saveBtn').disabled = false;
    const sp = clip.userData.speed || 0;
    $('#info').innerHTML = `<b>${clip.name}</b> · ${clip.duration.toFixed(2)}s · ${info.frames} quadros · velocidade ${sp.toFixed(2)} m/s` +
      (info.range && $('#optLoop').checked ? ` · loop ${(info.range[0] / S.capture.fps).toFixed(2)}–${(info.range[1] / S.capture.fps).toFixed(2)}s` : '') +
      ` · ${(performance.now() - t0).toFixed(0)} ms`;
  } catch (e) { status('erro: ' + e.message); console.error(e); }
}
function resetPose(obj) {
  obj.traverse(o => { if (o.isBone && o.userData.restQ) { o.quaternion.copy(o.userData.restQ); o.position.copy(o.userData.restP); } });
}
function remember(obj) { obj.traverse(o => { if (o.isBone && !o.userData.restQ) { o.userData.restQ = o.quaternion.clone(); o.userData.restP = o.position.clone(); } }); }
$('#solveBtn').onclick = solve;
for (const id of ['#optRoot', '#optFeet', '#optLoop', '#optFace', '#optFov']) $(id).onchange = solve;
$('#optSmooth').oninput = e => { $('#smoothVal').textContent = e.target.value; };
$('#optSmooth').onchange = solve;

$('#saveBtn').onclick = async () => {
  if (!S.clip) return;
  const name = ($('#optName').value || 'Mocap').replace(/[^\w-]+/g, '_');
  S.clip.name = name;
  const rel = `assets/animations/${name}.anim.json`;
  await api(`/projects/${P}/file?path=${encodeURIComponent(rel)}`, { method: 'PUT', body: JSON.stringify(clipToJSON(S.clip)) });
  status(`salvo: ${rel} — no jogo: await game.assets.load({ ${JSON.stringify(name)}: '${rel}' })`);
};

// ------------------------------------------------------------------ timeline / playback
const playBtn = $('#playBtn'), scrub = $('#scrub');
playBtn.onclick = () => { if (video.paused) video.play(); else video.pause(); };
video.onplay = () => { playBtn.textContent = '⏸'; };
video.onpause = () => { playBtn.textContent = '▶'; };
scrub.oninput = () => { if (video.duration) video.currentTime = scrub.value / 1000 * video.duration; };
function syncTimeline() {
  if (video.duration) scrub.value = Math.round(video.currentTime / video.duration * 1000);
  $('#timeLbl').textContent = video.currentTime.toFixed(2) + 's';
}

// ------------------------------------------------------------------ webcam: record / live
$('#recBtn').onclick = async () => {
  if (S.rec) { S.rec.stop(); return; }
  stopLive();
  const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 }, audio: false });
  video.src = ''; video.srcObject = stream; video.play();
  const chunks = [], rec = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm' });
  rec.ondataavailable = e => e.data.size && chunks.push(e.data);
  rec.onstop = async () => {
    stream.getTracks().forEach(t => t.stop()); S.rec = null; $('#recBtn').classList.remove('rec'); $('#recBtn').textContent = '⏺ gravar webcam';
    const name = `gravacao-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.webm`;
    status('enviando gravação…');
    const r = await api(`/projects/${P}/assets?name=${name}&folder=video`, { method: 'POST', body: new Blob(chunks, { type: 'video/webm' }) });
    status('gravação salva');
    await loadVideoList(r.path);
  };
  let n = 3; status('gravando em 3…');
  const cd = setInterval(() => { n--; if (n > 0) status(`gravando em ${n}…`); else { clearInterval(cd); rec.start(); status('⏺ gravando — clique de novo para parar'); } }, 1000);
  S.rec = rec; $('#recBtn').classList.add('rec'); $('#recBtn').textContent = '⏹ parar';
};
$('#liveBtn').onclick = async () => {
  if (S.live) return stopLive();
  try {
    mixer?.stopAllAction(); resetPose(character); character.position.set(0, 0, 0);
    status('abrindo webcam…');
    video.src = ''; S.live = new LiveMocap(character, { video, camera: true, model: 'lite' });
    await S.live.start();
    $('#liveBtn').classList.add('on'); status('🎭 ao vivo — mexa-se na frente da câmera');
  } catch (e) { S.live = null; status('erro: ' + e.message); }
};
function stopLive() {
  if (!S.live) return;
  S.live.stop(); S.live = null; $('#liveBtn').classList.remove('on'); video.srcObject = null; status('');
  if (action) { action.reset().play(); }
}

// ------------------------------------------------------------------ loop
const clock = new THREE.Clock();
const hipsW = new THREE.Vector3();
renderer.setAnimationLoop(() => {
  const dt = Math.min(0.05, clock.getDelta());
  if (S.live) { if (S.live.update()) drawOverlay(S.live.image); }
  else if (action && S.clip) {
    if (S.clip.userData.loop) mixer.update(video.paused ? 0 : dt);
    else { const t = video.currentTime - (S.capture?.start || 0); action.time = Math.max(0, Math.min(S.clip.duration, t)); mixer.update(0); }
    const fr = frameAt(video.currentTime); drawOverlay(fr?.image);
  }
  syncTimeline();
  if (character && $('#followCam').checked) {
    character.updateMatrixWorld(true);
    const h = findHips(character);
    if (h) { h.getWorldPosition(hipsW); const d = new THREE.Vector3(hipsW.x, 0.95, hipsW.z).sub(orbit.target); orbit.target.add(d); cam.position.add(d); }
  }
  orbit.update();
  renderer.render(scene, cam);
});
function findHips(obj) {
  if (obj.userData._hips !== undefined) return obj.userData._hips;
  let h = null; obj.traverse(o => { if (!h && o.isBone && /hips|pelvis/i.test(o.name)) h = o; });
  return (obj.userData._hips = h);
}

// ------------------------------------------------------------------ boot
await setCharacter('');
await loadVideoList();
const pre = new URLSearchParams(location.search).get('video');
if (pre) { $('#videoSelect').value = pre; openVideo(pre); }
