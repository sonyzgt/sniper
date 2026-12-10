// Daftar token yang pernah di-launch web ini (semua wallet, termasuk yang lama) + market cap sekarang & ATH.
// Montra: detail token + candle dari API Montra; ATH mcap = harga tertinggi candle × supply beredar.
// Pons tidak punya API harga/riwayat, jadi hanya ditampilkan dengan tautannya.
import { montraJson, montraTokensOf, ponsTokensOf, prefetchPonsTokens, flapTokensOf } from './platforms.js';
import { walletHistory } from './wallets.js';
import { PLATFORMS } from '../public/launch-config.js';

const CACHE_MS = 5 * 60_000;
const CONCURRENCY = 3;
const cache = new Map(); // address → { at, data }

const getJson = (path) => montraJson(path);

// Candle 1 jam memberi waktu ATH yang cukup tepat; candle harian jadi cadangan kalau riwayat 1 jam terpotong.
const athOf = (candles, supplyTokens) => {
  let best = null;
  for (const c of candles) {
    const high = Number(c.high);
    if (!best || high > best.high) best = { high, t: c.t, usd: c.quoteUsd };
  }
  if (!best) return null;
  const mcap = best.high * supplyTokens;
  return { mcap, mcapUsd: best.usd ? mcap * best.usd : null, at: best.t };
};

const montraDetail = async (t) => {
  const hit = cache.get(t.address.toLowerCase());
  // token lama jarang berubah: data disimpan lebih lama supaya API Montra tidak kena rate limit
  const age = hit ? Date.now() - Number(hit.data.launchedAt || 0) : 0;
  const ttl = age > 24 * 3600_000 ? 6 * 3600_000 : age > 6 * 3600_000 ? 30 * 60_000 : age > 3600_000 ? 10 * 60_000 : CACHE_MS;
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  // API sibuk → pakai data terakhir yang pernah berhasil, supaya token tidak hilang dari daftar / PnL
  const detail = getJson(`/api/tokens/${t.address}`).catch((err) => {
    if (hit) return null;
    throw err;
  });
  const [d, h1, d1] = await Promise.all([
    detail,
    getJson(`/api/tokens/${t.address}/candles?interval=1h`).catch(() => ({ candles: [] })),
    getJson(`/api/tokens/${t.address}/candles?interval=1d`).catch(() => ({ candles: [] })),
  ]);
  if (!d) return hit.data;
  const supplyTokens = (Number(d.supply) - Number(d.burned || 0)) / 1e18;
  const hourly = athOf(h1.candles || [], supplyTokens);
  const daily = athOf(d1.candles || [], supplyTokens);
  const ath = daily && (!hourly || daily.mcap > hourly.mcap * 1.0001) ? daily : hourly;
  const nowMcap = Number(d.marketCap);
  const data = {
    platform: 'montra', address: d.address, name: d.name, symbol: d.symbol, image: d.imageUrl,
    creator: d.creator, launchedAt: d.launchedAt, url: PLATFORMS.montra.tokenUrl(d.address),
    website: d.metadata?.website || '', twitter: d.metadata?.twitter || '',
    currency: d.quote?.symbol || 'HYPE', quoteUsd: d.quote?.usd ?? null,
    mcap: nowMcap, mcapUsd: d.marketCapUsd ?? null,
    // ATH tidak boleh di bawah mcap sekarang (candle terakhir bisa belum tertutup)
    athMcap: Math.max(ath?.mcap ?? 0, nowMcap), athMcapUsd: ath && ath.mcap >= nowMcap ? ath.mcapUsd : d.marketCapUsd ?? null,
    athAt: ath && ath.mcap >= nowMcap ? ath.at : d.lastTradeAt,
    holders: d.holders, swaps: d.swaps, volume24hUsd: d.volume24hUsd ?? null,
    stage: d.graduation?.stage || null,
    price: Number(d.price) || 0,
    // fee creator (HYPE) yang dihasilkan token ini untuk wallet kita: total & yang sudah di-claim
    creatorFees: Number(d.stats?.creatorFees || 0) / 1e18,
    creatorClaimed: Number(d.stats?.creatorClaimed || 0) / 1e18,
  };
  cache.set(t.address.toLowerCase(), { at: Date.now(), data });
  return data;
};

const pool = async (items, fn) => {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]).catch((err) => ({ error: err.message, item: items[i] }));
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return out;
};

export const launchedTokens = async () => {
  const wallets = walletHistory().map((w) => w.address);
  const ours = new Set(wallets.map((a) => a.toLowerCase()));

  const montraLists = await Promise.all(wallets.map((a) => montraTokensOf(a).catch(() => [])));
  const montra = [...new Map(montraLists.flat().map((t) => [t.address.toLowerCase(), t])).values()];
  const details = await pool(montra, montraDetail);
  const ok = details.filter((d) => !d.error && ours.has(String(d.creator).toLowerCase()));

  await prefetchPonsTokens(wallets).catch(() => {});
  const ponsLists = await Promise.all(wallets.map((a) => ponsTokensOf(a).catch(() => [])));
  const pons = ponsLists.flatMap((list, i) => (list || []).map((t) => ({
    platform: 'pons', address: t.token, name: null, symbol: null, creator: wallets[i], version: t.version,
    url: PLATFORMS.pons.tokenUrl(t.token), tx: t.tx,
  })));

  const flap = wallets.flatMap((w) => flapTokensOf(w).map((t) => ({
    platform: 'flap', address: t.token, name: t.name, symbol: t.symbol, creator: w,
    url: PLATFORMS.flap.tokenUrl(t.token), tx: t.tx,
  })));

  return {
    tokens: [...ok, ...pons, ...flap],
    failed: details.filter((d) => d.error).length,
    updatedAt: new Date().toISOString(),
  };
};
