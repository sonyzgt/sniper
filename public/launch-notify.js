// Notifikasi koin berhasil diluncurkan (manual maupun agent): pop-up kaca + bunyi bel "cekring" yang keras.
// Event datang dari server lewat SSE (/api/stream, event "launched"). Bunyi dibuat dengan Web Audio,
// jadi tidak perlu file suara. Browser baru mengizinkan suara setelah ada klik/tombol di halaman.
const VOLUME = 1.0;          // 0–1, sebelum compressor
const SHOW_MS = 15_000;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

document.head.insertAdjacentHTML('beforeend', `<style>
  .ln-stack { position: fixed; top: 84px; right: 20px; z-index: 100; display: flex; flex-direction: column; gap: 10px; width: min(360px, calc(100vw - 32px)); pointer-events: none; }
  .ln { pointer-events: auto; position: relative; display: grid; grid-template-columns: 52px 1fr auto; gap: 12px; align-items: center;
    padding: 14px 14px 14px 14px; border-radius: 20px; border: 1px solid transparent; overflow: hidden;
    background: radial-gradient(120% 90% at 0% 0%, rgb(255 255 255 / .16), transparent 45%) padding-box,
      linear-gradient(135deg, rgb(61 220 151 / .22), rgb(142 162 255 / .14)) padding-box,
      linear-gradient(135deg, rgb(255 255 255 / .7), rgb(255 255 255 / .1) 40%, rgb(61 220 151 / .6)) border-box;
    -webkit-backdrop-filter: blur(16px) saturate(190%); backdrop-filter: blur(16px) saturate(190%);
    box-shadow: inset 2px 2px 1px -1px rgb(255 255 255 / .7), inset 0 0 20px rgb(255 255 255 / .08), 0 18px 50px rgb(0 0 0 / .5), 0 0 40px rgb(61 220 151 / .25);
    animation: lnIn .5s cubic-bezier(.2, 1.4, .4, 1) both; }
  .ln.out { animation: lnOut .3s ease-in forwards; }
  .ln img, .ln .ic { width: 52px; height: 52px; border-radius: 14px; object-fit: cover; display: grid; place-items: center; font-size: 26px;
    background: rgb(255 255 255 / .1); box-shadow: 0 0 0 1px rgb(255 255 255 / .2); animation: lnRing .9s ease-in-out 2; }
  .ln .t { font-size: 11px; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; color: var(--new, #3ddc97); }
  .ln .n { font-weight: 800; font-size: 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ln .n span { color: var(--warn, #ffbe5c); font-weight: 700; font-size: 14px; }
  .ln .s { font-size: 12px; color: var(--muted, #9aa3c0); display: flex; gap: 10px; flex-wrap: wrap; }
  .ln .s a { color: var(--accent, #8ea2ff); font-weight: 600; }
  .ln .x { align-self: start; border: 0; background: transparent; box-shadow: none; color: var(--muted, #9aa3c0); padding: 2px 6px; font-size: 16px; }
  .ln .bar { position: absolute; left: 0; bottom: 0; height: 3px; background: linear-gradient(90deg, #3ddc97, #8ea2ff); animation: lnBar ${SHOW_MS}ms linear forwards; }
  .ln:hover .bar { animation-play-state: paused; }
  .ln-sound { position: fixed; right: 20px; bottom: 20px; z-index: 100; font-size: 12.5px; border-radius: 999px !important; }
  @keyframes lnIn { from { opacity: 0; transform: translateX(40px) scale(.9); } }
  @keyframes lnOut { to { opacity: 0; transform: translateX(40px) scale(.95); } }
  @keyframes lnRing { 0%, 100% { transform: rotate(0); } 15% { transform: rotate(-16deg) scale(1.1); } 30% { transform: rotate(14deg) scale(1.1); } 45% { transform: rotate(-10deg); } 60% { transform: rotate(6deg); } }
  @keyframes lnBar { from { width: 100%; } to { width: 0; } }
</style>`);

// ---------- bunyi "cekring" ----------
let ctx = null;
const audio = () => {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
};

// Satu dentingan bel: beberapa nada parsial tak-harmonis (khas logam) + klik palu di awal.
const strike = (ac, out, at, base, loud) => {
  const partials = [[1, 1], [2.76, .55], [5.4, .35], [8.93, .2], [13.3, .1]];
  for (const [ratio, amp] of partials) {
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = 'sine';
    osc.frequency.value = base * ratio;
    const decay = 1.6 / Math.sqrt(ratio);
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(amp * loud, at + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, at + decay);
    osc.connect(g).connect(out);
    osc.start(at);
    osc.stop(at + decay + 0.05);
  }
  // klik palu: derau pendek bernada tinggi
  const noise = ac.createBuffer(1, ac.sampleRate * 0.03, ac.sampleRate);
  const ch = noise.getChannelData(0);
  for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / ch.length);
  const src = ac.createBufferSource();
  src.buffer = noise;
  const hp = ac.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 4000;
  const ng = ac.createGain();
  ng.gain.value = 0.6 * loud;
  src.connect(hp).connect(ng).connect(out);
  src.start(at);
};

