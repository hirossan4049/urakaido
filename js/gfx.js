// shared lighting model: sun + sky + street lamps + headlights + wetness, injected into every material
import * as T from 'three';
const v4 = (...a) => ({value: new T.Vector4(...a)});
export const U = {
  uSun: {value: new T.Vector3(0, 1, 0)}, uSunC: {value: new T.Color(1, 1, 1)}, uSky: {value: new T.Color(1, 1, 1)}, uFogC: {value: new T.Color(.7, .8, .9)}, uFogS: {value: new T.Color(1, .9, .7)}, uFog: v4(.0009, .012, 42, .0002), uEdge: v4(0, 0, 1e6, 1.1e6),
  uClear: {value: 1}, uReal: {value: 0}, uGlowC: {value: new T.Color(0, 0, 0)}, uGlowD: {value: new T.Vector2(1, 0)}, uWind: {value: 1}, uFN: {value: 0}, uCN: {value: 0}, uFeet: {value: Array.from({length: 12}, () => new T.Vector4())}, uUnder: {value: Array.from({length: 8}, () => new T.Vector4())}, uUHalf: {value: Array.from({length: 8}, () => new T.Vector2(.9, 2.3))}, uNight: {value: 0}, uWet: {value: 0}, uTime: {value: 0}, uEye: {value: new T.Vector3()}, uLamp: {value: null}, uLampR: v4(0, 0, 1, 1), uLampOn: {value: 0},
  uHN: {value: 0}, uGY: {value: 0}, uHP: {value: Array.from({length: 6}, () => new T.Vector4())}, uHD: {value: Array.from({length: 6}, () => new T.Vector4())}, uFlash: v4(0, 0, 0, 0), uFlashC: {value: new T.Color(1, .7, .35)}, uCube: {value: null}, uGrain: {value: null}, uDet: {value: null}, uLeaf: {value: null}, uSharp: {value: .55}, uCut: v4(0, -999, 0, 0), uCutP: {value: 0}, uCutK: {value: 0},
  // shadows (relief.js): near and far cascade, live relief, relief of the capture
  uSM0: {value: null}, uSM1: {value: null}, uShM0: {value: new T.Matrix4()}, uShM1: {value: new T.Matrix4()}, uShT: v4(.03, .16, 0, 0), uHF: {value: null}, uHB: {value: null}, uHR: v4(0, 0, 1, 0), uBR: v4(0, 0, 1, 0), uBaked: {value: new T.Vector3(0, 1, 0)},
};
export const COMMON = /* glsl */`
uniform vec3 uSun, uSunC, uSky, uFogC, uFogS, uEye, uFlashC, uBaked; uniform vec3 uGlowC; uniform vec2 uGlowD; uniform float uClear, uGY, uNight, uWet, uTime, uLampOn; uniform vec4 uFog, uEdge; uniform sampler2D uLamp, uHF, uHB; uniform vec4 uLampR, uFlash, uShT, uHR, uBR; uniform int uHN; uniform vec4 uCut; uniform float uCutP, uCutK; uniform vec4 uHP[6], uHD[6]; uniform highp sampler2DShadow uSM0, uSM1; uniform mat4 uShM0, uShM1;
// colour of the air towards a direction: the sky dome shows the same at and below the horizon, so distance dissolves into it without an edge
vec3 horizon(vec3 d){ float s = max(0., dot(normalize(vec3(d.x, d.y * .4, d.z)), uSun)), a = clamp(dot(normalize(d.xz + 1e-5), uGlowD) * .5 + .5, 0., 1.); return mix(uFogC, uFogS, pow(s, 5.) * .8 * (1. - uNight)) + uGlowC * a * a * a; }
// haze that thins out with height, plus a thin even one; the rim of the map melts completely
float fogAmt(vec3 wp){ vec3 v = wp - uEye; float d = length(v), k = uFog.y * v.y, t = abs(k) < .002 ? 1. : (1. - exp(-k)) / k; float x = d * (uFog.x * exp(-uFog.y * max(uEye.y - uFog.z, 0.)) * t + uFog.w); return (1. - exp(-mix(x, 2.1 * pow(x, 1.6), uClear))) * mix(1., .86, uClear); }   // clear air: crisp near, milky far, but the plain stays visible as far as the foot of the mountains
float hash3(vec3 p){ p = fract(p * vec3(.1031, .1030, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); float a = hash3(vec3(i, 1.)), b = hash3(vec3(i + vec2(1, 0), 1.)), c = hash3(vec3(i + vec2(0, 1), 1.)), d = hash3(vec3(i + vec2(1, 1), 1.)); return mix(mix(a, b, f.x), mix(c, d, f.x), f.y); }
// what lies outside the map: a plain that soon dissolves into the haze, so the end of the scan never shows as an edge
vec3 beyond(vec3 d){ vec3 h = horizon(d); if (d.y > -.0002) return h; vec3 p = uEye + d * (max(uEye.y - uFog.z, 1.) / -d.y); float t = distance(p, uEye), k = mix(.5, vnoise(p.xz * .037) * .6 + vnoise(p.zx * .083 + 7.) * .4, exp(-t / 1400.)) * (.7 + .6 * vnoise(p.xz * .009)); vec2 o = abs(p.xz - uEdge.xy); float out_ = smoothstep(uEdge.z, uEdge.w * 1.12, max(o.x, o.y)) * .12; vec3 g = mix(vec3(.07, .075, .07), vec3(.27, .25, .235), k) * (uSunC * max(uSun.y, 0.) + uSky) + vec3(1., .66, .34) * uNight * .05 * k * k; return mix(g, h, max(max(fogAmt(p), out_), smoothstep(mix(-.012, -.004, uClear), -.0005, d.y) * mix(1., .9, uClear))); }
vec3 fogMix(vec3 c, vec3 wp){ vec3 d = normalize(wp - uEye); c = mix(c, horizon(d), clamp(fogAmt(wp), 0., 1.)); vec2 e = abs(wp.xz - uEdge.xy); float m = max(e.x, e.y); return m > uEdge.z ? mix(c, beyond(d), smoothstep(uEdge.z, uEdge.w, m)) : c; }
float pcf4(highp sampler2DShadow s, vec3 c, float r){ return .25 * (texture(s, c + vec3(-r, -r * .4, 0.)) + texture(s, c + vec3(r * .4, -r, 0.)) + texture(s, c + vec3(r, r * .4, 0.)) + texture(s, c + vec3(-r * .4, r, 0.))); }
// share of the sun that reaches a point
float sunVis(vec3 p, vec3 n){
  if (uShT.z < .5) return 1.; float nl = clamp(dot(n, uSun), 0., 1.), v = 1.; vec3 o = n * (1.6 - nl);
  vec3 a = (uShM0 * vec4(p + o * uShT.x * 1.8 + uSun * .015, 1.)).xyz, e = abs(a - .5); float w = 1. - smoothstep(.43, .49, max(e.x, e.y)); if (e.z > .5) w = 0.;
  if (w < 1.) { vec3 b = (uShM1 * vec4(p + o * uShT.y * 1.5, 1.)).xyz; e = abs(b - .5); float x = e.z > .499 ? 0. : 1. - smoothstep(.44, .49, max(e.x, e.y)), h = 1.; if (x < 1. && uShT.w > .5) { vec2 q = (p.xz + n.xz * 2.5 - uHR.xy) * uHR.z; /* a step off the wall: its own roof must not shade it */ float s = texture2D(uHF, q).r + uHR.w; h = smoothstep(-1.2, .8, p.y + n.y * .6 - s); } v = x > 0. ? mix(h, pcf4(uSM1, b, .85 / float(textureSize(uSM1, 0).x)), x) : h; }
  if (w > 0.) { float r = 1.05 / float(textureSize(uSM0, 0).x), s = pcf4(uSM0, a, r) * .5 + pcf4(uSM0, a, r * 2.1) * .5; v = mix(v, s, w); }
  return v; }
// irradiance from lamps (baked xz light map), headlights and muzzle flash at a world point
vec3 localLight(vec3 p, vec3 n){
  vec3 L = vec3(0.);
  if (uLampOn > .001) { vec4 t = texture2D(uLamp, (p.xz - uLampR.xy) * uLampR.zw); float h = p.y - (t.a * 63.75 + uGY); float up = .22 + .78 * max(0., n.y); L += t.rgb * t.rgb * 5. * uLampOn * up * (1. - smoothstep(2., 8., h)) * smoothstep(-6., -1., h); }
  for (int i = 0; i < 6; i++) { if (i >= uHN) break; vec3 v = p - uHP[i].xyz; float d = length(v); v /= d; float c = dot(v, uHD[i].xyz); float a = smoothstep(.80, .97, c) ; a *= a; float w = max(.12, dot(n, -v) * .8 + .2 + .15 * n.y); L += vec3(1., .93, .8) * uHP[i].w * a * w * 26. / (6. + d * d * .16); }
  if (uFlash.w > .001) { vec3 v = uFlash.xyz - p; float d2 = dot(v, v); L += uFlashC * uFlash.w * (.4 + .6 * max(0., dot(n, normalize(v)))) * 14. / (1. + d2); }
  return L / (1. + .7 * dot(L, vec3(.33))); }
// 0..1: how much a point stands between the eye and the player (uCut = chest position, feet height): a narrow cone that closes before it reaches the body
float cutaway(vec3 p){ if (uCut.y < -900. || p.y < uCut.w + .3) return 0.; vec3 a = uCut.xyz - uEye; float L = length(a); a /= L; vec3 q = p - uEye; float t = dot(q, a); if (t > L - .5 || t < 0.) return 0.; float r = mix(.30, .52, t / L); return (1. - smoothstep(r * .55, r, length(q - a * t))) * smoothstep(L - .5, L - .8, t); }
// for solid things: only while the view of the player really is blocked (main.js looks along the line)
float cut(vec3 p){ return uCutK < .01 ? 0. : cutaway(p) * uCutK; }
`;
// three's directional light, shadowed by sunVis() instead of its own lookup
const LIGHTS = T.ShaderChunk.lights_fragment_begin.replace(/getShadow\( directionalShadowMap\[ i \][^;]*?\) : 1\.0;/, 'sunVis( vWP, inverseTransformDirection( geometryNormal, viewMatrix ) ) : 1.0;');
// world position + fog + local lights for any built-in lit material
export function fx(m, extra) {
  m.onBeforeCompile = (s, r) => { Object.assign(s.uniforms, U);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWP;').replace('#include <project_vertex>', `#include <project_vertex>
      { vec4 w_ = vec4(transformed, 1.); 
      #ifdef USE_INSTANCING
      w_ = instanceMatrix * w_;
      #endif
      vWP = (modelMatrix * w_).xyz; }`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vWP;\n' + COMMON)
      .replace('void main() {', extra?.name === 'ppl' ? 'void main() {' : 'void main() { if (uCutP > .5) { float ct = cut(vWP); if (ct > .02 && ct > fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))))) discard; }')
      .replace('#include <opaque_fragment>', `
      #ifdef USE_LIGHTMAP_NONE
      #endif
      #if defined(STANDARD) || defined(LAMBERT)
      outgoingLight += localLight(vWP, inverseTransformDirection(normal, viewMatrix)) * diffuseColor.rgb * .55;
      #endif
      #include <opaque_fragment>`).replace('#include <fog_fragment>', 'gl_FragColor.rgb = fogMix(gl_FragColor.rgb, vWP);').replace('#include <lights_fragment_begin>', LIGHTS);
    extra && extra(s, r); };
  m.customProgramCacheKey = () => 'fx' + (extra ? extra.toString().length + extra.name : ''); return m; }

export const quality = {level: 2, shadow: 2048, dpr: 1, msaa: 4, ao: true, texR: 150, geoR: 190, peds: 26, cars: 16, view: 900, splats: 1, full: 85, air: 420};
export function setQuality(l) { Object.assign(quality, {level: l}, [
  {shadow: 1024, dpr: .8, msaa: 0, ao: false, texR: 100, full: 38, air: 190, geoR: 100, peds: 12, cars: 8, splats: .35}, {shadow: 1536, dpr: 1, msaa: 2, ao: false, texR: 130, full: 60, air: 280, geoR: 140, peds: 18, cars: 12, splats: .7},
  {shadow: 2048, dpr: 1.75, msaa: 4, ao: true, texR: 280, full: 85, air: 420, geoR: 220, peds: 34, cars: 16, splats: 1}, {shadow: 4096, dpr: 2, msaa: 4, ao: true, texR: 340, full: 130, air: 520, geoR: 260, peds: 44, cars: 22, splats: 1}][l]); }
