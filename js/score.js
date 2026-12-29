// which piece of music belongs to this moment, and the sounds that live at real places
import {audio} from './audio.js'; import {cine} from './cine.js'; import {brawl} from './brawl.js'; import {peds} from './peds.js'; import {ride} from './ride.js'; import {sky} from './sky.js'; import {city} from './city.js'; import {nav} from './nav.js';
const COMIC = ['eigo', 'keiei', 'hogaku', 'taiiku', 'librarian'], BOSS = {kito: 'metal', toru: 'metal', haibara: 'heavyg', kurose: 'final'};
let walk = 25, stroll = null, turn = 0;
/** A scene may name its own piece ({mus: 'warm'}); otherwise the people in it decide. Pieces: piano warm warm2 comic pizz soft noir dark koto ending */
function scene(g) {
  if (cine.mus !== undefined && cine.mus !== null) return cine.mus || null; const W = (cine.L || []).map(a => a.who), ch = g.missions?.i ?? 0, has = k => W.includes(k);
  if (has('kurose')) return 'dark'; if (W.some(k => COMIC.includes(k))) return 'comic'; if (has('haibara') || W.some(k => /^goon|^mogura/.test(k || ''))) return 'tail'; if (has('misaki')) return 'warm'; if (ch === 6) return 'koto'; if (has('kito') || has('clerk')) return 'pizz'; if (has('haruto')) return 'soft'; if (has('toru')) return 'warm2'; return 'piano';
}
function cue(g, dt) {
  if (g.intro?.st === 1) return 'flight'; if (g.state === 'cut') return cine.on ? scene(g) : g.mm; if (g.state !== 'play') return null; const m = g.missions, w = m?.wait;
  const G = peds.filter(p => p.kind === 'gang' && p.alert && !p.dead && p.D < 60); if (G.length) { const b = G.find(p => BOSS[p.who]); return b ? BOSS[b.who] : (m?.i ?? 0) % 2 ? 'metal' : 'combat'; }
  if (g.racing) return 'race'; if (g.stars >= 2 || w?.chase) return 'chase'; if (w?.tail || w?.stealth) return 'tail'; if (m?.active?.()) return (m.m?.storm || sky.rain > .6) && m.i === 6 ? 'koto' : null;
  // now and then a quiet piece while strolling, never over the radio
  if (g.me.car || ride.on) { stroll = null; walk = Math.max(walk, 12); return null; } walk -= dt; if (walk < 0) { if (stroll) { stroll = null; walk = 75 + Math.random() * 60; } else { stroll = (sky.night > .5 ? ['night', 'jazz3'] : ['warm2', 'night', 'soft'])[turn++ % (sky.night > .5 ? 2 : 3)]; walk = 62; } } return stroll;
}
const P = () => city.M?.places || {}, at = q => q && (Array.isArray(q) ? {x: q[0], z: q[1]} : q);
let spots = null, crow = 20, gust = 14;
/** river, station halls: loops that grow as you come near; crows and gusts now and then */
function places(g, dt) {
  if (!spots) { if (!city.M) return; spots = [['river', {x: -857, z: -348}, 9, .5], ['station', at(P().nagase) || {x: -960, z: 10}, 16, .7], ['station', at(P().yaenosato), 16, .7]].filter(s => s[1] && s[1].x > nav.x0 && s[1].z > nav.z0).map(([n, q, ref, v]) => ({n, x: q.x, y: nav.y(q.x, q.z) + (n === 'river' ? -2 : 4), z: q.z, ref, v})); }
  audio.spots(g.state === 'pause' ? [] : spots); if (g.state !== 'play') return; const c = g.cam.position, r = () => (Math.random() - .5) * 90;
}
export const score = {step(g, dt) { places(g, dt); const c = cue(g, dt); if (c !== g.mm) { g.mm = c; audio.music(c); } }};
