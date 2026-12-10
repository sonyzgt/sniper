// Pengaturan web yang perlu bertahan setelah server restart (data/settings.json).
import fs from 'node:fs';

const FILE = new URL('../data/settings.json', import.meta.url);
const settings = (() => {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return {};
  }
})();

const save = () => fs.writeFileSync(FILE, JSON.stringify(settings, null, 2));

export const autoSellEnabled = () => settings.autoSell === true;

export const setAutoSell = (enabled) => {
  settings.autoSell = enabled === true;
  save();
  return settings.autoSell;
};

export const bioAgentEnabled = () => settings.bioAgent === true;

export const setBioAgent = (enabled) => {
  settings.bioAgent = enabled === true;
  save();
  return settings.bioAgent;
};

// Agent dijeda: tetap ON, antrean tidak dihapus, hanya berhenti di titik aman sampai dilanjutkan.
export const agentPaused = () => settings.agentPaused === true;
export const setAgentPausedSetting = (paused) => {
  settings.agentPaused = paused === true;
  save();
  return settings.agentPaused;
};

// Jeda jual (detik) yang dipakai bersama: Sell all, auto sell setelah launch manual, dan agent.
export const SELL_DELAY_MAX = 600;
const DEFAULT_SELL_DELAY = 3;

const clampSellDelay = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return DEFAULT_SELL_DELAY;
  return Math.min(SELL_DELAY_MAX, Math.max(0, Math.round(n * 10) / 10));
};

// settings.agentSellDelaySeconds = nama lama sebelum jedanya berlaku untuk semua penjualan
export const sellDelaySeconds = () => clampSellDelay(settings.sellDelaySeconds ?? settings.agentSellDelaySeconds ?? DEFAULT_SELL_DELAY);

export const setSellDelaySeconds = (seconds) => {
  settings.sellDelaySeconds = clampSellDelay(seconds);
  delete settings.agentSellDelaySeconds;
  save();
  return settings.sellDelaySeconds;
};

// Sapu wallet lama: tiap N launch berhasil, saldo wallet lama dikirim ke wallet aktif.
const DEFAULT_SWEEP_EVERY = 20;
const clampSweepEvery = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(1000, Math.max(1, n)) : DEFAULT_SWEEP_EVERY;
};

export const autoSweepEnabled = () => settings.autoSweep !== false;
export const sweepEvery = () => clampSweepEvery(settings.sweepEvery ?? DEFAULT_SWEEP_EVERY);
export const launchesSinceSweep = () => Number(settings.launchesSinceSweep) || 0;

// Tujuan sapu: wallet luar pemilik (bukan wallet web). Alamat sudah divalidasi pemanggil.
export const DEFAULT_SWEEP_TARGET = '0x9792f71d4d74495c9345f23778e8898c7673ca1b';
export const sweepTarget = () => settings.sweepTarget || DEFAULT_SWEEP_TARGET;

export const setSweepConfig = ({ enabled, every, target } = {}) => {
  if (typeof enabled === 'boolean') settings.autoSweep = enabled;
  if (every !== undefined) settings.sweepEvery = clampSweepEvery(every);
  if (target) settings.sweepTarget = target;
  save();
};

export const countLaunch = () => {
  settings.launchesSinceSweep = launchesSinceSweep() + 1;
  save();
  return settings.launchesSinceSweep;
};

export const resetLaunchCount = () => {
  settings.launchesSinceSweep = 0;
  save();
};

// Tier Montra yang dipakai agent saat launch: tax (pips, 10000 = 1%) & anti-snipe (detik, 0 = tanpa).
// Kombinasinya divalidasi terhadap config Montra oleh server sebelum disimpan.
export const agentTaxPips = () => Number(settings.agentTaxPips) || 30000;
export const agentAntiSnipeSeconds = () => (settings.agentAntiSnipeSeconds == null ? 5 : Number(settings.agentAntiSnipeSeconds));
export const setAgentTier = ({ taxPips, antiSnipeSeconds }) => {
  settings.agentTaxPips = Number(taxPips);
  settings.agentAntiSnipeSeconds = Number(antiSnipeSeconds);
  save();
};

// Agent tidak launch akun yang follower-nya lebih dari batas ini (default 10).
export const MAX_FOLLOWERS_LIMIT = 100000;
export const agentMaxFollowers = () => (settings.agentMaxFollowers == null ? 10 : Number(settings.agentMaxFollowers));
export const setAgentMaxFollowers = (n) => {
  const v = Math.round(Number(n));
  settings.agentMaxFollowers = Number.isFinite(v) ? Math.min(MAX_FOLLOWERS_LIMIT, Math.max(0, v)) : 10;
  save();
  return settings.agentMaxFollowers;
};

// Chat Telegram pemilik (ditangkap otomatis saat /start ke bot)
export const telegramChatId = () => settings.telegramChatId || null;
export const setTelegramChatId = (id) => {
  settings.telegramChatId = id;
  save();
};

