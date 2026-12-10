// Tombol "Sell all": jual semua token yang dipegang wallet web di Elysium (Montra), Robinhood (Pons) dan BNB (Flap).
// Tombol "Auto sell": kalau ON, server menjual token hasil launch setelah jeda jual.
// Jeda jual satu setelan bersama: hitung mundur Sell all, auto sell setelah launch manual, dan agent.
import { esc, api, runJob, refreshWalletUi, onWalletChange } from './wallet.js';

const $ = (id) => document.getElementById(id);
const PRESETS = [0, 1, 3, 5, 10, 30, 60];

document.head.insertAdjacentHTML('beforeend', `<style>
  .sell { background: rgb(255 107 125 / .12); border-color: rgb(255 107 125 / .4); color: #ffa3ae; font-weight: 600; }
  .sell:hover:not(:disabled) { background: rgb(255 107 125 / .2); border-color: rgb(255 107 125 / .65); }
  .hype-worth { display: inline-flex; align-items: baseline; gap: 7px; padding: 6px 12px; border-radius: 10px; font-size: 13px; white-space: nowrap; font-variant-numeric: tabular-nums;
    background: linear-gradient(135deg, rgb(61 220 151 / .14), rgb(46 196 182 / .08)); border: 1px solid rgb(61 220 151 / .35); box-shadow: inset 0 1px 0 rgb(255 255 255 / .07); }
  .hype-worth .usd { font-weight: 800; color: var(--new); text-shadow: 0 0 16px rgb(61 220 151 / .4); }
  .hype-worth .amt { color: var(--muted); font-family: var(--mono); font-size: 12px; }
  .autosell { font-weight: 600; color: var(--muted); }
  .autosell[aria-pressed="true"] { background: rgb(61 220 151 / .12); border-color: rgb(61 220 151 / .45); color: var(--new); }
  .autosell[aria-pressed="true"]::before { content: ''; width: 7px; height: 7px; border-radius: 50%; background: var(--new); box-shadow: 0 0 0 3px #3ddc9733; animation: pulse 1.6s infinite; }
  @keyframes pulse { 50% { opacity: .35; } }
  .sl-backdrop { position: fixed; inset: 0; background: #000a; display: grid; place-items: center; padding: 16px; z-index: 60; }
  .sl-backdrop[hidden] { display: none; }
  .sl { width: min(520px, 100%); max-height: calc(100vh - 32px); overflow-y: auto; background: var(--panel); border: 1px solid var(--line); border-radius: 14px; padding: 20px; display: flex; flex-direction: column; gap: 12px; }
  .sl-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
  .sl-title { font-weight: 700; font-size: 17px; }
  .sl-sub { color: var(--muted); font-size: 13px; }
  .sl-row { display: flex; align-items: center; gap: 10px; background: var(--bg); border: 1px solid var(--line); border-radius: 12px; padding: 9px 11px; font-size: 13.5px; }
  .sl-row .grow { flex: 1; min-width: 0; }
  .sl-row .plat { font-size: 11px; font-weight: 700; color: var(--muted); text-transform: uppercase; }
  .sl-row .est { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .sl-row .why { color: var(--warn); font-size: 12px; }
  .sl-msg { color: var(--muted); text-align: center; padding: 20px; }
  .sl-msg.err { color: var(--err); padding: 0; text-align: left; }

  .sl-set { background: rgb(0 0 0 / .18); border: 1px solid var(--line); border-radius: 14px; padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
  .sl-set-title { display: flex; align-items: center; gap: 8px; font-size: 11px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); }
  .sl-set-title .saved { margin-left: auto; text-transform: none; letter-spacing: 0; font-weight: 500; color: var(--new); opacity: 0; transition: opacity .2s; }
  .sl-set-title .saved.show { opacity: 1; }
  .sl-set-title .saved.err { color: var(--err); }
  .sl-line { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 13.5px; }
  .sl-line .lbl { flex: 1; min-width: 160px; }
  .sl-line .lbl small { display: block; color: var(--muted); font-size: 12px; }
  .sl-delay { display: flex; align-items: center; gap: 6px; }
  .sl-delay input { width: 78px; background: var(--bg); border: 1px solid var(--line2); border-radius: 10px; padding: 7px 9px; font: 600 14px var(--mono); text-align: right; font-variant-numeric: tabular-nums; }
  .sl-delay input:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 4px rgb(142 162 255 / .16); }
  .sl-delay span { color: var(--muted); font-size: 13px; }
  .sl-presets { display: flex; gap: 6px; flex-wrap: wrap; }
  .sl-presets button { padding: 4px 10px; font-size: 12px; border-radius: 999px; font-variant-numeric: tabular-nums; }
  .sl-presets button.on { border-color: rgb(142 162 255 / .6); color: #e0e6ff; background: rgb(142 162 255 / .18); }
  .sl-scope { font-size: 12px; color: var(--muted); }
  .sl-sep { height: 1px; background: var(--line); margin: 2px 0; }
  .sl-sweep-prog { display: flex; align-items: center; gap: 10px; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .sl-sweep-prog .track { flex: 1; height: 6px; border-radius: 999px; background: rgb(255 255 255 / .08); overflow: hidden; }
  .sl-sweep-prog .fill { height: 100%; width: 0; border-radius: inherit; background: linear-gradient(90deg, var(--accent), var(--accent2)); transition: width .3s; }
  .sl-sweep-run { padding: 5px 10px; font-size: 12px; }

  .sl-go { position: relative; overflow: hidden; background: linear-gradient(135deg, var(--err), #ff8a5c); border-color: transparent; color: #1a0609; font-weight: 700; padding: 10px; font-size: 14px; }
  .sl-go:hover:not(:disabled) { filter: brightness(1.1); border-color: transparent; }
  .sl-go.counting { background: rgb(255 107 125 / .14); border-color: rgb(255 107 125 / .5); color: #ffb3bc; }
  .sl-go .bar { position: absolute; left: 0; bottom: 0; height: 3px; width: 100%; background: linear-gradient(90deg, var(--err), #ff8a5c); transform-origin: left; }
  .sl-log { margin: 0; padding-left: 18px; font-size: 13px; display: flex; flex-direction: column; gap: 3px; overflow-wrap: anywhere; }
  .sl-log:empty { display: none; }
  .sl-log .ok { color: var(--new); }
  .sl-log .err { color: var(--err); }
</style>`);

