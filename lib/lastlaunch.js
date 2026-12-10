// Market cap live token yang terakhir di-launch (manual maupun agent), untuk kotak kecil di kiri bawah dashboard.
// Montra: API Montra; Pons & Flap: DexScreener (pair dengan likuiditas terbesar). Diganti otomatis tiap ada launch baru.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { montraJson } from './platforms.js';

const file = fileURLToPath(new URL('../data/last-launch.json', import.meta.url));
const FAST_MS = 6_000;       // 24 jam pertama setelah launch
const SLOW_MS = 60_000;      // setelahnya
const KEEP = 240;

let state = null;
try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
let timer = null;
let busy = false;

const save = () => {
  try {
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(state));
    fs.renameSync(`${file}.tmp`, file);
  } catch (err) {
    console.error(`last-launch: ${err.message}`);
  }
};

const getJson = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`${new URL(url).hostname} ${res.status}`);
  return res.json();
};

const fetchMcap = async (s) => {
  if (s.platform === 'montra') {
    const d = await montraJson(`/api/tokens/${s.token.toLowerCase()}`);
    return { usd: d.marketCapUsd ?? null, native: Number(d.marketCap) || null, holders: d.holders ?? null };
  }
  const network = s.platform === 'flap' ? 'bsc' : 'robinhood';
  const pairs = await getJson(`https://api.dexscreener.com/tokens/v1/${network}/${s.token}`);
  const best = (Array.isArray(pairs) ? pairs : []).sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0];
  if (!best) return { usd: null, native: null, holders: null, pending: true }; // belum terindeks DexScreener
  return { usd: best.marketCap ?? best.fdv ?? null, native: null, holders: null };
};

const poll = async () => {
  if (!state || busy) return;
  busy = true;
  try {
    const m = await fetchMcap(state);
    if (m.usd != null) {
      state.mcapUsd = m.usd;
      state.mcapNative = m.native;
      state.holders = m.holders;
      state.startMcapUsd ??= m.usd;
      state.athUsd = Math.max(state.athUsd || 0, m.usd);
      state.history = [...(state.history || []), { t: Date.now(), v: m.usd }].slice(-KEEP);
      state.error = null;
    } else {
      state.error = m.pending ? 'Menunggu data DexScreener…' : 'Mcap belum tersedia';
    }
    state.updatedAt = new Date().toISOString();
    save();
  } catch (err) {
    state.error = err.message;
  } finally {
    busy = false;
  }
};

const schedule = () => {
  clearTimeout(timer);
  if (!state) return;
  const young = Date.now() - Date.parse(state.launchedAt) < 24 * 3600_000;
  timer = setTimeout(async () => { await poll(); schedule(); }, young ? FAST_MS : SLOW_MS);
};

// Dipanggil saat ada launch baru: kotak langsung pindah ke token ini.
export const setLastLaunch = (info) => {
  state = {
    platform: info.platform, token: info.token, name: info.name, symbol: info.symbol, image: info.image || null,
    url: info.url, by: info.by, launchedAt: info.at || new Date().toISOString(),
    mcapUsd: null, mcapNative: null, startMcapUsd: null, athUsd: null, holders: null, history: [], error: null, updatedAt: null,
  };
  save();
  poll().finally(schedule);
};

export const lastLaunchState = () => state;

// Saat server nyala tanpa catatan: pakai token Montra terbaru yang pernah di-launch web ini.
export const startLastLaunch = async () => {
  if (state) return poll().finally(schedule);
  try {
    const { launchedTokens } = await import('./launched.js');
    const { tokens } = await launchedTokens();
    const latest = tokens.filter((t) => t.platform === 'montra' && t.launchedAt)
      .sort((a, b) => Number(b.launchedAt) - Number(a.launchedAt))[0];
    if (latest && !state) {
      setLastLaunch({ platform: 'montra', token: latest.address, name: latest.name, symbol: latest.symbol, image: latest.image,
        url: latest.url, at: new Date(Number(latest.launchedAt)).toISOString() });
    }
  } catch (err) {
    console.error(`last-launch: ${err.message}`);
  }
};
