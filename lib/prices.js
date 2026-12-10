// Kurs USD untuk HYPE (Elysium), ETH (Robinhood Chain) dan BNB (BNB Smart Chain) dari CoinGecko.
// Disimpan 60 detik supaya refresh saldo tiap 30 detik dari banyak tab tidak kena rate limit;
// kalau CoinGecko gagal, kurs terakhir yang berhasil tetap dipakai.
const URL_PRICES = 'https://api.coingecko.com/api/v3/simple/price?ids=hyperliquid,ethereum,binancecoin&vs_currencies=usd';
const TTL_MS = 60_000;
const TIMEOUT_MS = 5_000;

let cache = { at: 0, hype: null, eth: null, bnb: null };
let pending = null;

const fetchPrices = async () => {
  const res = await fetch(URL_PRICES, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`CoinGecko HTTP ${res.status}`);
  const json = await res.json();
  return { hype: json.hyperliquid?.usd ?? null, eth: json.ethereum?.usd ?? null, bnb: json.binancecoin?.usd ?? null };
};

export const usdPrices = async () => {
  if (Date.now() - cache.at < TTL_MS) return cache;
  pending ??= fetchPrices()
    .then((p) => { cache = { at: Date.now(), hype: p.hype ?? cache.hype, eth: p.eth ?? cache.eth, bnb: p.bnb ?? cache.bnb }; })
    .catch((err) => console.error(`harga: ${err.message}`))
    .finally(() => { pending = null; });
  await pending;
  return cache;
};
