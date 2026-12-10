// Kotak kiri bawah: market cap live token yang terakhir di-launch. Diganti otomatis saat ada launch baru.
// Sengaja tidak mengimpor wallet.js (wallet.js yang memuat file ini) supaya tidak ada impor melingkar.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const storageGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const storageSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
const api = async (path) => {
  const res = await fetch(path, { headers: { 'x-sniptwit': '1' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

document.head.insertAdjacentHTML('beforeend', `<style>
  .ll { position: fixed; left: 20px; bottom: 20px; z-index: 90; width: 270px; padding: 12px 14px 10px; border-radius: 20px;
    border: 1px solid transparent; color: var(--text, #eef0fa);
    background: radial-gradient(120% 90% at 0% 0%, rgb(255 255 255 / .16), transparent 45%) padding-box,
      linear-gradient(160deg, rgb(30 34 60 / .72), rgb(14 16 30 / .78)) padding-box,
      linear-gradient(135deg, rgb(255 255 255 / .6), rgb(255 255 255 / .08) 40%, rgb(var(--llc) / .6)) border-box;
    -webkit-backdrop-filter: blur(16px) saturate(190%); backdrop-filter: blur(16px) saturate(190%);
    box-shadow: inset 2px 2px 1px -1px rgb(255 255 255 / .6), 0 18px 50px rgb(0 0 0 / .5), 0 0 30px rgb(var(--llc) / .18);
    --llc: 142 162 255; animation: llIn .4s cubic-bezier(.2, 1.3, .4, 1) both; }
  .ll.pons { --llc: 61 220 151; }
  .ll.flap { --llc: 240 185 11; }
  .ll[hidden] { display: none; }
  .ll.flash { animation: llFlash 1.2s ease-out; }
  .ll .hd { display: flex; align-items: center; gap: 10px; }
  .ll .hd img, .ll .hd .ph { width: 38px; height: 38px; border-radius: 12px; object-fit: cover; flex: none; background: rgb(255 255 255 / .08);
    box-shadow: 0 0 0 1px rgb(255 255 255 / .18); display: grid; place-items: center; font-size: 11px; font-weight: 800; color: var(--muted, #9aa3c0); }
  .ll .who { min-width: 0; flex: 1; }
  .ll .lbl { font-size: 10px; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; color: rgb(var(--llc)); }
  .ll .sym { font-weight: 800; font-size: 14.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ll .sym a { color: inherit; }
  .ll .sym small { font-weight: 500; color: var(--muted, #9aa3c0); font-size: 11.5px; margin-left: 4px; }
  .ll .x { align-self: flex-start; border: 0 !important; background: transparent !important; box-shadow: none !important; padding: 0 4px; color: var(--muted, #9aa3c0); font-size: 14px; cursor: pointer; }
  .ll .mc { display: flex; align-items: baseline; gap: 8px; margin-top: 8px; }
  .ll .mc b { font-size: 24px; font-weight: 900; letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
  .ll .mc .chg { font-size: 12.5px; font-weight: 800; font-variant-numeric: tabular-nums; }
  .ll .up { color: var(--new, #3ddc97); } .ll .down { color: var(--err, #ff6b7d); }
  .ll svg { display: block; width: 100%; height: 34px; margin: 4px 0 2px; overflow: visible; }
  .ll svg path.line { fill: none; stroke: rgb(var(--llc)); stroke-width: 1.6; stroke-linejoin: round; filter: drop-shadow(0 0 3px rgb(var(--llc) / .8)); }
  .ll svg path.area { fill: rgb(var(--llc)); opacity: .12; }
  .ll .ft { display: flex; justify-content: space-between; gap: 8px; font-size: 11px; color: var(--muted, #9aa3c0); font-variant-numeric: tabular-nums; }
  .ll .ft b { color: #cdd2e4; }
  .ll-mini { position: fixed; left: 20px; bottom: 20px; z-index: 90; padding: 7px 12px; border-radius: 999px !important; font-size: 12.5px; font-weight: 700; }
  .ll-mini[hidden] { display: none; }
  @keyframes llIn { from { opacity: 0; transform: translateY(16px) scale(.96); } }
  @keyframes llFlash { 0% { box-shadow: 0 0 0 0 rgb(var(--llc) / .9), 0 18px 50px rgb(0 0 0 / .5); } 100% { box-shadow: 0 0 0 18px rgb(var(--llc) / 0), 0 18px 50px rgb(0 0 0 / .5); } }
  @media (max-width: 560px) { .ll { left: 10px; right: 10px; width: auto; bottom: 10px; } }
</style>`);

const box = document.createElement('div');
box.className = 'll';
box.hidden = true;
const mini = document.createElement('button');
mini.className = 'll-mini';
mini.hidden = true;
document.body.append(box, mini);

let data = null;
let lastToken = null;
let minimized = storageGet('llMin') === '1';

const usd = (v) => {
  if (v == null) return '–';
  const f = (x, d = 1) => x.toLocaleString('id-ID', { maximumFractionDigits: d });
  if (v >= 1e9) return `$${f(v / 1e9, 2)} M`;
  if (v >= 1e6) return `$${f(v / 1e6, 2)} jt`;
  if (v >= 1e3) return `$${f(v / 1e3, 1)} rb`;
  return `$${f(v, 0)}`;
};
const age = (iso) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return `${Math.floor(s)} dtk`;
  if (s < 3600) return `${Math.floor(s / 60)} mnt`;
  if (s < 86400) return `${Math.floor(s / 3600)} jam`;
  return `${Math.floor(s / 86400)} hr`;
};
const spark = (hist) => {
  const pts = (hist || []).slice(-80);
  if (pts.length < 2) return '<svg viewBox="0 0 240 34"></svg>';
  const vs = pts.map((p) => p.v);
  const lo = Math.min(...vs), hi = Math.max(...vs), span = hi - lo || 1;
  const xy = pts.map((p, i) => [(i / (pts.length - 1)) * 240, 32 - ((p.v - lo) / span) * 30]);
  const d = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
  return `<svg viewBox="0 0 240 34" preserveAspectRatio="none" aria-hidden="true"><path class="area" d="${d}L240,34L0,34Z"/><path class="line" d="${d}"/></svg>`;
};

const render = () => {
  if (!data) { box.hidden = true; mini.hidden = true; return; }
  const chg = data.startMcapUsd && data.mcapUsd != null ? ((data.mcapUsd - data.startMcapUsd) / data.startMcapUsd) * 100 : null;
  mini.textContent = `🚀 $${data.symbol} · ${usd(data.mcapUsd)}`;
  box.hidden = minimized;
  mini.hidden = !minimized;
  if (minimized) return;
  box.className = `ll ${data.platform === 'montra' ? '' : data.platform}`;
  const sym3 = esc(String(data.symbol || '?').slice(0, 3));
  box.innerHTML = `
    <div class="hd">
      ${data.image ? `<img src="${esc(data.image)}" alt="" data-ph="${sym3}">` : `<div class="ph">${sym3}</div>`}
      <div class="who">
        <div class="lbl">🚀 Launch terakhir · ${{ pons: 'Robinhood', flap: 'BNB' }[data.platform] || 'Elysium'}${data.by === 'agent' ? ' · agent' : ''}</div>
        <div class="sym"><a href="${esc(data.url)}" target="_blank" rel="noopener">$${esc(data.symbol)}</a><small>${esc(data.name || '')}</small></div>
      </div>
      <button class="x" data-ll-min title="Kecilkan">–</button>
    </div>
    <div class="mc"><b>${usd(data.mcapUsd)}</b>${chg != null ? `<span class="chg ${chg >= 0 ? 'up' : 'down'}">${chg >= 0 ? '▲' : '▼'} ${Math.abs(chg).toLocaleString('id-ID', { maximumFractionDigits: 1 })}%</span>` : ''}</div>
    ${spark(data.history)}
    <div class="ft"><span>ATH <b>${usd(data.athUsd)}</b></span><span>${data.holders != null ? `${data.holders} holder · ` : ''}${age(data.launchedAt)} lalu</span></div>
    ${data.error && data.mcapUsd == null ? `<div class="ft" style="margin-top:4px">${esc(data.error)}</div>` : ''}`;
  box.querySelector('img')?.addEventListener('error', (e) => e.target.replaceWith(Object.assign(document.createElement('div'), { className: 'ph', textContent: e.target.dataset.ph })));
  if (lastToken && lastToken !== data.token) { box.classList.add('flash'); }
  lastToken = data.token;
};

const load = async () => {
  try {
    data = await api('/api/last-launch');
    render();
  } catch {}
};

box.addEventListener('click', (ev) => {
  if (ev.target.closest('[data-ll-min]')) { minimized = true; storageSet('llMin', '1'); render(); }
});
mini.addEventListener('click', () => { minimized = false; storageSet('llMin', '0'); render(); });
// launch baru → muat segera (server sudah memindahkan kotak ke token baru)
window.addEventListener('sniptwit:launched', () => setTimeout(load, 1500));

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load); else load();
setInterval(load, 6000);
