/**
 * WebAudio mixer: buses (master/music/sfx), one-shot sounds, music with crossfade,
 * and a procedural SFX synth so a game has sound even without audio assets.
 *   game.audio.play('jump')                 // AudioBuffer loaded by name via game.assets
 *   game.audio.play(buffer, { volume: .5, rate: 1.2, pan: -0.3 })
 *   game.audio.music('theme', { fade: 2 })
 *   game.audio.synth('coin' | 'jump' | 'hit' | 'explosion' | 'laser' | 'powerup' | 'blip' | 'step')
 */
export class AudioSystem {
  constructor(assets) {
    this.assets = assets;
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.master = this.ctx.createGain(); this.master.connect(this.ctx.destination);
    this.musicBus = this.ctx.createGain(); this.musicBus.connect(this.master);
    this.sfxBus = this.ctx.createGain(); this.sfxBus.connect(this.master);
    this._music = null;
    const unlock = () => { if (this.ctx.state !== 'running') this.ctx.resume(); };
    for (const e of ['pointerdown', 'keydown', 'touchstart']) window.addEventListener(e, unlock, { capture: true });
  }
  set volume(v) { this.master.gain.value = v; }
  get volume() { return this.master.gain.value; }
  set musicVolume(v) { this.musicBus.gain.value = v; }
  set sfxVolume(v) { this.sfxBus.gain.value = v; }
  decode(arrayBuffer) { return this.ctx.decodeAudioData(arrayBuffer); }
  _buf(b) { return typeof b === 'string' ? this.assets.get(b) : b; }

  play(sound, { volume = 1, rate = 1, pan = 0, loop = false, detune = 0, bus = this.sfxBus, when = 0 } = {}) {
    const buffer = this._buf(sound);
    if (!buffer || !(buffer instanceof AudioBuffer)) return null;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer; src.loop = loop; src.playbackRate.value = rate; src.detune.value = detune;
    const g = this.ctx.createGain(); g.gain.value = volume;
    let node = src.connect(g);
    if (pan) { const p = this.ctx.createStereoPanner(); p.pan.value = pan; node = node.connect(p); }
    node.connect(bus);
    src.start(this.ctx.currentTime + when);
    return { source: src, gain: g, stop: (fade = 0) => fadeStop(this.ctx, src, g, fade) };
  }

  music(sound, { volume = 0.6, fade = 1.5, loop = true } = {}) {
    const old = this._music;
    if (old) old.stop(fade);
    if (!sound) { this._music = null; return null; }
    const h = this.play(sound, { volume: 0, loop, bus: this.musicBus });
    if (!h) return null;
    h.gain.gain.linearRampToValueAtTime(volume, this.ctx.currentTime + fade);
    this._music = h;
    return h;
  }

  /** Procedural SFX (sfxr-style). `opts.pitch` multiplies frequencies, `opts.volume` scales. */
  synth(kind = 'blip', { pitch = 1, volume = 0.5 } = {}) {
    const c = this.ctx, t = c.currentTime;
    const out = c.createGain(); out.gain.value = volume; out.connect(this.sfxBus);
    const env = (g, a, d, peak = 1) => { g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + a + d); };
    const osc = (type, f0, f1, dur, a = 0.005, peak = 1) => {
      const o = c.createOscillator(), g = c.createGain(); o.type = type;
      o.frequency.setValueAtTime(f0 * pitch, t); if (f1) o.frequency.exponentialRampToValueAtTime(Math.max(1, f1 * pitch), t + dur);
      env(g, a, dur, peak); o.connect(g).connect(out); o.start(t); o.stop(t + a + dur + 0.05); return o;
    };
    const noise = (dur, filterFreq = 2000, peak = 1, type = 'lowpass') => {
      const n = c.createBufferSource(), len = Math.ceil(c.sampleRate * dur), b = c.createBuffer(1, len, c.sampleRate), d = b.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      n.buffer = b; const f = c.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(filterFreq * pitch, t);
      f.frequency.exponentialRampToValueAtTime(Math.max(40, filterFreq * 0.1), t + dur);
      const g = c.createGain(); env(g, 0.002, dur, peak); n.connect(f).connect(g).connect(out); n.start(t);
    };
    switch (kind) {
      case 'jump': osc('square', 220, 660, 0.18, 0.005, 0.35); break;
      case 'coin': osc('square', 988, null, 0.06, 0.002, 0.3); setTimeout(() => this.synth('_coin2', { pitch, volume }), 60); break;
      case '_coin2': osc('square', 1319, null, 0.22, 0.002, 0.3); break;
      case 'hit': osc('sawtooth', 300, 60, 0.15, 0.002, 0.5); noise(0.1, 3000, 0.4); break;
      case 'explosion': noise(0.8, 1800, 1); osc('sine', 120, 30, 0.6, 0.005, 0.8); break;
      case 'laser': osc('sawtooth', 1400, 200, 0.18, 0.002, 0.35); break;
      case 'powerup': [0, 1, 2, 3].forEach(i => { const o = c.createOscillator(), g = c.createGain(); o.type = 'square'; o.frequency.value = (440 + i * 220) * pitch; g.gain.setValueAtTime(0, t + i * 0.07); g.gain.linearRampToValueAtTime(0.25, t + i * 0.07 + 0.005); g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.07 + 0.12); o.connect(g).connect(out); o.start(t + i * 0.07); o.stop(t + i * 0.07 + 0.15); }); break;
      case 'step': noise(0.06, 900, 0.5); break;
      case 'whoosh': noise(0.35, 4000, 0.4, 'bandpass'); break;
      default: osc('square', 660, null, 0.06, 0.002, 0.3);
    }
  }
}

function fadeStop(ctx, src, g, fade) {
  try {
    if (fade > 0) { g.gain.setValueAtTime(g.gain.value, ctx.currentTime); g.gain.linearRampToValueAtTime(0, ctx.currentTime + fade); src.stop(ctx.currentTime + fade + 0.05); }
    else src.stop();
  } catch { /* already stopped */ }
}
