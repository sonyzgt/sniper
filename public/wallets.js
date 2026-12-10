import { esc, api, runJob, refreshWalletUi, getWallet, onWalletChange } from './wallet.js';

const $ = (id) => document.getElementById(id);
const explorerUrl = (address) => `https://robin.etherscan.io/address/${address}`;
const num = (v) => (v === null || v === undefined ? null : Number(v));
const show = (v, digits = 6) => (v === null ? '?' : v.toLocaleString('id-ID', { maximumFractionDigits: digits }));
const isAddr = (v) => /^0x[0-9a-fA-F]{40}$/.test(v.trim());

let data = null;
let busy = false;
const picked = new Set();

// ---------- render ----------

function walletRow(w, index) {
  const eth = num(w.eth), hype = num(w.hype), bnb = num(w.bnb), feeEth = num(w.feeEth), feeHype = num(w.feeHype), feeBnb = num(w.feeBnb);
  const created = w.createdAt ? new Date(w.createdAt).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '';
  const fees = [feeEth > 0 && `${show(feeEth)} ETH`, feeHype > 0 && `${show(feeHype)} HYPE`, feeBnb > 0 && `${show(feeBnb)} BNB`].filter(Boolean);
  const tokens = w.tokens.map((t) => `<a class="chip" href="${esc(t.url)}" target="_blank" rel="noopener">
      ${esc(t.balance)} <span class="sym">$${esc(t.symbol)}</span>${t.estimate ? ` <span class="muted">≈ ${esc(t.estimate)} ${esc(t.currency)}</span>` : ''}</a>`);
  return `
    <label class="w ${w.hasFunds ? '' : 'dim'} ${picked.has(w.address) ? 'picked' : ''}">
      <input type="checkbox" data-pick="${esc(w.address)}" ${picked.has(w.address) ? 'checked' : ''} ${busy ? 'disabled' : ''}>
      <div>
        <div class="addr">#${index} ${esc(w.address)}${w.active ? '<span class="tag active">AKTIF</span>' : ''}${w.hasFunds && !w.active ? '<span class="tag funds">ADA SALDO</span>' : ''}</div>
        <div class="sub">${w.active ? 'dipakai sekarang' : w.retiredAt ? `ditinggal ${new Date(w.retiredAt).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })}` : `dibuat ${created}`}
          <a href="${esc(explorerUrl(w.address))}" target="_blank" rel="noopener">explorer ↗</a></div>
        ${w.partial ? '<div class="warn">Sebagian data gagal dimuat (RPC sibuk), coba muat ulang.</div>' : ''}
      </div>
      <div class="bal">
        <div class="${eth > 0 ? '' : 'zero'}">${show(eth)} ETH</div>
        <div class="${hype > 0 ? '' : 'zero'}">${show(hype)} HYPE</div>
        <div class="${bnb > 0 ? '' : 'zero'}">${show(bnb)} BNB</div>
        ${fees.length ? `<div class="fee">+ fee ${fees.join(' · ')}</div>` : ''}
        ${w.active ? '' : `<button type="button" class="use" data-use="${esc(w.address)}" ${busy ? 'disabled' : ''} title="Jadikan wallet aktif. Dana tidak dipindah; wallet aktif sekarang turun ke urutan kedua.">✓ Pakai wallet ini</button>`}
      </div>
      ${tokens.length ? `<div class="tokens">${tokens.join('')}</div>` : ''}
    </label>`;
}

function renderList() {
  if (!data) return;
  const total = data.wallets.length;
  $('count').textContent = data.total > total ? `${total} terbaru dari ${data.total} · sisanya di data/wallets-archive.json` : `${total} wallet`;
  $('list').innerHTML = data.wallets.map((w, i) => walletRow(w, (data.total || total) - i)).join('');

  const sum = (key) => data.wallets.reduce((s, w) => s + (num(w[key]) || 0), 0);
  $('totEth').textContent = `${show(sum('eth'))} ETH`;
  $('totHype').textContent = `${show(sum('hype'))} HYPE`;
  $('totBnb').textContent = `${show(sum('bnb'))} BNB`;
  const feeEth = sum('feeEth'), feeHype = sum('feeHype'), feeBnb = sum('feeBnb');
  $('totFee').textContent = feeEth || feeHype || feeBnb
    ? [feeEth && `${show(feeEth)} ETH`, feeHype && `${show(feeHype)} HYPE`, feeBnb && `${show(feeBnb)} BNB`].filter(Boolean).join(' + ') : '0';
  $('totFunds').textContent = `${data.wallets.filter((w) => w.hasFunds).length} / ${total}`;
  renderSend();
}

