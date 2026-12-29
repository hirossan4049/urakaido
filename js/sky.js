import * as T from 'three';
import {U, COMMON, quality} from './gfx.js';
import {relief} from './relief.js';
import {lerp, clamp, smooth, damp} from './util.js';
const N0 = [[.050, .066, .11], [.036, .042, .078], [.036, .031, .040], [.036, .031, .040], [.0035, .0055, .016], 1.45];
const K = [ // hour, sun rgb, sky rgb, air at the horizon, air towards the sun, zenith, exposure
  [0, ...N0], [4.6, ...N0],
  [5.6, [.80, .42, .24], [.19, .20, .29], [.36, .33, .40], [1.1, .52, .28], [.06, .10, .26], 1.2], [7, [1.45, 1.08, .74], [.42, .46, .56], [.62, .64, .70], [1.3, .95, .64], [.11, .24, .52], 1.02], [9.5, [1.62, 1.50, 1.31], [.50, .56, .66], [.58, .69, .82], [.90, .90, .86], [.085, .21, .50], .96],
  [14, [1.62, 1.50, 1.31], [.50, .56, .66], [.58, .69, .82], [.92, .90, .84], [.085, .21, .50], .96], [16, [1.68, 1.42, 1.06], [.54, .59, .69], [.60, .68, .79], [1.12, .98, .76], [.08, .20, .48], .98], [17.2, [1.86, 1.32, .78], [.54, .565, .64], [.64, .645, .69], [1.50, 1.04, .64], [.08, .185, .44], 1.02], [18.2, [1.15, .52, .23], [.29, .29, .41], [.47, .39, .44], [1.55, .68, .32], [.06, .118, .25], 1.2],
  [18.8, [.26, .12, .10], [.085, .095, .15], [.19, .155, .20], [.80, .27, .19], [.028, .052, .125], 1.45], [19.4, [.06, .06, .10], [.046, .052, .098], [.070, .058, .092], [.16, .08, .10], [.010, .016, .050], 1.5], [20.4, ...N0], [24, ...N0]];
