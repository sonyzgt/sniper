// Wallet dipegang server (data/wallets.json). Browser hanya menampilkan alamat & saldo,
// dan meminta server menjalankan transaksi. Tidak ada MetaMask / OKX / popup konfirmasi.
import './liquid-glass.js';
import './launch-notify.js';
import './last-launch.js';

const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const storageGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
export const storageSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
export const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
export const fmtNum = (v) => (v === null || v === undefined ? '?' : Number(v).toLocaleString('id-ID', { maximumFractionDigits: 4 }));

const HEADERS = { 'content-type': 'application/json', 'x-sniptwit': '1' };

export const api = async (path, body) => {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: HEADERS, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
};

// Jalankan proses panjang di server dan teruskan progresnya ke onLog(msg, kind).
export const runJob = async (path, body, onLog) => {
  const res = await fetch(path, { method: 'POST', headers: HEADERS, body: JSON.stringify(body ?? {}) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines.filter(Boolean)) {
      const msg = JSON.parse(line);
      if (msg.type === 'log') onLog(msg.msg, msg.kind);
      if (msg.type === 'error') throw new Error(msg.error);
      if (msg.type === 'done') return msg.result;
    }
  }
  throw new Error('Koneksi ke server terputus sebelum proses selesai');
};

let wallet = null;
const listeners = new Set();

export const getWallet = () => wallet;
export const onWalletChange = (fn) => {
  listeners.add(fn);
  if (wallet) fn(wallet);
};

export async function refreshWalletUi() {
  try {
    wallet = await api('/api/wallet');
  } catch {
    return;
  }
  listeners.forEach((fn) => fn(wallet));
  const btn = $('walletBtn');
  if (btn) {
    btn.textContent = `👛 ${short(wallet.address)} · ${fmtNum(wallet.hype)} HYPE · ${fmtNum(wallet.eth)} ETH · ${fmtNum(wallet.bnb)} BNB`;
    btn.classList.add('on');
    $('walletAddr').textContent = wallet.address;
  }
  const box = $('lmWallet');
  if (box) {
    const key = box.dataset.platform;
    const bal = {
      montra: `${fmtNum(wallet.hype)} HYPE di Elysium`,
      pons: `${fmtNum(wallet.eth)} ETH di Robinhood Chain`,
      flap: `${fmtNum(wallet.bnb)} BNB di BNB Smart Chain`,
    }[key];
    box.innerHTML = `<span>👛 <b>${short(wallet.address)}</b> · saldo ${bal}</span>
      <button data-wallet="copy">📋 Salin</button>`;
  }
}

// ---------- menu wallet ----------

const WALLET_ACTIONS = {
  copy: () => navigator.clipboard.writeText(wallet.address),
  async export() {
    const { privateKey } = await api('/api/wallet/export', {});
    const box = $('walletKey');
    box.hidden = false;
    box.innerHTML = `<div class="warn">Jangan bagikan ke siapa pun. Siapa pun yang punya ini bisa mengambil semua dana.</div><code>${esc(privateKey)}</code>`;
  },
  change: () => { location.href = '/claim#change'; },
  all: () => { location.href = '/wallets'; },
};

document.addEventListener('click', async (ev) => {
  const menu = $('walletMenu');
  if (ev.target.closest('#walletBtn')) {
    menu.hidden = !menu.hidden;
    $('walletKey').hidden = true;
    return;
  }
  const action = ev.target.closest('[data-wallet]')?.dataset.wallet;
  if (menu && !ev.target.closest('#walletMenu')) menu.hidden = true;
  if (!action || !WALLET_ACTIONS[action]) return;
  try {
    await WALLET_ACTIONS[action]();
  } catch (err) {
    console.error(err);
  }
});

refreshWalletUi();
setInterval(refreshWalletUi, 30_000);