function renderSend() {
  const dest = $('dest').value.trim();
  const sources = [...picked].filter((a) => a.toLowerCase() !== dest.toLowerCase());
  $('picked').textContent = picked.size
    ? `${picked.size} wallet dipilih${sources.length < picked.size ? ' (wallet tujuan sendiri dilewati)' : ''}.`
    : 'Belum ada wallet dipilih. Centang wallet di sebelah kiri.';
  $('dest').classList.toggle('bad', dest !== '' && !isAddr(dest));
  const anyOpt = ['optFees', 'optTokens', 'optNative'].some((id) => $(id).checked);
  $('go').disabled = busy || !sources.length || !isAddr(dest) || !anyOpt || !$('sure').checked;
  $('go').textContent = busy ? 'Mengirim…' : sources.length ? `Kirim dari ${sources.length} wallet` : 'Kirim';
}

async function load() {
  $('list').innerHTML = '<div class="muted">Memuat… (cek saldo, token &amp; fee tiap wallet)</div>';
  try {
    data = await api('/api/wallet/all');
    const known = new Set(data.wallets.map((w) => w.address));
    [...picked].filter((a) => !known.has(a)).forEach((a) => picked.delete(a));
    renderList();
  } catch (err) {
    $('list').innerHTML = `<div class="empty err">Gagal memuat: ${esc(err.message)}</div>`;
  }
}

// ---------- wallet Solana ----------

function solRow(w) {
  const when = (iso) => new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
  return `
    <div class="w sol-row ${w.sol > 0 ? '' : 'dim'}">
      <div>
        <div class="addr">${esc(w.address)}${w.active ? '<span class="tag active">DIPAKAI BRIDGE</span>' : ''}${w.sol > 0 && !w.active ? '<span class="tag funds">ADA SALDO</span>' : ''}</div>
        <div class="sub">dibuat ${esc(when(w.createdAt))}${w.finishedAt ? ` · selesai ${esc(when(w.finishedAt))}` : ''}
          <a href="https://solscan.io/account/${esc(w.address)}" target="_blank" rel="noopener">solscan ↗</a></div>
      </div>
      <div class="bal"><div class="${w.sol > 0 ? '' : 'zero'}">${show(w.sol)} SOL</div>
        <div class="sol-acts">
          ${w.sol > 0 ? `<button type="button" class="use" data-sol-send="${esc(w.address)}" ${busy ? 'disabled' : ''}>📤 Kirim SOL</button>` : ''}
          ${w.active ? '' : `<button type="button" class="use" data-sol-use="${esc(w.address)}" ${busy ? 'disabled' : ''} title="Jadikan wallet perantara bridge. Langkah Solana → Elysium di halaman Claim fee akan memakai SOL wallet ini.">✓ Pakai wallet ini</button>`}
        </div>
      </div>
      <div class="sol-send" data-sol-form="${esc(w.address)}" hidden>
        <input type="text" spellcheck="false" placeholder="Alamat Solana, atau 0x… untuk bridge jadi HYPE">
        <div class="sol-send-row">
          <span class="muted">0x… = bridge via Relay jadi HYPE di Elysium · alamat Solana = transfer SOL biasa. Seluruh saldo dikirim.</span>
          <button type="button" class="use go-sol" data-sol-go="${esc(w.address)}">Kirim semua</button>
        </div>
        <ul class="sol-log"></ul>
      </div>
    </div>`;
}

async function loadSol() {
  $('solList').innerHTML = '<div class="muted">Memuat…</div>';
  try {
    const { wallets: list, total } = await api('/api/wallet/solana');
    $('solCount').textContent = total > list.length ? `${list.length} terbaru dari ${total} wallet · sisanya di data/sol-wallets-archive.json` : `${list.length} wallet`;
    $('solList').innerHTML = list.length
      ? list.map(solRow).join('')
      : '<div class="muted">Belum ada. Wallet Solana dibuat otomatis saat bridge Elysium → Solana di halaman Claim fee.</div>';
  } catch (err) {
    $('solList').innerHTML = `<div class="empty err">Gagal memuat: ${esc(err.message)}</div>`;
  }
}

async function useSolWallet(btn) {
  busy = true;
  btn.textContent = 'Memindah…';
  try {
    await api('/api/wallet/solana/use', { address: btn.dataset.solUse });
  } catch (err) {
    alertRow(btn, err.message);
    btn.textContent = '✓ Pakai wallet ini';
    return;
  } finally {
    busy = false;
  }
  loadSol();
}