export const playBell = () => {
  const ac = audio();
  const now = ac.currentTime + 0.02;
  // compressor + gain besar: suara lebih keras tanpa pecah
  const comp = ac.createDynamicsCompressor();
  comp.threshold.value = -18;
  comp.knee.value = 6;
  comp.ratio.value = 8;
  comp.attack.value = 0.002;
  comp.release.value = 0.2;
  const master = ac.createGain();
  master.gain.value = 2.2 * VOLUME;
  master.connect(comp).connect(ac.destination);
  // "ce-" (pendek, lebih rendah) lalu "kring" (tinggi) + gema kecil, seperti mesin kasir
  strike(ac, master, now, 1318, 0.7);
  strike(ac, master, now + 0.09, 1760, 1);
  strike(ac, master, now + 0.18, 2093, 0.8);
  strike(ac, master, now + 0.42, 1760, 0.45);
};

// Browser memblokir suara sebelum ada interaksi: buka AudioContext pada klik/tombol pertama.
let unlocked = false;
const unlock = () => {
  if (unlocked) return;
  unlocked = true;
  audio();
  document.querySelector('.ln-sound')?.remove();
};
['pointerdown', 'keydown'].forEach((t) => window.addEventListener(t, unlock, { once: false, passive: true }));

// ---------- pop-up ----------
let stack = null;
const ensureStack = () => {
  if (!stack) {
    stack = document.createElement('div');
    stack.className = 'ln-stack';
    document.body.append(stack);
  }
  return stack;
};

const close = (el) => {
  if (el.classList.contains('out')) return;
  el.classList.add('out');
  setTimeout(() => el.remove(), 320);
};

const show = (info) => {
  const el = document.createElement('div');
  el.className = 'ln';
  el.setAttribute('role', 'status');
  el.innerHTML = `
    ${info.image ? `<img src="${esc(info.image)}" alt="">` : '<div class="ic">🔔</div>'}
    <div style="min-width:0">
      <div class="t">🚀 Koin diluncurkan${info.by === 'agent' ? ' · agent' : ''}</div>
      <div class="n">${esc(info.name || 'Token baru')} <span>$${esc(info.symbol || '')}</span></div>
      <div class="s"><span>${{ pons: 'Pons', flap: 'Flap' }[info.platform] || 'Montra'} · ${new Date(info.at || Date.now()).toLocaleTimeString('id-ID')}</span>
        <a href="${esc(info.url)}" target="_blank" rel="noopener">Lihat ↗</a></div>
    </div>
    <button class="x" aria-label="Tutup">✕</button>
    <div class="bar"></div>`;
  el.querySelector('img')?.addEventListener('error', (e) => e.target.replaceWith(Object.assign(document.createElement('div'), { className: 'ic', textContent: '🔔' })));
  el.querySelector('.x').onclick = () => close(el);
  ensureStack().prepend(el);
  let timer = setTimeout(() => close(el), SHOW_MS);
  el.addEventListener('mouseenter', () => clearTimeout(timer));
  el.addEventListener('mouseleave', () => { timer = setTimeout(() => close(el), 4000); });
  [...stack.children].slice(4).forEach(close);
};

// Beberapa tab terbuka → pop-up di semua tab, tapi bel cukup sekali (tab pertama yang dapat kunci).
const ringOnce = async (token) => {
  if (!navigator.locks) return playBell();
  await navigator.locks.request(`launch-bell-${token}`, { ifAvailable: true }, async (lock) => {
    if (!lock) return;
    playBell();
    await new Promise((r) => setTimeout(r, 4000));
  });
};

const onLaunched = (info) => {
  window.dispatchEvent(new CustomEvent('sniptwit:launched', { detail: info }));
  show(info);
  ringOnce(info.token).catch(() => {});
  if (!unlocked && !document.querySelector('.ln-sound')) {
    const b = document.createElement('button');
    b.className = 'ln-sound';
    b.textContent = '🔔 Klik untuk aktifkan suara notifikasi';
    b.onclick = () => { unlock(); playBell(); };
    document.body.append(b);
  }
};

const connect = () => {
  const es = new EventSource('/api/stream');
  es.addEventListener('launched', (m) => {
    try { onLaunched(JSON.parse(m.data)); } catch {}
  });
};
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', connect);
else connect();

// tes manual dari console: sniptwitTestLaunch()
window.sniptwitTestLaunch = () => onLaunched({ platform: 'montra', token: `test-${Date.now()}`, name: 'Tes Notifikasi', symbol: 'TES', url: '#', by: 'manual', at: new Date().toISOString() });