let settings = { enabled: false, delaySeconds: 3, maxDelaySeconds: 600 };
let sellable = false;
let countdown = null; // { timer, endsAt, total } selama hitung mundur Sell all berjalan
let selling = false;

const fmtSec = (s) => `${Number(s).toLocaleString('id-ID', { maximumFractionDigits: 1 })} dtk`;

const modal = document.createElement('div');
modal.className = 'sl-backdrop';
modal.hidden = true;
modal.innerHTML = `
  <div class="sl" role="dialog" aria-modal="true" aria-labelledby="slTitle">
    <div class="sl-head">
      <div>
        <div class="sl-title" id="slTitle">💸 Sell all</div>
        <div class="sl-sub">Jual semua token di wallet web ke HYPE (Elysium), ETH (Robinhood) dan BNB (Flap).</div>
      </div>
      <button data-sl-close aria-label="Tutup">✕</button>
    </div>

    <div class="sl-set">
      <div class="sl-set-title">⚙️ Pengaturan jual <span class="saved" id="slSaved" aria-live="polite"></span></div>
      <div class="sl-line">
        <div class="lbl">Auto sell setelah launch<small>Token hasil launch manual langsung dijual setelah jeda</small></div>
        <button class="autosell" id="slAuto" aria-pressed="false">…</button>
      </div>
      <div class="sl-line">
        <div class="lbl">Jeda sebelum jual<small>0 = langsung jual</small></div>
        <label class="sl-delay"><input type="number" id="slDelay" min="0" step="0.5" inputmode="decimal" aria-label="Jeda sebelum jual (detik)"><span>detik</span></label>
      </div>
      <div class="sl-presets" id="slPresets">${PRESETS.map((s) => `<button type="button" data-delay="${s}">${s ? fmtSec(s) : 'Langsung'}</button>`).join('')}</div>
      <div class="sl-scope">Berlaku untuk semuanya: hitung mundur Sell all, auto sell setelah launch, dan 🤖 agent.</div>
      <div class="sl-sep"></div>
      <div class="sl-line">
        <div class="lbl">🧹 Kirim sisa wallet lama ke wallet luar<small>Tiap selesai rotasi + sapu berkala. Hanya HYPE (saldo + fee) &gt; 0,01; token tidak ikut.</small></div>
        <button class="autosell" id="swAuto" aria-pressed="false">…</button>
      </div>
      <div class="sl-line" style="flex-wrap:wrap">
        <div class="lbl">Wallet tujuan<small>Wallet luar milikmu (bukan wallet web)</small></div>
        <input type="text" id="swTarget" spellcheck="false" autocomplete="off" placeholder="0x…"
          style="flex:1 1 100%;background:var(--bg);color:var(--text);border:1px solid var(--line2);border-radius:10px;padding:8px 10px;font:12.5px var(--mono)">
      </div>
      <div class="sl-line">
        <div class="lbl">Sapu berkala tiap<small>Untuk fee creator yang masuk ke wallet lama setelah ditinggal.</small></div>
        <label class="sl-delay"><input type="number" id="swEvery" min="1" max="1000" step="1" inputmode="numeric" aria-label="Sapu tiap berapa launch"><span>launch</span></label>
      </div>
      <div class="sl-sweep-prog">
        <span id="swCount">–</span>
        <div class="track"><div class="fill" id="swFill"></div></div>
        <button type="button" class="sl-sweep-run" id="swRun">Sapu sekarang</button>
      </div>
      <div class="sl-scope" id="swLast"></div>
    </div>
    <div class="sl-scope" style="display:flex;align-items:center;justify-content:space-between;gap:10px">
      <span>🔔 Pop-up + bunyi bel tiap koin berhasil diluncurkan</span>
      <button type="button" class="sl-sweep-run" id="lnTest">Tes bunyi</button>
    </div>

    <div id="slList"></div>
    <button class="sl-go" id="slGo" disabled>Jual semua sekarang</button>
    <ol class="sl-log" id="slLog"></ol>
  </div>`;
