// places high up and good views: roofs of the scan you can stand on, and pictures of the town to collect. Data on top of nav, the map itself is untouched
import {nav} from './nav.js'; import {city} from './city.js'; import {hyp} from './util.js';
/** key: [name, a point on the roof, where you arrive, where the way up is (street level)] */
export const ROOFS = {deck: ['東門前の屋上駐車場', [87, 52], [98, 40], [121, 40]], law: ['C館の屋上', [182, -123], [182, -123], [178, -98]], hall: ['11月ホールの屋上', [64, -121], [66, -124], [121, -120]]};
/** [name, stand here x, z, roof | 0, view: x, z, height over the ground there, looking at x, z, height, angle, what is known about it (sources: README, 物語と場所)] */
export const VIEWS = [
  ['西門と不倒館', -118, -160, 0, [-116, -161, 1.7, -155, -120, 11, 52], '近大通りの突き当たり。創設者の人力車は、この赤レンガの中にある。'],
  ['アカデミックシアター', -98, -62, 0, [-110, -66, 1.7, -60, -62, 9, 52], '自習室は24時間。学生証がないと、扉は開かない。'],
  ['11月ホールの屋上から', 70, -128, 'hall', [70, -128, 1.75, 190, -55, 6, 48], '入学式の日は、保護者の会場になる。'],
  ['C館の屋上から', 180, -126, 'law', [180, -126, 1.75, 60, -55, 2, 46], '法学部の建物。大学は、道をはさんで東と西に分かれている。'],
  ['屋上駐車場の夕日', 80, 42, 'deck', [84, 52, 1.75, 45, -60, 9, 58], '門の外から見る大学は、いつもより少し大きい。'],
  ['記念会館', 450, -88, 0, [450, -90, 1.7, 517, -145, 9, 46], '入学式の会場。白い梁が、屋根を上から吊っている。'],
  ['東大阪アリーナ', 338.8, -798, 0, [336, -799, 1.7, 420, -806, 6, 44], 'この公園の下に、雨水を36,700立方メートルためる池がある。'],
  ['帝キネ橋', -853, -340, 0, [-850, -340, 1.7, -905, -352, 7, 50], '1928年にできた映画撮影所は、二年で焼けた。橋の名だけが残っている。'],
  ['長瀬駅前', -1001, -10, 0, [-1004, -12, 1.7, -945, 16, 9, 50], 'ここから大学まで、歩いて約700メートル。'],
  ['八戸ノ里駅前', 80, -1413, 0, [82, -1409, 1.7, 129, -1475, 7, 50], '高架の駅。大学へは、直行バスで6分。'],
  ['金物町', 537, 731, 0, [534, 733, 1.7, 580, 700, 7, 50], '1967年にできた、日本で最初の卸の団地。道が広いのは、トラックのため。'],
  ['南グラウンド', -22, 139, 0, [-20, 150, 1.7, -30, 20, 16, 52], '校舎の南がわを、いちばん広く見わたせる場所。']];
const sets = {}, at = {};
let all = new Set();
export const roofs = {
  init() { all = new Set(); if (!city.M?.places?.nagase) return; for (const k in ROOFS) { const [, s] = ROOFS[k], S = this.flood(s[0], s[1]); if (S.size < 300) continue; sets[k] = S; for (const i of S) all.add(i); } const main = nav.main; nav.main = i => main(i) || all.has(i); },
  // the level cells around a point, and a rim along every drop: a wall for whoever stands up there, unseen from below because the house is higher than the street anyway
  flood(x, z) { const w = nav.w, s = nav.idx(x, z), S = new Set([s]), q = [s], ok = (i, j) => nav.F[j] & 1 && Math.abs(nav.hgt(i) - nav.hgt(j)) < .3; while (q.length && S.size < 3e4) { const i = q.pop(); for (const d of [1, -1, w, -w]) if (!S.has(i + d) && ok(i, i + d)) { S.add(i + d); q.push(i + d); } } if (S.size >= 3e4) return new Set(); const rim = []; for (const i of S) for (const d of [1, -1, w, -w]) if (!S.has(i + d) && (!(nav.F[i + d] & 1) || nav.hgt(i + d) < nav.hgt(i) - .5)) { rim.push(i); break; } for (const i of rim) { nav.Q[i] += 110; S.delete(i); } return S; },
  has: k => !!sets[k], on(p) { const i = nav.idx(p.x, p.z); if (!all.has(i)) return null; for (const k in sets) if (sets[k].has(i)) return k; return null; },
  name: k => ROOFS[k][0], top: k => at[k + 1] ||= this_(ROOFS[k][2], k), foot: k => at[k] ||= foot(ROOFS[k][3])};
const this_ = ([x, z], k) => { let b = null, bd = 1e9; for (const i of sets[k]) { const X = nav.x0 + (i % nav.w + .5) * nav.c, Z = nav.z0 + ((i / nav.w | 0) + .5) * nav.c, d = hyp(X - x, Z - z); if (d < bd && !nav.push({x: X, z: Z}, .5, nav.hgt(i) + .5)) { bd = d; b = {x: X, z: Z}; } } return b; };
const foot = ([x, z]) => { for (let r = 0; r < 30; r += 1) for (let a = 0; a < 6.28; a += .4) { const X = x + Math.sin(a) * r, Z = z + Math.cos(a) * r, y = nav.y(X, Z); if (nav.main(nav.idx(X, Z)) && !all.has(nav.idx(X, Z)) && !nav.push({x: X, z: Z}, 1, y + .4)) return {x: X, z: Z}; } const e = nav.nearest(nav.walk, x, z); return {x: e.x, z: e.z}; };
