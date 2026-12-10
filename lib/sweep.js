// Sapu wallet lama ke wallet luar pemilik (setelan sweepTarget):
//  - tepat setelah tiap rotasi: sisa HYPE + fee wallet yang baru ditinggal (sweepAfterRotation)
//  - berkala tiap N launch: semua wallet lama terbaru, untuk fee creator yang masuk setelah ditinggal
// Hanya HYPE/ETH + fee (token tidak ikut), dan hanya wallet dengan HYPE > MIN_HYPE.
import { getAddress, isAddress } from 'viem';
import { sendFromWallets, readableError, hypeParts, fundGas, nativeBalance } from './onchain.js';
import { activeAddress, walletHistory } from './wallets.js';
import { autoSweepEnabled, sweepEvery, launchesSinceSweep, setSweepConfig, resetLaunchCount, sweepTarget } from './settings.js';
import { isAgentBusy, agentLog } from './agent.js';

const CHECK_EVERY_MS = 15_000;
const MIN_HYPE = 0.01;
// Robinhood / BNB Smart Chain: sisa ETH / BNB di bawah ini tidak sebanding gas-nya
const MIN_ETH = 0.0003;
const MIN_BNB = 0.001;
const MIN_NATIVE = { pons: MIN_ETH, flap: MIN_BNB };
// Wallet lama yang punya fee tapi HYPE-nya kurang untuk gas claim dikirimi GAS_TOPUP dari wallet aktif.
// Hanya kalau fee-nya ≥ MIN_FEE_FOR_TOPUP supaya tidak rugi gas. Sisa gas ikut terkirim ke wallet luar.
const GAS_MIN = 0.005;
const GAS_TOPUP = 0.1;
const MIN_FEE_FOR_TOPUP = 0.02;
const CHECK_CONCURRENCY = 3;

const ensureGas = async (address, parts) => {
  if (parts.fees < MIN_FEE_FOR_TOPUP || parts.native >= GAS_MIN) return false;
  await fundGas(address, GAS_TOPUP, (msg, kind) => log(msg, kind));
  return true;
};

// Cek ulang semua wallet lama (bukan cuma yang tampil di web): saldo HYPE + fee Montra yang belum di-claim.
const scanOldWallets = async () => {
  const active = activeAddress();
  const list = walletHistory().map((w) => w.address).filter((a) => a !== active);
  const out = [];
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const address = list[next++];
      const [parts, eth, bnb] = await Promise.all([
        hypeParts(address).catch(() => null),
        nativeBalance('pons', address).catch(() => 0),
        nativeBalance('flap', address).catch(() => 0),
      ]);
      if (parts) out.push({ address, ...parts, eth, bnb });
    }
  };
  await Promise.all(Array.from({ length: CHECK_CONCURRENCY }, worker));
  return out;
};

const state = { running: false, lastRun: null };

export const sweepState = () => ({
  enabled: autoSweepEnabled(),
  every: sweepEvery(),
  target: sweepTarget(),
  minHype: MIN_HYPE,
  launches: launchesSinceSweep(),
  running: state.running,
  lastRun: state.lastRun,
});

export const updateSweepConfig = (patch) => {
  if (patch.target !== undefined) {
    if (!isAddress(String(patch.target).trim())) throw new Error('Alamat tujuan sapu tidak valid');
    patch = { ...patch, target: getAddress(String(patch.target).trim()) };
  }
  setSweepConfig(patch);
  return sweepState();
};

const log = (msg, kind = '') => agentLog(`🧹 ${msg}`, kind);

