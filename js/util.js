import * as T from 'three';
import {MeshoptDecoder} from '../vendor/meshopt_decoder.mjs';
export const clamp = (x, a = 0, b = 1) => x < a ? a : x > b ? b : x, lerp = (a, b, t) => a + (b - a) * t, damp = (a, b, k, dt) => lerp(a, b, 1 - Math.exp(-k * dt));
export const TAU = Math.PI * 2, wrap = a => ((a + Math.PI) % TAU + TAU) % TAU - Math.PI, angDamp = (a, b, k, dt) => a + wrap(b - a) * (1 - Math.exp(-k * dt));
export const smooth = (a, b, x) => { x = clamp((x - a) / (b - a)); return x * x * (3 - 2 * x); };
export function rng(s) { return () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
export const rand = (a = 1, b) => b === undefined ? Math.random() * a : a + Math.random() * (b - a), pick = a => a[Math.random() * a.length | 0];
export const hyp = (x, z) => Math.sqrt(x * x + z * z);

let bytes = 0; export const progress = {on: null, get bytes() { return bytes; }};
export async function get(url, type = 'arrayBuffer') {
  for (let i = 0; ; i++) try { const r = await fetch(url); if (!r.ok) throw Error(url + ' ' + r.status);
    if (!progress.on || !r.body) return await r[type]();
    const rd = r.body.getReader(), ch = []; for (;;) { const {done, value} = await rd.read(); if (done) break; ch.push(value); bytes += value.length; progress.on(bytes); }
    return await new Response(new Blob(ch))[type](); } catch (e) { if (i > 2) throw e; await new Promise(r => setTimeout(r, 500 * (i + 1))); }
}
export async function bitmap(url, o = {}) { let b = await get(url, 'blob'); if (b.type !== 'image/webp' && url.endsWith('.webp')) b = b.slice(0, b.size, 'image/webp'); return createImageBitmap(b, {premultiplyAlpha: 'none', colorSpaceConversion: 'none', ...o}); }
export function tex(img, o = {}) { const t = new T.Texture(img); t.flipY = false; t.colorSpace = T.SRGBColorSpace; t.anisotropy = 8; t.generateMipmaps = true; t.minFilter = T.LinearMipmapLinearFilter; Object.assign(t, o); t.needsUpdate = true; return t; }
export function canvasTex(w, h, draw, o = {}) { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h); const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; t.anisotropy = 8; Object.assign(t, o); return t; }

// geometry decompression: wasm when allowed, off the main path otherwise
let dec = MeshoptDecoder; export const decoderReady = (async () => { try { await MeshoptDecoder.ready; } catch (e) { dec = (await import('./meshopt_js.js')).MeshoptDecoder; } })();
export const decV = (buf, [o, l, n], s) => { const out = new Uint8Array(n * s); dec.decodeVertexBuffer(out, n, s, new Uint8Array(buf, o, l)); return out; };
export const decI = (buf, [o, l, n]) => { const out = new Uint8Array(n * 4); dec.decodeIndexBuffer(out, n, 4, new Uint8Array(buf, o, l)); return new Uint32Array(out.buffer); };
