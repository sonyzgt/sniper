import { esc, api, runJob, refreshWalletUi, onWalletChange } from './wallet.js';

const $ = (id) => document.getElementById(id);

let data = null;
let busy = false;

const log = (side, msg, kind = '') => {
  $(`${side}Log`).insertAdjacentHTML('afterbegin', `<div class="${kind}">${esc(msg)}</div>`);
};

// ---------- render ----------

function renderMontra({ total, items, skipped }) {
  $('montraTotal').textContent = `${total} HYPE`;
  $('montraAll').disabled = busy || !items.some((t) => t.claimable);
  const note = skipped ? `<div class="muted">${skipped} token lain fee-nya dibagi ke holder / splitter, jadi tidak diklaim di sini.</div>` : '';
  $('montraList').innerHTML = items.length ? items.map((t) => `
    <div class="row">
      ${t.imageUrl ? `<img src="${esc(t.imageUrl)}" alt="">` : '<div class="ph"></div>'}
      <div class="info">
        <div class="name">${esc(t.name)} <span class="sym">$${esc(t.symbol)}</span></div>
        <a href="${esc(t.tokenUrl)}" target="_blank" rel="noopener">${esc(t.address.slice(0, 10))}… ↗</a>
      </div>
      <div class="amt">${esc(t.amount)} ${esc(t.quote.symbol || 'HYPE')}</div>
      <button class="claim" data-claim="montra" data-target="${esc(t.poolId)}" ${t.claimable && !busy ? '' : 'disabled'}>Claim</button>
    </div>`).join('') + note
    : `<div class="empty">Belum ada token Montra yang fee-nya masuk ke wallet ini.</div>${note}`;
}

function renderPons({ total, escrows, tokens }) {
  $('ponsTotal').textContent = `${total} ETH`;
  $('ponsAll').disabled = busy || ![...escrows, ...tokens].some((x) => x.claimable);
  $('ponsEscrows').innerHTML = escrows.filter((e, i) => i < 2 || e.claimable).map((e) => `
    <div class="row slim">
      <div class="info"><div class="name">${esc(e.label)}</div><span class="muted">escrow ${esc(e.address.slice(0, 10))}…</span></div>
      <div class="amt">${esc(e.amount)} ETH</div>
      <button class="claim" data-claim="pons" data-target="${esc(e.address)}" ${e.claimable && !busy ? '' : 'disabled'}>Claim</button>
    </div>`).join('');
  $('ponsList').innerHTML = tokens.length ? tokens.map((t) => `
    <div class="row">
      <div class="ph">${esc(t.version)}</div>
      <div class="info">
        <div class="name">${esc(t.name)} <span class="sym">$${esc(t.symbol)}</span></div>
        <a href="${esc(t.tokenUrl)}" target="_blank" rel="noopener">${esc(t.token.slice(0, 10))}… ↗</a>
        <span class="muted"> · creator tax ${t.taxBps / 100}%${t.graduated ? ' · sudah lulus' : ''}</span>
        ${t.mine ? '' : '<div class="warn">Penerima fee token ini sudah bukan wallet ini.</div>'}
      </div>
      <div class="amt">${t.pending === null ? '<span class="muted">fee via sweep Pons</span>' : `≈ ${esc(t.pending)} ETH<br><span class="muted">di curve, di-sweep saat claim</span>`}</div>
      ${t.pending === null ? '' : `<button class="claim" data-claim="pons" data-target="${esc(t.curve)}" ${t.claimable && !busy ? '' : 'disabled'}>Claim</button>`}
    </div>`).join('')
    : '<div class="empty">Wallet ini belum pernah launch token di Pons.</div>';
}

function renderFlap({ total, items }) {
  $('flapTotal').textContent = `${total} BNB`;
  $('flapAll').disabled = busy || !items.some((t) => t.claimable);
  $('flapList').innerHTML = items.length ? items.map((t) => `
    <div class="row">
      <div class="ph"></div>
      <div class="info">
        <div class="name">${esc(t.name || t.symbol)} <span class="sym">${esc(t.symbol)}</span></div>
        <a href="${esc(t.tokenUrl)}" target="_blank" rel="noopener">${esc(t.token.slice(0, 10))}… ↗</a>
      </div>
      <div class="amt">${esc(t.amount)} BNB</div>
      <button class="claim" data-claim="flap" data-target="${esc(t.processor)}" ${t.claimable && !busy ? '' : 'disabled'}>Claim</button>
    </div>`).join('')
    : '<div class="empty">Wallet ini belum pernah launch token di Flap.</div>';
}

async function load() {
  ['montraList', 'ponsList', 'flapList'].forEach((id) => { $(id).innerHTML = '<div class="muted">Memuat…</div>'; });
  try {
    data = await api('/api/claim');
    renderMontra(data.montra);
    renderPons(data.pons);
    renderFlap(data.flap);
  } catch (err) {
    ['montraList', 'ponsList', 'flapList'].forEach((id) => { $(id).innerHTML = `<div class="empty err">Gagal memuat: ${esc(err.message)}</div>`; });
  }
}