document.body.append(modal);

// ---------- tombol header ----------
// Saldo wallet aktif di chain agent (HYPE Elysium / ETH Robinhood / BNB) + nilainya dalam USD, tepat di samping Sell all.
const worth = document.createElement('span');
worth.className = 'hype-worth';
worth.innerHTML = '<span class="usd">$…</span><span class="amt">…</span>';
$('sellAllBtn')?.after(worth);

const usdFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
const WORTH = {
  montra: { key: 'hype', cur: 'HYPE', chain: 'Elysium' },
  pons: { key: 'eth', cur: 'ETH', chain: 'Robinhood' },
  flap: { key: 'bnb', cur: 'BNB', chain: 'BNB Smart Chain' },
};
let worthChain = 'montra';
let lastWallet = null;
const renderWorth = () => {
  if (!lastWallet) return;
  const c = WORTH[worthChain];
  const raw = lastWallet[c.key];
  const amount = raw === null || raw === undefined ? null : Number(raw);
  const price = lastWallet.prices?.[c.key];
  worth.querySelector('.amt').textContent = `${amount === null ? '?' : amount.toLocaleString('id-ID', { maximumFractionDigits: c.cur === 'HYPE' ? 4 : 6 })} ${c.cur}`;
  worth.querySelector('.usd').textContent = amount !== null && price ? usdFmt.format(amount * price) : '$?';
  worth.title = price
    ? `Saldo ${c.cur} wallet aktif di ${c.chain} (chain agent) · kurs 1 ${c.cur} = ${usdFmt.format(price)} (CoinGecko) · diperbarui tiap 30 dtk`
    : `Kurs ${c.cur} belum tersedia (CoinGecko sedang tidak bisa diakses)`;
};
onWalletChange((w) => { lastWallet = w; renderWorth(); });
const setWorthChain = (chain) => { if (chain && chain !== worthChain) { worthChain = WORTH[chain] ? chain : 'montra'; renderWorth(); } };
window.addEventListener('sniptwit:agent', (ev) => setWorthChain(ev.detail?.chain));
api('/api/agent').then((a) => setWorthChain(a.chain)).catch(() => {});


const autoBtn = document.createElement('button');
autoBtn.className = 'autosell';
autoBtn.disabled = true;
worth.after(autoBtn);

const renderSettings = () => {
  const { enabled, delaySeconds, maxDelaySeconds } = settings;
  autoBtn.textContent = `🤖 Auto sell: ${enabled ? 'ON' : 'OFF'} · ${fmtSec(delaySeconds)}`;
  autoBtn.setAttribute('aria-pressed', String(enabled));
  autoBtn.title = `Kalau ON, token yang baru di-launch otomatis dijual ${delaySeconds ? `${fmtSec(delaySeconds)} ` : 'langsung '}setelah launch selesai. Atur jeda di menu Sell all.`;
  $('slAuto').textContent = enabled ? 'ON' : 'OFF';
  $('slAuto').setAttribute('aria-pressed', String(enabled));
  $('slDelay').max = maxDelaySeconds;
  if (document.activeElement !== $('slDelay')) $('slDelay').value = delaySeconds;
  $('slPresets').querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.delay) === delaySeconds));
  renderGo();
};

let savedTimer;
const flashSaved = (text, isErr = false) => {
  const el = $('slSaved');
  el.textContent = text;
  el.className = `saved show${isErr ? ' err' : ''}`;
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => el.classList.remove('show'), 1800);
};

