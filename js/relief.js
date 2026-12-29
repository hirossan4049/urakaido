// what stands between a point and the sun, at three scales
//   near cascade  three's own directional shadow map around the player (everything that moves is in it)
//   far cascade   static city only, redrawn when the sun or the view has moved far enough
//   relief        a height map of the whole city swept along the sun direction: "below this height it is shade".
//                 One texture fetch per pixel, any distance. The same sweep towards the sun of the capture tells
//                 where the photos already contain a shadow, so that it can be taken out again.
import * as T from 'three';
import {U, quality} from './gfx.js';
export const STATIC = 5, LEAF = 6, CROWN = 7; // layers: city geometry that casts into the far cascade / leaf clusters / discs that stand for tree crowns in the height map

let gpu; const depthTarget = n => { const t = new T.WebGLRenderTarget(n, n, {minFilter: T.NearestFilter, magFilter: T.NearestFilter}), d = t.depthTexture = new T.DepthTexture(n, n, T.UnsignedIntType); d.compareFunction = T.LessEqualCompare; d.minFilter = d.magFilter = T.LinearFilter; gpu.initRenderTarget(t); return t; };
const heightTarget = n => new T.WebGLRenderTarget(n, n, {format: T.RedFormat, type: T.HalfFloatType, minFilter: T.LinearFilter, magFilter: T.LinearFilter, depthBuffer: false});
const BIAS = new T.Matrix4().set(.5, 0, 0, .5, 0, .5, 0, .5, 0, 0, .5, .5, 0, 0, 0, 1);

