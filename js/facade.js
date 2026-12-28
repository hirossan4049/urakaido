// rebuilt architecture: clean walls, real openings with depth, rooms behind glass. Shares the city's sun, fog, lamps and rain.
import * as T from 'three';
import {U, COMMON, quality} from './gfx.js';
export const F = {uAtlas: {value: null}, uOrtho: {value: null}, uCls: {value: null}, uOR: {value: new T.Vector4(0, 0, 1, 1)}};
// hi-res surfaces that a drone photo cannot hold. Shared by walls and by the scanned ground.
export const DETAIL = /* glsl */`
uniform sampler2D uOrtho, uCls; uniform vec4 uOR;
float fw1(float x){ return max(fwidth(x), 1e-4); }
float line(float x, float w){ float f = fw1(x), d = abs(fract(x - .5) - .5); return (1. - smoothstep(w, w + f * 1.2, d)) * clamp(w * 3. / f, 0., 1.); }   // anti-aliased joint, fades out instead of shimmering
vec3 bump(vec3 n, vec3 t, vec3 b, vec2 g){ return normalize(n - t * g.x - b * g.y); }
// street surface: returns albedo, writes normal, gloss, contact shadow
vec3 street(vec3 photo, vec2 p, float dist, inout vec3 n, out float gloss, out float ao){
  vec2 uv = (p - uOR.xy) * uOR.zw; vec4 k = texture2D(uCls, uv); vec3 soft_ = texture2D(uOrtho, uv, 2.).rgb; float ed = (texture2D(uGrain, p * .9).r - .5) * .22; float mx = max(soft_.r, max(soft_.g, soft_.b)), warm = smoothstep(.20, .42, (soft_.r - soft_.b) / (mx + .01)) * smoothstep(.02, .05, mx); float gr = smoothstep(.44, .56, k.g + ed), as = smoothstep(.35, .65, k.r) * (1. - gr) * (1. - warm), pv = (1. - as) * (1. - gr), wd = k.b * 2.55, nr = 1. - smoothstep(10., 38., dist), md = 1. - smoothstep(30., 110., dist);
  ao = mix(.5, 1., smoothstep(0., 1.3, wd)); float l0 = dot(soft_, vec3(.3, .6, .1)); soft_ *= 1. + .9 * exp(-l0 * 12.); l0 = dot(soft_, vec3(.3, .6, .1)); float l1 = dot(photo, vec3(.3, .6, .1)), sat = max(photo.r, max(photo.g, photo.b)) - min(photo.r, min(photo.g, photo.b));
  vec4 g1 = texture2D(uGrain, p * 2.3), g2 = texture2D(uGrain, p * .31 + .37), g3 = texture2D(uGrain, p * .047), g4 = texture2D(uGrain, p * 7.1);
  // asphalt: aggregate, patches, cracks; paint from the photo becomes crisp thermoplastic
  vec3 a = mix(vec3(clamp(l0, .05, .26)), soft_, .25) * vec3(.97, 1., 1.04); a = mix(a, vec3(.125, .127, .132), .6); a *= .88 + .24 * g3.r; a *= mix(1., .55 + .9 * g4.r, .7 * nr) * mix(1., .66 + .68 * g1.g, .75 * md); float sp = smoothstep(.68, .8, g4.g); a += sp * .055 * nr;
  float pt = smoothstep(.13, .21, l1 - l0) * smoothstep(.36, .48, l1) * (1. - smoothstep(.12, .24, sat)) * smoothstep(.9, 1.5, wd); float wear = smoothstep(.16, .34, g2.r * .6 + g1.r * .4); a = mix(a, vec3(.60, .595, .57) * (.82 + .28 * g1.b), pt * (.35 + .65 * wear));
  // paving: 60 x 30 slabs laid in running bond, tinted by the photo
  vec2 q = p * mix(vec2(1.6667, 3.3333), vec2(5., 10.), step(.5, warm)); q.x += .5 * step(1., mod(q.y, 2.)); vec2 id = floor(q); float jt = max(line(q.x, .012), line(q.y, .024)); float hs = hash3(vec3(id, 3.)); vec3 b = clamp(soft_ * mix(1., 1.25, warm), .04, .42) * mix(1., .84 + .32 * hs, .8 * md) * mix(1., .74 + .52 * g1.r, .6 * nr); b *= 1. - .5 * jt * md;
  // grass and soil
  vec3 g = mix(photo, soft_, .5) * 1.5 + vec3(.012, .02, .004); float bl = texture2D(uGrain, p * vec2(13., 4.) + g1.r * .3).r * .6 + texture2D(uGrain, p * vec2(5., 15.)).g * .4; g *= mix(1., .25 + 1.6 * bl, .85 * nr) * mix(1., .62 + .76 * g1.r, .8 * md); g = mix(g, g * vec3(.92, 1.12, .7), .4);
  vec3 o = mix(b, a, as); 
  // concrete gutter along every wall, drain slits every 60 cm
  float gt = (1. - smoothstep(.42, .42 + fw1(wd), wd)) * (1. - gr); vec3 cc = vec3(.30, .295, .28) * (.72 + .5 * g2.r) * mix(1., .75 + .5 * g1.g, nr); float along = abs(dFdx(wd)) + abs(dFdy(wd)) > 0. ? 1. : 0.; vec2 cq = p / .6; float cj = max(line(cq.x, .012), line(cq.y, .012)); cc *= 1. - .4 * cj * nr; o = mix(o, cc, gt * md); o *= 1. - .6 * (1. - smoothstep(.0, .03 + fw1(wd), abs(wd - .43))) * md * (1. - gr);
  o = mix(o, g, gr);
  vec2 dn = (vec2(g4.r, g4.g) - .5) * .34 * nr * (as + .4 * pv + gr) + (vec2(g1.r, g1.b) - .5) * .14 * md; n = normalize(n + vec3(dn.x, 0., dn.y)); gloss = as * .5 + pv * .35; return o; }
`;
const V = /* glsl */`
attribute float aN; attribute vec2 aM, aS; attribute vec4 aT; varying vec3 vWP, vWN; varying vec2 vT, vM; flat varying vec2 vS; flat varying vec4 vK;
vec3 octN(float w){ w = floor(w * 65535. + .5); float a = mod(w, 256.), b = floor(w / 256.); a = (a > 127. ? a - 256. : a) / 127.; b = (b > 127. ? b - 256. : b) / 127.; vec3 n = vec3(a, 1. - abs(a) - abs(b), b); if (n.y < 0.) n.xz = (1. - abs(n.zx)) * vec2(n.x < 0. ? -1. : 1., n.z < 0. ? -1. : 1.); return normalize(n); }`;
const FR = /* glsl */`
varying vec3 vWP, vWN; varying vec2 vT, vM; flat varying vec2 vS; flat varying vec4 vK; uniform sampler2D uGrain, uAtlas; uniform samplerCube uCube;
${COMMON} ${DETAIL}
float bx(vec2 p, vec2 c, vec2 h){ vec2 d = abs(p - c) - h, f = max(fwidth(p), vec2(1e-4)); vec2 a = 1. - smoothstep(-f * .5, f * .5, d); return a.x * a.y; }
// a furnished room seen through the glass; e = where the ray enters (m), d = direction (z into the building)
vec3 room(vec2 e, vec3 d, vec2 s, float seed, float lit, out float em){
  vec3 b = vec3(max(3.2, s.x + 1.2), 2.6, 4.2); vec3 o = vec3(e.x + (b.x - s.x) * .5, e.y + .8, 0.); if (s.y > 2.) o.y = e.y; vec3 iv = 1. / (abs(d) + 1e-4); vec3 t3 = vec3(d.x > 0. ? (b.x - o.x) : o.x, d.y > 0. ? (b.y - o.y) : o.y, b.z) * iv; float t = min(t3.x, min(t3.y, t3.z)); vec3 h = o + d * t;
  float r1 = hash3(vec3(seed, 1., 5.)), r2 = hash3(vec3(seed, 2., 9.)); vec3 wall = mix(vec3(.62, .58, .52), vec3(.55, .6, .62), r1); vec3 c = wall; if (t == t3.y) c = d.y > 0. ? vec3(.75) : mix(vec3(.30, .20, .13), vec3(.4, .38, .35), r2); else if (t == t3.z) { c *= .9; float sh = step(.12, fract(h.y * 2.4)) * step(h.x, b.x * (.3 + .4 * r1)) * step(h.y, 1.9); c = mix(c, vec3(.35, .24, .16) * (.4 + 1.2 * hash3(vec3(floor(h.xy * vec2(9., 2.4)), seed))), sh * step(.4, r2)); }
  float fall = exp(-h.z * .42); em = lit * (.55 + .45 * (1. - smoothstep(.4, 2.4, distance(h, vec3(b.x * .5, b.y, b.z * .5))))); vec3 warm = mix(vec3(1., .66, .34), vec3(.86, .93, 1.), step(.62, r2)); return c * (uSky * .26 * fall * (1. - uNight * .7) + warm * em * mix(.12, 1.05, uNight)); }
`;
const MAIN = /* glsl */`
{ float ct = cutaway(vWP); if (ct > .02 && ct > fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))))) discard; }
vec3 n = normalize(vWN), v = vWP - uEye; float dist = length(v); v /= dist; if (dot(n, v) > 0.) n = -n; float sh = sunVis(vWP, n); float ty = floor(vK.x + .5), sd = vK.y / 255.; float nr = 1. - smoothstep(12., 45., dist), md = 1. - smoothstep(60., 190., dist);
vec3 tu = abs(n.y) > .7 ? vec3(1., 0., 0.) : normalize(cross(vec3(0., 1., 0.), n)), tv = cross(n, tu); vec3 base = texture2D(uAtlas, vT).rgb, alb = base, add = vec3(0.); float gloss = .0, ao = 1., refl = 0.; vec3 rn = n; vec2 q = vM;
float gy = vWP.y - (texture2D(uLamp, (vWP.xz - uLampR.xy) * uLampR.zw).a * 63.75 + uGY);
if (ty < 7.5) {
  vec4 g1 = texture2D(uGrain, q * .9), g2 = texture2D(uGrain, q * .13 + sd), g3 = texture2D(uGrain, q * vec2(.9, .05) + sd * 3.); vec2 b = vec2(0.); alb *= mix(1., .88 + .24 * g2.r, .8);
  if (ty < .5) { float j = max(line(q.x / 1.8, .006), line(q.y / .9, .010)); alb *= (1. - .28 * j * md) * mix(1., .84 + .32 * g1.r, .55 * nr); vec2 h = abs(fract(q / vec2(1.8, .9)) - vec2(.17, .5)) * vec2(1.8, .9); float hole = 1. - smoothstep(.012, .02, length(h)); alb *= 1. - .5 * hole * nr; b = (g1.rg - .5) * .16 * nr; }
  else if (ty < 1.5) { vec2 t = q / vec2(.235, .068); t.x += .5 * step(1., mod(t.y, 2.)); float j = max(line(t.x, .022), line(t.y, .075)); float r = hash3(vec3(floor(t), sd * 40.)); alb *= mix(1., .80 + .4 * r, .75 * (1. - smoothstep(14., 60., dist))); alb = mix(alb, vec3(dot(alb, vec3(.33))) * .82, j * .75 * nr); b = (g1.rg - .5) * .18 * nr; b.y += (fract(t.y) - .5) * .06 * nr; gloss = .22; }
  else if (ty < 2.5) { float y = q.y / .182, f = fract(y); float j = line(y, .05); alb *= mix(1., (1. - .42 * j) * (.93 + .1 * f), md); alb *= 1. - .3 * line(q.x / 3.03, .0035) * nr; alb *= mix(1., .9 + .2 * g1.g, nr); b.y = (.16 * smoothstep(.85, 1., f) - .10 * (1. - smoothstep(0., .12, f))) * md; b.x = (g1.r - .5) * .08 * nr; }
  else if (ty < 3.5) { vec4 g4 = texture2D(uGrain, q * 3.7); alb *= mix(1., .78 + .44 * g4.r, .6 * nr); b = (g4.rg - .5) * .5 * nr + (g1.rg - .5) * .2 * nr; }
  else { float x = q.x / .076; float s = sin(x * 6.2832), k = 1. - smoothstep(.2, .7, fwidth(x)); b.x = -s * .55 * k; alb *= mix(1., .82 + .18 * cos(x * 6.2832), k); alb *= 1. - .35 * line(q.y / 1.82, .006) * nr; float rust = smoothstep(.62, .85, g2.b * .7 + g3.r * .3); alb = mix(alb, vec3(.30, .16, .09), rust * .5); gloss = .25; }
  // weather: rain streaks under the top edge, splash and moss at the foot
  float fromTop = vS.y - q.y; alb *= 1. - .30 * smoothstep(.5, .8, g3.g) * exp(-max(0., fromTop) * .35) * md; if (vK.z > .5) { alb = mix(alb, alb * vec3(.62, .60, .55), .65 * exp(-max(0., q.y) * 2.2) * (.5 + g1.b)); ao = mix(.55, 1., smoothstep(0., 1.4, q.y)); } ao *= mix(.62, 1., smoothstep(0., .8, fromTop)); rn = bump(n, tu, tv, b); }
else if (ty < 13.) {
  float sx = dot(v, tu), sy = v.y; float into = max(.06, -dot(v, n)); vec2 s = max(vS, vec2(.05)); q = clamp(q, vec2(0.), s); float dep = ty > 10.5 && ty < 11.5 ? 1.15 : ty < 8.5 ? .11 : ty < 9.5 ? .16 : ty < 10.5 ? .22 : .10; vec2 e = q + vec2(sx, sy) / into * dep;   // point on the recessed plane
  bool rev = e.x < 0. || e.y < 0. || e.x > s.x || e.y > s.y; float seed = vK.y + vK.z * 3.1; float r1 = hash3(vec3(seed, 4., 1.)), r2 = hash3(vec3(seed, 8., 2.)), r3 = hash3(vec3(seed, 15., 3.));
  vec3 frame = r3 < .45 ? vec3(.62, .63, .64) : r3 < .7 ? vec3(.13, .12, .115) : r3 < .88 ? vec3(.30, .21, .15) : vec3(.82);
  if (rev) { float tx = sx > 0. ? (s.x - q.x) / max(sx, 1e-4) : -q.x / min(sx, -1e-4), tyy = sy > 0. ? (s.y - q.y) / max(sy, 1e-4) : -q.y / min(sy, -1e-4); float t = min(tx, tyy); float z = t * into / dep; ao = mix(.95, .42, z); rn = tx < tyy ? -sign(sx) * tu : vec3(0., -sign(sy), 0.); alb = base * .92; if (tyy < tx && sy > 0.) ao *= .55; if (dep < 1.) { alb = mix(alb, frame, .35); } sh *= (1. - smoothstep(.3, 1., z)) * .7 + .1; }
  else {
    float edge = min(min(e.x, s.x - e.x), min(e.y, s.y - e.y)); ao = mix(.55, 1., smoothstep(0., .10 + dep * .25, s.y - e.y)) * mix(.8, 1., smoothstep(0., .1, edge)); float glass = 1.; vec2 g = e, gs = s;
    if (ty > 11.5) { float y = e.y / .085; alb = mix(frame, vec3(.62, .64, .63), .6) * (.84 + .16 * mix(.5, sin(y * 6.2832), 1. - smoothstep(.2, .7, fwidth(y)))); alb *= .82 + .36 * texture2D(uGrain, e * .37 + r1).r; glass = 0.; gloss = .2; }
    else {
      float fr = 0.;
      if (ty < 8.5) { float k = max(1., floor(s.x / (s.y > 1.6 ? 1.05 : .95) + .5)); float w = s.x / k, c = fract(e.x / w), f = max(fwidth(e.x / w), 1e-4); fr = 1. - bx(e, s * .5, s * .5 - .045); float m = 1. - smoothstep(.026 / w, .026 / w + f, min(c, 1. - c)); if (k > 1.5) fr = max(fr, m); if (s.y > 1.7) fr = max(fr, 1. - smoothstep(.02, .02 + fwidth(e.y), abs(e.y - s.y * .72))); g = vec2(e.x, e.y); }
      else if (ty < 9.5) { bool dbl = s.x > 1.4; float w = dbl ? s.x * .5 : s.x; float cx = mod(e.x, w); vec2 p = vec2(cx, e.y); float pane = dbl ? bx(p, vec2(w * .5, s.y * .5), vec2(w * .5 - .07, s.y * .5 - .08)) : bx(p, vec2(w * (r1 < .5 ? .78 : .5), s.y * .55), vec2(r1 < .5 ? .07 : .17, s.y * .33)); fr = 1. - pane; vec3 dc = r2 < .35 ? vec3(.24, .13, .075) : r2 < .6 ? vec3(.10, .095, .09) : r2 < .8 ? vec3(.42, .30, .19) : vec3(.40, .42, .44); if (dbl) dc = vec3(.30, .31, .32); frame = dc * (dbl ? 1. : .8 + .4 * texture2D(uGrain, e * vec2(6., .5) + r1).r); float hd = bx(p, vec2(dbl ? (e.x < w ? w - .1 : .1) : w * .12, 1.02), vec2(.014, dbl ? .3 : .13)); frame = mix(frame, vec3(.7), hd); }
      else if (ty < 10.5) { float k = max(2., floor(s.x / 1.25 + .5)), w = s.x / k, c = fract(e.x / w), f = max(fwidth(e.x / w), 1e-4); fr = 1. - smoothstep(.03 / w, .03 / w + f, min(c, 1. - c)); fr = max(fr, 1. - bx(e, s * .5, s * .5 - vec2(.05, .06))); fr = max(fr, 1. - smoothstep(.025, .025 + fwidth(e.y), abs(e.y - min(2.1, s.y - .3)))); fr = max(fr, step(e.y, .16) * step(1., floor(e.x / w + .001)) ); }
      else { float w = 3.2; float c = e.x / w; vec2 p = vec2(fract(c) * w, e.y); float hw = min(1.25, w * .4); vec2 pc = vec2(w * .5, s.y * .5 - .08), ph = vec2(hw, s.y * .5 - .1); float pane = bx(p, pc, ph); float m = 1. - smoothstep(.028, .028 + fwidth(p.x), abs(p.x - w * .5)); fr = max(1. - pane, m); frame = mix(base * .8, frame, step(.001, pane)); seed += floor(c) * 7.; r1 = hash3(vec3(seed, 4., 1.)); r2 = hash3(vec3(seed, 8., 2.)); g = p - vec2(w * .5 - hw, 0.); gs = vec2(hw * 2., s.y); ao *= .62; sh *= smoothstep(.2, .9, 1. - e.y / s.y) * .6; }
      glass = 1. - clamp(fr, 0., 1.); alb = frame; gloss = .3;
    }
    if (glass > 0.) {
      vec3 d = vec3(sx, sy, into); float em; float hrs = step(.45, r2) * smoothstep(.15, .6, uNight); if (ty > 9.5 && ty < 10.5) hrs = step(.35, r2) * .9; 
#ifdef LOWQ
      em = 0.; vec3 in_ = vec3(.10, .095, .09) * uSky + vec3(1., .7, .4) * hrs * uNight * .5;
#else
      vec3 in_ = dist < 90. ? room(g, d, gs, seed, hrs, em) : vec3(.10, .095, .09) * uSky + vec3(1., .7, .4) * hrs * uNight * .5;
#endif

      float cu = r1; if (ty < 9. || ty > 10.5) { // curtains and blinds
        float op = cu < .30 ? 1. : cu < .72 ? smoothstep(gs.x * .5 * (.35 + cu), gs.x * .5 * (.35 + cu) + .02, abs(g.x - gs.x * .5)) : 0.; float fold = .72 + .28 * sin(g.x * 42. + sin(g.y * 2. + seed) * 1.3) * (1. - smoothstep(.02, .10, fwidth(g.x))); vec3 cc = mix(vec3(.78, .75, .68), mix(vec3(.55, .60, .62), vec3(.62, .52, .42), r3), r2) * fold; if (cu > .16 && cu < .30) { float y = g.y / .05; cc = vec3(.72) * (.8 + .2 * sin(y * 6.28) * (1. - smoothstep(.2, .7, fwidth(y)))); }
        in_ = mix(in_, cc * (uSky * .34 * ao + mix(vec3(1., .66, .36), vec3(.8, .9, 1.), step(.7, r2)) * hrs * uNight * .55), op); }
      else { float glow = hrs * mix(.10, .75, uNight); in_ += vec3(1., .95, .85) * glow * .16; }
      vec3 wn = normalize(n + (tu * (texture2D(uGrain, e * .21 + r1).r - .5) + tv * (texture2D(uGrain, e * .17 + r2).g - .5)) * .035); vec3 rd = reflect(v, wn); float fre = .05 + .95 * pow(clamp(1. + dot(v, wn), 0., 1.), 5.); vec3 env = textureCube(uCube, rd, 1.).rgb; vec3 gc = in_ * vec3(.80, .86, .85) + env * (fre * 1.1 + .06) * mix(1., ao, .5); float ss = pow(max(0., dot(rd, uSun)), 900.) * sh; gc += uSunC * ss * 9.; gc = mix(gc, gc * .6 + vec3(.30, .28, .24) * dot(uSky, vec3(.33)) * .15, smoothstep(.55, .9, texture2D(uGrain, e * .8).b) * .25);
      add = gc * glass; alb *= 1. - glass; } } }
else if (ty < 16.5) { alb *= .9 + .2 * texture2D(uGrain, vWP.xz * .4 + vWP.y * .3).r; gloss = .15; }
else if (ty < 17.5 || ty < 18.5) { vec3 lo = texture2D(uOrtho, (vWP.xz - uOR.xy) * uOR.zw).rgb; if (ty < 17.5) { alb = lo * (.82 + .36 * texture2D(uGrain, vWP.xz * .8).r); } else { float g0, a0; alb = street(lo, vWP.xz, dist, rn, g0, a0); gloss = g0; ao = a0; } }
else if (ty < 19.5) { float x = q.x / .09; float bar = 1. - line(x + .5, .16); if (abs(n.y) < .5 && bar > .5 && q.y > .05 && q.y < vS.y - .05) discard; alb = base * .8; }
else if (ty > 20.5) { vec4 g1 = texture2D(uGrain, vWP.xz * 2.3), g2 = texture2D(uGrain, vWP.xz * .31 + .37); float wear = smoothstep(.22, .42, g2.r * .55 + g1.r * .45); if (wear < .28 && md > .3) discard; alb = vec3(.62, .615, .59) * (.78 + .34 * g1.b) * mix(.6, 1., wear); gloss = .15; }
else { alb = vec3(.70, .69, .65); if (abs(dot(tu, vec3(1., 0., 0.))) >= 0. && vS.x > .6 && abs(n.y) < .5) { float r = length(q - vec2(.27, .29)); float gr = step(r, .235); float ring = sin(r * 190.) * (1. - smoothstep(.003, .02, fwidth(r))); alb = mix(alb, vec3(.10), gr * (.62 + .3 * ring)); alb *= 1. - .35 * line(q.x / .56, .004); } gloss = .2; }
alb = pow(max(alb, 0.), vec3(1.)); float up = smoothstep(.75, .97, n.y); alb *= mix(1., mix(.82, .5, up), uWet);
float nl = max(0., dot(rn, uSun)); nl = min(nl, max(0., dot(n, uSun)) * 4.); vec3 bounce = uSunC * max(0., uSun.y) * .10 * (.5 - .5 * n.y) * vec3(1., .95, .88); vec3 amb = uSky * (.62 + .38 * rn.y) + bounce + vec3(.030, .031, .044) * uNight * (.6 + .4 * n.y);
vec3 col = alb * (uSunC * nl * 1.18 * sh + amb * ao + localLight(vWP, rn)) + add;
if (gloss > 0.) { vec3 h = normalize(uSun - v); col += uSunC * sh * step(0., dot(n, uSun)) * pow(max(0., dot(rn, h)), 60.) * gloss * .5; vec3 rd = reflect(v, rn); col += textureCube(uCube, rd, 4.5).rgb * gloss * (.03 + .5 * pow(clamp(1. + dot(v, rn), 0., 1.), 5.)) * ao; }
if (uWet > .01 && up > .1) { float pud = up * smoothstep(.42, .62, vnoise(vWP.xz * .33) * .7 + vnoise(vWP.xz * 1.7) * .3); vec3 rd = reflect(v, normalize(vec3(0., 1., 0.) + (rn - n) * .15)); float fr = .03 + .97 * pow(clamp(1. + v.y, 0., 1.), 5.); col = mix(col, textureCube(uCube, rd, mix(4., .5, pud)).rgb, uWet * fr * mix(.35 * up, .95, pud)); }
if (isnan(col.x + col.y + col.z) || isinf(col.x + col.y + col.z)) col = base * uSky * .5; outgoingLight = fogMix(max(col, 0.), vWP);
`;
let mat;
export function facadeMaterial() { if (mat) return mat; mat = new T.MeshLambertMaterial({side: T.DoubleSide}); mat.defines = quality.level ? {} : {LOWQ: 1}; mat.onBeforeCompile = s => { Object.assign(s.uniforms, U, F);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\n' + V).replace('#include <beginnormal_vertex>', 'vec3 objectNormal = octN(aN); vWN = objectNormal;').replace('#include <defaultnormal_vertex>', 'vec3 transformedNormal = (viewMatrix * vec4(vWN, 0.)).xyz;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWP = (modelMatrix * vec4(transformed, 1.)).xyz; vT = uv; vM = aM * .01; vS = aS * .01; vK = aT; { float ty_ = floor(aT.x + .5); if (ty_ == 17. || ty_ == 18.) gl_Position.z += 1e-3; else if (ty_ > 7.5 && ty_ < 12.5) gl_Position.z -= 4e-4; else if (ty_ == 21.) gl_Position.z -= 6e-4; }');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\n' + FR).replace('#include <normal_fragment_begin>', 'vec3 normal = vec3(0., 1., 0.); vec3 nonPerturbedNormal = normal;').replace('#include <normal_fragment_maps>', '').replace('#include <opaque_fragment>', MAIN + '\n#include <opaque_fragment>').replace('#include <fog_fragment>', ''); };
  mat.customProgramCacheKey = () => 'facade'; return mat; }
