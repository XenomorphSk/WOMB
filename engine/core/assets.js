/**
 * Asset loading with cache. Paths are relative to the game page (e.g. 'assets/textures/hero.png').
 *   const a = game.assets;
 *   await a.load({ hero: 'assets/textures/hero.png', jump: 'assets/audio/jump.wav', knight: 'assets/models/knight.glb' }, p => bar(p));
 *   a.get('hero')  // HTMLImageElement | AudioBuffer | GLTF | object
 * Type is inferred from the extension ('.anim.json' -> THREE.AnimationClip, e.g. from the Mocap studio). 3D loaders (GLTF/FBX/OBJ/HDR/textures) are imported lazily, so 2D games don't pay for three.js.
 */
export class Assets {
  constructor(audio) { this.cache = new Map(); this.byName = new Map(); this.audio = audio; this.base = document.baseURI; }
  url(p) { return new URL(p, this.base).href; }
  get(name) { const v = this.byName.get(name) ?? this.cache.get(this.url(name)); if (v === undefined) throw new Error(`Asset não carregado: ${name}`); return v; }
  has(name) { return this.byName.has(name) || this.cache.has(this.url(name)); }

  async load(map, onProgress) {
    const entries = Array.isArray(map) ? map.map(p => [p, p]) : Object.entries(map);
    let done = 0;
    await Promise.all(entries.map(async ([name, path]) => {
      const v = await this.loadOne(path);
      this.byName.set(name, v);
      onProgress?.(++done / entries.length, name);
    }));
    return Object.fromEntries(entries.map(([n]) => [n, this.byName.get(n)]));
  }

  async loadOne(path, type) {
    const url = this.url(path);
    if (this.cache.has(url)) return this.cache.get(url);
    const ext = (type || path.split('?')[0].split('.').pop()).toLowerCase();
    let p;
    if (/\.anim\.json$/i.test(path.split('?')[0]) || ext === 'anim') {        // Womb animation clip (mocap studio, ClipBuilder exports)
      p = Promise.all([fetch(url).then(ok).then(r => r.json()), import('../mocap/solver.js')]).then(([j, m]) => m.clipFromJSON(j));
    } else if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'image'].includes(ext)) p = this.image(url);
    else if (['mp3', 'ogg', 'wav', 'm4a', 'flac', 'audio'].includes(ext)) p = this.sound(url);
    else if (['json', 'tmj', 'ldtk'].includes(ext)) p = fetch(url).then(ok).then(r => r.json());
    else if (['txt', 'csv', 'glsl', 'frag', 'vert', 'text'].includes(ext)) p = fetch(url).then(ok).then(r => r.text());
    else if (['glb', 'gltf', 'vrm'].includes(ext)) p = this.gltf(url);
    else if (ext === 'fbx') p = import('three/addons/loaders/FBXLoader.js').then(m => new m.FBXLoader().loadAsync(url));
    else if (ext === 'obj') p = import('three/addons/loaders/OBJLoader.js').then(m => new m.OBJLoader().loadAsync(url));
    else if (ext === 'bvh') p = import('three/addons/loaders/BVHLoader.js').then(m => new m.BVHLoader().loadAsync(url));
    else if (ext === 'hdr') p = import('three/addons/loaders/RGBELoader.js').then(m => new m.RGBELoader().loadAsync(url));
    else if (ext === 'ttf' || ext === 'otf' || ext === 'woff' || ext === 'woff2') p = this.font(url);
    else p = fetch(url).then(ok).then(r => r.arrayBuffer());
    this.cache.set(url, p);
    const v = await p;
    this.cache.set(url, v);
    return v;
  }

  image(url) {
    return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Falha ao carregar imagem ' + url)); i.src = url; });
  }
  async sound(url) {
    const buf = await fetch(url).then(ok).then(r => r.arrayBuffer());
    return this.audio ? this.audio.decode(buf) : buf;
  }
  async gltf(url) {
    const [{ GLTFLoader }, { DRACOLoader }, { MeshoptDecoder }] = await Promise.all([
      import('three/addons/loaders/GLTFLoader.js'), import('three/addons/loaders/DRACOLoader.js'), import('three/addons/libs/meshopt_decoder.module.js'),
    ]);
    const l = new GLTFLoader();
    const draco = new DRACOLoader(); draco.setDecoderPath(import.meta.resolve('three/addons/libs/draco/gltf/'));
    l.setDRACOLoader(draco); l.setMeshoptDecoder(MeshoptDecoder);
    return l.loadAsync(url);
  }
  /** Three.js texture with sRGB colour space by default. */
  async texture(path, { srgb = true, repeat = null, pixelated = false } = {}) {
    const THREE = await import('three');
    const img = await this.loadOne(path);
    const t = new THREE.Texture(img);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1] ?? repeat[0]); }
    if (pixelated) { t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestMipMapNearestFilter; }
    t.needsUpdate = true;
    return t;
  }
  async font(url) {
    const fam = 'womb_' + url.split('/').pop().replace(/\W/g, '_');
    const f = new FontFace(fam, `url(${url})`); await f.load(); document.fonts.add(f); return fam;
  }
}

function ok(r) { if (!r.ok) throw new Error(`HTTP ${r.status} ${r.url}`); return r; }
