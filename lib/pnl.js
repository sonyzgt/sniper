// PnL semua token yang pernah di-launch web ini (Montra/HYPE):
//   modal  = semua buy wallet kita di token itu (termasuk buy saat launch)
//   hasil  = semua sell wallet kita (HYPE bersih yang diterima) + fee creator yang dihasilkan token
//   PnL    = hasil − modal (+ nilai token yang masih dipegang, dihitung terpisah sebagai "belum terjual")
// Gas tidak ikut dihitung. Pons tidak punya API trade, jadi tidak masuk.
import fs from 'node:fs';
import { montraJson, RPCS } from './platforms.js';
import { walletHistory, activeAddress } from './wallets.js';
import { launchedTokens } from './launched.js';
import { usdPrices } from './prices.js';

const CONCURRENCY = 4;
const FRESH_MS = 30_000;       // wallet aktif & beberapa wallet terbaru
const STALE_MS = 6 * 3600_000; // wallet lama (sudah ditinggal agent) hampir tidak pernah punya trade baru
const RECENT = 3;
// Disimpan ke disk supaya restart server tidak langsung meminta riwayat ratusan wallet ke Montra sekaligus
// (itu yang membuat IP diblokir Cloudflare).
const TRADES_FILE = new URL('../data/montra-trades.json', import.meta.url);
const tradeCache = (() => {
  try {
    return new Map(Object.entries(JSON.parse(fs.readFileSync(TRADES_FILE, 'utf8'))));
  } catch {
    return new Map();
  }
})(); // address → { at, trades }
let tradesDirty = false;
const saveTrades = () => {
  if (!tradesDirty) return;
  tradesDirty = false;
  try {
    fs.writeFileSync(TRADES_FILE, JSON.stringify(Object.fromEntries(tradeCache)));
  } catch (err) {
    console.error(`Gagal menyimpan cache trade Montra: ${err.message}`);
  }
};

const getJson = (path) => montraJson(path);

const walletTrades = async (address, ttl) => {
  const hit = tradeCache.get(address);
  if (hit && Date.now() - hit.at < ttl) return hit.trades;
  // endpoint ini tidak menerima ?limit / ?before: hanya 50 trade terakhir per wallet. Cukup, karena
  // agent pindah wallet tiap siklus sehingga satu wallet hanya punya sedikit trade.
  try {
    const { trades = [] } = await getJson(`/api/wallets/${address.toLowerCase()}/trades`);
    tradeCache.set(address, { at: Date.now(), trades });
    tradesDirty = true;
    return trades;
  } catch (err) {
    if (hit) return hit.trades; // API gagal / diblokir: pakai data terakhir
    throw err;
  }
};

// Penjualan lewat kontrak perantara (router) tercatat di Montra atas nama kontrak itu, bukan wallet kita,
// jadi tidak muncul di riwayat trade wallet. Untuk token yang tampak "belum terjual", cek sell lain di token
// itu: kalau pengirim asli transaksinya (tx.from) wallet kita, hitung sebagai penjualan kita.
const routedCache = new Map(); // token → { at, sells: [{ quote, amount }] }
const ROUTED_MS = 10 * 60_000;

const txSenders = async (hashes) => {
  if (!hashes.length) return new Map();
  const res = await fetch(RPCS.montra, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15_000),
    body: JSON.stringify(hashes.map((h, id) => ({ jsonrpc: '2.0', id, method: 'eth_getTransactionByHash', params: [h] }))),
  });
  const out = new Map();
  for (const r of [].concat(await res.json())) if (r?.result) out.set(r.result.hash.toLowerCase(), r.result.from.toLowerCase());
  return out;
};

const routedSells = async (token, ours) => {
  const hit = routedCache.get(token);
  if (hit && Date.now() - hit.at < ROUTED_MS) return hit.sells;
  const { trades = [] } = await getJson(`/api/tokens/${token}/trades?limit=200`);
  const candidates = trades.filter((t) => !t.isBuy && !ours.has(String(t.sender).toLowerCase()));
  const senders = new Map();
  for (let i = 0; i < candidates.length; i += 40) {
    for (const [k, v] of await txSenders(candidates.slice(i, i + 40).map((t) => t.txHash))) senders.set(k, v);
  }
  const sells = candidates
    .filter((t) => ours.has(senders.get(t.txHash.toLowerCase())))
    .map((t) => ({ quote: Number(t.quoteAmount) / 1e18, amount: Number(t.tokenAmount) / 1e18 }));
  routedCache.set(token, { at: Date.now(), sells });
  return sells;
};

// Montra memberi waktu sebagai angka milidetik; ubah ke ISO supaya bisa diurutkan & dibaca browser.
const toMs = (v) => (typeof v === 'number' ? v : Date.parse(v) || 0);
const toIso = (v) => (toMs(v) ? new Date(toMs(v)).toISOString() : null);

const pool = async (items, fn) => {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i).catch(() => null);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return out;
};