// ---------- aksi ----------

async function withBusy(job) {
  if (busy) return;
  busy = true;
  document.querySelectorAll('button.claim, .all, #changeWallet, #toSolana, #fromSolana').forEach((b) => { b.disabled = true; });
  try {
    await job();
  } finally {
    busy = false;
    $('changeWallet').disabled = false;
    await Promise.all([load(), loadBridge()]);
    refreshWalletUi();
  }
}

const runClaim = (platform, target) => withBusy(async () => {
  try {
    await runJob('/api/claim', { platform, target }, (msg, kind) => log(platform, msg, kind));
  } catch (err) {
    log(platform, `❌ ${err.message}`, 'err');
  }
});

let solInfo = null;

async function loadBridge() {
  try {
    solInfo = await api('/api/bridge/solana');
    $('solBalance').textContent = `${Number(solInfo.balance).toLocaleString('id-ID', { maximumFractionDigits: 6 })} SOL`;
    $('solHop').innerHTML = solInfo.address
      ? `Wallet perantara: <code>${esc(solInfo.address)}</code> · <a href="https://solscan.io/account/${esc(solInfo.address)}" target="_blank" rel="noopener">Solscan ↗</a>`
      : 'Wallet perantara dibuat otomatis saat langkah 1.';
  } catch (err) {
    solInfo = null;
    $('solHop').innerHTML = `<span style="color:var(--err)">Gagal memuat saldo Solana: ${esc(err.message)}</span>`;
  }
  $('toSolana').disabled = busy;
  $('fromSolana').disabled = busy || !solInfo?.bridgeable;
}

const runBridge = (path) => withBusy(async () => {
  try {
    await runJob(path, {}, (msg, kind) => log('bridge', msg, kind));
  } catch (err) {
    log('bridge', `❌ ${err.message}`, 'err');
  }
});

function openChange() {
  if (!data) return;
  $('mgFrom').textContent = data.address;
  $('mgPlan').innerHTML = `
    <li>Buat wallet baru (private key disimpan di server, wallet lama tidak dihapus)</li>
    <li>Claim fee Montra: ${data.montra.items.some((t) => t.claimable) ? `${data.montra.total} HYPE` : 'tidak ada'}</li>
    <li>Claim fee Pons: ${[...data.pons.escrows, ...data.pons.tokens].some((x) => x.claimable) ? `${data.pons.total} ETH` : 'tidak ada'}</li>
    <li>Bridge <b>seluruh ETH</b> Robinhood Chain → <b>HYPE</b> di Elysium wallet baru (Relay)</li>
    <li>Bridge <b>seluruh HYPE</b> Elysium → <b>ETH</b> di Robinhood Chain wallet baru (Relay)</li>
    <li>Wallet baru otomatis jadi wallet aktif</li>`;
  $('mgSure').checked = false;
  $('mgSteps').innerHTML = '';
  $('mgGo').disabled = true;
  $('migrate').hidden = false;
}

const runChange = () => withBusy(async () => {
  const step = (msg, kind = '') => $('mgSteps').insertAdjacentHTML('beforeend', `<li class="${kind}">${esc(msg)}</li>`);
  $('mgGo').disabled = true;
  $('mgSteps').innerHTML = '';
  try {
    const { to } = await runJob('/api/wallet/change', {}, step);
    $('mgFrom').textContent = to;
  } catch (err) {
    step(`❌ ${err.message}. Langkah yang sudah sukses tetap tersimpan; tekan tombol lagi untuk melanjutkan ke wallet baru yang sama.`, 'err');
    $('mgGo').disabled = false;
  }
});

document.addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-claim]');
  if (btn) runClaim(btn.dataset.claim, btn.dataset.target);
  if (ev.target.closest('#montraAll')) runClaim('montra', 'all');
  if (ev.target.closest('#ponsAll')) runClaim('pons', 'all');
  if (ev.target.closest('#flapAll')) runClaim('flap', 'all');
  if (ev.target.closest('#reload')) { load(); loadBridge(); }
  if (ev.target.closest('#changeWallet')) openChange();
  if (ev.target.closest('[data-mg-close]') || ev.target === $('migrate')) $('migrate').hidden = true;
  if (ev.target.closest('#mgGo')) runChange();
  if (ev.target.closest('#toSolana')) runBridge('/api/bridge/to-solana');
  if (ev.target.closest('#fromSolana')) runBridge('/api/bridge/from-solana');
});
document.addEventListener('change', (ev) => {
  if (ev.target.closest('#mgSure')) $('mgGo').disabled = busy || !$('mgSure').checked;
});

let loadedFor = null;
onWalletChange((wallet) => {
  $('changeWallet').disabled = busy;
  if (wallet.address === loadedFor) return;
  loadedFor = wallet.address;
  loadBridge();
  load().then(() => {
    if (location.hash === '#change') {
      history.replaceState(null, '', '/claim');
      openChange();
    }
  });
});
