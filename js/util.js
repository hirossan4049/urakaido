import * as T from 'three';
import {pack} from './pack.js';
import {MeshoptDecoder} from '../vendor/meshopt_decoder.mjs';
export const clamp = (x, a = 0, b = 1) => x < a ? a : x > b ? b : x, lerp = (a, b, t) => a + (b - a) * t, damp = (a, b, k, dt) => lerp(a, b, 1 - Math.exp(-k * dt));
export const TAU = Math.PI * 2, wrap = a => ((a + Math.PI) % TAU + TAU) % TAU - Math.PI, angDamp = (a, b, k, dt) => a + wrap(b - a) * (1 - Math.exp(-k * dt));
export const smooth = (a, b, x) => { x = clamp((x - a) / (b - a)); return x * x * (3 - 2 * x); };
export function rng(s) { return () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
export const rand = (a = 1, b) => b === undefined ? Math.random() * a : a + Math.random() * (b - a), pick = a => a[Math.random() * a.length | 0];
export const hyp = (x, z) => Math.sqrt(x * x + z * z);

let bytes = 0; export const progress = {on: null, get bytes() { return bytes; }};
/** version of the map: keeps a browser from mixing old and new map files after an update */
export const stamp = {v: ''};
export async function get(url, type = 'arrayBuffer') {
  for (let i = 0; ; i++) try { const r = await fetch(/^map\/(?!map\.json)/.test(url) && stamp.v ? url + '?v=' + stamp.v : url, url === 'map/map.json' ? {cache: 'no-cache'} : {}); if (!r.ok) throw Error(url + ' ' + r.status);
    if (!progress.on || !r.body) return await r[type]();
    const rd = r.body.getReader(), ch = []; for (;;) { const {done, value} = await rd.read(); if (done) break; ch.push(value); bytes += value.length; progress.on(bytes); }
    if (type === 'arrayBuffer') { const out = new Uint8Array(ch.reduce((a, c) => a + c.length, 0)); let o = 0; ch.forEach((c, i) => { out.set(c, o); o += c.length; ch[i] = null; }); return out.buffer; }
    return await new Response(new Blob(ch))[type](); } catch (e) { if (i > 2) throw e; await new Promise(r => setTimeout(r, 500 * (i + 1))); }
}
// phones: heavy jobs (unpacking a 4096 px picture takes 64 MB) run one at a time, so their peaks do not add up
let line = Promise.resolve(); export const alone = f => { if (!lean.on) return f(); const p = line.then(f); line = p.catch(() => {}); return p; }; export const lean = {on: false};
export const picture = async url => { const b = await get(url, 'blob'); return b.type !== 'image/webp' && url.endsWith('.webp') ? b.slice(0, b.size, 'image/webp') : b; };
export const decode = (b, o = {}) => createImageBitmap(b, {premultiplyAlpha: 'none', colorSpaceConversion: 'none', ...o});
export const bitmap = async (url, o) => decode(await picture(url), o);
// picture file -> texture. The unpacked picture is given back as soon as the GPU has it
export async function photo(url, size, o = {}) { const b = await picture(url); return alone(async () => { const i = await decode(b, size); if (pack.on) return pack.make(i, o); const t = tex(i, o); if (lean.on) lean.R.initTexture(t); return t; }); }
export function tex(img, o = {}) { const t = new T.Texture(img); t.flipY = false; t.colorSpace = T.SRGBColorSpace; t.anisotropy = 8; t.generateMipmaps = true; t.minFilter = T.LinearMipmapLinearFilter; Object.assign(t, o); t.needsUpdate = true; if (img instanceof ImageBitmap) t.onUpdate = () => { img.close(); t.onUpdate = null; }; return t; }
// vertices and indices live on the GPU; the copy on this side goes once it is there
export const gone = g => { const f = function () { this.array = null; }; for (const a of [g.index, ...Object.values(g.attributes)]) if (a) (a.data || a).onUploadCallback = f; return g; };
export function canvasTex(w, h, draw, o = {}) { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h); const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; t.anisotropy = 8; Object.assign(t, o); return t; }

// geometry decompression: wasm when allowed, off the main path otherwise
let dec = MeshoptDecoder; export const decoderReady = (async () => { try { await MeshoptDecoder.ready; } catch (e) { dec = (await import('./meshopt_js.js')).MeshoptDecoder; } })();
export const decV = (buf, [o, l, n], s) => { const out = new Uint8Array(n * s); dec.decodeVertexBuffer(out, n, s, new Uint8Array(buf, o, l)); return out; };
export const decI = (buf, [o, l, n]) => { const out = new Uint8Array(n * 4); dec.decodeIndexBuffer(out, n, 4, new Uint8Array(buf, o, l)); return new Uint32Array(out.buffer); };