const buildReport = async () => {
  const wallets = walletHistory().map((w) => w.address);
  const active = activeAddress();
  const [{ tokens }, prices, tradeLists] = await Promise.all([
    launchedTokens(),
    usdPrices(),
    pool(wallets, (a, i) => walletTrades(a, a === active || i >= wallets.length - RECENT ? FRESH_MS : STALE_MS)),
  ]);
  saveTrades();

  const byToken = new Map();
  for (const t of tradeLists.flat().filter(Boolean)) {
    const key = String(t.token).toLowerCase();
    const row = byToken.get(key) || { buy: 0, sell: 0, boughtTokens: 0, soldTokens: 0, buys: 0, sells: 0, lastTradeAt: 0 };
    const quote = Number(t.quoteAmount) / 1e18;
    const amount = Number(t.tokenAmount) / 1e18;
    if (t.isBuy) { row.buy += quote; row.boughtTokens += amount; row.buys += 1; } else { row.sell += quote; row.soldTokens += amount; row.sells += 1; }
    row.lastTradeAt = Math.max(row.lastTradeAt, t.t || 0);
    byToken.set(key, row);
  }

  const ours = new Set(wallets.map((a) => a.toLowerCase()));
  const unsold = [...byToken.entries()].filter(([, r]) => r.boughtTokens - r.soldTokens > r.boughtTokens * 0.001).map(([k]) => k);
  const routed = await pool(unsold, (token) => routedSells(token, ours));
  unsold.forEach((token, i) => {
    for (const sell of routed[i] || []) {
      const row = byToken.get(token);
      row.sell += sell.quote;
      row.soldTokens += sell.amount;
      row.sells += 1;
    }
  });

  const rows = tokens.filter((t) => t.platform === 'montra').map((t) => {
    const tr = byToken.get(t.address.toLowerCase()) || { buy: 0, sell: 0, boughtTokens: 0, soldTokens: 0, buys: 0, sells: 0 };
    const held = Math.max(0, tr.boughtTokens - tr.soldTokens);
    // sisa sangat kecil dari pembulatan dianggap habis
    const heldValue = held > tr.boughtTokens * 0.001 ? held * t.price : 0;
    const fees = t.creatorFees || 0;
    const realized = tr.sell + fees - tr.buy;
    return {
      address: t.address, name: t.name, symbol: t.symbol, image: t.image, url: t.url, launchedAt: toIso(t.launchedAt),
      buy: tr.buy, sell: tr.sell, fees, feesClaimed: t.creatorClaimed || 0, buys: tr.buys, sells: tr.sells,
      heldValue, realized, pnl: realized + heldValue, athMcapUsd: t.athMcapUsd ?? null,
    };
  }).sort((a, b) => toMs(b.launchedAt) - toMs(a.launchedAt)); // terbaru di atas

  const sum = (k) => rows.reduce((s, r) => s + (r[k] || 0), 0);
  const totals = {
    tokens: rows.length,
    buy: sum('buy'), sell: sum('sell'), fees: sum('fees'), feesClaimed: sum('feesClaimed'), heldValue: sum('heldValue'),
    realized: sum('realized'), pnl: sum('pnl'),
    wins: rows.filter((r) => r.pnl > 0).length,
  };
  const today = new Date().toDateString();
  const todayRows = rows.filter((r) => r.launchedAt && new Date(r.launchedAt).toDateString() === today);
  totals.today = { tokens: todayRows.length, pnl: todayRows.reduce((s, r) => s + r.pnl, 0) };

  return { currency: 'HYPE', hypeUsd: prices.hype ?? null, totals, tokens: rows, updatedAt: new Date().toISOString() };
};

// Hasil dipakai bersama 30 detik; panggilan bersamaan menunggu perhitungan yang sama.
const RESULT_MS = 30_000;
let memo = null;
export const pnlReport = () => {
  if (memo && (memo.pending || Date.now() - memo.at < RESULT_MS)) return memo.promise;
  const entry = { at: 0, pending: true };
  entry.promise = buildReport()
    .then((r) => { entry.at = Date.now(); return r; })
    .catch((err) => { if (memo === entry) memo = null; throw err; })
    .finally(() => { entry.pending = false; });
  memo = entry;
  return entry.promise;
};

// hitung sekali saat server nyala supaya panel PnL tidak menunggu lama saat pertama dibuka
setTimeout(() => pnlReport().catch(() => {}), 5_000);

// Rincian satu token yang di-launch wallet `wallet`: beli & jual wallet itu (+ jual lewat router) dan fee creator token.
// local: { soldFor, buyAmount } dari transaksi agent sendiri — dipakai kalau Montra belum mengindeks / sedang rate limit.
export const tokenBreakdown = async (token, wallet, local = {}) => {
  const key = String(token).toLowerCase();
  tradeCache.delete(wallet);
  routedCache.delete(key);
  const [trades, detail] = await Promise.all([
    walletTrades(wallet, 0).catch(() => []),
    getJson(`/api/tokens/${token}`).catch(() => null),
  ]);
  let buy = 0, sell = 0, bought = 0, sold = 0;
  for (const t of trades.filter((x) => String(x.token).toLowerCase() === key)) {
    const q = Number(t.quoteAmount) / 1e18;
    const a = Number(t.tokenAmount) / 1e18;
    if (t.isBuy) { buy += q; bought += a; } else { sell += q; sold += a; }
  }
  if (bought - sold > bought * 0.001) {
    for (const s of await routedSells(key, new Set([wallet.toLowerCase()])).catch(() => [])) sell += s.quote;
  }
  // HYPE yang benar-benar masuk dari sell (selisih saldo) lebih akurat daripada indeks Montra
  if (local.soldFor != null && local.soldFor > 0) sell = local.soldFor;
  if (!buy && local.buyAmount) buy = local.buyAmount;
  return { buy, sell, fees: Number(detail?.stats?.creatorFees || 0) / 1e18 };
};
