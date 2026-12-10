// Volume DEX Elysium & Robinhood Chain, diambil tiap 5 menit:
//  - 5 mnt / 15 mnt / 1 jam: jumlah volume pool teratas di GeckoTerminal (GECKO_PAGES × 20 pool per chain)
//  - 24 jam, perubahan harian & volume Montra/Pons: DefiLlama
// Riwayat (24 jam terakhir) disimpan di data/chain-volume.json untuk grafik kecil di dashboard.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const REFRESH_MS = 5 * 60_000;
const KEEP = 288; // 24 jam cuplikan 5 menit
const GECKO_PAGES = 3; // 60 pool teratas per chain; API gratis ±30 permintaan/menit
const CHAINS = [
  { key: 'elysium', name: 'Elysium', llama: 'elysium', gecko: 'elysium', platform: /^montra/i, platformName: 'Montra' },
  { key: 'robinhood', name: 'Robinhood', llama: 'robinhood', gecko: 'robinhood', platform: /^pons/i, platformName: 'Pons' },
];
const file = fileURLToPath(new URL('../data/chain-volume.json', import.meta.url));

let store = { updatedAt: null, chains: {}, history: {} };
try { store = { ...store, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch {}
let lastError = null;

const save = () => {
  try {
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(store));
    fs.renameSync(`${file}.tmp`, file);
  } catch (err) {
    console.error(`chain-volume: ${err.message}`);
  }
};

const fetchChain = async (c) => {
  const url = `https://api.llama.fi/overview/dexs/${c.llama}?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true`;
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`DefiLlama ${c.name} ${res.status}`);
  const d = await res.json();
  const protocols = (d.protocols || []).filter((p) => p.total24h > 0).sort((a, b) => b.total24h - a.total24h);
  const plat = protocols.find((p) => c.platform.test(p.name));
  return {
    name: c.name,
    volume24h: d.total24h ?? null,
    prev24h: d.total48hto24h ?? null,
    change1d: d.change_1d ?? null,
    volume7d: d.total7d ?? null,
    top: protocols.slice(0, 3).map((p) => ({ name: p.name, volume24h: p.total24h })),
    platform: plat ? { name: c.platformName, volume24h: plat.total24h, change1d: plat.change_1d ?? null } : null,
  };
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Volume terbaru (5 mnt, 15 mnt, 1 jam) = jumlah pool teratas berdasarkan volume 24 jam.
const fetchRecent = async (c) => {
  const sum = { m5: 0, m15: 0, h1: 0, pools: 0 };
  for (let page = 1; page <= GECKO_PAGES; page += 1) {
    const url = `https://api.geckoterminal.com/api/v2/networks/${c.gecko}/pools?page=${page}&sort=h24_volume_usd_desc`;
    let res;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
      if (res.status !== 429) break;
      await sleep(20_000); // batas permintaan API gratis: tunggu lalu coba lagi
    }
    if (!res.ok) {
      if (page === 1) throw new Error(`GeckoTerminal ${c.name} ${res.status}`);
      break; // halaman pertama sudah ada, sisanya opsional
    }
    const { data = [] } = await res.json();
    for (const p of data) {
      const v = p.attributes?.volume_usd || {};
      sum.m5 += Number(v.m5) || 0;
      sum.m15 += Number(v.m15) || 0;
      sum.h1 += Number(v.h1) || 0;
      sum.pools += 1;
    }
    if (data.length < 20) break;
    await sleep(2500);
  }
  return sum;
};

export const refreshChainStats = async () => {
  const results = await Promise.allSettled(CHAINS.map(fetchChain));
  // GeckoTerminal satu per satu supaya tidak kena batas permintaan
  const recent = [];
  for (const c of CHAINS) recent.push(await fetchRecent(c).then((value) => ({ value }), (reason) => ({ reason })));
  const at = new Date().toISOString();
  results.forEach((r, i) => {
    const { key } = CHAINS[i];
    const prev = store.chains[key] || {};
    const rec = recent[i].value || null;
    if (r.status !== 'fulfilled' && !rec) return;
    store.chains[key] = { ...prev, ...(r.status === 'fulfilled' ? r.value : {}), ...(rec ? { recent: { ...rec, at } } : {}) };
    const h = (store.history[key] ||= []);
    h.push({ at, v: store.chains[key].volume24h ?? null, m5: rec ? rec.m5 : null });
    if (h.length > KEEP) h.splice(0, h.length - KEEP);
  });
  const failed = [...results.filter((r) => r.status === 'rejected'), ...recent.filter((r) => r.reason)];
  lastError = failed.length ? failed.map((r) => r.reason.message).join(' · ') : null;
  if (failed.length < results.length + recent.length) {
    store.updatedAt = at;
    save();
  }
  return chainStats();
};

export const chainStats = () => ({
  updatedAt: store.updatedAt,
  nextAt: store.updatedAt ? new Date(Date.parse(store.updatedAt) + REFRESH_MS).toISOString() : null,
  refreshSeconds: REFRESH_MS / 1000,
  lastError,
  chains: CHAINS.map((c) => ({ key: c.key, ...(store.chains[c.key] || { name: c.name }), history: store.history[c.key] || [] })),
});

export const startChainStats = () => {
  refreshChainStats().catch(() => {});
  setInterval(() => refreshChainStats().catch(() => {}), REFRESH_MS);
};