// Bot publik: semua chat yang /start (pribadi) atau menambahkan bot (grup / channel) ikut menerima notif.
// Chat pemilik (telegramChatId) selalu ikut.
export const telegramSubscribers = () => {
  const list = new Set((settings.telegramSubscribers || []).map(Number));
  if (settings.telegramChatId) list.add(Number(settings.telegramChatId));
  return [...list];
};
export const addTelegramSubscriber = (id) => {
  const list = new Set((settings.telegramSubscribers || []).map(Number));
  if (list.has(Number(id))) return false;
  list.add(Number(id));
  settings.telegramSubscribers = [...list];
  save();
  return true;
};
export const removeTelegramSubscriber = (id) => {
  settings.telegramSubscribers = (settings.telegramSubscribers || []).map(Number).filter((x) => x !== Number(id));
  if (Number(settings.telegramChatId) === Number(id)) delete settings.telegramChatId;
  save();
};

// Chain tempat agent launch: 'montra' (Elysium, HYPE), 'pons' (Robinhood Chain, ETH) atau 'flap' (BNB Smart Chain, BNB).
export const AGENT_CHAINS = ['montra', 'pons', 'flap'];
const toChain = (key) => (AGENT_CHAINS.includes(key) ? key : 'montra');
export const agentChain = () => toChain(settings.agentChain);
export const setAgentChain = (key) => {
  settings.agentChain = toChain(key);
  save();
  return settings.agentChain;
};

// Buy agent saat launch per chain: acak antara min–max (min = max → jumlah tetap).
// Montra dalam HYPE (default 1–1,5), Pons dalam ETH (default 0,03–0,05 ≈ nilai yang sama), Flap dalam BNB.
export const BUY_LIMIT = 100;
const BUY_KEYS = {
  montra: ['agentBuyMin', 'agentBuyMax', 1, 1.5],
  pons: ['ponsBuyMin', 'ponsBuyMax', 0.03, 0.05],
  flap: ['flapBuyMin', 'flapBuyMax', 0.05, 0.1],
};
const clampBuy = (v, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(BUY_LIMIT, Math.round(n * 100000) / 100000) : fallback;
};
export const agentBuyRange = (chain = agentChain()) => {
  const [kMin, kMax, dMin, dMax] = BUY_KEYS[chain] || BUY_KEYS.montra;
  const min = clampBuy(settings[kMin], dMin);
  const max = clampBuy(settings[kMax], dMax);
  return { min: Math.min(min, max), max: Math.max(min, max) };
};
export const setAgentBuyRange = ({ min, max }, chain = agentChain()) => {
  const [kMin, kMax] = BUY_KEYS[chain] || BUY_KEYS.montra;
  const lo = clampBuy(min, agentBuyRange(chain).min);
  const hi = clampBuy(max, lo);
  settings[kMin] = Math.min(lo, hi);
  settings[kMax] = Math.max(lo, hi);
  save();
  return agentBuyRange(chain);
};

// Creator tax token Pons (bps, 100 = 1%, maks 10%) — masuk ke wallet kita tiap trade.
export const ponsTaxBps = () => (settings.ponsTaxBps == null ? 300 : Number(settings.ponsTaxBps));
export const setPonsTaxBps = (bps) => {
  const v = Math.round(Number(bps));
  settings.ponsTaxBps = Number.isFinite(v) ? Math.min(1000, Math.max(0, v)) : 300;
  save();
  return settings.ponsTaxBps;
};

// Kata kunci bio kandidat agent per chain, diatur dari dashboard. null = pakai default dari .env.
export const BIO_KEYWORDS_MAX = 20;
export const bioKeywordsFor = (chain) => {
  const list = settings.bioKeywords?.[toChain(chain)];
  return Array.isArray(list) && list.length ? list : null;
};
export const setBioKeywordsFor = (chain, list) => {
  settings.bioKeywords = { ...settings.bioKeywords, [toChain(chain)]: list.slice(0, BIO_KEYWORDS_MAX) };
  save();
  return settings.bioKeywords[toChain(chain)];
};

// Tax token Flap (bps, buy = sell). Flap hanya menerima 1–10%. Seluruh tax (setelah fee protokol) masuk ke wallet yang launch.
export const FLAP_TAX_MIN = 100;
export const FLAP_TAX_MAX = 1000;
export const flapTaxBps = () => (settings.flapTaxBps == null ? 300 : Number(settings.flapTaxBps));
export const setFlapTaxBps = (bps) => {
  const v = Math.round(Number(bps));
  settings.flapTaxBps = Number.isFinite(v) ? Math.min(FLAP_TAX_MAX, Math.max(FLAP_TAX_MIN, v)) : 300;
  save();
  return settings.flapTaxBps;
};