export const runSweep = async (reason) => {
  if (state.running) throw new Error('Sapu wallet sedang berjalan');
  state.running = true;
  const to = sweepTarget();
  try {
    log(`${reason}: cek ulang saldo & fee yang belum di-claim di semua wallet lama…`);
    const wallets = await scanOldWallets();
    // tanpa gas & fee kecil → tidak sebanding untuk dikirimi gas, dilewati
    const hypeOk = (w) => w.native + w.fees > MIN_HYPE && (w.native >= GAS_MIN || w.fees >= MIN_FEE_FOR_TOPUP);
    const funded = wallets.filter((w) => hypeOk(w) || w.eth > MIN_ETH || w.bnb > MIN_BNB);
    const dust = wallets.length - funded.length;
    if (dust) log(`⏭ ${dust} wallet lama dilewati (HYPE + fee ≤ ${MIN_HYPE} / fee < ${MIN_FEE_FOR_TOPUP} tanpa gas, ETH ≤ ${MIN_ETH}, dan BNB ≤ ${MIN_BNB}).`);
    if (!funded.length) {
      log(`Tidak ada wallet lama dengan HYPE / fee di atas ${MIN_HYPE}.`, 'ok');
      state.lastRun = { at: new Date().toISOString(), found: 0, done: 0 };
      return state.lastRun;
    }
    const totalFees = funded.reduce((t, w) => t + w.fees, 0);
    const totalEth = funded.reduce((t, w) => t + (w.eth > MIN_ETH ? w.eth : 0), 0);
    const totalBnb = funded.reduce((t, w) => t + (w.bnb > MIN_BNB ? w.bnb : 0), 0);
    log(`${funded.length} wallet lama punya HYPE / ETH / BNB / fee (fee HYPE belum di-claim ${totalFees.toFixed(4)} · ETH ${totalEth.toFixed(5)} · BNB ${totalBnb.toFixed(5)}), kirim ke wallet luar ${to}…`);
    let done = 0;
    for (const w of funded) {
      try {
        if (hypeOk(w)) await ensureGas(w.address, w);
        const res = await sendFromWallets({ from: [w.address], to, fees: true, tokens: false, native: true }, (msg, kind) => log(msg, kind));
        done += res.done;
      } catch (err) {
        log(`❌ ${w.address.slice(0, 8)}…: ${readableError(err)}`, 'err');
      }
    }
    state.lastRun = { at: new Date().toISOString(), found: funded.length, done };
    return state.lastRun;
  } finally {
    // Hitungan direset walau ada wallet yang gagal, supaya tidak mengulang tiap 15 detik;
    // wallet yang gagal ikut tersapu lagi di putaran berikutnya.
    resetLaunchCount();
    state.running = false;
  }
};

const tick = async () => {
  if (state.running || !autoSweepEnabled() || isAgentBusy()) return;
  if (launchesSinceSweep() < sweepEvery()) return;
  try {
    await runSweep(`Sudah ${launchesSinceSweep()} launch`);
  } catch (err) {
    log(`Sapu wallet gagal: ${readableError(err)}`, 'err');
  }
};

export const startAutoSweep = () => setInterval(tick, CHECK_EVERY_MS);

// Dipanggil agent tepat setelah rotasi: kirim sisa HYPE (+ fee) wallet yang baru ditinggal ke wallet luar.
export const sweepAfterRotation = async (from, chain = 'montra') => {
  if (!autoSweepEnabled() || !from || from === activeAddress()) return 0;
  const to = sweepTarget();
  if (chain in MIN_NATIVE) {
    const cur = chain === 'flap' ? 'BNB' : 'ETH';
    try {
      const amount = await nativeBalance(chain, from);
      if (amount <= MIN_NATIVE[chain]) {
        log(`Sisa wallet lama ${from.slice(0, 8)}… cuma ${amount.toFixed(6)} ${cur} (≤ ${MIN_NATIVE[chain]}), tidak dikirim.`);
        return 0;
      }
      log(`Kirim sisa ${amount.toFixed(6)} ${cur} wallet lama ${from.slice(0, 8)}… → wallet luar ${to.slice(0, 8)}…`);
      const { done } = await sendFromWallets({ from: [from], to, fees: true, tokens: false, native: true }, (msg, kind) => log(msg, kind));
      return done ? amount : 0;
    } catch (err) {
      log(`Kirim sisa wallet lama gagal: ${readableError(err)} (akan ikut sapu berkala).`, 'err');
      return 0;
    }
  }
  try {
    const parts = await hypeParts(from);
    const hype = parts.native + parts.fees;
    if (hype <= MIN_HYPE) {
      log(`Sisa wallet lama ${from.slice(0, 8)}… cuma ${hype.toFixed(5)} HYPE (≤ ${MIN_HYPE}), tidak dikirim.`);
      return 0;
    }
    log(`Kirim sisa ${hype.toFixed(4)} HYPE wallet lama ${from.slice(0, 8)}… → wallet luar ${to.slice(0, 8)}…`);
    await ensureGas(from, parts);
    const { done } = await sendFromWallets({ from: [from], to, fees: true, tokens: false, native: true }, (msg, kind) => log(msg, kind));
    return done ? hype : 0;
  } catch (err) {
    log(`Kirim sisa wallet lama gagal: ${readableError(err)} (akan ikut sapu berkala).`, 'err');
    return 0;
  }
};