const saveSettings = async (patch) => {
  autoBtn.disabled = true;
  try {
    const next = await api('/api/wallet/auto-sell', patch);
    // Server versi lama tidak kenal delaySeconds dan diam-diam mengabaikannya.
    if (typeof next.delaySeconds !== 'number') {
      settings = { ...settings, enabled: next.enabled };
      renderSettings();
      flashSaved('Jeda tidak tersimpan: restart server dulu', true);
    } else {
      settings = next;
      renderSettings();
      flashSaved('✓ Tersimpan');
    }
  } catch (err) {
    flashSaved(`Gagal: ${err.message}`, true);
  }
  autoBtn.disabled = false;
};

const commitDelay = () => {
  const v = Number($('slDelay').value);
  if ($('slDelay').value === '' || !Number.isFinite(v) || v < 0) {
    $('slDelay').value = settings.delaySeconds;
    return;
  }
  if (v !== settings.delaySeconds) saveSettings({ delaySeconds: v });
};

// ---------- Sell all + hitung mundur ----------
const renderGo = () => {
  if (countdown) return;
  const go = $('slGo');
  go.classList.remove('counting');
  go.disabled = selling || !sellable;
  go.textContent = selling ? 'Menjual…' : settings.delaySeconds > 0 ? `Jual semua dalam ${fmtSec(settings.delaySeconds)}` : 'Jual semua sekarang';
};

const tick = () => {
  const left = Math.max(0, (countdown.endsAt - Date.now()) / 1000);
  const go = $('slGo');
  go.firstChild.textContent = `Batalkan · jual dalam ${left.toFixed(1).replace('.', ',')} dtk`;
  go.querySelector('.bar').style.transform = `scaleX(${left / countdown.total})`;
  if (left <= 0) {
    stopCountdown();
    runSell();
  }
};

const startCountdown = () => {
  const total = settings.delaySeconds;
  countdown = { endsAt: Date.now() + total * 1000, total, timer: setInterval(tick, 100) };
  const go = $('slGo');
  go.classList.add('counting');
  go.disabled = false;
  go.innerHTML = '<span></span><span class="bar"></span>';
  tick();
};

const stopCountdown = () => {
  if (!countdown) return;
  clearInterval(countdown.timer);
  countdown = null;
  renderGo();
};

const renderHoldings = (list) => {
  $('slList').innerHTML = list.length ? list.map((h) => `
    <div class="sl-row">
      <div class="grow">
        <div class="plat">${esc({ montra: 'Montra · Elysium', pons: 'Pons · Robinhood', flap: 'Flap · BNB' }[h.platform])}</div>
        <a href="${esc(h.url)}" target="_blank" rel="noopener">${esc(h.balance)} $${esc(h.symbol)}</a>
        ${h.reason ? `<div class="why">${esc(h.reason)}</div>` : ''}
      </div>
      <div class="est">${h.estimate ? `≈ ${esc(h.estimate)} ${esc(h.currency)}` : '–'}</div>
    </div>`).join('')
    : '<div class="sl-msg">Wallet web tidak memegang token apa pun.</div>';
  sellable = list.some((h) => h.sellable);
  renderGo();
};

async function openSell() {
  modal.hidden = false;
  loadSweep();
  if (countdown || selling) return;
  $('slLog').innerHTML = '';
  sellable = false;
  renderGo();
  $('slList').innerHTML = '<div class="sl-msg">Mengecek token di kedua chain…</div>';
  try {
    renderHoldings(await api('/api/wallet/holdings'));
  } catch (err) {
    $('slList').innerHTML = `<div class="sl-msg err">Gagal memuat: ${esc(err.message)}</div>`;
  }
}

// Menutup modal juga membatalkan hitung mundur, supaya tidak ada penjualan yang jalan diam-diam.
const closeSell = () => {
  stopCountdown();
  modal.hidden = true;
};

async function runSell() {
  const step = (msg, kind = '') => $('slLog').insertAdjacentHTML('beforeend', `<li class="${kind}">${esc(msg)}</li>`);
  selling = true;
  renderGo();
  $('slLog').innerHTML = '';
  try {
    await runJob('/api/wallet/sell-all', {}, step);
  } catch (err) {
    step(`❌ ${err.message}`, 'err');
  }
  selling = false;
  refreshWalletUi();
  try {
    renderHoldings(await api('/api/wallet/holdings'));
  } catch {
    renderGo();
  }
}