export const relief = {
  on: false, near: null, dir: new T.Vector3(0, 1, 0), at: new T.Vector3(1e9, 0, 0), sd: new T.Vector3(), half: 0,
  init(R, scene, city, M) {
    this.R = gpu = R; this.scene = scene; this.city = city; this.base = M.nav.base; const all = [...M.sectors, ...(M.far?.S || [])], box = L => { const x0 = Math.min(...L.map(s => s.min[0])), x1 = Math.max(...L.map(s => s.max[0])), z0 = Math.min(...L.map(s => s.min[2])), z1 = Math.max(...L.map(s => s.max[2])), S = Math.max(x1 - x0, z1 - z0) + 8; return {x: (x0 + x1) / 2 - S / 2, z: (z0 + z1) / 2 - S / 2, S}; };
    this.core = box(M.sectors); this.all = box(all);
    this.flat = new T.MeshDepthMaterial({side: T.DoubleSide}); this.flat.colorWrite = false;
    this.hm = new T.ShaderMaterial({side: T.DoubleSide, uniforms: {b: {value: this.base}}, vertexShader: 'varying float h; uniform float b; void main(){ vec4 w = vec4(position, 1.);\n#ifdef USE_INSTANCING\nw = instanceMatrix * w;\n#endif\nw = modelMatrix * w; h = w.y - b; gl_Position = projectionMatrix * viewMatrix * w; }', fragmentShader: 'varying float h; void main(){ gl_FragColor = vec4(h, 0., 0., 1.); }'});
    const quad = (f, u) => new T.ShaderMaterial({uniforms: u, depthTest: false, depthWrite: false, vertexShader: 'varying vec2 v; void main(){ v = uv; gl_Position = vec4(position.xy, 0., 1.); }', fragmentShader: 'varying vec2 v; uniform sampler2D a; uniform vec2 o; uniform float k; void main(){ ' + f + ' }'}), u = () => ({a: {value: null}, o: {value: new T.Vector2()}, k: {value: 0}});
    this.first = quad('gl_FragColor = vec4(texture2D(a, v + o).r - k);', u()); this.dbl = quad('gl_FragColor = vec4(max(texture2D(a, v).r, texture2D(a, v + o).r - k));', u());
    this.q = new T.Mesh(new T.PlaneGeometry(2, 2)); this.q.frustumCulled = false; this.qs = new T.Scene().add(this.q); this.qc = new T.Camera(); this.cam = new T.OrthographicCamera(); this.cam.layers.disable(0); },
  // render without disturbing three's own shadow pass
  draw(scene, cam, target) { const R = this.R, au = R.shadowMap.autoUpdate, ac = R.autoClear; R.shadowMap.autoUpdate = false; R.autoClear = false; R.setRenderTarget(target); R.render(scene, cam); R.setRenderTarget(null); R.shadowMap.autoUpdate = au; R.autoClear = ac; },
  pass(m, src, dst, ox, oz, k) { m.uniforms.a.value = src.texture; m.uniforms.o.value.set(ox, oz); m.uniforms.k.value = k; this.q.material = m; this.draw(this.qs, this.qc, dst); },
  heights(b, n) { const t = new T.WebGLRenderTarget(n, n, {format: T.RedFormat, type: T.HalfFloatType, minFilter: T.LinearFilter, magFilter: T.LinearFilter}), c = this.cam, R = this.R; // u along +x, v along +z
    c.layers.set(STATIC); c.layers.enable(CROWN); c.left = -b.S / 2; c.right = b.S / 2; c.top = b.S / 2; c.bottom = -b.S / 2; c.near = 1; c.far = 900; c.position.set(b.x + b.S / 2, 600, b.z + b.S / 2); c.up.set(0, 0, 1); c.lookAt(c.position.x, 0, c.position.z); c.updateMatrixWorld(); c.updateProjectionMatrix(); c.projectionMatrix.elements[0] *= -1; c.projectionMatrixInverse.copy(c.projectionMatrix).invert(); // up = +z mirrors x: turn it back
    const s = this.scene, om = s.overrideMaterial, bg = s.background; s.overrideMaterial = this.hm; R.setRenderTarget(t); R.setClearColor(0, 1); R.clear(); this.draw(s, c, t); s.overrideMaterial = om; s.background = bg; const o = heightTarget(n); this.pass(this.first, t, o, 0, 0, 0); t.dispose(); return o; }, // the copy has no depth buffer (16 MB)
  // sweep towards the sun. Doubling: after k passes each texel knows the highest shade cast from 2^k steps away
  *sweep(H, b, L, n, A, B) { const l = Math.hypot(L.x, L.z) || 1e-3, px = 1.25 * b.S / n, dx = L.x / l * px, dz = L.z / l * px, tan = L.y / l, K = Math.ceil(Math.log2(Math.min(700, 95 / tan) / px)); this.pass(this.first, H, A, dx / b.S, dz / b.S, px * tan); yield; for (let k = 0; k < K; k++) { const m = 2 ** k; this.pass(this.dbl, A, B, dx * m / b.S, dz * m / b.S, px * tan * m); [A, B] = [B, A]; yield; } return A; },
  start(baked) { const n = 2048, n2 = quality.level ? 2048 : 1024, H = this.heights(this.core, n), A = heightTarget(n), B = heightTarget(n); let it = this.sweep(H, this.core, baked, n, A, B), r; while (!(r = it.next()).done); U.uHB.value = r.value.texture; (r.value === A ? B : A).dispose(); U.uBR.value.set(this.core.x, this.core.z, 1 / this.core.S, 1); U.uBaked.value.copy(baked);
    this.H = this.all.S > this.core.S + 100 ? this.heights(this.all, n2) : H; if (this.H !== H) H.dispose(); this.n2 = this.H === H ? n : n2; this.pool = [0, 1, 2].map(() => heightTarget(this.n2)); U.uHR.value.set(this.all.x, this.all.z, 1 / this.all.S, this.base);
    this.sm = depthTarget(quality.level > 1 ? 2048 : 1024); U.uSM1.value = this.sm.depthTexture; U.uShM1.value = this.m1 = new T.Matrix4(); this.on = true; },
  // near cascade: hand three a target with a depth texture, so the lookups are filtered by the hardware
  attach(light) { const n = light.shadow.mapSize.x; light.shadow.map?.depthTexture?.dispose(); light.shadow.map?.dispose(); light.shadow.map = depthTarget(n); light.shadow.camera.updateProjectionMatrix(); U.uSM0.value = light.shadow.map.depthTexture; U.uShM0.value = light.shadow.matrix; },
  // called once per frame with the light direction and the point the view is about
  step(L, focus, height, force) { if (!this.on) return; const turned = this.dir.angleTo(L), S = U.uShT.value; let it = this.it;
    if (quality.level) { if (!it && (force || turned > .006 || !U.uHF.value)) { const [A, B] = this.pool.filter(t => t.texture !== U.uHF.value); it = this.it = this.sweep(this.H, this.all, L, this.n2, A, B); this.next = L.clone(); }
      if (it) do { const r = it.next(); if (r.done) { U.uHF.value = r.value.texture; this.it = it = null; S.w = 1; this.dir.copy(this.next); } } while (force && it); } else S.w = 0;
    const half = height > 90 ? 420 : 170; if (this.stale) this.stale++; const renew = this.stale > (height > 90 ? 50 : 24); if (renew) this.stale = 0; if (force || renew || half !== this.half || this.at.distanceTo(focus) > half * .12 || this.sd.angleTo(L) > .006) this.cascade(L, focus, half); S.z = 1; },
  cascade(L, focus, half) { this.half = half; this.at.copy(focus); this.sd.copy(L); const c = this.cam, n = this.sm.width, s = this.scene; c.left = c.bottom = -half; c.right = c.top = half; c.near = 1; c.far = 5200; c.up.set(0, 1, 0); c.position.copy(focus).addScaledVector(L, 2600); c.lookAt(focus); c.updateMatrixWorld(); // snap to texels
    const px = half * 2 / n, p = c.position.clone().applyMatrix4(new T.Matrix4().makeRotationFromQuaternion(c.quaternion).invert()), sx = Math.round(p.x / px) * px - p.x, sy = Math.round(p.y / px) * px - p.y; c.translateX(sx); c.translateY(sy); c.updateMatrixWorld(); c.updateProjectionMatrix(); c.projectionMatrixInverse.copy(c.projectionMatrix).invert(); this.m1.copy(BIAS).multiply(c.projectionMatrix).multiply(c.matrixWorldInverse); U.uShT.value.y = px;
    const R = this.R, om = s.overrideMaterial; s.overrideMaterial = this.flat; c.layers.set(STATIC); R.setRenderTarget(this.sm); R.clear(); this.draw(s, c, this.sm); s.overrideMaterial = om; if (quality.level > 1) { c.layers.set(LEAF); this.city.leafDepth(true); this.draw(s, c, this.sm); this.city.leafDepth(false); } },
};
