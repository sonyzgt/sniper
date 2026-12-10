// Kartu volume DEX Elysium & Robinhood di toolbar Monitor: angka besar = volume 5 menit terakhir (GeckoTerminal),
// baris kecil = 1 jam & 24 jam (+ Montra/Pons dari DefiLlama). Server memperbarui tiap 5 menit.
import { esc, api } from './wallet.js';

const toolbar = document.querySelector('.toolbar');
const anchor = toolbar?.querySelector('.statusline');

document.head.insertAdjacentHTML('beforeend', `<style>
  .cv-wrap { display: flex; gap: 8px; flex-wrap: wrap; align-items: stretch; }
  .cv { display: grid; grid-template-columns: auto auto; column-gap: 12px; align-items: center; padding: 6px 12px 6px 11px; border-radius: 14px; min-width: 0;
    background: radial-gradient(120% 120% at 0% 0%, rgb(255 255 255 / .12), transparent 50%), rgb(255 255 255 / .04);
    border: 1px solid var(--line2); box-shadow: inset 1.5px 1.5px 1px -1px rgb(255 255 255 / .5), 0 6px 20px -10px rgb(0 0 0 / .6);
    -webkit-backdrop-filter: var(--blur); backdrop-filter: var(--blur); cursor: default; }
  .cv .top { display: flex; align-items: baseline; gap: 7px; white-space: nowrap; }
  .cv .nm { font-size: 11px; font-weight: 800; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); display: flex; align-items: center; gap: 6px; }
  .cv .nm i { width: 7px; height: 7px; border-radius: 50%; background: var(--c); box-shadow: 0 0 8px var(--c); }
  .cv .vol { font: 800 16px var(--font); font-variant-numeric: tabular-nums; letter-spacing: -.01em; }
  .cv .chg { font-size: 12px; font-weight: 700; font-variant-numeric: tabular-nums; }
  .cv .chg.up { color: var(--new); } .cv .chg.down { color: var(--err); }
  .cv .sub { font-size: 11.5px; color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
  .cv .sub b { color: #cdd2e4; font-weight: 700; }
  .cv svg { grid-row: 1 / span 2; grid-column: 2; width: 74px; height: 30px; overflow: visible; }
  .cv svg path.line { fill: none; stroke: var(--c); stroke-width: 1.6; stroke-linejoin: round; filter: drop-shadow(0 0 3px var(--c)); }
  .cv svg path.area { fill: var(--c); opacity: .12; }
  .cv svg rect { fill: var(--c); opacity: .45; }
  .cv svg rect.last { opacity: 1; filter: drop-shadow(0 0 3px var(--c)); }
  .cv .per { font-size: 10.5px; font-weight: 700; color: var(--muted); }
  .cv.elysium { --c: #8ea2ff; }
  .cv.robinhood { --c: #3ddc97; }
  .cv-time { align-self: center; font-size: 11px; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
</style>`);

const usd = (v) => {
  if (v == null) return '–';
  const f = (x) => x.toLocaleString('id-ID', { maximumFractionDigits: 1 });
  if (v >= 1e9) return `$${f(v / 1e9)} M`; // miliar
  if (v >= 1e6) return `$${f(v / 1e6)} jt`;
  if (v >= 1e3) return `$${f(v / 1e3)} rb`;
  return `$${f(v)}`;
};
const pct = (v) => (v == null ? '' : `${v >= 0 ? '▲' : '▼'} ${Math.abs(v).toLocaleString('id-ID', { maximumFractionDigits: 1 })}%`);

// grafik batang kecil: volume tiap 5 menit (cuplikan terakhir, maks 36 = 3 jam)
const spark = (history) => {
  const pts = history.filter((h) => h.m5 != null).slice(-36);
  if (pts.length < 2) return '<svg viewBox="0 0 74 30"></svg>';
  const hi = Math.max(...pts.map((p) => p.m5)) || 1;
  const w = 74 / pts.length;
  const bars = pts.map((p, i) => {
    const h = Math.max(1.5, (p.m5 / hi) * 28);
    return `<rect x="${(i * w + w * 0.15).toFixed(1)}" y="${(30 - h).toFixed(1)}" width="${(w * 0.7).toFixed(1)}" height="${h.toFixed(1)}" rx="1"${i === pts.length - 1 ? ' class="last"' : ''}/>`;
  }).join('');
  return `<svg viewBox="0 0 74 30" aria-hidden="true">${bars}</svg>`;
};
const spark24 = (history) => {
  const pts = history.filter((h) => h.v != null);
  if (pts.length < 2) return '<svg viewBox="0 0 74 30"></svg>';
  const vs = pts.map((p) => p.v);
  const lo = Math.min(...vs), hi = Math.max(...vs), span = hi - lo || 1;
  const xy = pts.map((p, i) => [(i / (pts.length - 1)) * 74, 28 - ((p.v - lo) / span) * 26]);
  const d = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
  return `<svg viewBox="0 0 74 30" aria-hidden="true"><path class="area" d="${d}L74,30L0,30Z"/><path class="line" d="${d}"/></svg>`;
};

let data = null;
const wrap = document.createElement('div');
wrap.className = 'cv-wrap';
if (anchor) anchor.after(wrap); else toolbar?.prepend(wrap);

const render = () => {
  if (!data) return;
  const cards = data.chains.map((c) => {
    const r = c.recent || {};
    const tip = [
      `${c.name}: volume 5 menit terakhir ${usd(r.m5)} · 15 menit ${usd(r.m15)} · 1 jam ${usd(r.h1)}`,
      `(jumlah ${r.pools || 0} pool teratas di GeckoTerminal)`,
      `Volume DEX 24 jam ${usd(c.volume24h)} (${pct(c.change1d) || 'n/a'} vs 24 jam sebelumnya)`,
      c.volume7d != null && `7 hari: ${usd(c.volume7d)}`,
      c.top?.length && `Teratas: ${c.top.map((p) => `${p.name} ${usd(p.volume24h)}`).join(' · ')}`,
      'Sumber: GeckoTerminal & DefiLlama · diperbarui tiap 5 menit',
    ].filter(Boolean).join('\n');
    return `<div class="cv ${esc(c.key)}" title="${esc(tip)}">
      <div>
        <div class="top"><span class="nm"><i></i>${esc(c.name)}</span><span class="vol">${usd(r.m5)}</span><span class="per">/ 5 mnt</span></div>
        <div class="sub">1j <b>${usd(r.h1)}</b> · 24j <b>${usd(c.volume24h)}</b> <span class="chg ${c.change1d >= 0 ? 'up' : 'down'}">${pct(c.change1d)}</span>${c.platform ? ` · ${esc(c.platform.name)} <b>${usd(c.platform.volume24h)}</b>` : ''}</div>
      </div>
      ${spark(c.history || [])}
    </div>`;
  }).join('');
  wrap.innerHTML = `${cards}<span class="cv-time" title="Data volume berikutnya (tiap 5 menit)"></span>`;
  tick();
};

// hitung mundur ke pembaruan berikutnya (hanya teksnya yang diubah, kartu tidak dibangun ulang)
const tick = () => {
  const el = wrap.querySelector('.cv-time');
  if (!el || !data?.nextAt) return;
  const left = Math.max(0, Math.ceil((Date.parse(data.nextAt) - Date.now()) / 1000));
  el.textContent = `↻ ${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}`;
};

const load = async () => {
  try {
    data = await api('/api/chains');
    render();
  } catch {}
};

load();
setInterval(load, 60_000);
setInterval(() => { if (data?.nextAt && Date.now() > Date.parse(data.nextAt) + 15_000) load(); tick(); }, 1000);
