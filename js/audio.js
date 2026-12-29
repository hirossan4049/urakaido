// audio.js — WebAudio engine. Recorded sounds (sound.pak) for the big moments; everything else, and every fallback, is synthesised here.
// Signal flow: sfx / amb / music buses (+ one shared reverb) -> master gain -> compressor -> soft ceiling -> out
const TAU = Math.PI * 2, LOOKAHEAD = .25, MAX_VOICES = 32, MAX_ENGINES = 6;
const clamp = (v, a, b) => v < a ? a : v > b ? b : v, lerp = (a, b, k) => a + (b - a) * k, mod = (a, n) => ((a % n) + n) % n;
const fin = (v, d = 0) => Number.isFinite(v) ? v : d, unit = (v, d = 0) => clamp(fin(v, d), 0, 1);
const rnd = (a, b) => a + Math.random() * (b - a), pick = (a, r = Math.random) => a[Math.floor(r() * a.length)];
const mtof = m => 440 * 2 ** ((m - 69) / 12);
const rng = s => () => { s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const hash = (a, b, c = 0) => Math.imul(a + 77, 0x9E3779B1) ^ Math.imul(b + 13, 0x85EBCA6B) ^ Math.imul(c + 5, 0xC2B2AE35);

let ctx = null, paused = false, epoch = 0, B = {}, vol = {master: .9, music: .7};
const L = {x: 0, y: 0, z: 0, fx: 0, fz: 1, rx: -1, rz: 0}, voices = new Set(), engines = new Map(), lastPlay = {};

// ---------------------------------------------------------------- node helpers
const gain = (g, ...to) => { const n = ctx.createGain(); n.gain.value = g; to.forEach(d => n.connect(d)); return n; };
const filt = (type, f, q = .7, ...to) => { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = Math.min(f, ctx.sampleRate * .45); n.Q.value = q; n.frequency.automationRate = 'k-rate'; to.forEach(d => n.connect(d)); return n; };
const osc = (type, f) => { const n = ctx.createOscillator(); if (typeof type === 'string') n.type = type; else n.setPeriodicWave(type); n.frequency.value = f; return n; };
const pan = (p, ...to) => { const n = ctx.createStereoPanner(); n.pan.value = p; to.forEach(d => n.connect(d)); return n; };
const loop = (buffer, rate = 1) => { const n = ctx.createBufferSource(); n.buffer = buffer; n.loop = true; n.playbackRate.value = rate; return n; };
const wire = (n, dst) => { Array.isArray(dst) ? dst.forEach(d => n.connect(d)) : n.connect(dst); return n; };
/** Smoothly steer a param; ignores NaN and imperceptible changes so per-frame calls stay cheap. */
const to = (p, v, tc = .05) => { if (!Number.isFinite(v) || Math.abs(v - p._v) <= Math.abs(v) * .002 + 1e-5) return; p._v = v; p.setTargetAtTime(v, ctx.currentTime, tc); };
const curves = {};
const shaper = (k, ...dst) => { const n = ctx.createWaveShaper(); n.curve = curves[k] ||= Float32Array.from({length: 1025}, (_, i) => Math.tanh((i / 512 - 1) * k) / Math.tanh(k)); dst.forEach(d => n.connect(d)); return n; };
/** Start/stop a source; when it ends disconnect `nodes`, and release its one-shot voice after the last source. */
function run(src, t0, t1, nodes, v, bye) {
  if (src.buffer && src.loop) src.start(t0, Math.random() * src.buffer.duration * .9); else src.start(t0);
  src.stop(t1); if (v) { v.n++; v.src.push(src); }
  src.onended = () => { src.disconnect(); nodes?.forEach(n => n.disconnect()); bye?.(); if (v && !--v.n) freeVoice(v); };
}

// ---------------------------------------------------------------- pre-rendered buffers (lazy, cached)
const cache = {};
function render(sec, fn, ch = 1) {                                  // fn(t, sampleIndex, channel) -> sample
  const sr = ctx?.sampleRate || 48000, n = Math.floor(sec * sr), b = new AudioBuffer({length: n, numberOfChannels: ch, sampleRate: sr});
  for (let c = 0; c < ch; c++) { const d = b.getChannelData(c), f = fn(c, sr); for (let i = 0; i < n; i++) d[i] = f(i / sr, i); }
  return b;
}
const W = () => Math.random() * 2 - 1;
const hp = (k = .85) => { let a = 0, b = 0, x1 = 0, y1 = 0; return x => { a = k * (a + x - x1); x1 = x; const o = k * (b + a - y1); y1 = a; b = o; return o; }; };  // 2-pole-ish highpass
const lpf = k => { let a = 0; return x => a += (x - a) * k; };
/** Loopable texture made from many short grains, wrapped around the loop point. */
function grains(sec, list, ch = 2) {
  const sr = ctx?.sampleRate || 48000, n = Math.floor(sec * sr), b = new AudioBuffer({length: n, numberOfChannels: ch, sampleRate: sr}), chs = [...Array(ch)].map((_, c) => b.getChannelData(c));
  for (const [at, dur, g, p, fn] of list) for (let i = 0, m = Math.floor(dur * sr), o = Math.floor(at * sr); i < m; i++) { const s = fn(i / sr, i / m) * g, j = (i + o) % n; chs[0][j] += s * (1 - p); if (ch > 1) chs[1][j] += s * p; }
  return b;
}
const drop = (f0, f1, k) => { return t => Math.sin(TAU * (f1 * t + (f0 - f1) / k * (1 - Math.exp(-k * t)))); };   // decaying-pitch sine
const epiano = m => { const f = mtof(m), dk = 1.1 + f / 400; return () => t => { const a = Math.exp(-t * dk) * Math.min(1, t * 400) * Math.min(1, (2.6 - t) * 8);
  return a * .55 * (Math.sin(TAU * f * t + 1.5 * Math.exp(-t * 3.2) * Math.sin(TAU * f * t)) + .22 * Math.exp(-t * 9) * Math.sin(TAU * f * 7.01 * t) + .2 * Math.sin(TAU * f * 2.003 * t) * Math.exp(-t * 2)); }; };
const BUF = {
  white: () => render(2.3, () => W, 2),
  pink: () => render(5.1, () => { let a = 0, b = 0, c = 0; return () => { const w = W(); a = .997 * a + w * .03; b = .963 * b + w * .08; c = .57 * c + w * .3; return (a * 2 + b + c + w * .1) * .55; }; }, 2),
  brown: () => render(5.7, () => { let a = 0; return () => (a = a * .996 + W() * .06) * 1.1; }, 2),
  kick: () => render(.5, () => { const s = drop(165, 47, 32); return t => s(t) * Math.exp(-t * 8) * Math.min(1, (.5 - t) * 20) + W() * .25 * Math.exp(-t * 260); }),
  tkick: () => render(.42, () => { const s = drop(260, 53, 38); return t => Math.tanh(2.4 * s(t) * Math.exp(-t * 6.5)) * Math.min(1, (.42 - t) * 14) * .9 + W() * .3 * Math.exp(-t * 300); }),
  dust: () => render(.4, () => { const s = drop(120, 52, 26), l = lpf(.12); return t => (s(t) * Math.exp(-t * 11) + l(W()) * .5 * Math.exp(-t * 40)) * Math.min(1, (.4 - t) * 20); }),
  snare: () => render(.35, () => { const s = drop(260, 178, 30), h = hp(.8); return t => s(t) * .5 * Math.exp(-t * 20) + h(W()) * .75 * Math.exp(-t * 15) * Math.min(1, (.35 - t) * 20); }),
  gsnare: () => render(.36, () => { const s = drop(290, 170, 26), h = hp(.72); return t => s(t) * .55 * Math.exp(-t * 17) + h(W()) * (Math.exp(-t * 26) * .6 + (t < .2 ? .42 : .42 * Math.exp(-(t - .2) * 70))); }),
  lsnare: () => render(.3, () => { const s = drop(230, 165, 30), l = lpf(.3), h = hp(.9); return t => s(t) * .4 * Math.exp(-t * 24) + l(h(W())) * 1.1 * Math.exp(-t * 19) * Math.min(1, (.3 - t) * 20); }),
  clap: () => render(.35, () => { const h = hp(.78), l = lpf(.55); return t => { const k = t < .033 ? Math.exp(-(t % .011) * 220) : Math.exp(-(t - .033) * 17); return l(h(W())) * k * 1.1; }; }),
  hat: () => render(.09, () => { const h = hp(.42); return t => h(W()) * Math.exp(-t * 62) * 1.7; }),
  ohat: () => render(.42, () => { const h = hp(.42); return t => h(W()) * Math.exp(-t * 11) * Math.min(1, (.42 - t) * 12) * 1.5; }),
  shaker: () => render(.13, () => { const h = hp(.45); return t => h(W()) * Math.sin(Math.PI * Math.min(1, t / .11)) ** 2 * 1.2; }),
  crash: () => render(2.4, () => { const h = hp(.5); return t => h(W()) * Math.exp(-t * 2.3) * Math.min(1, t * 300) * Math.min(1, 2.4 - t) * 1.3; }, 2),
  rim: () => render(.08, () => t => (Math.sin(TAU * 1720 * t) * .6 + Math.sin(TAU * 540 * t) * .6) * Math.exp(-t * 75)),
  tom: () => render(.55, () => { const s = drop(210, 98, 14), l = lpf(.2); return t => (s(t) + l(W()) * .5 * Math.exp(-t * 40)) * Math.exp(-t * 7.5) * Math.min(1, (.55 - t) * 15); }),
  taiko: () => render(1.1, () => { const s = drop(135, 58, 18), u = drop(210, 97, 24), l = lpf(.14); return t => (s(t) * Math.exp(-t * 4.2) + u(t) * .45 * Math.exp(-t * 9) + l(W()) * 1.3 * Math.exp(-t * 32)) * Math.min(1, (1.1 - t) * 6); }),
  ep0: () => render(2.6, epiano(48)), ep1: () => render(2.6, epiano(60)), ep2: () => render(2.6, epiano(72)),
  vinyl: () => grains(4, [...Array(150)].map(() => [rnd(0, 4), rnd(.0008, .004), Math.random() ** 4 * .8 + .03, Math.random(), (t, k) => W() * (1 - k)])),
  drops: () => grains(3.1, [...Array(520)].map(() => { const f = rnd(1300, 5200); return [rnd(0, 3.1), rnd(.004, .018), Math.random() ** 3 * .5, Math.random(), (t, k) => Math.sin(TAU * f * t * (1 + k * .3)) * (1 - k) ** 3]; })),
  night: () => grains(7.2, [...Array(3)].flatMap((_, v) => { const f = [4150, 3480, 4890][v], per = [1.2, 1.8, .9][v], rate = [31, 24, 44][v];
    return [...Array(Math.round(7.2 / per))].map((_, i) => [i * per + v * .31, per * [.62, .45, .3][v], [.3, .2, .14][v], [.2, .85, .5][v], (t, k) => Math.sin(TAU * f * t) * (.5 - .5 * Math.cos(TAU * rate * t)) ** 1.6 * Math.sin(Math.PI * k) ** .7]); })),
  day: () => grains(13, [...[...Array(9)].flatMap((_, i) => { const at = i * 1.44 + rnd(0, .7), f = rnd(2500, 4300), p = Math.random(), n = 2 + i % 4, up = rnd(-.25, .35);   // little bird phrases
      return [...Array(n)].map((_, k) => [at + k * .13, .09, .3, p, (t, u) => Math.sin(TAU * f * (t + up * t * t * 9 + .012 * Math.sin(TAU * 26 * t) * .1)) * Math.sin(Math.PI * u) ** 2]); }),
    ...[0, 6.1].map((at, i) => [at, 5.4, .09, .25 + i * .5, (t, k) => (Math.sin(TAU * 4420 * t + 3 * Math.sin(TAU * 118 * t)) + Math.sin(TAU * 5210 * t) * .5) * (.55 + .45 * Math.sin(TAU * lerp(2.2, 5, k) * t)) * Math.sin(Math.PI * k) ** 1.3])]),
  room: () => render(2.1, () => { let a = 0; return t => { a += (W() - a) * lerp(.75, .1, Math.min(1, t / 1.4)); return a * Math.exp(-t * 3.4) * Math.min(1, t * 90); }; }, 2),
};
const S = name => cache[name] ||= BUF[name]();
// recordings: fetched while the title screen loads, decoded once audio may start. Until then (or if missing) the synth version plays
const REC = {}, bars = (bpm, n) => n * 240 / bpm, LOOPS = {heliout: 18, heliin: 18, rain: 26, piano: 19.2, battle: 25.6, idle: 6, drive: 5, bus: 6, skid: 1.7, bike: 8, siren: 13.6069, cityday: 30, citynight: 30,
  metal: bars(170, 12), heavyg: bars(90, 8), dark: 28, tail: 24, noir: bars(65, 8), warm: bars(88, 8), warm2: bars(75, 8), comic: bars(114, 8), pizz: bars(90, 8), ending: 16, koto: bars(140, 8), soft: bars(110, 8), night: bars(105, 8), race: bars(170, 16), jazz1: 25.6, jazz2: bars(118, 16), jazz3: bars(72, 8), city1: bars(105, 12), city2: bars(105, 12), city3: bars(102, 13), final: bars(144, 16), station: 11, river: 9,
  pop1: bars(102, 12), pop2: bars(105, 12), lofi1: bars(85, 8), lofi2: bars(90, 8), tech1: 12.8, tech2: 12.8, dub: bars(122, 16), chase: bars(172, 16), flight: bars(78, 8)};
// music is decoded only while it is needed: half a minute of stereo takes 10 MB of memory
const MUSIC = new Set(['piano', 'battle', 'chase', 'flight', 'pop1', 'pop2', 'lofi1', 'lofi2', 'tech1', 'tech2', 'dub', 'metal', 'heavyg', 'dark', 'tail', 'noir', 'warm', 'warm2', 'comic', 'pizz', 'ending', 'koto', 'soft', 'night', 'race', 'jazz1', 'jazz2', 'jazz3', 'city1', 'city2', 'city3', 'final']), busy = {};
const need = n => REC[n] ? Promise.resolve(REC[n]) : busy[n] ||= pak.then(async L => { const f = q => q.find(x => x[0] === n)?.[1], b = f(L) || f(await late()); return b ? ctx.decodeAudioData(b.slice(0)) : null; }).then(b => { delete busy[n]; return b && (REC[n] = b); }).catch(e => { delete busy[n]; audio._err = e; return null; });
// the larger part of the music is fetched only after the start
let lateP = null; const late = () => lateP ||= globalThis.fetch ? fetch('music.pak').then(r => r.ok ? r.arrayBuffer() : null).then(b => b ? unpack(b) : []).catch(() => []) : Promise.resolve([]);
const forget = keep => { for (const n of MUSIC) if (!keep.includes(n)) delete REC[n]; };
const unpack = b => { const a = new Uint8Array(b, 4); for (let i = 0; i < a.length; i++) a[i] ^= Math.imul(i, 2654435761) + 0x9d2c5680 >>> 24; const n = new DataView(b).getUint32(4, true); let o = 8 + n; return JSON.parse(new TextDecoder().decode(a.subarray(4, 4 + n))).map(([k, l]) => [k, b.slice(o, o += l)]); };
const pak = globalThis.fetch ? fetch('sound.pak').then(r => r.ok ? r.arrayBuffer() : null).then(b => b ? unpack(b) : []).catch(() => []) : Promise.resolve([]);
const decodeAll = async () => { for (const [n, b] of await pak) if (!REC[n] && !MUSIC.has(n)) try { REC[n] = await ctx.decodeAudioData(b); if (n === 'taiko') cache.taiko = REC[n]; } catch (e) { audio._err = e; } };
const recLoop = n => { const s = loop(REC[n]); s.loopStart = .25; s.loopEnd = .25 + LOOPS[n]; return s; };
/** Which recording stands in for an effect: (loudness, pitch) -> [file, gain, rate] or null for the synth */
const TAKE = {pistol: () => ['pistol', .9, 1], smg: () => ['pistol', .8, 1.18], shotgun: () => ['shotgun', 1.1, 1], explosion: () => ['explosion', 1, 1], thunder: () => ['thunder', 1.1, 1], whoosh: () => ['whoosh', 1, 1], crash: k => k > .4 ? ['crash', .9, 1] : null, reload: () => ['reload', 1.1, 1], empty: () => ['empty', 1, 1], hit: () => ['hit', 1.1, 1], land: () => ['land', 1, 1], ricochet: () => ['ricochet', 1.2, 1], glass: () => ['glass', 1.2, 1], step: () => [pick(['step1', 'step2', 'step3']), 1.2, rnd(.92, 1.08)],
  door: () => ['door', 1, 1], horn: () => ['horn', 1, 1], cash: () => ['cash', 1.4, 1], vend: () => ['vend', 3.2, 1], ui: () => ['ui', .5, 1], pickup: () => ['pickup', 1.2, 1], checkpoint: () => ['check', 1.2, 1], missionPass: () => ['win', 1.1, 1], missionFail: () => ['lose', 1, 1], bell: () => ['bell', 1, 1],
  train: () => ['train', 1.6, 1], crow: () => ['crow', .8, 1], gust: () => ['gust', .8, 1], flap: () => ['flap', .8, 1], plane: () => ['plane', 1.2, 1],
  jump: () => ['jump', .7, 1], wanted: () => ['wanted', .9, 1], missionStart: () => ['start', 1.2, 1],
  scream: (k, p) => p < 1 ? [pick(['pain1', 'pain2']), .8, 1 / p] : ['scream', .55, 1 / p], pain: () => [pick(['pain1', 'pain2']), .8, 1], effort: () => [pick(['effort1', 'effort1', 'effort2']), .6, 1], grab: () => ['grab', 1.3, 1], block: () => ['block', .9, 1], hood: () => ['hood', 1.1, 1], scuff: () => ['scuff', .8, 1], punch: (k, p) => p < .85 ? ['heavy', 1.5, 1.2] : [pick(['punch1', 'punch2', 'punch3']), 1.15, 1]};
function take(name, v, k) { const q = TAKE[name]?.(k, v.p); if (!q || !REC[q[0]]) return false; const n = ctx.createBufferSource(), rate = q[2] * v.p * rnd(.95, 1.05), e = gain(q[1], v.in); n.buffer = REC[q[0]]; n.playbackRate.value = rate; n.connect(e); run(n, v.t, v.t + n.buffer.duration / rate, [e], v); return true; }

// ---------------------------------------------------------------- synth primitives (shared by sfx and music)
/** Subtractive note or chord: `f` Hz or [Hz…] share one filter+envelope. o = {w:[[type,cents,gain,ratio]], lp:[from,to,tc], q, a,d,s,r, vib, v, bend} */
function syn(dst, t, f, dur, g, o = {}) {
  const {w = [['sawtooth', 0, 1, 1]], lp, q = .8, a = .004, d = .2, s = .6, r = .08, vib, v, bend, ft = 'lowpass'} = o, env = gain(0), nodes = [env];
  let head = env; wire(env, dst);
  if (lp) { head = filt(ft, lp[0], q, env); nodes.push(head); head.frequency.setValueAtTime(Math.min(lp[0], 18000), t); head.frequency.setTargetAtTime(Math.min(lp[1], 18000), t + a, lp[2] || .1); }
  env.gain.setValueAtTime(0, t); env.gain.linearRampToValueAtTime(g, t + a); env.gain.setTargetAtTime(g * s, t + a, d); env.gain.setTargetAtTime(0, t + Math.max(dur, a), r / 4);
  const fs = Array.isArray(f) ? f : [f], end = t + Math.max(dur, a) + r * 1.4; let left = fs.length * w.length;
  for (const fr of fs) for (const [type, cents, wg = 1, ratio = 1] of w) {
    const n = osc(type, fr * ratio); n.detune.value = cents; vib?.connect(n.detune);
    if (bend) { n.frequency.setValueAtTime(fr * ratio * bend[0], t); n.frequency.exponentialRampToValueAtTime(fr * ratio, t + bend[1]); }
    if (wg !== 1) { const wn = gain(wg, head); n.connect(wn); nodes.push(wn); } else n.connect(head);
    run(n, t, end, null, v, () => { vib?.disconnect(n.detune); if (!--left) nodes.forEach(x => x.disconnect()); });
  }
}
/** Play a rendered hit. */
function hit(dst, t, name, g, rate = 1, v) {
  const n = ctx.createBufferSource(), a = gain(g); n.buffer = S(name); n.playbackRate.value = rate; n.connect(a); wire(a, dst); run(n, t, t + n.buffer.duration / rate, [a], v);
}
/** Percussive swept oscillator / filtered noise burst used by the one-shots. */
const decay = (p, t, a, dur, g) => { p.setValueAtTime(0, t); p.linearRampToValueAtTime(g, t + a); p.exponentialRampToValueAtTime(g * .0012, t + Math.max(dur, a + .01)); p.setValueAtTime(0, t + Math.max(dur, a + .01) + .001); };
function tone(v, type, f0, f1, dur, g, {at = 0, a = .002, dst = v.in, pd = dur} = {}) {
  const t = v.t + at, n = osc(type, f0 * v.p), e = gain(0, dst); n.connect(e); decay(e.gain, t, a, dur, g);
  n.frequency.setValueAtTime(f0 * v.p, t); n.frequency.exponentialRampToValueAtTime(Math.max(8, f1 * v.p), t + pd); run(n, t, t + dur + .02, [e], v);
}
function burst(v, kind, ft, f0, f1, dur, g, {at = 0, a = .001, q = .7, dst = v.in} = {}) {
  const t = v.t + at, n = loop(S(kind)), e = gain(0, dst), b = filt(ft, f0 * v.p, q, e); n.connect(b); decay(e.gain, t, a, dur, g);
  b.frequency.setValueAtTime(clamp(f0 * v.p, 20, 20000), t); b.frequency.exponentialRampToValueAtTime(clamp(f1 * v.p, 20, 20000), t + dur); run(n, t, t + dur + .02, [b, e], v);
}
const metal = (v, fs, dur, g, at = 0) => fs.forEach((f, i) => tone(v, 'sine', f * rnd(.97, 1.03), f * .985, dur * rnd(.6, 1.1) / (1 + i * .25), g / (1 + i * .5), {at}));
const drive = (v, k) => { const n = shaper(k, v.in); v.nodes.push(n); return n; };

// ---------------------------------------------------------------- one-shots:  name: [gain, refDistance, reverbSend, minGap, build(v, vol)]
const SFX = {
  // recordings only: silent until the file is there
  train: [1, 34, 0, 9, () => {}], crow: [.7, 22, .15, .2, () => {}], gust: [.7, 16, 0, 1.5, () => {}], flap: [.7, 10, .05, .8, () => {}], plane: [.55, 900, 0, 20, () => {}],
  pistol: [.8, 16, .35, .02, v => { const d = drive(v, 3); burst(v, 'white', 'highpass', 2600, 1200, .035, .8, {dst: d}); burst(v, 'white', 'lowpass', 5200, 320, .19, .75, {dst: d}); tone(v, 'sine', 210, 48, .14, .8, {dst: d}); burst(v, 'pink', 'lowpass', 1100, 180, .55, .3, {at: .03}); tone(v, 'square', 2900, 2100, .018, .05, {at: .07}); }],
  smg: [.62, 15, .28, .02, v => { v.p *= rnd(.95, 1.06); const d = drive(v, 3); burst(v, 'white', 'highpass', 3000, 1600, .022, .7, {dst: d}); burst(v, 'white', 'lowpass', 4600, 500, .11, .75, {dst: d}); tone(v, 'triangle', 240, 70, .075, .6, {dst: d}); burst(v, 'pink', 'lowpass', 900, 200, .3, .22, {at: .02}); }],
  shotgun: [1, 20, .5, .02, v => { const d = drive(v, 4); burst(v, 'white', 'highpass', 1800, 700, .05, .8, {dst: d}); burst(v, 'white', 'lowpass', 3800, 150, .36, 1, {dst: d}); tone(v, 'sine', 160, 34, .3, 1, {dst: d}); burst(v, 'pink', 'lowpass', 800, 110, .9, .45, {at: .04}); for (const at of [.46, .6]) { burst(v, 'white', 'bandpass', 2300, 1500, .05, .22, {at, q: 2}); metal(v, [820, 1390], .06, .06, at); } }],
  reload: [.6, 4, .08, .05, v => { for (const [at, f, g] of [[0, 1900, .5], [.05, 2600, .25], [.42, 1300, .7], [.47, 700, .45], [.72, 2400, .5], [.8, 1700, .6]]) { burst(v, 'white', 'bandpass', f, f * .7, .045, g, {at, q: 2.5}); metal(v, [f * .9, f * 1.47], .05, g * .16, at); } burst(v, 'white', 'bandpass', 3000, 1500, .12, .1, {at: .3, a: .04}); }],
  empty: [.35, 4, .05, .05, v => { burst(v, 'white', 'bandpass', 2800, 1900, .025, .8, {q: 2}); metal(v, [1850, 3120], .035, .2, .004); }],
  punch: [.6, 6, .06, .03, v => { v.p *= rnd(.88, 1.12); burst(v, 'pink', 'lowpass', 1500, 180, .11, 1.1); tone(v, 'sine', 170, 52, .11, .9); burst(v, 'white', 'bandpass', 1500, 700, .035, .5); }],
  hit: [.5, 6, .04, .03, v => { v.p *= rnd(.9, 1.15); burst(v, 'pink', 'bandpass', 900, 260, .09, 1.6); tone(v, 'triangle', 240, 80, .07, .6); }],
  crash: [.95, 14, .3, .07, (v, k) => { v.p *= rnd(.88, 1.1); const l = .25 + k * .6, d = drive(v, 2); burst(v, 'pink', 'lowpass', 1200 + 3000 * k, 170, .2 + l * .5, 1.1, {dst: d}); tone(v, 'sine', 120, 36, .16 + .2 * k, .9, {dst: d}); metal(v, [317, 548, 873, 1410, 2210].slice(0, 2 + k * 3.4 | 0), l, .22 * (.4 + k)); burst(v, 'white', 'bandpass', 2600, 1200, l * .7, .28 * k, {at: .03, q: 1.2}); if (k > .55) shards(v, 9, .1, .16); }],
  glass: [.5, 9, .2, .04, v => { burst(v, 'white', 'highpass', 3600, 5200, .16, .6); burst(v, 'white', 'bandpass', 2200, 1600, .05, .5); shards(v, 16, .01, .22); }],
  explosion: [1.25, 42, .7, .04, v => { const d = drive(v, 5); burst(v, 'white', 'lowpass', 7000, 260, .3, .9, {dst: d}); burst(v, 'brown', 'lowpass', 1700, 65, 3.4, 1.9, {a: .008, dst: d}); tone(v, 'sine', 92, 21, 2.3, 1.1, {a: .004, pd: .9, dst: d}); burst(v, 'pink', 'bandpass', 620, 110, 1.7, .9, {at: .11, a: .06}); for (let i = 0; i < 9; i++) burst(v, 'white', 'bandpass', rnd(700, 3200), 500, rnd(.03, .1), rnd(.05, .22), {at: rnd(.35, 1.9), q: 2}); }],
  ricochet: [.34, 9, .3, .05, v => { const f = rnd(2600, 4200); tone(v, 'sine', f, f * rnd(.38, .6), .38, .5); tone(v, 'triangle', f * 1.51, f * .8, .25, .16); burst(v, 'white', 'bandpass', 4200, 2400, .04, .8, {q: 1.5}); }],
  step: [.26, 3, .03, .05, v => { v.p *= rnd(.82, 1.2); burst(v, 'pink', 'lowpass', rnd(700, 1100), 260, rnd(.05, .08), rnd(.75, 1)); burst(v, 'white', 'bandpass', rnd(2200, 3600), 1700, .03, rnd(.08, .2), {at: rnd(.012, .03)}); }],
  jump: [.3, 4, .03, .1, v => { burst(v, 'pink', 'bandpass', 500, 1300, .16, .9, {a: .04}); burst(v, 'pink', 'lowpass', 700, 300, .06, .7); }],
  whoosh: [.32, 4, .03, .06, v => { burst(v, 'pink', 'bandpass', 500, 1300, .16, .9, {a: .04}); }],
  land: [.45, 5, .05, .1, v => { burst(v, 'pink', 'lowpass', 900, 150, .15, 1.2); tone(v, 'sine', 115, 45, .13, .7); burst(v, 'white', 'bandpass', 2300, 1500, .05, .16, {at: .03}); }],
  door: [.55, 7, .1, .08, v => { burst(v, 'white', 'bandpass', 2400, 1500, .03, .4, {q: 2}); burst(v, 'pink', 'lowpass', 900, 130, .17, 1.3, {at: .11}); tone(v, 'sine', 135, 58, .15, .8, {at: .11}); metal(v, [430, 710], .07, .08, .13); }],
  horn: [.4, 18, .18, .1, v => { const l = filt('lowpass', 2300, 1.2, v.in); v.nodes.push(l); syn(l, v.t, [402 * v.p, 506 * v.p], .42, .32, {w: [['sawtooth', -5, .5], ['square', 6, .4]], a: .015, s: .9, r: .1, v}); }],
  cash: [.32, 5, .15, .05, v => { burst(v, 'white', 'bandpass', 3400, 2300, .04, .6, {q: 2}); metal(v, [1975, 3330, 5120], .5, .4, .05); metal(v, [2640, 4210], .7, .4, .14); burst(v, 'pink', 'lowpass', 800, 300, .08, .5, {at: .24}); }],
  pickup: [.3, 5, .12, .04, v => [69, 76, 81].forEach((m, i) => syn(v.in, v.t + i * .055, mtof(m) * v.p, .07, .4, {w: [['triangle', 0], ['sine', 3, .4, 2]], r: .14, v}))],
  checkpoint: [.34, 8, .25, .05, v => [[66, 0], [73, .09], [78, .18], [80, .18]].forEach(([m, at]) => syn(v.in, v.t + at, mtof(m) * v.p, .16, .32, {w: [['triangle', -4], ['sawtooth', 5, .18]], lp: [5200, 1400, .12], r: .35, v}))],
  missionStart: [.42, 9, .35, .2, v => { sting(v, [[0, [43, 55], .9, .5], [0, [62, 69], .3, .3], [.24, [65, 72], .24, .3], [.48, [67, 74, 77], 1.1, .32]], 1700); hit(v.in, v.t, 'taiko', .7, 1, v); hit(v.in, v.t + .48, 'taiko', .9, .85, v); }],
  missionPass: [.42, 9, .45, .2, v => { sting(v, [[0, [44, 56, 63, 67], .2, .34], [.21, [46, 58, 65, 68], .2, .34], [.42, [51, 63, 67, 74], .34, .38], [.84, [49, 61, 68, 72, 75], .3, .36], [1.18, [51, 58, 67, 70, 77, 82], 2, .4]], 3000);
    [[.42, 79], [.63, 82], [1.18, 86], [1.4, 82], [1.61, 89]].forEach(([at, m]) => syn(v.in, v.t + at, mtof(m), .3, .16, {w: [['triangle', 0], ['sine', 0, .5, 2]], r: .7, v})); [0, .21, .42, 1.18].forEach(at => hit(v.in, v.t + at, 'tom', .6, 1.1, v)); hit(v.in, v.t + 1.18, 'crash', .22, 1, v); }],
  missionFail: [.45, 9, .5, .2, v => { sting(v, [[0, [50, 57, 65, 69], .55, .34], [.62, [49, 56, 64, 68], .55, .32], [1.24, [43, 55, 58, 61, 66], 2.2, .36]], 900); hit(v.in, v.t, 'taiko', .7, .8, v); hit(v.in, v.t + 1.24, 'taiko', 1, .62, v); }],
  wanted: [.4, 9, .3, .2, v => { for (let i = 0; i < 4; i++) syn(v.in, v.t + i * .19, [mtof(i % 2 ? 63 : 57), mtof(i % 2 ? 51 : 45)], .13, .34, {w: [['sawtooth', -9, .6], ['square', 9, .4]], lp: [3600, 900, .08], q: 3, r: .12, v}); hit(v.in, v.t, 'taiko', .7, 1.1, v); }],
  vend: [.4, 6, .15, .2, v => { burst(v, 'white', 'bandpass', 2500, 1700, .03, .4, {q: 2}); tone(v, 'square', 118, 116, .16, .05, {at: .06}); [.3, .42, .5].forEach((at, i) => { burst(v, 'pink', 'bandpass', 760 - i * 90, 330, .07, .8 - i * .1, {at, q: 1.5}); metal(v, [610, 1130], .09, .12, at); }); burst(v, 'pink', 'lowpass', 900, 120, .2, 1.3, {at: .68}); tone(v, 'sine', 150, 68, .14, .7, {at: .68}); metal(v, [487, 905, 1610], .22, .22, .68); metal(v, [530, 990], .1, .08, .8); }],
  bell: [.5, 12, .15, .15, v => metal(v, [2650, 3980, 5300], .7, .4)],
  pain: [.5, 7, .1, .25, () => {}], effort: [.4, 7, .1, .25, () => {}], grab: [.4, 6, .05, .06, () => {}], block: [.5, 7, .1, .06, () => {}], hood: [.6, 14, .2, .1, () => {}], scuff: [.35, 6, .1, .08, () => {}],
  ui: [.22, 5, 0, .02, v => { tone(v, 'triangle', 1180, 1240, .05, .7); tone(v, 'sine', 2360, 2400, .03, .2); }],
  scream: [.7, 11, .25, .08, v => { const f = pick([205, 235, 330, 380, 430]) * v.p * rnd(.94, 1.06), dur = rnd(.32, .6), t = v.t, open = rnd(.9, 1.15), src = gain(1), e = gain(0, v.in); v.nodes.push(src, e);
    [[820, 6, 1], [1240, 8, .6], [2750, 9, .28], [420, 3, .35]].forEach(([ff, q, g]) => { const b = filt('bandpass', ff * open * (f > 300 ? 1.12 : 1), q), a = gain(g * 1.5, e); src.connect(b); b.connect(a); b.frequency.setTargetAtTime(ff * open * .8, t + dur * .55, .12); v.nodes.push(b, a); });
    for (const [type, dt, g] of [['sawtooth', -8, .5], ['sawtooth', 11, .35]]) { const n = osc(type, f), a = gain(g, src); n.detune.value = dt; n.connect(a); n.frequency.setValueAtTime(f * .82, t); n.frequency.linearRampToValueAtTime(f * 1.24, t + dur * .28); n.frequency.linearRampToValueAtTime(f * .74, t + dur); run(n, t, t + dur + .05, [a], v); }
    burst(v, 'white', 'bandpass', 1700, 1200, dur, .16, {a: .04, dst: src}); e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(1, t + .045); e.gain.setValueAtTime(1, t + dur * .5); e.gain.linearRampToValueAtTime(0, t + dur); }],
  thunder: [.85, 400, .5, .5, (v, k) => { if (k > .6) burst(v, 'white', 'bandpass', 2600, 500, .3, .4, {a: .01}); let at = .05; for (let i = 0; i < 6; i++) { burst(v, 'brown', 'lowpass', rnd(320, 620) / (1 + i * .25), 55, rnd(1.4, 2.8), rnd(.8, 1.5) / (1 + i * .18), {at, a: rnd(.05, .3)}); at += rnd(.25, .8); } }],
};
const shards = (v, n, at, g) => { for (let i = 0; i < n; i++) { const f = rnd(2400, 7600); tone(v, 'sine', f, f * .99, rnd(.05, .22), g * rnd(.3, 1), {at: at + Math.random() ** 2 * .55}); } };
/** Little brass/organ hybrid used for the original mission cues: seq = [[at, midi[], dur, gain]…] */
const sting = (v, seq, bright) => seq.forEach(([at, ms, dur, g]) => syn(v.in, v.t + at, ms.map(m => mtof(m) * v.p), dur, g * 1.5 / ms.length, {w: [['sawtooth', -7, .55], ['sawtooth', 8, .55], ['triangle', 0, .7]], lp: [bright * 1.8, bright * .6, .25], a: .015, d: .4, s: .55, r: .5, v}));

function freeVoice(v) { voices.delete(v); v.nodes.forEach(n => n.disconnect()); v.nodes.length = 0; }
/** Distance / pan / muffling of a world position relative to the listener. */
function locate(x, y, z, ref, d0) {
  const dx = x - L.x, dy = y - L.y, dz = z - L.z, d = Number.isFinite(d0) ? Math.max(0, d0) : Math.hypot(dx, dy, dz), h = Math.max(Math.hypot(dx, dz), 1.5), side = (dx * L.rx + dz * L.rz) / h, back = (dx * L.fx + dz * L.fz) / h < 0 ? .85 : 1;
  return {d, att: d <= ref ? 1 : (ref / d) ** 1.35, pan: clamp(side * .8, -1, 1), cut: clamp(19000 * back * Math.exp(-Math.max(0, d - ref * .5) / 75), 420, 19000)};
}
function play(name, o = {}) {
  const def = SFX[name]; if (!def || !ctx || paused) return; o ||= {};
  const now = ctx.currentTime, k = clamp(fin(o.vol, 1), 0, 2), [g0, ref, rev, gap, build] = def, last = lastPlay[name];
  if (last && now - last.t < gap && k <= last.k * 1.5) return;                 // same sound re-triggered every frame
  let g = g0 * k, p = null;
  if (o.x !== undefined) { if (![o.x, o.z].every(Number.isFinite)) return; p = locate(o.x, fin(o.y, L.y), o.z, ref); g *= p.att; }
  if (g < .004) return;
  if (voices.size >= MAX_VOICES) { let q = null; for (const v of voices) if (!q || v.lvl < q.lvl) q = v; if (q.lvl > g) return; q.in.gain.setTargetAtTime(0, now, .008); q.src.forEach(s => s.stop(now + .06)); voices.delete(q); }
  lastPlay[name] = {t: now, k};
  const tail = p && Math.abs(p.pan) > .02 ? pan(p.pan, B.sfx) : B.sfx, v = {n: 0, src: [], lvl: g, p: clamp(fin(o.pitch, 1), .25, 4), t: now + .004 + (p && p.d > 25 ? Math.min(p.d / 340, 1.2) : 0), nodes: []};   // far bangs arrive late
  if (tail !== B.sfx) v.nodes.push(tail);
  v.in = p && p.cut < 17000 ? gain(g, filt('lowpass', p.cut, .5, tail)) : gain(g, tail); v.nodes.push(v.in);
  if (rev) { const s = gain(rev * (p ? Math.min(2.2, 1 + p.d / 60) : 1), B.verb); v.in.connect(s); v.nodes.push(s); }
  voices.add(v); if (!take(name, v, k)) build(v, k); if (!v.n) freeVoice(v);
}

// ---------------------------------------------------------------- engines
const ENG = {          // firing frequency range (Hz), cylinders per cycle, level, lowpass range, exhaust resonance, drive, intake noise
  car:   {f: [26, 205], cyl: 4, g: .17, lp: [240, 2300], res: 170, k: 2.2, nz: .5, ref: 6},
  super: {f: [58, 540], cyl: 8, g: .19, lp: [420, 5600], res: 310, k: 3.2, nz: .55, ref: 9},
  truck: {f: [21, 100], cyl: 6, g: .22, lp: [190, 1300], res: 95, k: 2.8, nz: .9, ref: 9},
  ebike: {f: [90, 640], cyl: 2, g: .035, lp: [900, 4200], res: 1300, k: 1.2, nz: .5, ref: 4},
  bike:  {f: [20, 40], cyl: 2, g: .05, lp: [60, 90], res: 60, k: 1, nz: 0, ref: 4},
};
const waves = {};
/** One engine cycle as a harmonic series: strong at multiples of the firing order, uneven in between (that's the burble). */
function engineWave(type) {
  if (waves[type]) return waves[type];
  const {cyl} = ENG[type], R = rng(cyl * 991), n = cyl * 11, re = new Float32Array(n), im = new Float32Array(n);
  for (let h = 1; h < n; h++) { const a = (h % cyl === 0 ? 1 : h % (cyl / 2) === 0 ? .42 : .06 + .2 * R()) / (h / cyl + .35) ** .85, ph = R() * TAU; re[h] = a * Math.cos(ph); im[h] = a * Math.sin(ph); }
  return waves[type] = ctx.createPeriodicWave(re, im);
}
function makeEngine(type) {
  const E = ENG[type], out = pan(0, B.sfx), air = filt('lowpass', 19000, .5, out), body = gain(0, air), lp = filt('lowpass', E.lp[0], 1.1, body), res = filt('peaking', E.res, 1.4, lp), sh = shaper(E.k, res), mix = gain(.5, sh);
  res.gain.value = 7;
  const o1 = osc(engineWave(type), E.f[0] / E.cyl), o2 = osc('sawtooth', E.f[0]), o3 = osc('square', E.f[0] / 2), noise = loop(S('pink'), 1), nbp = filt('bandpass', 700, .8), ng = gain(0, body), chop = gain(.6, ng), am = gain(.5, chop.gain);
  o2.detune.value = 9; o3.detune.value = -7; o1.connect(gain(1.1, mix)); o2.connect(gain(.3, mix)); o3.connect(gain(.2, mix)); o1.connect(am); noise.connect(nbp); nbp.connect(chop);
  [o1, o2, o3].forEach(o => o.start()); noise.start(0, Math.random() * 4);
  return {type, E, out, air, body, lp, res, nbp, ng, noise, o: [o1, o2, o3], src: [o1, o2, o3, noise], d: null, dop: 1, seed: Math.random() * 9, last: ctx.currentTime, wall: 0, lvl: 0};
}
/** Recorded engine: [loop, rate at idle, rate at full revs, revs where it is loudest, spread] on top of a quiet synth that keeps the pitch readable */
const TAPES = {car: [['idle', .9, 1.5, 0, .42], ['drive', .62, 1.75, .75, .6]], super: [['idle', .95, 1.7, 0, .3], ['drive', .75, 2.3, .8, .75]], truck: [['bus', .72, 1.45, .5, 1.2]], bike: [['bike', .7, 1.35, .6, .8]]};
function addTape(e) { e.tape = TAPES[e.type].map(([n, a, b, c, w]) => { const s = recLoop(n), g = gain(0, e.air); s.connect(g); s.start(0, .25 + Math.random() * LOOPS[n]); e.src.push(s); return {s, g, a, b, c, w}; }); }
function addSkid(e) {                                              // rubber: broad noise + two narrow resonances that "sing"
  if (REC.skid) { const s = recLoop('skid'), g = gain(0, e.air); s.connect(g); s.start(0, .25 + Math.random()); e.src.push(s); return {g, s, tone: []}; }
  const g = gain(0, e.air), bus = {g, tone: []}; for (const [f, q, k] of [[1150, 1.1, .9], [930, 22, 3.4], [1390, 26, 2.2]]) { const b = filt('bandpass', f, q), a = gain(k, g); e.noise.connect(b); b.connect(a); bus.tone.push(b); }
  return bus;
}
function addSiren(e) {                                             // slow hand-cranked style wail: one long rise and fall every ~5.5 s
  if (REC.siren) { const s = recLoop('siren'), g = gain(0, e.air); s.connect(gain(2.1, g)); s.start(0, .25 + Math.random() * LOOPS.siren); e.src.push(s); g.connect(gain(.25, B.verb)); return {g, s}; }
  const g = gain(0, e.air), horn = filt('bandpass', 1050, .75, g), sh = shaper(1.8, horn), lfo = osc(ctx.createPeriodicWave(new Float32Array([0, 1, 0, .11]), new Float32Array([0, .25, .12, 0])), .182), depth = gain(215);
  lfo.connect(depth); for (const [type, dt, k] of [['sawtooth', 0, .4], ['triangle', 6, .6]]) { const n = osc(type, 640); n.detune.value = dt; depth.connect(n.frequency); n.connect(gain(k, sh)); n.start(); e.src.push(n); }
  lfo.start(); e.src.push(lfo); g.connect(gain(.25, B.verb)); return {g};
}
function dropEngine(id, tc = .06) {
  const e = engines.get(id); if (!e) return; engines.delete(id); const t = ctx.currentTime;
  for (const p of [e.body.gain, e.skid?.g.gain, e.siren?.g.gain, ...(e.tape || []).map(q => q.g.gain)]) if (p) { p.cancelScheduledValues(t); p.setTargetAtTime(0, t, tc); }
  let n = e.src.length; e.src.forEach(s => { s.onended = () => { s.disconnect(); if (!--n) e.out.disconnect(), e.siren?.g.disconnect(); }; s.stop(t + tc * 7); });
}
function engine(id, st) {
  if (!ctx) return; if (!st) return dropEngine(id);
  if (![st.x, st.z].every(Number.isFinite)) return;
  const type = ENG[st.type] ? st.type : 'car', E = ENG[type], p = locate(st.x, fin(st.y, L.y), st.z, E.ref, st.dist), now = ctx.currentTime;
  const rpm = unit(st.rpm), load = unit(st.load), skid = unit(st.skid), siren = !!st.siren, v = clamp(fin(st.vol, 1), 0, 2), sAtt = siren ? Math.min(1, (26 / Math.max(p.d, 1)) ** 1.1) : 0;
  const lvl = v * E.g * p.att * (.42 + .3 * rpm + .28 * load) + sAtt * .1;
  let e = engines.get(id); if (e && e.type !== type) { dropEngine(id); e = null; }
  if (!e) {
    if (lvl < .003 || paused) return;
    if (engines.size >= MAX_ENGINES) { let q = null; for (const [k, x] of engines) if (!q || x.lvl < q[1].lvl) q = [k, x]; if (q[1].lvl * 1.15 > lvl) return; dropEngine(q[0]); }
    engines.set(id, e = makeEngine(type));
  }
  const wall = performance.now() / 1000, dt = wall - e.wall; e.last = now; e.lvl = lvl;
  if (e.d === null) { e.d = p.d; e.wall = wall; } else if (dt > .004) { e.dop += (343 / (343 + clamp((p.d - e.d) / dt, -45, 45)) - e.dop) * Math.min(1, dt * 6); e.d = p.d; e.wall = wall; }   // cheap doppler from closing speed
  const f = lerp(E.f[0], E.f[1], rpm) * e.dop * (1 + .014 * (1 - rpm) * Math.sin(now * 8.3 + e.seed)), open = clamp(.12 + .35 * rpm + .6 * load * (.45 + .55 * rpm), 0, 1);
  to(e.o[0].frequency, f / E.cyl, .035); to(e.o[1].frequency, f, .035); to(e.o[2].frequency, f / 2, .035);
  to(e.lp.frequency, E.lp[0] * (E.lp[1] / E.lp[0]) ** open, .06); to(e.res.frequency, E.res * (1 + rpm * .9), .08); to(e.nbp.frequency, 380 + 1900 * rpm + 700 * load, .08); to(e.ng.gain, E.nz * (.12 + .3 * rpm + .5 * load), .08);
  const on = v * E.g * p.att * (.42 + .3 * rpm + .28 * load); if (!e.tape && TAPES[type]?.every(q => REC[q[0]])) addTape(e);
  to(e.body.gain, on * (e.tape ? .22 : 1), .06); if (e.tape) for (const q of e.tape) { to(q.s.playbackRate, lerp(q.a, q.b, rpm) * e.dop, .05); to(q.g.gain, on * 2.6 * Math.sqrt(clamp(1 - Math.abs(rpm - q.c) / q.w, 0, 1)), .06); } to(e.out.pan, p.pan, .06); to(e.air.frequency, p.cut, .1);
  if (skid > .02 && !e.skid) e.skid = addSkid(e);
  if (e.skid) { to(e.skid.g.gain, v * p.att * (e.skid.s ? .75 : .34) * skid ** 1.3, .05); const w = .9 + .2 * skid + .03 * Math.sin(now * 13 + e.seed); if (e.skid.s) to(e.skid.s.playbackRate, w * e.dop, .05); else [1150, 930, 1390].forEach((q, i) => to(e.skid.tone[i].frequency, q * w * e.dop, .05)); }
  if (siren && !e.siren) e.siren = addSiren(e);
  if (e.siren) to(e.siren.g.gain, sAtt * .3 * Math.min(1, v), .15);
}

// ---------------------------------------------------------------- helicopter: blade slap + low thump + turbine whine + wash
let heli = null;
function makeHeli() {
  const out = pan(0, B.sfx), air = filt('lowpass', 19000, .5, out), body = gain(0, air), pulse = ctx.createPeriodicWave(new Float32Array([0, .9, .62, .4, .24, .12, .05]), new Float32Array(7)), rate = 14.6;
  const mk = (src, ...f) => { const g = gain(0, body); let n = src; for (const x of f) { n.connect(x); n = x; } n.connect(g); return g; }, lfo = osc(pulse, rate), slow = osc('sine', rate / 4), noise = loop(S('white')), low = loop(S('brown'));
  const slapA = gain(.16), slapM = gain(.62, slapA.gain); lfo.connect(slapM); noise.connect(slapA); const slap = mk(slapA, filt('bandpass', 420, .55), filt('lowpass', 1500, .5));
  const thA = gain(.1), thM = gain(.8, thA.gain); lfo.connect(thM); low.connect(thA); const thump = mk(thA, filt('lowpass', 170, 1.1)); const s1 = osc('sine', rate * 4), sA = gain(.25), sM = gain(.6, sA.gain); lfo.connect(sM); s1.connect(sA); const sub = mk(sA, filt('lowpass', 120, .7));
  const w1 = osc('sawtooth', 1460), w2 = osc('sine', 2935), wx = gain(.5); w1.connect(gain(.35, wx)); w2.connect(gain(.65, wx)); const whine = mk(wx, filt('bandpass', 2300, 1.2)), jet = mk(noise, filt('bandpass', 3400, .8)), gust = mk(noise, filt('bandpass', 520, .5)), drone = mk(low, filt('bandpass', 190, .8)); slow.connect(gain(.05, body.gain)); const src = [lfo, slow, noise, low, s1, w1, w2]; src.forEach(n => n.start()); const rev = gain(.22, B.verb); body.connect(rev);
  return {out, air, body, rev, slap, thump, sub, whine, jet, gust, drone, lfo, slow, s1, w1, w2, src, d: null, dop: 1, wall: 0};
}
function rotor(o) {
  if (!ctx) return; if (!o) { const h = heli; heli = null; if (!h) return; const t = ctx.currentTime; for (const q of [h.body, h.rec?.o.g, h.rec?.i.g]) if (q) { q.gain.cancelScheduledValues(t); q.gain.setTargetAtTime(0, t, .25); } let n = h.src.length; h.src.forEach(s => { s.onended = () => { s.disconnect(); if (!--n) { h.out.disconnect(); h.rev.disconnect(); } }; s.stop(t + 2); }); return; }
  if (![o.x, o.y, o.z].every(Number.isFinite)) return; const h = heli ||= makeHeli();
  if (!h.rec && REC.heliout && REC.heliin) { const mk = n => { const s = recLoop(n), g = gain(0, h.air); s.connect(g); s.start(0, .25 + Math.random() * 10); h.src.push(s); return {s, g}; }; h.rec = {o: mk('heliout'), i: mk('heliin')}; }
  const p = locate(o.x, o.y, o.z, 17), load = unit(o.load, .6), ins = unit(o.inside), wind = unit(o.wind), wall = performance.now() / 1000, dt = wall - h.wall;
  if (h.d === null || dt > .5 || o.cut) { if (o.cut) h.dop = 1; h.d = p.d; h.wall = wall; } else if (dt > .004) { h.dop += (343 / (343 + clamp((p.d - h.d) / dt, -45, 45)) - h.dop) * Math.min(1, dt * 4); h.d = p.d; h.wall = wall; }
  const near = Math.min(1, 20 / Math.max(p.d, 1)), f = 14.6 * h.dop * (.98 + .03 * load); to(h.lfo.frequency, f, .1); to(h.slow.frequency, f / 4, .1); to(h.s1.frequency, f * 4, .1); to(h.w1.frequency, 1460 * h.dop * (.97 + .05 * load), .15); to(h.w2.frequency, 2935 * h.dop * (.97 + .05 * load), .15);
  // the thump carries for a kilometre, the hiss and whine only close by
  to(h.slap.gain, .95 * (.6 + .5 * load) * (1 - ins * .4), .08); to(h.thump.gain, 1.5 * (.7 + .4 * load), .08); to(h.sub.gain, .34, .1); to(h.whine.gain, .05 * near * (1 - ins * .5), .1); to(h.jet.gain, .14 * near ** 1.5 * (1 - ins * .6), .1);
  // in the cabin: hull drone, and the slipstream roaring past the open door
  to(h.drone.gain, .5 * ins, .08); to(h.gust.gain, .16 * wind, .08); to(h.rev.gain, .22 * (1 - ins), .1);
  const lv = p.att ** .72; to(h.body.gain, (h.rec ? .16 : .48) * lv * (1 - ins * .25), .12); if (h.rec) { to(h.rec.o.g.gain, 1.5 * lv * (.75 + .35 * load) * (1 - ins) ** .7, .08); to(h.rec.i.g.gain, .75 * ins, .08); to(h.rec.o.s.playbackRate, h.dop * (.97 + .05 * load), .1); } to(h.out.pan, p.pan * .8, .08); to(h.air.frequency, Math.min(p.cut * 1.3, lerp(19000, 2600, ins)), .12);
}

// ---------------------------------------------------------------- ambience
let amb = null;
function ambience(o = {}) {
  if (!ctx || !o) return;
  if (!amb) {
    const bed = loop(S('pink')), low = loop(S('brown')), bus = B.amb, ch = (src, ...f) => { const g = gain(0, bus); let n = src; for (const x of f) { n.connect(x); n = x; } n.connect(g); return g.gain; };
    amb = {windF: filt('bandpass', 300, .6), rain: 0};
    amb.hum = ch(low, filt('lowpass', 210)); amb.traffic = ch(bed, filt('bandpass', 430, .55)); amb.wind = ch(bed, amb.windF);
    const wh = loop(S('white')); amb.rainG = ch(wh, filt('highpass', 750, .5), filt('lowpass', 6500, .4)); const dr = loop(S('drops')); amb.drops = ch(dr); const nt = loop(S('night')); amb.nightG = ch(nt); const dy = loop(S('day')); amb.dayG = ch(dy);
    const lfo = osc('sine', .061), lg = gain(.05, amb.traffic); lfo.connect(lg); [bed, low, wh, dr, nt, dy, lfo].forEach(s => s.start());
  }
  if (!amb.rec && REC.rain) { const s = recLoop('rain'); amb.rec = gain(0, B.amb); s.connect(amb.rec); s.start(); }
  if (!amb.city && REC.cityday && REC.citynight) amb.city = ['cityday', 'citynight'].map(k => { const s = recLoop(k), g = gain(0, B.amb); s.connect(g); s.start(0, .25 + Math.random() * 20); return g.gain; });
  const n = unit(o.night, amb.n ?? 1), r = unit(o.rain, amb.r ?? 0), s = clamp(fin(o.speed, amb.s ?? 0) / 45, 0, 1.4); amb.n = n; amb.r = r; amb.s = s * 45;
  const day = 1 - n, dry = 1 - r * .9, quiet = 1 - Math.min(1, s) * .75;
  const tp = amb.city ? 0 : 1; to(amb.hum, .2 - .12 * !tp, 1); to(amb.traffic, lerp(.15, .1, n) * tp, 1); to(amb.nightG, .085 * n * n * dry * quiet * tp, .8); to(amb.dayG, .07 * day * dry * quiet * (tp || .4), .8); if (amb.city) { to(amb.city[0], lerp(1, .4, n) * (1 - r * .5) * quiet, 1); to(amb.city[1], .75 * n * n * dry * quiet, 1); }
  const syn_ = amb.rec ? .35 : 1; to(amb.rainG, .16 * syn_ * r ** 1.2, .6); to(amb.drops, .3 * syn_ * r, .6); if (amb.rec) to(amb.rec.gain, 1.5 * r, .6); to(amb.wind, .02 + .42 * s * s, .25); to(amb.windF.frequency, 260 + 620 * s, .25);
}

// ---------------------------------------------------------------- music: theory helpers
const Q = {M: [0, 4, 7], m: [0, 3, 7], s4: [0, 5, 7], M7: [0, 4, 7, 11], m7: [0, 3, 7, 10], M9: [0, 4, 7, 11, 14], m9: [0, 3, 7, 10, 14], m6: [0, 3, 7, 9, 14], 69: [0, 4, 7, 9, 14], s13: [0, 5, 10, 14, 21], 13: [0, 4, 10, 14, 21], '7b9': [0, 4, 7, 10, 13], h: [0, 3, 6, 10], o7: [0, 3, 6, 9]};
const SCALE = {maj: [0, 2, 4, 5, 7, 9, 11], min: [0, 2, 3, 5, 7, 8, 10]};
/** 'semitone:quality' per bar, '/' splits a bar in two. */
const P = s => s.split(' ').map(b => b.split('/').map(c => { const [r, q] = c.split(':'); return {r: +r, iv: Q[q]}; }));
const chordOf = (c, key) => ({r: c.r + key, iv: c.iv, pcs: c.iv.map(i => mod(c.r + key + i, 12))});
const voicing = (ch, lo, rootless = ch.iv.length > 3) => [...new Set(ch.iv.slice(rootless ? 1 : 0).map(i => lo + mod(ch.r + i - lo, 12)))].sort((a, b) => a - b);   // fixed window = smooth voice leading
const bassOf = (ch, lo = 28) => lo + mod(ch.r - lo, 12);
/** Nearest usable pitch: chord tone on strong beats, otherwise a scale tone that doesn't rub against the chord. */
function snap(m, ch, key, scale, strong) {
  const ok = pc => ch.pcs.includes(pc) || (!strong && scale.includes(mod(pc - key, 12)) && !ch.pcs.some(c => mod(pc - c, 12) === 1 || mod(c - pc, 12) === 1));
  m = Math.round(m); for (let d = 0; d < 7; d++) { if (ok(mod(m - d, 12))) return m - d; if (ok(mod(m + d, 12))) return m + d; } return m;
}
const CELLS = [[0, 3, 6], [0, 4], [2, 4, 6], [0, 3], [0, 2, 3, 6], [3, 6], [0, 6], [1, 4, 6], [0, 2, 4, 6], [4, 6]];
/** A motif = one bar of rhythm plus a contour in scale-ish steps that tends to turn back after leaps. */
function motif(R, cells = CELLS) { let p = Math.floor(R() * 3), leap = 0; return [0, 8].flatMap(h => pick(cells, R).map(s => h + s)).map(s => { const at = {s, p}; const d = leap ? -Math.sign(leap) : pick([-1, 1, 1, -2, 2, 3, -3, 0], R); leap = Math.abs(d) > 2 ? d : 0; p = clamp(p + d, -3, 5); return at; }); }
/** 4-bar phrase A A' B cadence, over 8 bars the answer sits higher. */
function phrase([a, b, shift], i, chAt, key, scale, center) {
  const k = i % 4, m = k === 2 ? b : a, up = (k === 1 ? shift : 0) + (i % 8 > 3 ? 1 : 0), list = k === 3 ? m.filter(n => n.s < 7) : m;
  return list.map((n, j) => { const end = j + 1 < list.length ? list[j + 1].s : k === 3 ? 14 : 16, strong = n.s % 4 === 0 || j === list.length - 1; return {s: n.s, len: Math.min(end - n.s, k === 3 && j === list.length - 1 ? 9 : 4), m: snap(center + (n.p + up) * 1.9, chAt(n.s), key, scale, strong), v: n.s % 4 ? .78 : 1}; });
}
const AMP = {'.': 0, o: .35, x: .7, X: 1};
const seqDrum = (c, dst, name, pat, g, rate = 1) => { for (let s = 0; s < 16; s++) { const a = AMP[pat[s % pat.length]]; if (a) c.on(s, t => hit(dst, t, name, g * a * (.93 + .14 * c.R()), rate)); } };
const ep = (dst, t, ms, dur, g) => ms.forEach((m, i) => {                 // electric piano from three rendered pitches
  const k = clamp(Math.round((m - 48) / 12), 0, 2), n = ctx.createBufferSource(), a = gain(g); n.buffer = S('ep' + k); n.playbackRate.value = 2 ** ((m - 48 - k * 12) / 12); n.connect(a); wire(a, dst);
  t += i * .004; a.gain.setValueAtTime(g, t + dur); a.gain.setTargetAtTime(0, t + dur, .07); run(n, t, t + dur + .5, [a]);
});
const swell = (dst, t, dur, g, f0 = 400, f1 = 9000) => { const n = loop(S('white')), e = gain(0), b = filt('bandpass', f0, 1.2, e); wire(e, dst); n.connect(b); e.gain.setValueAtTime(.0001, t); e.gain.exponentialRampToValueAtTime(g, t + dur); e.gain.setTargetAtTime(0, t + dur, .02); b.frequency.setValueAtTime(f0, t); b.frequency.exponentialRampToValueAtTime(f1, t + dur); run(n, t, t + dur + .15, [b, e]); };
const fz = ms => ms.map(mtof), SAWS = [['sawtooth', -11, .5], ['sawtooth', 10, .5]], SUPER = [['sawtooth', -17, .45], ['sawtooth', 2, .5], ['sawtooth', 16, .45]];

// ---------------------------------------------------------------- radio stations (all progressions & rules composed for this game)
const cityA = [P('0:M9 4:m7 10:M9 9:13 2:m9 5:m6 0:M9/11:h 8:M9/7:s13'), P('9:m9 8:M9 0:69 2:13 5:M9 3:M9 2:m9 7:s13/7:7b9')], cityB = [P('5:M9 10:13 4:m9 9:m9 2:m9 8:o7/7:s13 9:m9/6:h 5:M9/7:s13'), P('8:M9 10:s13 0:M9 9:m9 8:M9 3:M9 2:m9 7:s13/7:13')], cityC = [P('6:h 5:m6 4:m9 3:o7 2:m9 1:M9 0:M9 7:s13')];
const BASS = [[[0, 'R', 3], [3, 'O', 1], [6, 'R', 2], [8, 'F', 1], [10, 'O', 1], [11, 'R', 2], [14, 'A', 2]], [[0, 'R', 2], [2, 'R', 1], [5, 'O', 1], [7, 'F', 1], [8, 'R', 3], [11, 'O', 1], [13, 'F', 1], [15, 'A', 1]], [[0, 'R', 4], [6, 'O', 1], [7, 'R', 1], [10, 'R', 2], [12, 'F', 2], [14, 'O', 1], [15, 'A', 1]]];

const ST = [
  {name: '港町ブリーズ 83.1', desc: '夕なぎシティポップ — 海沿いを流す夜のグルーヴ', bpm: 109, swing: .06, gain: .8, seed: 831, echo: [3, .28, 2600, .2], wet: .4,
    form: [['intro', 4], ['verse', 16], ['chorus', 16], ['verse', 8], ['chorus', 16], ['bridge', 8], ['last', 16], ['outro', 4]],
    song: R => ({key: pick([0, 2, 3, 5, 9, 10], R), scale: SCALE.maj, verse: pick(cityA, R), chorus: pick(cityB, R), bridge: cityC[0], bass: [pick(BASS, R), pick(BASS, R)], mv: [motif(R), motif(R), pick([1, -1, 2], R)], mc: [motif(R, CELLS.slice(0, 5)), motif(R), pick([1, 2, -1], R)], comp: pick([[[0, 3], [6, 2], [11, 4]], [[2, 2], [5, 3], [10, 1], [12, 3]], [[0, 2], [3, 4], [10, 4]]], R)}),
    prog: s => s === 'chorus' || s === 'last' ? 'chorus' : s === 'bridge' ? 'bridge' : 'verse', lift: s => s === 'last' ? 1 : 0,
    bar(c) { const {B: b, on, sec, i, end, R, song, sd} = c, big = sec === 'chorus' || sec === 'last', thin = sec === 'intro' && i < 2 || sec === 'bridge' && i < 4 || sec === 'outro' && i > 1;
      if (!thin) { seqDrum(c, b.dry, 'kick', i % 2 ? 'X.....x.x..x....' : 'X.....x.X.o.....', .4); seqDrum(c, [b.dry, b.wet], 'gsnare', end ? '....X.......X.xX' : '....X.......X...', .4); }
      seqDrum(c, b.dry, 'hat', big ? 'xoXoxoXoxoXoxo.o' : 'xoxoxoxoxoxoxoxo', .15); if (big) seqDrum(c, b.dry, 'ohat', '..............X.', .11); if (i === 0 && sec !== 'intro') on(0, t => hit([b.dry, b.wet], t, 'crash', .2));
      if (end) [10, 11, 12, 13, 14, 15].forEach((s, k) => R() < .8 && on(s, t => hit([b.dry, b.wet], t, 'tom', .4, 1.75 - k * .16)));
      if (sec !== 'intro' || i > 1) for (const [s, k, len] of song.bass[big ? 1 : 0]) { if (k === 'A' && R() < .25) continue; const ch = c.ch(s), rt = bassOf(ch), m = k === 'O' ? rt + 12 : k === 'F' ? rt + (ch.iv.includes(7) ? 7 : ch.iv[2] === 6 ? 6 : 12) : k === 'A' ? bassOf(c.next) + pick([-1, 1, -2], R) : rt, pop = k === 'O';
        on(s, t => syn(b.dry, t, mtof(m), len * sd * .82, pop ? .2 : .185, {w: [['sawtooth', 0, .6], ['square', 4, .4]], lp: pop ? [4800, 700, .045] : [1900, 420, .07], q: 3.5, d: .16, s: .5, r: .05})); }
      for (const [s, len] of song.comp) on(s, t => ep([b.chor, b.wet], t, voicing(c.ch(s), 55), len * sd * 1.1, big ? .19 : .22));
      if (big || sec === 'bridge') on(0, t => syn([b.chor, b.wet], t, fz(voicing(c.ch(0), 62)), (c.split ? 7.6 : 15.5) * sd, .045, {w: SAWS, lp: [1500, 2600, .5], a: .12, s: .85, r: .4})); if (c.split && big) on(8, t => syn([b.chor, b.wet], t, fz(voicing(c.ch(8), 62)), 7.5 * sd, .045, {w: SAWS, lp: [1700, 2700, .3], a: .06, s: .85, r: .4}));
      if (sec !== 'bridge' && !thin) [3, 7, 10, 13].forEach(s => R() < .7 && on(s, t => syn(b.gtr, t, fz(voicing(c.ch(s), 67).slice(0, 3)), .035, .09, {w: [['sawtooth', 0]], ft: 'bandpass', lp: [2600, 1500, .03], q: 1.4, r: .05})));   // muted guitar chops
      if (big) for (const n of c.tune(song.mc, 74)) on(n.s, t => syn([b.chor, b.echo, b.wet], t, mtof(n.m), n.len * sd * .9, .15 * n.v, {w: [['square', -5, .5], ['sawtooth', 6, .5]], lp: [3800, 1900, .2], a: .015, s: .75, r: .12, vib: b.vib, bend: n.s === 0 ? [.944, .06] : null}));
      else if (sec === 'verse' && i > 3) for (const n of c.tune(song.mv, 69)) if (R() < .9) on(n.s, t => syn([b.dry, b.echo, b.wet], t, mtof(n.m), n.len * sd * .7, .19 * n.v, {w: [['triangle', 0], ['sine', 0, .35, 3]], lp: [4200, 1300, .1], d: .12, s: .4, r: .15}));
      if (big && i % 4 === 3) [6, 8, 9, 11].forEach(s => on(s, t => syn([b.dry, b.wet], t, fz(voicing(c.ch(s), 64)), .09, .07, {w: SAWS, lp: [5200, 1500, .06], r: .1})));   // brass answer
    }},
  {name: '夜更けカセット 76.4', desc: 'ローファイ・ナイトチル — 湯気と針音、眠れない人へ', bpm: 74, swing: .3, gain: 1, seed: 764, echo: [6, .3, 1500, .22], wet: .3, wobble: true, tone: 6500,
    form: [['intro', 4], ['verse', 16], ['chorus', 8], ['verse', 8], ['bridge', 4], ['chorus', 16], ['outro', 4]],
    song: R => ({key: pick([0, 1, 3, 5, 8, 10], R), scale: SCALE.maj, verse: pick([P('0:M9 3:M9 2:m9 7:s13'), P('9:m9 2:m9 10:13 5:M9/8:o7'), P('5:M9 8:13 0:M9 9:m9/6:h')], R), chorus: pick([P('2:m9 5:m6 4:m7 9:m9/1:M9'), P('8:M9 5:m9 0:M9/9:m9 2:m9/7:s13')], R), mv: [motif(R, [[0, 6], [3, 6], [4], [0, 3], [6]]), motif(R, [[0, 4], [2, 6], [], [3]]), pick([-1, 1], R)], mc: [motif(R, [[0, 3, 6], [2, 4], [0, 4]]), motif(R, [[0, 6], [3]]), pick([1, 2], R)], strum: pick([[0, 7], [0, 10], [0, 3, 10]], R)}),
    prog: s => s === 'chorus' ? 'chorus' : 'verse',
    start(b) { const n = loop(S('vinyl')), g = gain(.34, b.dry), h = loop(S('pink')), hg = gain(.012, b.dry); n.connect(g); h.connect(hg); n.start(); h.start(); return [n, h]; },
    bar(c) { const {B: b, on, sec, i, end, R, song, sd} = c, beat = sec !== 'intro' && sec !== 'bridge' && !(sec === 'outro' && i > 1);
      if (beat) { seqDrum(c, b.dry, 'dust', pick(['X......xX.x.....', 'X.....x...X.....', 'X..o....x.X.....'], R), .5); seqDrum(c, [b.dry, b.wet], 'lsnare', end ? '....X..o.o..X.ox' : '....X.......X..' + (R() < .3 ? 'o' : '.'), .55); seqDrum(c, b.dry, 'hat', 'x.xox.x.x.xox.xo', .24, .82); }
      else seqDrum(c, b.dry, 'shaker', 'o.x.o.x.o.x.o.x.', .22);
      for (const s of song.strum) on(s + R() * .12, t => ep([b.chor, b.wet], t, voicing(c.ch(s), 53), (s ? 5 : 7) * sd, .26 * (s ? .7 : 1))); if (c.split) on(8, t => ep([b.chor, b.wet], t, voicing(c.ch(8), 53), 6 * sd, .22));
      if (sec !== 'intro') for (const [s, len, k] of [[0, 6, 0], [7, 2, 0], [8, 4, c.split ? 0 : 7], [14, 2, -1]]) if (s < 14 || R() < .5) on(s, t => syn(b.dry, t, mtof(k < 0 ? bassOf(c.next, 31) - 1 : bassOf(c.ch(s), 31) + (k && c.ch(s).iv.includes(7) ? k : 0)), len * sd * .85, .17, {w: [['sine', 0], ['triangle', 0, .6]], a: .012, d: .3, s: .6, r: .1}));
      if (sec !== 'intro' && sec !== 'outro' && (sec === 'chorus' || i % 8 > 1)) for (const n of c.tune(sec === 'chorus' ? song.mc : song.mv, 76)) on(n.s + R() * .15, t => syn([b.dry, b.echo, b.wet], t, mtof(n.m), Math.min(n.len, 3) * sd * .5, .2 * n.v, {w: [['sine', 0], ['sine', 4, .22, 3.98]], d: .12, s: .25, r: .5}));
      if (sec === 'bridge' || sec === 'chorus') on(0, t => syn([b.chor, b.wet], t, fz(voicing(c.ch(0), 60)), 15 * sd, .04, {w: SAWS, lp: [500, 900, .8], a: .6, s: .9, r: 1}));
    }},
  {name: '環状線ニトロ 90.9', desc: '150BPM直球テクノ — 深夜の高架を全開で', bpm: 150, swing: 0, gain: .9, seed: 909, echo: [3, .35, 4200, .22], wet: .3,
    form: [['intro', 8], ['build', 8], ['chorus', 16], ['bridge', 8], ['build', 8], ['chorus', 16], ['last', 16], ['outro', 8]],
    song: R => ({key: pick([1, 2, 4, 5, 7, 9], R), scale: SCALE.min, chorus: pick([P('0:m 3:M 5:m 10:M 8:M 3:M 2:h 7:s4/7:M'), P('8:M 8:M 5:m 0:m 3:M 10:M 5:m 7:M'), P('0:m 10:M 8:M 3:M 5:m 0:m/10:M 8:M 7:s4/10:s4')], R), verse: pick([P('0:m 0:m 8:M 5:m'), P('0:m 0:m 3:M 10:M')], R), mc: [motif(R, [[0, 3, 6], [0, 2, 3, 6], [0, 3, 4, 6], [2, 4, 6]]), motif(R, [[0, 2, 4, 6], [0, 3, 6], [0, 1, 3, 6]]), pick([1, 2, -2], R)], arp: [...Array(16)].map(() => Math.floor(R() * 4)), stab: pick(['X..X..X..X..X...', 'X..X..X.X..X..X.', '..X..X..X..X..X.'], R)}),
    prog: s => s === 'chorus' || s === 'last' || s === 'bridge' ? 'chorus' : 'verse', lift: s => s === 'last' ? 2 : 0,
    bar(c) { const {B: b, on, sec, i, len, end, R, song, sd} = c, big = sec === 'chorus' || sec === 'last', k = i / len, roll = sec === 'build' && i >= len - 4, kick = sec !== 'bridge' && !(sec === 'build' && end);
      if (kick) for (const s of [0, 4, 8, 12]) on(s, t => { hit(b.dry, t, 'tkick', .33); b.duck(t, big ? .3 : .45, sd * 3.6); });
      if (sec !== 'bridge') seqDrum(c, b.dry, 'ohat', '..X...X...X...X.', .2); if (big || sec === 'build') { seqDrum(c, [b.dry, b.wet], 'clap', '....X.......X...', .36); seqDrum(c, b.pump, 'hat', 'xoXoxoXoxoXoxoXo', .17); }
      if (roll) for (let s = 0; s < 16; s += i >= len - 2 ? 1 : 2) on(s, t => hit([b.dry, b.wet], t, 'snare', .1 + .2 * ((i - len + 4) * 16 + s) / 64, 1 + .3 * ((i - len + 4) * 16 + s) / 64));
      if (sec === 'build' && i === len - 4 || sec === 'bridge' && i === len - 4) on(0, t => swell([b.pump, b.wet], t, 63 * sd, .1)); if (i === 0) on(0, t => hit([b.dry, b.wet], t, 'crash', .26)); if (big && end) [8, 10, 11, 13, 14, 15].forEach(s => on(s, t => hit(b.dry, t, 'snare', .3, 1.1)));
      if (sec !== 'bridge') for (let s = 0; s < 16; s++) if (s % 4) { const m = bassOf(c.ch(s), 33) + (s % 4 === 2 && big ? 12 : 0); on(s, t => syn(b.pump, t, mtof(m), sd * .72, s % 4 === 2 ? .13 : .1, {w: [['sawtooth', 0, .7], ['square', 7, .4]], lp: [big ? 2600 : 700 + 1300 * k, 260, .05], q: 5, d: .1, s: .5, r: .03})); }   // galloping offbeat bass
      if (big) for (let s = 0; s < 16; s++) if (song.stab[s] === 'X') on(s, t => syn([b.chor, b.wet], t, fz(voicing(c.ch(s), 60)), sd * 1.6, .12, {w: SUPER, lp: [6500, 2200, .1], r: .1}));
      if (sec === 'bridge') { on(0, t => syn([b.chor, b.wet], t, fz(voicing(c.ch(0), 57)), (c.split ? 7.8 : 15.8) * sd, .07, {w: SUPER, lp: [700 + 3000 * k, 1100 + 4000 * k, .8], a: .08, s: .9, r: .5})); if (c.split) on(8, t => syn([b.chor, b.wet], t, fz(voicing(c.ch(8), 57)), 7.8 * sd, .07, {w: SUPER, lp: [3500, 4500, .5], a: .04, s: .9, r: .5})); on(0, t => syn(b.dry, t, mtof(bassOf(c.ch(0), 33)), 15 * sd, .13, {w: [['triangle', 0]], a: .02, s: .9, r: .2})); }
      if (!big || sec === 'last') for (let s = 0; s < 16; s++) { const v = voicing(c.ch(s), 69); on(s, t => syn([b.pump, b.echo], t, mtof(v[song.arp[s] % v.length] + (song.arp[(s + i) % 16] === 3 ? 12 : 0)), sd * .5, (sec === 'last' ? .06 : .13), {w: [['sawtooth', 0]], lp: [900 + 4200 * (sec === 'build' ? k : .4), 700, .06], q: 4, r: .06})); }
      if (big || sec === 'bridge' && i > 3) for (const n of c.tune(song.mc, 76)) on(n.s, t => syn([b.chor, b.echo, b.wet], t, mtof(n.m), n.len * sd * .85, .19 * n.v, {w: [['sawtooth', -8, .5], ['square', 8, .45]], lp: [7000, 2800, .16], a: .006, s: .7, r: .08, vib: b.vib}));
    }},
  {name: '霧笛ダブ研究所 101.7', desc: 'ディープテクノ — 霧の埠頭から低音だけをお届け', bpm: 116, swing: .08, gain: 1.15, seed: 1017, echo: [3, .62, 1700, .6], wet: .5, 
    form: [['intro', 8], ['verse', 16], ['chorus', 16], ['bridge', 8], ['chorus', 16], ['outro', 8]],
    song: R => ({key: pick([0, 2, 5, 7, 9], R), scale: SCALE.min, verse: pick([P('0:m9 0:m9 0:m9 8:M7'), P('0:m9 0:m9 5:m9 0:m9')], R), chorus: pick([P('0:m9 0:m9 3:M9 10:m7 5:m9 5:m9 8:M7 7:m7'), P('8:M9 8:M9 0:m9 0:m9 5:m9 3:M9 0:m9 0:m9')], R), stab: [pick([2, 3, 5, 6], R), pick([10, 11, 13], R)], sub: pick([[[0, 5, 0], [6, 2, 0], [11, 3, 7]], [[3, 3, 0], [8, 4, 0], [14, 2, 10]], [[0, 3, 0], [3, 3, 0], [10, 4, 12]]], R), mv: [motif(R, [[4], [0], [6], []]), motif(R, [[2, 6], [], [4]]), pick([-1, 1, 2], R)]}),
    prog: s => s === 'chorus' ? 'chorus' : 'verse',
    start(b) { const n = loop(S('pink'), .7), f = filt('bandpass', 700, .8), g = gain(.05, b.dry, b.wet), l = osc('sine', .07), lg = gain(420, f.frequency); n.connect(f); f.connect(g); l.connect(lg); n.start(); l.start(); return [n, l]; },
    bar(c) { const {B: b, on, sec, i, R, song, sd} = c, beat = sec !== 'intro' && sec !== 'bridge' && !(sec === 'outro' && i > 3), full = sec === 'chorus';
      if (beat || sec === 'intro' && i > 3) for (const s of [0, 4, 8, 12]) on(s, t => { hit(b.dry, t, 'dust', .5, .92); b.duck(t, .55, sd * 3.4); });
      if (beat) { seqDrum(c, b.dry, 'hat', '..x...x...x...xo', .32, .8); seqDrum(c, [b.dry, b.echo], 'rim', i % 4 === 3 ? '.......x..x.....' : '..........x.....', .24); if (full) { seqDrum(c, [b.dry, b.wet], 'clap', '....x.......x...', .3, .8); seqDrum(c, b.pump, 'shaker', 'oxoxoxoxoxoxoxox', .16); } }
      for (const s of song.stab) if (R() < .85) on(s, t => syn([b.chor, b.echo, b.wet], t, fz(voicing(c.ch(s), 56)), .07, .38, {w: SAWS, ft: 'bandpass', lp: [700 + 1300 * (.5 + .5 * Math.sin(c.n * .37)), 420, .09], q: 1.3, r: .16}));   // the dub chord
      if (sec !== 'intro') for (const [s, len, iv] of song.sub) on(s, t => syn(b.dry, t, mtof(bassOf(c.ch(s), 29) + iv), len * sd * .85, .135, {w: [['sine', 0], ['triangle', 0, .6]], a: .02, d: .4, s: .75, r: .1}));
      if (i % 2 === 0) on(0, t => syn([b.chor, b.wet], t, fz(voicing(c.ch(0), 50)), 27 * sd, .06, {w: [['sawtooth', -9, .4], ['triangle', 8, .8]], lp: [420, 1300, 1.4], a: 1.4, s: .95, r: 1.6}));
      if ((full || sec === 'bridge') && i % 8 > 1) for (const n of c.tune(song.mv, 72)) on(n.s, t => syn([b.dry, b.echo, b.wet], t, mtof(n.m), .1, .17 * n.v, {w: [['sine', 0], ['sine', 0, .3, 2.76]], r: .7, d: .1, s: .3}));
      if (i % 8 === 5) on(4, t => syn([b.echo, b.wet], t, fz([bassOf(c.ch(4), 40), bassOf(c.ch(4), 40) + 7]), 9 * sd, .09, {w: [['sawtooth', 0, .5], ['triangle', 5, .8]], lp: [200, 520, .4], a: .35, s: .9, r: .7}));   // distant fog horn
    }},
]; ST.push({...ST[1], name: '純喫茶ランプ 88.6', desc: 'ジャズ — 珈琲と煙草の焦げ跡、閉店は未定'});

// ---------------------------------------------------------------- tension layers
const RISK = {
  chase: {bpm: 138, seed: 7, riff: [0, 0, 1, 0, 0, 3, 1, 0], bass: 'XoxoXoxxXoxoXxox', kick: 'X.....x.X...x...', drum: 'X..x..x.....X.x.', key: 38, lp: 1500},
  combat: {bpm: 102, seed: 9, riff: [0, 0, 0, -2, 0, 1, 5, 6], bass: 'X.xX.xX.X.xX.xXx', kick: 'X..X....X.X..X..', drum: 'X.....X..X..X.XX', key: 36, lp: 950},
};
const tension = m => ({...RISK[m], swing: 0, gain: .85, echo: [3, .3, 2200, .2], wet: .3, form: [['main', 32]], song: () => ({key: 0, scale: SCALE.min, main: P('0:m')}), prog: () => 'main',
  bar(c) { const {B: b, on, n, R, sd} = c, X = RISK[m], heat = Math.min(1, n / 12), root = X.key + X.riff[(n >> 1) % 8], end = n % 4 === 3;
    seqDrum(c, b.dry, 'tkick', X.kick, .36); seqDrum(c, [b.dry, b.wet], 'taiko', X.drum, .3 + .15 * heat); seqDrum(c, b.dry, 'hat', heat > .3 ? 'xoXoxoXoxoXoxoXo' : '..x...x...x...x.', .2); if (n > 3) seqDrum(c, [b.dry, b.wet], 'snare', end ? '....X..x....X.xx' : '....X.......X...', .3);
    for (let s = 0; s < 16; s++) { const a = AMP[X.bass[s]]; if (a) on(s, t => { syn(b.pump, t, mtof(root + (a === 1 && s === 8 ? 12 : 0)), sd * .75, .19 * (.5 + a * .5), {w: [['sawtooth', -6, .6], ['square', 6, .45], ['sine', 0, .5, .5]], lp: [X.lp * (.5 + a) * (.7 + .6 * heat), 240, .07], q: 5, d: .1, s: .5, r: .04}); if (!(s % 8)) b.duck(t, .6, sd * 3); }); }
    if (n % 2 === 0) on(0, t => syn([b.chor, b.wet], t, fz([root + 24, root + 30, root + 31 + (n % 8 > 3 ? 1 : 0)]), 31 * sd, .045 + .04 * heat, {w: SAWS, lp: [600, 1500 + 1500 * heat, 1], a: .8, s: .9, r: .5}));   // uneasy cluster
    if (n > 3 && n % 2) [[3, 36], [6, 37], [9, 36], [11, 42]].forEach(([s, k]) => R() < .5 + .4 * heat && on(s, t => syn([b.dry, b.echo, b.wet], t, mtof(root + k), .06, .13, {w: [['square', 0, .6], ['sawtooth', 9, .5]], lp: [4200, 900, .06], q: 3, r: .12})));
    if (n % 8 === 7) on(0, t => swell([b.dry, b.wet], t, 15.5 * sd, .12, 300, 5000)); if (n % 8 === 0) on(0, t => hit([b.dry, b.wet], t, 'crash', .22));
  }});

// ---------------------------------------------------------------- sequencer
/** Per-track mixer: dry, pump (side-chained), chor (stereo chorus), echo + wet sends, shared vibrato LFO. */
function makeBus(def, sd, outDry, outWet) {
  const dry = gain(0, outDry), wetOut = gain(0, outWet), tone = filt(def.tone ? 'lowpass' : 'highshelf', def.tone || 2600, .5, dry), src = [], b = {src, dryOut: dry, wetOut};
  tone.gain.value = 4.5; let head = gain(1, tone);
  const lfo = (f, depth, param) => { const o = osc('sine', f), g = gain(depth, param); o.connect(g); o.start(); src.push(o); return g; };
  if (def.wobble) { const d = ctx.createDelay(.05); d.delayTime.value = .012; d.connect(head); lfo(.43, .0011, d.delayTime); lfo(5.7, .00005, d.delayTime); head = gain(1, d); }   // tired cassette motor
  b.dry = head; b.pump = gain(1, head); b.wet = gain(def.wet, wetOut); b.gtr = pan(.45, head); b.chor = gain(1); b.chor.connect(gain(.6, b.pump));
  [[-.95, .011, .31], [.95, .017, .23]].forEach(([p, dt, f]) => { const d = ctx.createDelay(.06); d.delayTime.value = dt; lfo(f, .0022, d.delayTime); b.chor.connect(d); d.connect(gain(.85, pan(p, b.pump))); });
  const [n, fb, cut, send] = def.echo, dl = ctx.createDelay(2), dr = ctx.createDelay(2), f = filt('lowpass', cut, .5, dl), back = gain(fb, f); dl.delayTime.value = dr.delayTime.value = Math.min(1.9, n * sd);
  b.echo = gain(send, f); dl.connect(dr); dr.connect(back); dl.connect(pan(-.6, b.pump)); dr.connect(gain(.7, pan(.6, b.pump)));      // ping-pong
  b.kill = () => [dry, wetOut, back, dl, dr].forEach(x => x.disconnect());
  const vo = osc('sine', 5.3); b.vib = gain(13); vo.connect(b.vib); vo.start(); src.push(vo);
  b.duck = (t, depth, len) => { const g = b.pump.gain; g.setTargetAtTime(depth, t, .006); g.setTargetAtTime(1, t + .03, len / 3); };
  b.fade = (v, tc) => [dry, wetOut].forEach(x => { x.gain.cancelScheduledValues(ctx.currentTime); x.gain.setTargetAtTime(v, ctx.currentTime, tc); });
  return b;
}
class Track {
  constructor(def, outDry, outWet, t0) {
    this.def = def; this.sd = 15 / def.bpm; this.t0 = t0; this.step = Math.max(0, Math.ceil((ctx.currentTime + .06 - t0) / this.sd)); this.bar = -1; this.songNo = -1; this.total = def.form.reduce((a, f) => a + f[1], 0);
    this.B = makeBus(def, this.sd, outDry, outWet); this.B.src.push(...(def.start?.(this.B) || []));
  }
  locate(n) { let i = n % this.total; for (const [sec, len] of this.def.form) { if (i < len) return {sec, i, len}; i -= len; } }
  songAt(k) { if (k !== this.songNo) { this.songNo = k; this.song = this.def.song(rng(hash(this.def.seed, k))); } return this.song; }
  /** Deterministic: bar n of a station is always the same music, so stations "keep broadcasting" while you're tuned away. */
  prepare(n) {
    const {def, B, sd} = this, song = this.songAt(Math.floor(n / this.total)), {sec, i, len} = this.locate(n), ev = [...Array(16)].map(() => []);
    const chordsAt = (sec, i) => song[def.prog(sec)][i % song[def.prog(sec)].length], key = song.key + (def.lift?.(sec) || 0), bar = chordsAt(sec, i), ahead = this.locate(n + 1), nx = chordsAt(ahead.sec, ahead.i);
    const ch = s => chordOf(bar[s >= 8 && bar.length > 1 ? 1 : 0], key);
    def.bar({B, sd, song, sec, i, len, n, end: i === len - 1 || (len > 8 && i % 8 === 7), split: bar.length > 1, R: rng(hash(def.seed, n, 3)), ch, next: chordOf(nx[0], song.key + (def.lift?.(ahead.sec) || 0)),
      tune: (m, center) => phrase(m, i, ch, key, song.scale, center), on: (s, f) => ev[clamp(Math.floor(s), 0, 15)].push([s % 1, f])});
    this.bar = n; this.ev = ev;
  }
  tick() {
    const now = ctx.currentTime, {sd} = this; if (this.dead) return;
    if (this.t0 + this.step * sd < now - .02) this.step = Math.ceil((now + .02 - this.t0) / sd);          // tab was throttled: skip, don't machine-gun
    for (let t; (t = this.t0 + this.step * sd) < now + LOOKAHEAD; this.step++) { const n = Math.floor(this.step / 16), s = this.step % 16; if (n !== this.bar) this.prepare(n); for (const [off, f] of this.ev[s]) f(Math.max(now, t + (off + (s % 2 ? this.def.swing : 0)) * sd)); }
  }
  end(tc) { this.dead = true; this.B.fade(0, tc); const stop = ctx.currentTime + tc * 6 + .1; this.B.src.forEach((s, k) => { if (!k) s.onended = () => this.B.kill(); s.stop(stop); }); }
}
let radio = null, stationIdx = -1, layer = null, mode = null, timer = 0;
const guard = f => { try { f(); } catch (e) { audio._err = e; } };
function tuneNoise(short) {
  const t = ctx.currentTime + .005, v = {n: 0, src: [], nodes: [], p: 1, t, lvl: 1}; v.in = gain(short ? .25 : .45, B.radio); v.nodes.push(v.in);
  burst(v, 'white', 'bandpass', 2400, 1700, .04, .5, {q: 1.5}); if (short) return;
  burst(v, 'white', 'bandpass', rnd(900, 1600), rnd(2600, 4200), .5, .55, {q: 1.1, a: .03}); const f = rnd(700, 1500); tone(v, 'sine', f, f * rnd(1.8, 2.6), .22, .07, {at: .04, a: .03}); tone(v, 'sine', f * 2.4, f * .7, .24, .06, {at: .22, a: .05});
}
/** Recorded station: a programme of loops, each [name, repeats]. Its place follows the clock, so it keeps broadcasting while you are tuned away */
const AIR = [[['pop1', 3], ['city1', 3], ['pop2', 3], ['city2', 3], ['city3', 2]], [['lofi1', 4], ['lofi2', 4]], [['tech1', 6], ['tech2', 6]], [['dub', 4]], [['jazz1', 3], ['jazz2', 3], ['jazz3', 3]]];
class RecRadio {
  constructor(i) { this.L = AIR[i]; this.g = gain(0, B.radio); this.g.gain.setTargetAtTime(.42, ctx.currentTime + .28, .09); this.T = this.L.reduce((a, [n, k]) => a + LOOPS[n] * k, 0); this.L.forEach(q => need(q[0])); this.until = 0; }
  tick() { const t = Math.max(ctx.currentTime + .03, this.until); if (this.dead || this.until - ctx.currentTime > .4) return; let p = mod(t - epoch, this.T); for (const [n, k] of this.L) { const l = LOOPS[n], d = l * k; if (p < d - .01) { if (!REC[n]) { need(n); return; } const s = recLoop(n); s.connect(this.g); s.start(t, .25 + p % l); s.stop(this.until = t + d - p); s.onended = () => s.disconnect(); this.s = s; return; } p -= d; } }
  end(tc) { this.dead = 1; const t = ctx.currentTime; this.g.gain.cancelScheduledValues(t); this.g.gain.setTargetAtTime(0, t, tc); this.s?.stop(t + tc * 6); setTimeout(() => this.g.disconnect(), tc * 6e3 + 500); }
}
const spare = () => forget([...(stationIdx >= 0 ? AIR[stationIdx].map(q => q[0]) : []), RMUS[mode]?.[0]]);
let taped = false; pak.then(L => { const h = new Set(L.map(q => q[0])); taped = AIR.flat().every(q => h.has(q[0])); });
function setStation(i) {
  i = Number.isInteger(i) && i >= 0 ? i % ST.length : -1; if (i === stationIdx && (radio || i < 0 || !ctx)) return; const was = stationIdx; stationIdx = i; if (!ctx) return;
  if (radio) { radio.end(.05); radio = null; } if (i < 0) { if (was >= 0) tuneNoise(true); return; }
  tuneNoise(false); spare(); if (taped) { radio = new RecRadio(i); radio.tick(); return; }
  radio = new Track(ST[i], B.radio, B.radioWet, epoch); for (const x of [radio.B.dryOut, radio.B.wetOut]) x.gain.setTargetAtTime(ST[i].gain, ctx.currentTime + .28, .09); radio.tick();
}
/** A recorded loop with the same handle as a Track */
class RecTrack { constructor(n, g) { this.g = gain(0, B.music); need(n).then(b => { if (!b || this.dead) return; this.s = recLoop(n); this.s.connect(this.g); this.s.start(0, .25); this.g.gain.setTargetAtTime(g, ctx.currentTime, .25); }); } tick() {} end(tc) { this.dead = 1; const t = ctx.currentTime; this.g.gain.cancelScheduledValues(t); this.g.gain.setTargetAtTime(0, t, tc); if (this.s) this.s.onended = () => this.g.disconnect(); this.s?.stop(t + tc * 6); } }
const RMUS = {combat: ['battle', .62], talk: ['piano', .5], chase: ['chase', .5], flight: ['flight', .55],
  piano: ['piano', .5], metal: ['metal', .58], heavyg: ['heavyg', .6], final: ['final', .66], race: ['race', .5], dark: ['dark', .5], tail: ['tail', .42], noir: ['noir', .6], warm: ['warm', .42], warm2: ['warm2', .4], comic: ['comic', .42], pizz: ['pizz', .45], soft: ['soft', .45], koto: ['koto', .5], ending: ['ending', .72], night: ['night', .3], jazz3: ['jazz3', .28]};
function music(m) {
  m = RISK[m] || RMUS[m] ? m : null; if (m === mode && (layer || !m || !ctx)) return; mode = m; if (!ctx) return;
  if (layer) { layer.end(RISK[m] || m === 'final' || m === 'metal' || m === 'heavyg' ? .25 : .8); layer = null; }
  spare(); if (RMUS[m] && (taped || !RISK[m])) layer = new RecTrack(...RMUS[m]);
  else if (RISK[m]) { layer = new Track(tension(m), B.music, B.musicWet, ctx.currentTime + .08); layer.B.fade(layer.def.gain, .45); layer.tick(); }
  for (const g of [B.radio, B.radioWet]) g.gain.setTargetAtTime(m ? .12 : 1, ctx.currentTime, .45);
}

// ---------------------------------------------------------------- speech
// voice.pak: one clip per spoken line, named after speaker and text, already at its final level (tools/voice.py). While someone speaks, everything else steps back
export const lineKey = (who, text) => { let h = 2166136261; for (const c of new TextEncoder().encode(who + '|' + text)) h = Math.imul(h ^ c, 16777619); return (h >>> 0).toString(36); };
const lipD = new Float32Array(1024); let talk = null, clips = new Map(); if (globalThis.fetch) fetch('voice.pak').then(r => r.ok ? r.arrayBuffer() : null).then(b => { if (b) clips = new Map(unpack(b)); }).catch(() => {});
const hush = (tc = .04) => { const q = talk; if (!q) return; talk = null; q.dead = 1; q.on = false; if (q.g) { q.g.gain.setTargetAtTime(0, ctx.currentTime, tc); q.s.stop(ctx.currentTime + tc * 6); } };
/** Speak a line; o = {x, y, z} places it in the street, without it stands in the middle. Returns {on, dur}, or null when there is no recording */
function speak(who, text, o = {}) {
  const far = Number.isFinite(o.x), b = who && clips.get(lineKey(who, text)); if (far && talk?.on && !talk.far) return null; /* a shout never cuts off the story */ if (far && !b) return null; hush(); if (!b || !ctx || paused) return null; const q = talk = {on: true, dur: 0, far};
  ctx.decodeAudioData(b.slice(0)).then(a => { if (q.dead) return; const p = Number.isFinite(o.x) ? locate(o.x, fin(o.y, L.y), o.z, 7) : null, out = pan(p ? p.pan * .6 : 0, B.voice), s = q.s = ctx.createBufferSource(); q.g = gain(p ? Math.max(.35, Math.min(1, p.att * 1.5)) : 1, out); s.buffer = a; s.connect(q.g); q.an = ctx.createAnalyser(); q.an.fftSize = 1024; s.connect(q.an); s.onended = () => { q.on = false; q.an.disconnect(); s.disconnect(); q.g.disconnect(); out.disconnect(); if (talk === q) talk = null; }; s.start(); q.dur = a.duration; }).catch(e => { q.on = false; audio._err = e; }); return q;
}
const near = new Map();
/** Loops that belong to a place: [{n, x, y, z, ref, v}]; only those within hearing run */
function spots(L) {
  if (!ctx) return; for (const s of L) { const p = locate(s.x, s.y, s.z, s.ref); let q = near.get(s); if (!q && p.att > .03 && REC[s.n]) { const o = pan(0, B.amb), g = gain(0, o), b = recLoop(s.n); b.connect(g); b.start(0, .25 + Math.random() * LOOPS[s.n]); near.set(s, q = {o, g, b}); } if (q) { to(q.g.gain, p.att * s.v * 2, .3); q.o.pan && to(q.o.pan, p.pan * .7, .2); q.p = p; } }
  for (const [s, q] of near) if (!L.includes(s) || q.p?.att < .02) { near.delete(s); to(q.g.gain, 0, .2); q.b.stop(ctx.currentTime + 1.2); q.b.onended = () => { q.g.disconnect(); q.o.disconnect(); }; }
}
/** Every frame: while someone speaks, noises and music step back a little */
function film() { if (!ctx) return; const v = talk?.dur ? 1 : 0, tc = v ? .1 : .5; to(B.side[0].gain, v ? .6 : 1, tc); to(B.side[1].gain, v ? .6 : 1, tc); to(B.side[2].gain, v ? .6 : 1, tc); }

// ---------------------------------------------------------------- context & public interface
function init(quiet) {
  if (ctx) { paused = false; if (ctx.state !== 'running') ctx.resume?.().catch(() => {}); return; }
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext; if (!AC) return;
  ctx = new AC({latencyHint: 'interactive'}); epoch = ctx.currentTime + .05;
  // ceiling: linear up to ~.7, then bends over and never exceeds .96
  const ceil = ctx.createWaveShaper(); ceil.curve = Float32Array.from({length: 4097}, (_, i) => { const x = (i / 2048 - 1) * 3, a = Math.abs(x); return Math.sign(x) * (a < .68 ? a : .68 + .28 * Math.tanh((a - .68) / .28)); }); ceil.connect(ctx.destination);
  const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -13; comp.knee.value = 12; comp.ratio.value = 5; comp.attack.value = .004; comp.release.value = .22; comp.connect(gain(1 / 3 * .8, ceil));
  const verb = ctx.createConvolver(), master = gain(vol.master, comp), side = [0, 1, 2].map(() => gain(1, master));
  B = {master, side, sfx: gain(.9, side[0]), amb: gain(.42, side[1]), music: gain(vol.music, side[2]), voice: gain(1, master)}; verb.buffer = S('room'); verb.connect(gain(.8, side[0]));
  B.verb = verb; B.musicWet = gain(vol.music, verb); B.radio = gain(1, B.music); B.radioWet = gain(1, B.musicWet);
  audio.ctx = ctx; audio._master = ceil; audio._buses = B;
  if (quiet !== 'quiet' && ctx.state !== 'running') ctx.resume?.().catch(() => {});
  timer = setInterval(() => guard(tick), 60); decodeAll();
  const i = stationIdx, m = mode; stationIdx = -1; mode = null; if (i >= 0) setStation(i); if (m) music(m);
}
const warm = Object.keys(BUF);                                     // render one buffer per tick after init, so first shots never hitch
function tick() { if (warm.length) S(warm.shift()); if (!ctx || paused || ctx.state !== 'running') return; radio?.tick(); layer?.tick(); update(); }
function update() { if (!ctx) return; const t = ctx.currentTime; for (const [id, e] of engines) if (t - e.last > .5) dropEngine(id, .12); }
const safe = f => (...a) => { try { return f(...a); } catch (e) { audio._err = e; } };     // audio must never take the game down

export const audio = {
  stations: ST.map(({name, desc}) => ({name, desc})),
  init: safe(init),
  suspend: safe(() => { if (ctx) { paused = true; ctx.suspend().catch(() => {}); } }),
  resume: safe(() => { if (ctx) { paused = false; ctx.resume().catch(() => {}); } }),
  setVolume: safe((master, mus) => { vol.master = unit(master, vol.master); vol.music = unit(mus, vol.music); if (ctx) { to(B.master.gain, vol.master, .03); to(B.music.gain, vol.music, .03); to(B.musicWet.gain, vol.music, .03); } }),
  listener: safe((x, y, z, yaw) => { if (![x, y, z, yaw].every(Number.isFinite)) return; const s = Math.sin(yaw), c = Math.cos(yaw); Object.assign(L, {x, y, z, fx: s, fz: c, rx: -c, rz: s}); }),
  play: safe(play), engine: safe(engine), rotor: safe(rotor), ambience: safe(ambience), setStation: safe(setStation), music: safe(music), speak: safe(speak), /** The heavy synthetic buffers, made while the title loads */ prewarm: safe(async () => { for (const n of ['room', 'pink', 'brown', 'white', 'drops', 'night', 'day']) { S(n); await new Promise(r => setTimeout(r)); } if (!ctx) init('quiet'); /* opening the sound device can take a second: do it here, it stays silent until the click */ }), hush: safe(hush), spots: safe(spots), film: safe(film), update: safe(update),
  get station() { return stationIdx; },
  /** 0..1: how loud the line spoken right now is, for the lips */
  get lips() { const a = talk?.an; if (!a || !talk.on) return 0; a.getFloatTimeDomainData(lipD); let e = 0; for (let i = 0; i < 1024; i++) e += lipD[i] * lipD[i]; return Math.min(1, Math.sqrt(e / 1024) * 4.5); },
  _stats: () => ({voices: voices.size, engines: engines.size, heli: !!heli, rec: Object.keys(REC), layer: layer?.constructor.name, mode}),
  _seek: (bar) => { epoch = ctx.currentTime + .06 - bar * 16 * 15 / ST[Math.max(0, stationIdx)].bpm; const i = stationIdx; stationIdx = -1; setStation(i); },   // debug: jump the current station to a bar
};
