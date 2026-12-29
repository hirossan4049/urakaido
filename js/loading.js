// posters while the city loads. The movement is all CSS on the compositor, so it stays smooth while the page is busy; pictures come one after the other, the first one at once
(() => {
  const box = document.querySelector('#plates'), SEC = 5.5, L = [
    ['ren', 'west', '九条 蓮', 'ハンコか。得意分野や。'], ['takeshi', 'theater', 'タケシ', 'ボス。ほんまに、大学行くんですか。三十八で。'], ['kito', 'deck', '鬼頭 虎太郎', '先輩！ 俺、これで二年落としました。'], ['misaki', 'morning', 'ミサキ', '卵焼き定食、四百円。'],
    ['toru', 'kana', 'トオル', '席、隣やろ。よろしくな、蓮くん。'], ['haibara', 'nagase', '灰原 敏郎', '始末書を十二枚書きました。全部、手書きで！'], ['', 'plain', '', ''], ['kurose', 'storm', '黒瀬 剛三', '門ごと買うたるんじゃ！']];
  const k = Math.random() * L.length | 0, S = [...L.slice(k), ...L.slice(0, k)].map(([c, b, n, t], i) => { const e = document.createElement('div'); e.className = 'plate'; e.style.setProperty('--d', `${(i - .12) * SEC}s`); e.innerHTML = `<img class="bg" alt="">${c ? '<img class="ch" alt="">' : ''}<div class="scrim"></div>${n ? '<p class="who"><b></b><span></span></p>' : ''}`; if (n) { e.querySelector('b').textContent = n; e.querySelector('span').textContent = t; } box.append(e); return {e, src: [b && `bg_${b}`, c && `ch_${c}`].filter(Boolean)}; });
  box.style.setProperty('--all', `${L.length * SEC}s`); let over = false, i = 0;
  const next = () => { if (over || i >= S.length) return; const {e, src} = S[i++]; Promise.all(src.map((f, j) => new Promise(r => { const m = e.querySelectorAll('img')[j]; m.fetchPriority = 'high'; m.onload = m.onerror = r; m.src = (window.ver || (u => u))(`./loading/${f}.webp`); }))).then(() => { e.classList.add('in'); next(); }); };
  next();
  // a press or → turns the page
  const turn = () => { for (const a of box.getAnimations({subtree: true})) if (a.animationName) { const t = a.currentTime / 1000, d = a.effect.getTiming().delay / 1000, off = SEC * .12; a.currentTime = ((Math.floor((t + off) / SEC + 1e-4) + 1) * SEC - off) * 1000; } };
  const press = e => { if (e.type === 'keydown' ? /^(ArrowRight|Space|Enter)$/.test(e.code) && !e.repeat : !e.target.closest('button,a')) turn(); };
  addEventListener('pointerdown', press); addEventListener('keydown', press);
  window.platesDone = () => { if (over) return; over = true; removeEventListener('pointerdown', press); removeEventListener('keydown', press); box.classList.add('off'); setTimeout(() => box.remove(), 1600); };
})();
