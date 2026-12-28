// textures at a quarter of the memory: photos are compressed on the phone's own GPU (ASTC 4x4, 8 bits per texel, full resolution).
// Without it a phone keeps every texel at 32 bits, and the browser kills the page. Desktops have the room and go on uncompressed.
import * as T from 'three';
const VS = '#version 300 es\nvoid main(){ vec2 p = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.); gl_Position = vec4(p, 0., 1.); }';
// one fragment = one 4x4 block: main axis of its colours, end points fitted by least squares, 8 steps between them (4 where the block has transparency)
const FS = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
uniform sampler2D s; uniform int lod, y0; uniform bool srgb; out uvec4 o;
vec4 c[16]; float w[16];
vec4 at(ivec2 p){ vec4 v = texelFetch(s, p, lod); if (srgb) v.rgb = mix(v.rgb * 12.92, 1.055 * pow(max(v.rgb, vec3(.0031308)), vec3(1. / 2.4)) - .055, step(vec3(.0031308), v.rgb)); return v; }
void put(inout uvec4 b, int at, uint v){ int i = at >> 5, k = at & 31; b[i] |= v << k; }
void main(){
  ivec2 z = textureSize(s, lod) - 1, p = (ivec2(gl_FragCoord.xy) + ivec2(0, y0)) * 4; vec4 m = vec4(0.); float amin = 1.;
  for (int i = 0; i < 16; i++) { c[i] = at(min(p + ivec2(i & 3, i >> 2), z)); m += c[i]; amin = min(amin, c[i].a); }
  m /= 16.; bool al = amin < .998; if (!al) m.a = 1.;
  mat4 C = mat4(0.); for (int i = 0; i < 16; i++) { if (!al) c[i].a = 1.; vec4 d = c[i] - m; C += outerProduct(d, d); }
  vec4 ax = vec4(.5, .7, .4, al ? .5 : 0.); { float b = -1.; for (int k = 0; k < 4; k++) if (C[k][k] > b) { b = C[k][k]; ax = C[k]; } } for (int k = 0; k < 6; k++) { ax = C * ax; float l = length(ax); if (l < 1e-9) { ax = vec4(.57, .57, .57, 0.); break; } ax /= l; } ax = normalize(ax);
  float lo = 1e9, hi = -1e9; for (int i = 0; i < 16; i++) { float t = dot(c[i] - m, ax); lo = min(lo, t); hi = max(hi, t); }
  float N = al ? 3. : 7.; vec4 A = clamp(m + ax * lo, 0., 1.), B = clamp(m + ax * hi, 0., 1.), bA = A, bB = B; float best = 1e9;
  for (int it = 0; it < 4; it++) {
    vec4 a = floor(A * 255. + .5) / 255., b = floor(B * 255. + .5) / 255., d = b - a; float dd = dot(d, d), e = 0., aa = 0., ab = 0., bb = 0.; vec4 sa = vec4(0.), sb = vec4(0.);
    for (int i = 0; i < 16; i++) { float t = dd > 0. ? floor(clamp(dot(c[i] - a, d) / dd, 0., 1.) * N + .5) / N : 0.; vec4 r = a + d * t - c[i]; e += dot(r, r); aa += (1. - t) * (1. - t); ab += t * (1. - t); bb += t * t; sa += (1. - t) * c[i]; sb += t * c[i]; }
    if (e < best) { best = e; bA = a; bB = b; } float D = aa * bb - ab * ab; if (D < 1e-5) break; A = clamp((sa * bb - sb * ab) / D, 0., 1.); B = clamp((sb * aa - sa * ab) / D, 0., 1.); }
  // the format reads end points in the other order as something else: keep the darker one first
  uvec4 a = uvec4(bA * 255. + .5), b = uvec4(bB * 255. + .5); if (a.r + a.g + a.b > b.r + b.g + b.b) { uvec4 t = a; a = b; b = t; }
  vec4 fa = vec4(a) / 255., d = vec4(b) / 255. - fa; float dd = dot(d, d);
  uvec4 q = uvec4(0u); put(q, 0, al ? 0x42u : 0x53u); put(q, 13, al ? 12u : 8u);
  uint e[8] = uint[8](a.r, b.r, a.g, b.g, a.b, b.b, a.a, b.a); for (int i = 0; i < (al ? 8 : 6); i++) { int k = 17 + i * 8; put(q, k, e[i]); if ((k & 31) > 24) q[(k >> 5) + 1] |= e[i] >> (32 - (k & 31)); }
  int nb = al ? 2 : 3; for (int i = 0; i < 16; i++) { uint t = dd > 0. ? uint(clamp(dot(c[i] - fa, d) / dd, 0., 1.) * N + .5) : 0u; for (int k = 0; k < nb; k++) if (((t >> k) & 1u) == 1u) put(q, 127 - i * nb - k, 1u); }
  o = q; }`;
const BW = 1024, BH = 256; // blocks encoded per go (4 MB)
let gl, R, ext, prog, vao, fbo, rt, pbo, mem, loc, queue = Promise.resolve();
const tick = () => new Promise(r => setTimeout(r));
function setup() {
  const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(x)); return x; };
  prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog); if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(prog));
  loc = {}; for (const n of ['s', 'lod', 'y0', 'srgb']) loc[n] = gl.getUniformLocation(prog, n); vao = gl.createVertexArray();
  rt = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, rt); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32UI, BW, BH); fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rt, 0); if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error('no integer target');
  pbo = gl.createBuffer(); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null); mem = new Uint8Array(BW * BH * 16);
}
// the work for one picture, in small portions: yields 1 = more to do, 0 = waiting for the GPU
function* job(img, {srgb = true, anisotropy = 4, wrap = false} = {}, out) {
  const w = img.width, h = img.height, L = Math.floor(Math.log2(Math.max(w, h))) + 1, src = gl.createTexture(), G = gl;
  G.activeTexture(G.TEXTURE0); G.bindTexture(G.TEXTURE_2D, src); G.texStorage2D(G.TEXTURE_2D, L, srgb ? G.SRGB8_ALPHA8 : G.RGBA8, w, h); G.pixelStorei(G.UNPACK_FLIP_Y_WEBGL, false); G.pixelStorei(G.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); G.pixelStorei(G.UNPACK_COLORSPACE_CONVERSION_WEBGL, G.NONE); G.pixelStorei(G.UNPACK_ALIGNMENT, 4);
  G.texParameteri(G.TEXTURE_2D, G.TEXTURE_MIN_FILTER, G.NEAREST_MIPMAP_NEAREST); G.texParameteri(G.TEXTURE_2D, G.TEXTURE_MAG_FILTER, G.NEAREST);
  G.texSubImage2D(G.TEXTURE_2D, 0, 0, 0, w, h, G.RGBA, G.UNSIGNED_BYTE, img); img.close?.(); if (img.getContext) img.width = img.height = 0; G.generateMipmap(G.TEXTURE_2D);
  const dst = G.createTexture(), F = srgb ? ext.COMPRESSED_SRGB8_ALPHA8_ASTC_4x4_KHR : ext.COMPRESSED_RGBA_ASTC_4x4_KHR; G.bindTexture(G.TEXTURE_2D, dst); G.texStorage2D(G.TEXTURE_2D, L, F, w, h);
  G.texParameteri(G.TEXTURE_2D, G.TEXTURE_MIN_FILTER, G.LINEAR_MIPMAP_LINEAR); G.texParameteri(G.TEXTURE_2D, G.TEXTURE_MAG_FILTER, G.LINEAR); for (const k of [G.TEXTURE_WRAP_S, G.TEXTURE_WRAP_T]) G.texParameteri(G.TEXTURE_2D, k, wrap ? G.REPEAT : G.CLAMP_TO_EDGE); const an = R.capabilities.getMaxAnisotropy(); if (an > 1) G.texParameterf(G.TEXTURE_2D, 0x84FE, Math.min(anisotropy, an));
  R.resetState(); yield 1;
  // bands of blocks over all mip levels, several to a batch while they fit
  const bands = []; for (let l = 0; l < L; l++) { const lw = Math.max(1, w >> l), lh = Math.max(1, h >> l), bw = lw + 3 >> 2, bh = lh + 3 >> 2; for (let x = 0; x < bh; x += BH) bands.push({l, lw, lh, bw, y: x, n: Math.min(BH, bh - x)}); }
  for (let i = 0; i < bands.length;) { let o = 0; const go = [];
    G.useProgram(prog); G.bindVertexArray(vao); G.activeTexture(G.TEXTURE0); G.bindTexture(G.TEXTURE_2D, src); G.bindSampler(0, null); G.bindFramebuffer(G.FRAMEBUFFER, fbo); for (const c of [G.BLEND, G.DEPTH_TEST, G.CULL_FACE, G.SCISSOR_TEST, G.STENCIL_TEST, G.SAMPLE_ALPHA_TO_COVERAGE, G.POLYGON_OFFSET_FILL]) G.disable(c); G.colorMask(true, true, true, true);
    G.uniform1i(loc.s, 0); G.uniform1i(loc.srgb, srgb ? 1 : 0); G.bindBuffer(G.PIXEL_PACK_BUFFER, pbo); G.bufferData(G.PIXEL_PACK_BUFFER, mem.length, G.STREAM_READ); G.pixelStorei(G.PACK_ALIGNMENT, 4);
    while (i < bands.length) { const b = bands[i], n = b.bw * b.n * 16; if (o + n > mem.length) break; G.viewport(0, 0, b.bw, b.n); G.uniform1i(loc.lod, b.l); G.uniform1i(loc.y0, b.y); G.drawArrays(G.TRIANGLES, 0, 3); G.readPixels(0, 0, b.bw, b.n, G.RGBA_INTEGER, G.UNSIGNED_INT, o); go.push([b, o, n]); o += n; i++; }
    G.bindBuffer(G.PIXEL_PACK_BUFFER, null); G.bindVertexArray(null); G.bindFramebuffer(G.FRAMEBUFFER, null); const f = G.fenceSync(G.SYNC_GPU_COMMANDS_COMPLETE, 0); G.flush(); R.resetState();
    do yield 0; while (G.clientWaitSync(f, 0, 0) === G.TIMEOUT_EXPIRED); G.deleteSync(f);
    G.bindBuffer(G.PIXEL_PACK_BUFFER, pbo); G.getBufferSubData(G.PIXEL_PACK_BUFFER, 0, mem, 0, o); G.bindBuffer(G.PIXEL_PACK_BUFFER, null); G.activeTexture(G.TEXTURE0); G.bindTexture(G.TEXTURE_2D, dst);
    for (const [b, p, n] of go) G.compressedTexSubImage2D(G.TEXTURE_2D, b.l, 0, b.y * 4, b.lw, Math.min(b.n * 4, b.lh - b.y * 4), F, mem, p, n); R.resetState(); yield 1; }
  G.deleteTexture(src); const t = new T.ExternalTexture(dst); t.colorSpace = srgb ? T.SRGBColorSpace : T.NoColorSpace; t.flipY = false; t.addEventListener('dispose', () => { if (t.sourceTexture) G.deleteTexture(t.sourceTexture); t.sourceTexture = null; }); out(t); }
// uncompressed, but in strips: a 2k picture in one go stops the picture on screen for up to a tenth of a second. The strips are cut off the main thread
const ROWS = 128;
async function strips(img) { const n = Math.ceil(img.height / ROWS), o = {premultiplyAlpha: 'none', colorSpaceConversion: 'none'}, L = await Promise.all(Array.from({length: n}, (_, i) => createImageBitmap(img, 0, i * ROWS, img.width, Math.min(ROWS, img.height - i * ROWS), o))); const r = {w: img.width, h: img.height, L}; img.close?.(); return r; }
function* flow(r, s, {srgb = true, anisotropy = 4} = {}, out) { R = r; const G = gl = r.getContext(), {w, h, L} = s, dst = G.createTexture(), bind = () => { G.activeTexture(G.TEXTURE0); G.bindTexture(G.TEXTURE_2D, dst); };
  bind(); G.texStorage2D(G.TEXTURE_2D, Math.floor(Math.log2(Math.max(w, h))) + 1, srgb ? G.SRGB8_ALPHA8 : G.RGBA8, w, h); G.texParameteri(G.TEXTURE_2D, G.TEXTURE_MIN_FILTER, G.LINEAR_MIPMAP_LINEAR); G.texParameteri(G.TEXTURE_2D, G.TEXTURE_MAG_FILTER, G.LINEAR); for (const k of [G.TEXTURE_WRAP_S, G.TEXTURE_WRAP_T]) G.texParameteri(G.TEXTURE_2D, k, G.CLAMP_TO_EDGE); const an = r.capabilities.getMaxAnisotropy(); if (an > 1) G.texParameterf(G.TEXTURE_2D, 0x84FE, Math.min(anisotropy, an));
  for (let i = 0; i < L.length; i++) { bind(); G.pixelStorei(G.UNPACK_FLIP_Y_WEBGL, false); G.pixelStorei(G.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); G.pixelStorei(G.UNPACK_COLORSPACE_CONVERSION_WEBGL, G.NONE); G.pixelStorei(G.UNPACK_ALIGNMENT, 4); G.texSubImage2D(G.TEXTURE_2D, 0, 0, i * ROWS, w, L[i].height, G.RGBA, G.UNSIGNED_BYTE, L[i]); L[i].close(); r.resetState(); yield 1; }
  bind(); G.generateMipmap(G.TEXTURE_2D); r.resetState(); const t = new T.ExternalTexture(dst); t.colorSpace = srgb ? T.SRGBColorSpace : T.NoColorSpace; t.flipY = false; t.addEventListener('dispose', () => { if (t.sourceTexture) G.deleteTexture(t.sourceTexture); t.sourceTexture = null; }); out(t); }
export const pack = {
  strips, flow,
  on: false, can: false, job,
  // only where the extension exists and a picture really comes out as it went in
  async init(r, want) { R = r; gl = r.getContext(); try { ext = gl.getExtension('WEBGL_compressed_texture_astc'); if (!ext || !T.ExternalTexture) return false; setup(); if (!await this.check()) throw Error('compressed picture differs'); this.can = true; } catch (e) { console.warn('[pack]', e.message || e); R.resetState(); } this.on = this.can && !!want; /* computers: only the big pages of the far city (city.js) */ return this.on; },
  async check() { const n = 64, d = new Uint8ClampedArray(n * n * 4); for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) d.set([x * 4, y * 4, 40 + (x + y), y > 47 ? 60 + x * 3 : 255], (y * n + x) * 4); const t = await this.make(await createImageBitmap(new ImageData(d, n, n), {premultiplyAlpha: 'none', colorSpaceConversion: 'none'}), {srgb: false}), g = gl;
    const s = new T.Scene(), m = new T.Mesh(new T.PlaneGeometry(2, 2), new T.ShaderMaterial({uniforms: {a: {value: t}}, depthTest: false, blending: T.NoBlending, vertexShader: 'void main(){ gl_Position = vec4(position.xy, 0., 1.); }', fragmentShader: `uniform sampler2D a; void main(){ gl_FragColor = texture2D(a, gl_FragCoord.xy / ${n}.); }`})), rt = new T.WebGLRenderTarget(n, n, {depthBuffer: false}); m.frustumCulled = false; s.add(m); R.setRenderTarget(rt); R.render(s, new T.Camera()); const o = new Uint8Array(n * n * 4); R.readRenderTargetPixels(rt, 0, 0, n, n, o); R.setRenderTarget(null); rt.dispose(); m.geometry.dispose(); m.material.dispose(); t.dispose(); let e = 0; for (let i = 0; i < o.length; i++) e += Math.abs(o[i] - d[i]); return this.err = e / o.length, this.err < 5 && !g.getError(); },
  // one after the other: the uncompressed picture exists only for a moment
  make(img, o) { const p = queue.then(async () => { let t; for (const s of job(img, o, x => t = x)) await tick(); return t; }); queue = p.catch(() => {}); return p; },
};