const onGo = () => {
  if (countdown) return stopCountdown();
  if (settings.delaySeconds > 0) return startCountdown();
  runSell();
};

// ---------- sapu wallet lama ----------
let sweep = null;

const renderSweep = () => {
  if (!sweep) return;
  $('swAuto').textContent = sweep.enabled ? 'ON' : 'OFF';
  $('swAuto').setAttribute('aria-pressed', String(sweep.enabled));
  if (document.activeElement !== $('swEvery')) $('swEvery').value = sweep.every;
  if (document.activeElement !== $('swTarget')) $('swTarget').value = sweep.target || '';
  $('swCount').textContent = `${Math.min(sweep.launches, sweep.every)} / ${sweep.every} launch`;
  $('swFill').style.width = `${Math.min(100, (sweep.launches / sweep.every) * 100)}%`;
  $('swRun').disabled = sweep.running;
  $('swRun').textContent = sweep.running ? 'Menyapu…' : 'Sapu sekarang';
  const last = sweep.lastRun;
  $('swLast').textContent = sweep.running ? 'Sedang menyapu, progres ada di log 🤖 agent.'
    : last ? `Sapu berkala terakhir ${new Date(last.at).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })}: ${last.found ? `${last.done} dari ${last.found} wallet terkirim` : 'tidak ada HYPE > 0,01 di wallet lama'}.`
    : '';
};

const loadSweep = async () => {
  try {
    sweep = await api('/api/sweep');
    renderSweep();
  } catch {
    $('swLast').textContent = 'Status sapu wallet belum tersedia (server perlu restart).';
  }
};

const saveSweep = async (patch) => {
  try {
    sweep = await api('/api/sweep', patch);
    renderSweep();
    flashSaved('✓ Tersimpan');
  } catch (err) {
    flashSaved(`Gagal: ${err.message}`, true);
  }
};

const commitSweepEvery = () => {
  const v = Math.round(Number($('swEvery').value));
  if (!sweep || !Number.isFinite(v) || v < 1) return renderSweep();
  if (v !== sweep.every) saveSweep({ every: v });
};

const runSweepNow = async () => {
  try {
    sweep = await api('/api/sweep/run', {});
    renderSweep();
  } catch (err) {
    flashSaved(`Gagal: ${err.message}`, true);
  }
};

// ---------- wiring ----------
api('/api/wallet/auto-sell')
  .then((s) => { settings = { ...settings, ...s }; renderSettings(); autoBtn.disabled = false; })
  .catch(() => { autoBtn.textContent = '🤖 Auto sell: ?'; });

// Jeda bisa berubah dari tab lain; di halaman Monitor perubahannya ikut tersiar lewat status agent (SSE).
window.addEventListener('sniptwit:agent', (ev) => {
  const d = ev.detail?.sellDelaySeconds;
  if (typeof d === 'number' && d !== settings.delaySeconds && !countdown) {
    settings = { ...settings, delaySeconds: d };
    renderSettings();
  }
});

$('slDelay').addEventListener('change', commitDelay);
$('swEvery').addEventListener('change', commitSweepEvery);
const commitSweepTarget = () => {
  const v = $('swTarget').value.trim();
  if (!sweep || v.toLowerCase() === String(sweep.target).toLowerCase()) return;
  if (!/^0x[0-9a-fA-F]{40}$/.test(v)) { flashSaved('Alamat tujuan tidak valid', true); return renderSweep(); }
  saveSweep({ target: v });
};
$('swTarget').addEventListener('change', commitSweepTarget);
$('swTarget').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); commitSweepTarget(); } });
$('swEvery').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); commitSweepEvery(); } });
// selama modal terbuka, progres hitungan & status sapu ikut diperbarui
setInterval(() => { if (!modal.hidden) loadSweep(); }, 5000);
$('slDelay').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); commitDelay(); } });

document.addEventListener('click', (ev) => {
  if (ev.target.closest('#swAuto')) { if (sweep) saveSweep({ enabled: !sweep.enabled }); }
  else if (ev.target.closest('#swRun')) runSweepNow();
  else if (ev.target.closest('#lnTest')) window.sniptwitTestLaunch?.();
  else if (ev.target.closest('.autosell')) saveSettings({ enabled: !settings.enabled });
  else if (ev.target.closest('#sellAllBtn')) openSell();
  else if (ev.target.closest('#slGo')) onGo();
  else if (ev.target.closest('[data-delay]')) saveSettings({ delaySeconds: Number(ev.target.closest('[data-delay]').dataset.delay) });
  else if (ev.target.closest('[data-sl-close]') || ev.target === modal) closeSell();
});
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !modal.hidden) closeSell(); });