function toggleSolForm(btn) {
  const form = document.querySelector(`[data-sol-form="${CSS.escape(btn.dataset.solSend)}"]`);
  form.hidden = !form.hidden;
  const input = form.querySelector('input');
  if (!form.hidden && !input.value) input.value = getWallet()?.address || data?.active || '';
  if (!form.hidden) input.focus();
}

async function sendSol(btn) {
  const from = btn.dataset.solGo;
  const form = btn.closest('.sol-send');
  const to = form.querySelector('input').value.trim();
  const list = form.querySelector('.sol-log');
  const log = (msg, kind = '') => list.insertAdjacentHTML('beforeend', `<li class="${kind}">${esc(msg.replace(/^— /, ''))}</li>`);
  if (!to) return log('Isi alamat tujuan dulu', 'err');
  busy = true;
  btn.disabled = true;
  btn.textContent = 'Mengirim…';
  list.innerHTML = '';
  try {
    await runJob('/api/wallet/solana/send', { from, to }, log);
    setTimeout(loadSol, 1500);
    refreshWalletUi();
  } catch (err) {
    log(`❌ ${err.message}`, 'err');
    btn.disabled = false;
    btn.textContent = 'Kirim semua';
  } finally {
    busy = false;
  }
}

// ---------- kirim ----------

async function runSend() {
  const log = (msg, kind = '') => {
    const cls = msg.startsWith('— ') ? 'head' : kind;
    $('log').insertAdjacentHTML('beforeend', `<li class="${cls}">${esc(msg.replace(/^— /, ''))}</li>`);
    $('log').scrollTop = $('log').scrollHeight;
  };
  busy = true;
  $('log').innerHTML = '';
  renderList();
  try {
    await runJob('/api/wallet/send', {
      from: [...picked],
      to: $('dest').value.trim(),
      fees: $('optFees').checked,
      tokens: $('optTokens').checked,
      native: $('optNative').checked,
    }, log);
  } catch (err) {
    log(`❌ ${err.message}`, 'err');
  } finally {
    busy = false;
    $('sure').checked = false;
    await load();
    refreshWalletUi();
  }
}

async function useWallet(btn) {
  const address = btn.dataset.use;
  busy = true;
  btn.textContent = 'Memindah…';
  document.querySelectorAll('[data-use]').forEach((b) => { b.disabled = true; });
  try {
    await api('/api/wallet/use', { address });
    picked.delete(address);
    $('dest').value = address;
  } catch (err) {
    alertRow(btn, err.message);
    busy = false;
    document.querySelectorAll('[data-use]').forEach((b) => { b.disabled = false; });
    btn.textContent = '✓ Pakai wallet ini';
    return;
  }
  busy = false;
  await load();
  refreshWalletUi();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// pesan gagal muncul di bawah tombol, bukan popup
const alertRow = (btn, msg) => {
  btn.parentElement.querySelector('.use-err')?.remove();
  btn.insertAdjacentHTML('afterend', `<div class="use-err">${esc(msg)}</div>`);
};

// ---------- event ----------

document.addEventListener('click', (ev) => {
  const sol = ev.target.closest('[data-sol-use],[data-sol-send],[data-sol-go]');
  if (sol && !busy) {
    if (sol.dataset.solUse) useSolWallet(sol);
    else if (sol.dataset.solSend) toggleSolForm(sol);
    else sendSol(sol);
    return;
  }
  const btn = ev.target.closest('[data-use]');
  if (!btn) return;
  ev.preventDefault(); // tombol ada di dalam <label>: jangan ikut mencentang checkbox
  if (!busy) useWallet(btn);
});

document.addEventListener('change', (ev) => {
  const pick = ev.target.closest('[data-pick]');
  if (pick) {
    const addr = pick.dataset.pick;
    if (pick.checked) picked.add(addr); else picked.delete(addr);
    pick.closest('.w').classList.toggle('picked', pick.checked);
  }
  renderSend();
});
$('dest').addEventListener('input', renderSend);
$('useActive').onclick = () => {
  const active = getWallet()?.address || data?.active;
  if (active) $('dest').value = active;
  renderSend();
};
$('pickFunds').onclick = () => {
  data?.wallets.filter((w) => w.hasFunds && !w.active).forEach((w) => picked.add(w.address));
  renderList();
};
$('pickNone').onclick = () => { picked.clear(); renderList(); };
$('go').onclick = () => { if (!busy) runSend(); };
$('reload').onclick = () => { if (!busy) { load(); loadSol(); } };

onWalletChange((w) => {
  if (!$('dest').value) { $('dest').value = w.address; renderSend(); }
});
load();
loadSol();