const HALF = 40; // metres around the view that the near shadow cascade covers
export const sky = {
  ahead: new T.Vector3(), // set by the main loop: where the camera looks, flat
 
  hour: 16.2, speed: 1 / 60, rain: 0, wantRain: 0, wet: 0, exposure: 1, zen: new T.Color(), lightDir: new T.Vector3(),
  init(scene, bakedSun) {
    this.baked = new T.Vector3(...bakedSun).normalize(); const a = Math.atan2(this.baked.z, this.baked.x); this.az = a; this.scene = scene;
    this.mat = new T.ShaderMaterial({side: T.BackSide, depthWrite: false, depthTest: true, uniforms: {...U, uZen: {value: this.zen}, uSunD: {value: new T.Vector3()}, uMoon: {value: new T.Vector3(.3, .7, .5).normalize()}, uCov: {value: .45}},
      vertexShader: 'varying vec3 vD; void main(){ vD = position; vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.); gl_Position = p.xyww; }',
      fragmentShader: COMMON + `varying vec3 vD; uniform vec3 uZen, uSunD, uMoon; uniform float uCov;
      uniform sampler2D uGrain; float fbm(vec2 p){ return .64 * texture2D(uGrain, p * .021).r + .26 * texture2D(uGrain, p * .063 + .3).g + .10 * texture2D(uGrain, p * .19 + .7).b; }
      void main(){ vec3 d = normalize(vD); float y = max(d.y, 0.); float sd = max(0., dot(d, uSunD)); vec3 hz = horizon(d); vec3 c = d.y < 0. ? beyond(d) : mix(hz, uZen, 1. - exp(-y * 4.2));
        c += uFogS * (smoothstep(.99985, .99993, sd) * 40. + pow(sd, 1400.) * 5. + pow(sd, 90.) * .45 + pow(sd, 10.) * .14) * smoothstep(-.06, .02, uSunD.y) * (1. - .92 * uCov * step(.8, uCov));
        if (uNight > .01) { vec3 q = floor(d * 420.); float st = step(.9985, hash3(q + 400.)) * smoothstep(.05, .3, d.y); c += st * uNight * vec3(.7, .8, 1.) * .10 * (.5 + .5 * sin(uTime * 3. + q.x)); float m = dot(d, uMoon); c += uNight * (smoothstep(.99965, .9998, m) * vec3(1.3, 1.25, 1.1) + pow(max(0., m), 300.) * .12); }
        if (d.y > .015) { vec2 p = d.xz / (d.y + .12) * 1.1 + uTime * .0035; float n = fbm(p), f = smoothstep(1. - uCov - .12, 1. - uCov + .30, n); float l = fbm(p + uSunD.xz * .16); float s = clamp(.5 + (n - l) * 2.2, 0., 1.2); vec3 cc = mix(uSky * 1.15 + uFogC * .25, uSunC * .95 + uSky * .8, s) * mix(1., .5, smoothstep(.75, 1., uCov)); cc = mix(cc, uFogC * (.55 + .5 * s), uNight * .8); c = mix(c, cc, f * smoothstep(.015, .16, d.y) * .92); }
        // the Ikoma range, seven kilometres to the east
        if (d.x > .05 && d.y < .12 && d.y > 0.) { float Z = 7.5 * d.z / d.x, h = .36 + .13 * vnoise(vec2(Z * .55, 3.)) + .05 * vnoise(vec2(Z * 2.1, 9.)) + .016 * vnoise(vec2(Z * 9., 5.)) + .20 * exp(-(Z + 2.8) * (Z + 2.8) * .12), top = d.x * (h * smoothstep(9.5, 7.2, Z) * smoothstep(-16., -11., Z) - max(0., uEye.y - 42.) * .001) / 7.5; float m = 1. - smoothstep(top - .0012, top + .0006, d.y); c = mix(c, mix(hz, vec3(.035, .06, .06) * (uSky + uSunC * .35), .5), m * smoothstep(.0, .03, d.y) * (1. - .85 * uCov * step(.8, uCov))); if (uNight > .2) c += vec3(1., .75, .45) * step(.985, hash3(floor(vec3(Z * 60., d.y * 1400., 2.)))) * m * smoothstep(.030, .004, d.y) * step(0., d.y) * uNight * .35; }
        gl_FragColor = vec4(c, 1.); }`}); this.dome = new T.Mesh(new T.SphereGeometry(1, 48, 24), this.mat); this.dome.frustumCulled = false; this.dome.renderOrder = 4; /* after the city: only the open sky is shaded */ this.dome.layers.enable(1); scene.add(this.dome);
    const s = this.sun = new T.DirectionalLight(0xffffff, 1); s.castShadow = true; s.shadow.mapSize.set(quality.shadow, quality.shadow); const c = s.shadow.camera; c.left = c.bottom = -HALF; c.right = c.top = HALF; c.near = 10; c.far = 420; U.uShT.value.x = HALF * 2 / quality.shadow; relief.attach(s); scene.add(s, s.target); this.hemi = new T.HemisphereLight(0xffffff, 0x555048, 1); scene.add(this.hemi); s.layers.enable(1); this.hemi.layers.enable(1); },
  get night() { return U.uNight.value; },
  setShadow(n) { this.sun.shadow.mapSize.set(n, n); U.uShT.value.x = HALF * 2 / n; relief.attach(this.sun); },
  update(dt, eye, focus) {
    this.hour = (this.hour + dt * this.speed) % 24; const h = this.hour; let i = 1; while (K[i][0] < h) i++; const a = K[i - 1], b = K[i], t = (h - a[0]) / (b[0] - a[0]), mix = k => a[k].map((v, j) => lerp(v, b[k][j], t));
    this.rain = damp(this.rain, this.wantRain, .25, dt); this.wet = damp(this.wet, this.wantRain > .3 ? 1 : 0, this.wantRain > .3 ? .12 : .02, dt); const ov = smooth(0, .8, this.rain);
    // the sun follows an arc that passes through the capture position in the mid-afternoon
    const bake = 15.6, hs = Math.floor(h * 120) / 120, /* the sun moves in tiny steps, so shadow edges rest in between */ el0 = Math.asin(this.baked.y), maxE = 1.12, w = (hs - 12) / 6.6, el = Math.cos(clamp(w, -1.35, 1.35) * Math.PI / 2) * maxE * (Math.abs(hs - bake) < 3 ? lerp(el0 / (Math.cos((bake - 12) / 6.6 * Math.PI / 2) * maxE), 1, smooth(0, 3, Math.abs(hs - bake))) : 1), az = this.az + (hs - bake) * .24, sd = this.mat.uniforms.uSunD.value.set(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az));
    const n = U.uNight.value = h > 12 ? smooth(18.1, 19.4, h) : 1 - smooth(4.8, 6, h); const L = this.lightDir.copy(n > .75 ? this.mat.uniforms.uMoon.value : sd); if (L.y < .12) { L.y = .12; L.normalize(); } U.uSun.value.copy(L);
    const g = (c, k, m = 1) => { const v = mix(k), l = (v[0] + v[1] + v[2]) / 3; c.value ? c.value.setRGB(lerp(v[0], l, ov) * m, lerp(v[1], l, ov) * m, lerp(v[2], l * 1.05, ov) * m) : c.setRGB(lerp(v[0], l, ov) * m, lerp(v[1], l, ov) * m, lerp(v[2], l * 1.05, ov) * m); };
    g(U.uSunC, 1, 1 - .82 * ov); g(U.uSky, 2, 1 + .15 * ov); g(U.uFogC, 3, 1 - .35 * ov); g(U.uFogS, 4, 1 - .8 * ov); g(this.zen, 5, 1 - .1 * ov); if (ov > .01) this.zen.lerp(U.uFogC.value, ov * .8); U.uFog.value.set(lerp(.00036, .0026, ov) * lerp(1, 1.5, n) * lerp(1, 1.15, smooth(16, 18.3, h) * (1 - n)), lerp(.013, .008, ov), U.uGY.value + 12, lerp(.000045, .0007, ov)); U.uWet.value = this.wet; U.uClear.value = 1 - ov; U.uLampOn.value = smooth(.25, .8, n + ov * .25); this.mat.uniforms.uCov.value = lerp(.40, .98, ov); this.exposure = lerp(a[6], b[6], t) * lerp(1, 1.12, ov);
    this.sun.color.copy(U.uSunC.value); this.sun.intensity = Math.PI; this.hemi.color.copy(U.uSky.value); this.hemi.groundColor.copy(U.uSky.value).multiplyScalar(.45); this.hemi.intensity = .5;
    // texel-snapped shadow frustum
    const d = 200, r = HALF * 2 / quality.shadow, tg = this.sun.target.position, M = this.m4 || (this.m4 = new T.Matrix4()), v = this.v3 || (this.v3 = new T.Vector3()); M.lookAt(L, v.set(0, 0, 0), T.Object3D.DEFAULT_UP); v.copy(focus).addScaledVector(this.ahead, HALF * .55).applyMatrix4(this.mi || (this.mi = new T.Matrix4()).copy(M).invert()); this.mi = null; v.x = Math.round(v.x / r) * r; v.y = Math.round(v.y / r) * r; tg.copy(v.applyMatrix4(M)); this.sun.position.copy(tg).addScaledVector(L, d); this.sun.updateMatrixWorld(); this.sun.target.updateMatrixWorld(); relief.step(L, v.copy(focus).addScaledVector(this.ahead, 70), eye.y - U.uGY.value - 12);
    U.uEye.value.copy(eye); },
};
