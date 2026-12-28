// rebuilt architecture: clean walls, real openings with depth, rooms behind glass. Shares the city's sun, fog, lamps and rain.
import * as T from 'three';
import {U, COMMON, quality} from './gfx.js';
export const F = {uAtlas: {value: null}, uOrtho: {value: null}, uCls: {value: null}, uOR: {value: new T.Vector4(0, 0, 1, 1)}};
// hi-res surfaces that a drone photo cannot hold. Shared by walls and by the scanned ground.
export const DETAIL = /* glsl */`
uniform sampler2D uOrtho, uCls; uniform vec4 uOR; // uDet comes with the host shader
float fw1(float x){ return max(fwidth(x), 1e-4); }
float line(float x, float w){ float f = fw1(x), d = abs(fract(x - .5) - .5); return (1. - smoothstep(w, w + f * 1.2, d)) * clamp(w * 3. / f, 0., 1.); }   // anti-aliased joint, fades out instead of shimmering
vec3 bump(vec3 n, vec3 t, vec3 b, vec2 g){ return normalize(n - t * g.x - b * g.y); }
float lum_(vec3 c){ return dot(c, vec3(.3, .6, .1)); }
// street surface: returns albedo, writes normal, gloss, contact shadow. Colours come from the plan photo, but only its brightness and a trace of its tint: shade and colour bleeding must not end up as washes on the road
vec3 street(vec3 photo, vec2 p, float dist, inout vec3 n, out float gloss, out float ao){
  vec2 uv = (p - uOR.xy) * uOR.zw, ex = vec2(.3 * uOR.z, 0.), ez = vec2(0., .3 * uOR.w); vec4 k = texture2D(uCls, uv), kx = texture2D(uCls, uv + ex), kz = texture2D(uCls, uv + ez); float f = max(length(fwidth(p)) * .7, 1e-3);
  vec2 ga = vec2(kx.r - k.r, kz.r - k.r) / .3, gg = vec2(kx.g - k.g, kz.g - k.g) / .3; float la = length(ga), lg = length(gg), sa = (k.r - .5) / max(la, .22), sg = (k.g - .5) / max(lg, .22), wd = k.b * 2.55;   // distance to the edge of the asphalt and of the planting, m
  vec2 px = dFdx(p), py_ = dFdy(p);
  vec3 soft_ = texture2D(uOrtho, uv, 2.).rgb, wide = texture2D(uOrtho, uv, 4.).rgb, vast = textureLod(uOrtho, uv, 6.6).rgb; float mw = max(wide.r, max(wide.g, wide.b)), warm = smoothstep(.24, .42, (wide.r - wide.b) / (mw + .01)) * smoothstep(.15, .19, (vast.r - vast.b) / (max(vast.r, vast.b) + .01)) * smoothstep(.02, .05, mw), nr = 1. - smoothstep(9., 34., dist), md = 1. - smoothstep(30., 110., dist);
  float gr = smoothstep(-f, f, sg), as = smoothstep(-f, f, sa) * (1. - warm); float l0 = lum_(soft_), l1 = lum_(photo), mx = max(photo.r, max(photo.g, photo.b)), sat = (mx - min(photo.r, min(photo.g, photo.b))) / (mx + .02); ao = mix(.52, 1., smoothstep(0., 1.1, wd)); float tone = clamp((l0 + .05) / .17, .72, 1.4);
  vec4 g1 = texture2D(uGrain, p * 2.3), g2 = texture2D(uGrain, p * .31 + .37), g3 = texture2D(uGrain, p * .047), d1 = texture2D(uDet, p * 1.05);
  // asphalt: stones, wear, repaired trenches with a sealed edge
  float ptk = 0., iron = 0.; float ag = mix(1., (.70 + .60 * d1.b), nr) * (.90 + .20 * g3.r) * mix(1., .90 + .20 * g1.g, md); vec3 a = vec3(.150, .150, .152) * mix(1., tone, .45) * ag;
  { { vec2 c = floor(p / vec2(11., 7.)), q = p - c * vec2(11., 7.); float h = hash3(vec3(c, 21.)); vec2 z = vec2(.8 + 4. * hash3(vec3(c, 22.)), .5 + 1.6 * hash3(vec3(c, 23.))), o = vec2(5.5, 3.5) + (vec2(hash3(vec3(c, 24.)), hash3(vec3(c, 25.))) - .5) * 1.4; vec2 d = abs(q - o) - z; float e = max(d.x, d.y); if (h < .20) { a *= mix(1., .80, (1. - smoothstep(-f, f, e)) * md); a *= 1. - .45 * (1. - smoothstep(.012, .03 + f, abs(e))) * md; } }
  // paint in the photo becomes thermoplastic with a clear edge, white or the orange of centre lines
  { float broad = smoothstep(.035, .085, lum_(texture2D(uOrtho, uv, 1.5).rgb) - lum_(wide)); /* thin lines are drawn from geometry; only big signs, stop bars and crossings come from the photo */ float in_ = broad * smoothstep(.3, .7, sa) * smoothstep(.8, 1.4, wd), wear = smoothstep(.14, .34, g2.r * .6 + g1.r * .4), pt = smoothstep(.15, .20, l1 - l0) * smoothstep(.36, .46, l1) * (1. - smoothstep(.16, .30, sat)) * in_, py = smoothstep(.34, .46, (photo.r - photo.b) / (mx + .02)) * smoothstep(.13, .20, mx) * smoothstep(.05, .10, mx - max(soft_.r, wide.r)) * step(photo.g, photo.r) * in_; a = mix(a, vec3(.62, .615, .59) * (.86 + .2 * g1.b), pt * (.4 + .6 * wear)); a = mix(a, vec3(.60, .33, .07) * (.86 + .2 * g1.b), py * (1. - pt) * (.4 + .6 * wear)); ptk = pt; }
  // cast-iron covers
  { vec2 c = floor(p / 19.), o = (vec2(hash3(vec3(c, 31.)), hash3(vec3(c, 32.))) * .7 + .15) * 19.; vec2 q = p - c * 19. - o; float r = length(q); if (r < .5 && hash3(vec3(c, 33.)) < .6) { float in2 = (1. - smoothstep(.31 - f, .31 + f, r)) * step(.8, wd) * step(.7, sa); vec2 t = fract(vec2(q.x + q.y, q.x - q.y) * 11.) - .5; float pat = smoothstep(.28, .36, max(abs(t.x), abs(t.y))) * nr; iron = in2; a = mix(a, vec3(.085, .083, .08) * (1. + .9 * pat) * (.8 + .4 * g1.r), in2); a *= 1. - .55 * (1. - smoothstep(.006, .016 + f, abs(r - .31))) * step(.8, wd) * step(.7, sa); } } }
  // paving: slabs in running bond, brick where the photo is warm
  vec3 b = vec3(0.); if (as < 1. && gr < 1.) { vec2 q = p * mix(vec2(1.6667, 3.3333), vec2(5., 10.), step(.5, warm)); q.x += .5 * step(1., mod(q.y, 2.)); vec2 id = floor(q); float jt = max(line(q.x, .010), line(q.y, .020)), hs = hash3(vec3(id, 3.)); vec3 tint = mix(vec3(1.), wide / (lum_(wide) + .01), mix(.18, .85, warm)); b = mix(vec3(.30), vec3(.21), warm) * tint * mix(1., tone, .5) * mix(1., .90 + .20 * hs, md) * mix(1., .84 + .32 * g1.r, .6 * nr); b *= 1. - .42 * jt * md; }
  // lawn and soil: the photo says how green and how bright, never the exact hue
  vec3 g = vec3(0.); if (gr > 0.) { float green = smoothstep(-.02, .10, (photo.g - photo.r) / (mx + .02) + .4 * ((soft_.g - soft_.r) / (max(soft_.r, soft_.g) + .02))), gl = clamp(mix(l1, l0, .6) * 1.25, .035, .13); float bl = .5; if (nr > 0.) bl = textureGrad(uGrain, p * vec2(13., 4.) + g1.r * .3, px * vec2(13., 4.), py_ * vec2(13., 4.)).r * .6 + textureGrad(uGrain, p * vec2(5., 15.), px * vec2(5., 15.), py_ * vec2(5., 15.)).g * .4; g = gl * mix(vec3(1.32, 1.02, .66), vec3(.80, 1.16, .34) * (.92 + .16 * g2.b), green) * 1.15; g *= mix(1., .35 + 1.35 * bl, .8 * nr) * mix(1., .72 + .56 * g1.r, .8 * md); }
  vec3 o = mix(b, a, as), cc = vec3(.33, .325, .31) * (.84 + .3 * g2.r) * mix(1., .82 + .36 * d1.a, nr);
  // concrete channel along the walls of a street; kerb stones where asphalt meets paving, a low edging around planting
  float dr = (1. - smoothstep(.36 - f, .36 + f, wd)) * smoothstep(-.6, -.2, sa) * (1. - warm); o = mix(o, cc, dr * md); o *= 1. - .5 * (1. - smoothstep(.004, .02 + f, abs(wd - .37))) * md * step(.0, sa) * (1. - warm);
  float al = abs(ga.x) > abs(ga.y) ? p.y : p.x, kb = smoothstep(-.17 - f, -.17 + f, sa) * (1. - smoothstep(-f, f, sa)) * smoothstep(.45, .8, la) * smoothstep(.5, .8, wd) * (1. - gr) * md; o = mix(o, cc * 1.18 * (1. - .4 * line(al / .6, .008)), kb); o *= 1. - .45 * (1. - smoothstep(.0, .05 + f, abs(sa - .02))) * smoothstep(.45, .8, la) * smoothstep(.5, .8, wd) * md;
  o = mix(o, g, gr); float ap = abs(gg.x) > abs(gg.y) ? p.y : p.x, pe = smoothstep(-.13 - f, -.13 + f, sg) * (1. - smoothstep(-f, f, sg)) * smoothstep(.45, .8, lg) * md; o = mix(o, cc * 1.1 * (1. - .4 * line(ap / .6, .008)), pe); ao *= 1. - .35 * (1. - smoothstep(0., .22, sg)) * step(0., sg) * smoothstep(.45, .8, lg) * md;
  vec2 dn = (d1.rg - .5) * .5 * nr * as * (1. - gr) * (1. - ptk) + (vec2(g1.r, g1.b) - .5) * (.10 + .5 * gr) * nr; n = normalize(n + vec3(dn.x, 0., dn.y)); gloss = (as * .45 + (1. - as) * .25 + iron * .8) * (1. - gr); return o; }
`;
const V = /* glsl */`
attribute float aN; attribute vec2 aM, aS; attribute vec4 aT; varying vec3 vWP, vWN; varying vec2 vT, vM; flat varying vec2 vS; flat varying vec4 vK;
vec3 octN(float w){ w = floor(w * 65535. + .5); float a = mod(w, 256.), b = floor(w / 256.); a = (a > 127. ? a - 256. : a) / 127.; b = (b > 127. ? b - 256. : b) / 127.; vec3 n = vec3(a, 1. - abs(a) - abs(b), b); if (n.y < 0.) n.xz = (1. - abs(n.zx)) * vec2(n.x < 0. ? -1. : 1., n.z < 0. ? -1. : 1.); return normalize(n); }`;
const FR = /* glsl */`
varying vec3 vWP, vWN; varying vec2 vT, vM; flat varying vec2 vS; flat varying vec4 vK; uniform sampler2D uGrain, uAtlas, uDet; uniform samplerCube uCube; uniform float uFade;
${COMMON} ${DETAIL}
float bx(vec2 p, vec2 c, vec2 h){ vec2 d = abs(p - c) - h, f = max(fwidth(p), vec2(1e-4)); vec2 a = 1. - smoothstep(-f * .5, f * .5, d); return a.x * a.y; }
// a furnished room seen through the glass; e = where the ray enters (m), d = direction (z into the building)
vec3 room(vec2 e, vec3 d, vec2 s, float seed, float lit, out float em){
  vec3 b = vec3(max(3.2, s.x + 1.2), 2.6, 4.2); vec3 o = vec3(e.x + (b.x - s.x) * .5, e.y + .8, 0.); if (s.y > 2.) o.y = e.y; vec3 iv = 1. / (abs(d) + 1e-4); vec3 t3 = vec3(d.x > 0. ? (b.x - o.x) : o.x, d.y > 0. ? (b.y - o.y) : o.y, b.z) * iv; float t = min(t3.x, min(t3.y, t3.z)); vec3 h = o + d * t;
  float r1 = hash3(vec3(seed, 1., 5.)), r2 = hash3(vec3(seed, 2., 9.)); vec3 wall = mix(vec3(.62, .58, .52), vec3(.55, .6, .62), r1); vec3 c = wall; if (t == t3.y) c = d.y > 0. ? vec3(.75) : mix(vec3(.30, .20, .13), vec3(.4, .38, .35), r2); else if (t == t3.z) { c *= .9; float sh = step(.12, fract(h.y * 2.4)) * step(h.x, b.x * (.3 + .4 * r1)) * step(h.y, 1.9); c = mix(c, vec3(.35, .24, .16) * (.4 + 1.2 * hash3(vec3(floor(h.xy * vec2(9., 2.4)), seed))), sh * step(.4, r2)); }
  float fall = exp(-h.z * .42); em = lit * (.55 + .45 * (1. - smoothstep(.4, 2.4, distance(h, vec3(b.x * .5, b.y, b.z * .5))))); vec3 warm = mix(vec3(1., .66, .34), vec3(.86, .93, 1.), step(.62, r2)); return c * (uSky * .26 * fall * (1. - uNight * .7) + warm * em * mix(.12, 1.05, uNight)); }
`;
const MAIN = /* glsl */`

#ifdef HOLES
{ float dz = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))); if (uFade < 1. && dz > uFade) discard; float ct = cut(vWP); if (ct > .02 && ct > dz) discard; }
#endif
vec3 n = normalize(vWN), v = vWP - uEye; float dist = length(v); v /= dist; if (dot(n, v) > 0.) n = -n; float sh = sunVis(vWP, n); float ty = floor(vK.x + .5), sd = vK.y / 255.; float nr = 1. - smoothstep(12., 45., dist), md = 1. - smoothstep(60., 190., dist);
vec3 tu = abs(n.y) > .7 ? vec3(1., 0., 0.) : normalize(cross(vec3(0., 1., 0.), n)), tv = cross(n, tu); vec3 base = texture2D(uAtlas, vT).rgb, alb = base, add = vec3(0.); float gloss = .0, ao = 1., refl = 0.; vec3 rn = n; vec2 q = vM;
float gy = vWP.y - (texture2D(uLamp, (vWP.xz - uLampR.xy) * uLampR.zw).a * 63.75 + uGY); base = base * 1.5 / (1. + .5 * base); alb = base;   // the atlas holds paint as a camera exposed it: a white wall sits below white
if (ty < 7.5 || (ty > 12.5 && ty < 13.5)) {
  bool pane = ty > 12.5; vec4 g1 = texture2D(uGrain, q * .9), g2 = texture2D(uGrain, q * .13 + sd), g3 = texture2D(uGrain, q * vec2(.9, .05) + sd * 3.), d1 = texture2D(uDet, q * .9 + sd); vec2 b = vec2(0.); alb *= mix(1., .95 + .10 * g2.r, .8); float far_ = 1. - smoothstep(14., 60., dist);
  if (pane) { gloss = .3; float r1 = hash3(vec3(vK.y, 4., 1.)); add = mix(vec3(1., .66, .36), vec3(.82, .92, 1.), step(.72, r1)) * step(.52, hash3(vec3(vK.y, 8., vK.z))) * uNight * (.10 + .55 * lum_(base)); }
  else if (ty < .5) { bool cast_ = sd > .55; vec2 z = cast_ ? vec2(1.8, .9) : vec2(3.6, 3.); float j = max(line(q.x / z.x, .006 / z.x), line(q.y / z.y, .006 / z.y)); alb *= (1. - .22 * j * md) * mix(1., .94 + .12 * d1.a, nr); if (cast_) { vec2 h = abs(fract(q / z) - vec2(.17, .5)) * z; alb *= 1. - .4 * (1. - smoothstep(.012, .02, length(h))) * nr; } b = (g1.rg - .5) * .08 * nr; }
  else if (ty < 1.5) { vec2 z = sd > .5 ? vec2(.235, .068) : vec2(.10, .05); vec2 t = q / z; if (sd > .5) t.x += .5 * step(1., mod(t.y, 2.)); float j = max(line(t.x, .004 / z.x), line(t.y, .004 / z.y)), r = hash3(vec3(floor(t), sd * 40.)); alb *= mix(1., .93 + .14 * r, far_); alb = mix(alb, mix(alb, vec3(lum_(alb)), .4) * .84, j * nr); b = (vec2(r, fract(r * 7.)) - .5) * .05 * nr; gloss = .22; }
  else if (ty < 2.5) { if (sd < .55) { float y = q.y / .182, f = fract(y), j = line(y, .035); alb *= mix(1., (1. - .30 * j) * (.97 + .05 * f), md); b.y = (.13 * smoothstep(.88, 1., f) - .07 * (1. - smoothstep(0., .1, f))) * md * nr; } else { vec2 t = q / vec2(.30, .114); t.x += .5 * step(1., mod(t.y, 2.)); float j = max(line(t.x, .014), line(t.y, .036)); alb *= 1. - .13 * j * nr; b = (vec2(hash3(vec3(floor(t), 4.)), hash3(vec3(floor(t), 9.))) - .5) * .07 * nr; alb *= 1. - .22 * line(q.y / .456, .010) * md; }
    alb *= 1. - .25 * line(q.x / 3.03, .0025) * nr; alb *= mix(1., .96 + .08 * g1.g, nr); }
  else if (ty < 3.5) { alb *= mix(1., .92 + .16 * d1.a, nr); b = (d1.rg - .5) * .20 * nr + (g1.rg - .5) * .06 * nr; }
  else { float x = q.x / .076, k = 1. - smoothstep(.2, .7, fwidth(x)), y = x * 6.2832; b.x = -sin(y) * .45 * k; alb *= mix(1., .90 + .10 * cos(y), k); alb *= 1. - .3 * line(q.y / 1.82, .005) * nr; float rust = smoothstep(.70, .92, g2.b * .7 + g3.r * .3); alb = mix(alb, vec3(.26, .15, .09), rust * .3); gloss = .25; }
  // weather: faint rain streaks under the top edge, splash at the foot, a concrete footing under rendered and boarded houses
  float fromTop = vS.y - q.y; if (!pane) { alb *= 1. - .13 * smoothstep(.5, .8, g3.g) * exp(-max(0., fromTop) * .35) * md; if (vK.z > .5) { if (ty > 1.5 && ty < 3.5) { float ft = 1. - smoothstep(.30, .30 + fw1(q.y), q.y); alb = mix(alb, vec3(.30, .295, .285) * (.9 + .2 * d1.a), ft * md); alb *= 1. - .45 * (1. - smoothstep(.006, .022 + fw1(q.y), abs(q.y - .31))) * md; } alb = mix(alb, alb * vec3(.76, .74, .69), .55 * exp(-max(0., q.y) * 3.) * (.5 + g1.b)); ao = mix(.62, 1., smoothstep(0., 1.1, q.y)); } ao *= mix(.70, 1., smoothstep(0., .7, fromTop)); }
  rn = bump(n, tu, tv, b); }
else if (ty < 13.) {
  float sx = dot(v, tu), sy = v.y; float into = max(.06, -dot(v, n)); vec2 s = max(vS, vec2(.05)); q = clamp(q, vec2(0.), s); float dep = ty > 10.5 && ty < 11.5 ? 1.15 : ty < 8.5 ? .11 : ty < 9.5 ? .16 : ty < 10.5 ? .22 : .10; vec2 e = q + vec2(sx, sy) / into * dep;   // point on the recessed plane
  bool rev = e.x < 0. || e.y < 0. || e.x > s.x || e.y > s.y; float seed = vK.y + vK.z * 3.1; float r1 = hash3(vec3(seed, 4., 1.)), r2 = hash3(vec3(seed, 8., 2.)), r3 = hash3(vec3(seed, 15., 3.));
  vec3 frame = r3 < .45 ? vec3(.62, .63, .64) : r3 < .74 ? vec3(.10, .095, .09) : r3 < .86 ? vec3(.17, .13, .105) : vec3(.80);
  if (rev) { float tx = sx > 0. ? (s.x - q.x) / max(sx, 1e-4) : -q.x / min(sx, -1e-4), tyy = sy > 0. ? (s.y - q.y) / max(sy, 1e-4) : -q.y / min(sy, -1e-4); float t = min(tx, tyy); float z = t * into / dep; ao = mix(.95, .42, z); rn = tx < tyy ? -sign(sx) * tu : vec3(0., -sign(sy), 0.); alb = base * .92; if (tyy < tx && sy > 0.) ao *= .55; if (dep < 1.) { alb = mix(alb, frame, .35); } sh *= (1. - smoothstep(.3, 1., z)) * .7 + .1; }
  else {
    float edge = min(min(e.x, s.x - e.x), min(e.y, s.y - e.y)); ao = mix(.55, 1., smoothstep(0., .10 + dep * .25, s.y - e.y)) * mix(.8, 1., smoothstep(0., .1, edge)); float glass = 1.; vec2 g = e, gs = s;
    if (ty > 11.5) { float y = e.y / .085; alb = mix(frame, vec3(.62, .64, .63), .6) * (.84 + .16 * mix(.5, sin(y * 6.2832), 1. - smoothstep(.2, .7, fwidth(y)))); alb *= .92 + .16 * texture2D(uGrain, e * .37 + r1).r; glass = 0.; gloss = .2; }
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
      float rf = smoothstep(55., 90., dist); vec3 in_ = vec3(.10, .095, .09) * uSky + vec3(1., .68, .38) * hrs * uNight * .42; if (rf < 1.) in_ = mix(room(g, d, gs, seed, hrs, em), in_, rf);
#endif

      float cu = r1; if (ty < 9. || ty > 10.5) { // curtains and blinds
        float op = cu < .30 ? 1. : cu < .72 ? smoothstep(gs.x * .5 * (.35 + cu), gs.x * .5 * (.35 + cu) + .02, abs(g.x - gs.x * .5)) : 0.; float fold = .72 + .28 * sin(g.x * 42. + sin(g.y * 2. + seed) * 1.3) * (1. - smoothstep(.02, .10, fwidth(g.x))); vec3 cc = mix(vec3(.78, .75, .68), mix(vec3(.55, .60, .62), vec3(.62, .52, .42), r3), r2) * fold; if (cu > .16 && cu < .30) { float y = g.y / .05; cc = vec3(.72) * (.8 + .2 * sin(y * 6.28) * (1. - smoothstep(.2, .7, fwidth(y)))); }
        in_ = mix(in_, cc * (uSky * .34 * ao + mix(vec3(1., .66, .36), vec3(.8, .9, 1.), step(.7, r2)) * hrs * uNight * .55), op); }
      else { float glow = hrs * mix(.10, .75, uNight); in_ += vec3(1., .95, .85) * glow * .16; }
      float pid = floor(g.x / max(.4, gs.x * .5)); vec3 wn = normalize(n + (tu * (hash3(vec3(seed, pid, 3.)) - .5) + tv * (hash3(vec3(seed, pid, 6.)) - .5)) * .02 + (tu * (texture2D(uGrain, e * .045 + r1).r - .5) + tv * (texture2D(uGrain, e * .04 + r2).g - .5)) * .02 * nr); vec3 rd = reflect(v, wn); float fre = .045 + .955 * pow(clamp(1. + dot(v, wn), 0., 1.), 5.);   // every pane sits a little differently in its frame
      vec3 env = mix(textureCube(uCube, rd, 1.6).rgb, horizon(rd), .25 + .5 * smoothstep(40., 120., dist)); vec3 gc = in_ * vec3(.80, .86, .85) * (1. - fre) + env * (fre + .03) * mix(1., ao, .5); float ss = pow(max(0., dot(rd, uSun)), 900.) * sh; gc += uSunC * ss * 9.;
      add = gc * glass; alb *= 1. - glass; } } }
else if (ty < 16.5) { alb *= .95 + .10 * texture2D(uGrain, vWP.xz * .4 + vWP.y * .3).r; gloss = .15; }
else if (ty < 17.5 || ty < 18.5) { vec3 lo = texture2D(uOrtho, (vWP.xz - uOR.xy) * uOR.zw).rgb; if (ty < 17.5) { alb = lo * (.82 + .36 * texture2D(uGrain, vWP.xz * .8).r); } else { float g0, a0; alb = street(lo, vWP.xz, dist, rn, g0, a0); gloss = g0; ao = a0; } }

#ifdef HOLES
else if (ty < 19.5) { float x = q.x / .09; float bar = 1. - line(x + .5, .16); if (abs(n.y) < .5 && bar > .5 && q.y > .05 && q.y < vS.y - .05) discard; alb = base * .8; }
else if (ty > 20.5) { vec4 g1 = texture2D(uGrain, vWP.xz * 2.3), g2 = texture2D(uGrain, vWP.xz * .31 + .37); float wear = smoothstep(.22, .42, g2.r * .55 + g1.r * .45); if (wear < .28 && md > .3) discard; alb = vec3(.64, .635, .61) * (.86 + .2 * g1.b) * mix(.7, 1., wear); gloss = .15; }

#endif
else { alb = vec3(.70, .69, .65); if (abs(dot(tu, vec3(1., 0., 0.))) >= 0. && vS.x > .6 && abs(n.y) < .5) { float r = length(q - vec2(.27, .29)); float gr = step(r, .235); float ring = sin(r * 190.) * (1. - smoothstep(.003, .02, fwidth(r))); alb = mix(alb, vec3(.10), gr * (.62 + .3 * ring)); alb *= 1. - .35 * line(q.x / .56, .004); } gloss = .2; }
alb = pow(max(alb, 0.), vec3(1.)); float up = smoothstep(.75, .97, n.y); alb *= mix(1., mix(.82, .5, up), uWet);
float nl = max(0., dot(rn, uSun)); nl = min(nl, max(0., dot(n, uSun)) * 4.); vec3 amb = uSky * (.66 + .34 * rn.y) + uSunC * max(uSun.y, 0.) * (1. - uNight) * .11 * (1. - .75 * n.y) + vec3(.030, .031, .044) * uNight * (.6 + .4 * n.y);
vec3 col = alb * (uSunC * nl * sh + amb * ao + localLight(vWP, rn)) + add;
if (gloss > 0.) { vec3 h = normalize(uSun - v); col += uSunC * sh * step(0., dot(n, uSun)) * pow(max(0., dot(rn, h)), 60.) * gloss * .5; vec3 rd = reflect(v, rn); col += textureCube(uCube, rd, 4.5).rgb * gloss * (.03 + .5 * pow(clamp(1. + dot(v, rn), 0., 1.), 5.)) * ao; }
if (uWet > .01 && up > .1) { float pud = up * smoothstep(.42, .62, vnoise(vWP.xz * .33) * .7 + vnoise(vWP.xz * 1.7) * .3); vec3 rd = reflect(v, normalize(vec3(0., 1., 0.) + (rn - n) * .15)); float fr = .03 + .97 * pow(clamp(1. + v.y, 0., 1.), 5.); col = mix(col, textureCube(uCube, rd, mix(4., .5, pud)).rgb, uWet * fr * mix(.35 * up, .95, pud)); }
if (isnan(col.x + col.y + col.z) || isinf(col.x + col.y + col.z)) col = base * uSky * .5; outgoingLight = fogMix(max(col, 0.), vWP);
`;
// One program for everything makes each pixel pay for the registers of the most expensive branch. Walls, openings and the rest get one of their own; the variant with holes keeps all
const cutAt = (s, k) => { const i = s.indexOf(k); if (i < 0) throw Error('facade.js: ' + k); return [s.slice(0, i), s.slice(i)]; };
const PARTS = (() => { const [a, r0] = cutAt(MAIN, 'if (ty < 7.5 || (ty > 12.5'), [wall, r1] = cutAt(r0, 'else if (ty < 13.) {'), [open, r2] = cutAt(r1, 'else if (ty < 16.5) {'), [rest, tail] = cutAt(r2, 'alb = pow(max(alb'); return [a + wall + tail, a + open.slice(5) + tail, a + rest.slice(5) + tail, MAIN]; })();
export const partOf = k => k < 7.5 || k === 13 ? 0 : k < 13 ? 1 : k === 19 || k === 21 ? 3 : 2;
// F = {uAtlas, uOrtho, uCls, uOR} of one sector, or the shared set of the old map format
// A shader that can discard costs an Apple GPU its hidden-surface removal: only the part with holes (rails, worn paint) and sectors that fade or are cut away use that variant
export function facadeMaterial(F_ = F, holes = false, part = 3) { const mat = new T.MeshLambertMaterial({side: T.DoubleSide}); mat.userData.F = F_; mat.userData.fade = {value: 1}; mat.defines = {...(quality.level ? {} : {LOWQ: 1}), ...(holes && {HOLES: 1})}; mat.userData.holes = () => { const m = facadeMaterial(F_, true); m.userData.fade = mat.userData.fade; return m; }; mat.onBeforeCompile = s => { Object.assign(s.uniforms, U, F_, {uFade: mat.userData.fade});
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\n' + V).replace('#include <beginnormal_vertex>', 'vec3 objectNormal = octN(aN); vWN = objectNormal;').replace('#include <defaultnormal_vertex>', 'vec3 transformedNormal = (viewMatrix * vec4(vWN, 0.)).xyz;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWP = (modelMatrix * vec4(transformed, 1.)).xyz; vT = uv; vM = aM * .01; vS = aS * .01; vK = aT; { float ty_ = floor(aT.x + .5); if (ty_ == 17. || ty_ == 18.) gl_Position.z += 1e-3; else if (ty_ > 7.5 && ty_ < 12.5) gl_Position.z -= 4e-4; else if (ty_ == 21.) gl_Position.z -= 6e-4; }');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\n' + FR).replace('#include <normal_fragment_begin>', 'vec3 normal = vec3(0., 1., 0.); vec3 nonPerturbedNormal = normal;').replace('#include <normal_fragment_maps>', '').replace('#include <opaque_fragment>', PARTS[holes ? 3 : part] + '\n#include <opaque_fragment>').replace('#include <fog_fragment>', ''); };
  mat.customProgramCacheKey = () => 'facade' + (quality.level > 0) + holes + part; return mat; }
