// Agent otomatis khusus kolom elysium_bio:
// Skip akun tanpa link website (profil / postingan) / follower > batas / tanpa postingan → cek tweet akun baru (skip jika sudah pernah posting 0x / alamat kontrak,
// atau ada jejak CA yang sudah dihapus: alamat 0x di profil / di balasan & mention orang lain) → launch di Montra
// (tax & anti-snipe sesuai setelan agent, default 3% / 5 detik, buy random 1–1.5 HYPE, ticker fallback = nama coin) →
// tunggu jeda jual (setelan bersama, default 3 detik) lalu sell → claim fee → bridge Elysium → Solana → Elysium wallet baru → lanjut pantau.
import { LIMITS, tickerFromBio, truncateBytes } from '../public/launch-config.js';
import { montraConfig } from './platforms.js';
import { launch, rotateViaSolana, readableError, hypeAvailable, nativeBalance, moveCapital } from './onchain.js';
import { PLATFORMS } from '../public/launch-config.js';
import { bioAgentEnabled, setBioAgent, sellDelaySeconds, setSellDelaySeconds, agentTaxPips, agentAntiSnipeSeconds, setAgentTier, SELL_DELAY_MAX, agentMaxFollowers, setAgentMaxFollowers, MAX_FOLLOWERS_LIMIT, agentBuyRange, setAgentBuyRange, BUY_LIMIT, agentChain, setAgentChain, AGENT_CHAINS, ponsTaxBps, setPonsTaxBps, flapTaxBps, setFlapTaxBps, agentPaused, setAgentPausedSetting } from './settings.js';
import { activeAddress } from './wallets.js';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// "3%" dari 30000 pips, "5 dtk" / "tanpa anti-snipe" dari detik
export const taxLabel = (pips) => `${(pips / 10000).toLocaleString('id-ID')}%`;
export const antiSnipeLabel = (sec) => {
  if (!sec) return 'tanpa anti-snipe';
  if (sec % 60 === 0) return `anti-snipe ${sec / 60} mnt`;
  return `anti-snipe ${sec} dtk`;
};
const MAX_TWEET_PAGES = 3;
const MAX_LOGS = 120;

const state = {
  running: false,
  phase: 'idle',
  currentTarget: null,
  lastError: null,
  queue: null, // Launch all: { total, done, launched }
  logs: [],
};

let hooks = { onStatus: () => {}, onLog: () => {} };

// Catatan per akun X yang sudah diproses agent (data/agent-checked.json):
//   { [userId]: { username, status: 'launched' | 'posted', reason?, token?, at } }
// Dipakai Launch all supaya akun tidak di-launch dua kali dan tweet-nya tidak dicek ulang (hemat kredit X).
const checkedFile = fileURLToPath(new URL('../data/agent-checked.json', import.meta.url));
let checked = {};
try { checked = JSON.parse(fs.readFileSync(checkedFile, 'utf8')); } catch {}
const saveChecked = () => {
  try {
    fs.writeFileSync(`${checkedFile}.tmp`, JSON.stringify(checked, null, 2));
    fs.renameSync(`${checkedFile}.tmp`, checkedFile);
  } catch (err) {
    console.error(`agent-checked: ${err.message}`);
  }
};
const mark = (event, status, extra = {}) => {
  checked[event.id] = { username: event.username, status, ...extra, at: new Date().toISOString() };
  saveChecked();
};
const marks = () => Object.fromEntries(Object.entries(checked).map(([id, v]) => [id, v.status]));

export const initAgent = (handlers = {}) => {
  hooks = {
    onStatus: handlers.onStatus || (() => {}),
    onLog: handlers.onLog || (() => {}),
    afterRotation: handlers.afterRotation,
    onCycleDone: handlers.onCycleDone,
  };
};

export const agentState = () => ({
  enabled: bioAgentEnabled(),
  paused: agentPaused(),
  sellDelaySeconds: sellDelaySeconds(),
  taxPips: agentTaxPips(),
  antiSnipeSeconds: agentAntiSnipeSeconds(),
  maxFollowers: agentMaxFollowers(),
  chain: agentChain(),
  currency: PLATFORMS[agentChain()].currency,
  buyMin: agentBuyRange().min,
  buyMax: agentBuyRange().max,
  ponsTaxBps: ponsTaxBps(),
  flapTaxBps: flapTaxBps(),
  limits: { sellDelay: SELL_DELAY_MAX, maxFollowers: MAX_FOLLOWERS_LIMIT, buy: BUY_LIMIT },
  running: state.running,
  canSkipCheck: !!skipCheck,
  phase: state.phase,
  currentTarget: state.currentTarget,
  lastError: state.lastError,
  activeWallet: activeAddress(),
  queue: state.queue,
  marks: marks(),
  logs: state.logs,
});

export const isAgentBusy = () => state.running;

// ---------- jeda (pause / play) ----------
// Jeda tidak menghentikan batch: agent menunggu di titik aman (sebelum cek akun berikutnya / sebelum launch)
// lalu lanjut dari posisi yang sama. Siklus yang sudah launch tetap diselesaikan (sell + rotasi) supaya dana tidak nyangkut.
const pauseWaiters = new Set();
const wakePaused = () => {
  [...pauseWaiters].forEach((resolve) => resolve());
  pauseWaiters.clear();
};

export const setAgentPaused = (paused) => {
  const next = paused === true;
  if (next === agentPaused()) return agentState();
  setAgentPausedSetting(next);
  if (next) {
    addLog(state.running
      ? '⏸ Agent dijeda: siklus yang sedang jalan diselesaikan dulu, lalu berhenti sebelum akun berikutnya. Antrean tetap tersimpan.'
      : '⏸ Agent dijeda. Kandidat baru ditahan sampai dilanjutkan.', 'warn');
  } else {
    addLog('▶ Agent dilanjutkan dari posisi terakhir.', 'ok');
    wakePaused();
  }
  emitStatus();
  return agentState();
};

// Tunggu selama agent dijeda. Selesai kalau dilanjutkan atau agent dimatikan (pemanggil cek bioAgentEnabled sesudahnya).
const waitWhilePaused = async () => {
  if (!agentPaused() || !bioAgentEnabled()) return;
  const prevPhase = state.phase;
  state.phase = 'paused';
  emitStatus();
  while (agentPaused() && bioAgentEnabled()) {
    await new Promise((resolve) => {
      pauseWaiters.add(resolve);
      setTimeout(resolve, 5_000); // cadangan kalau sinyal terlewat
    });
  }
  state.phase = prevPhase;
  emitStatus();
};

const emitStatus = () => hooks.onStatus(agentState());

// ---------- lewati pengecekan ----------
// Selama agent mengecek follower / tweet akun, tombol "Lewati pengecekan" memotong cek itu dan langsung lanjut ke launch.
// Website tetap wajib: kalau akun tidak punya link website di profil, akun dilewati (tidak bisa di-launch).
const SKIPPED = Symbol('skipped');
const NO_CREDITS = Symbol('no-credits');
let skipCheck = null;
export const skipAgentCheck = () => {
  if (!skipCheck) return false;
  skipCheck();
  return true;
};

export const agentLog = (msg, kind = '') => addLog(msg, kind);

const addLog = (msg, kind = '') => {
  const entry = { at: new Date().toISOString(), msg, kind };
  state.logs = [entry, ...state.logs].slice(0, MAX_LOGS);
  const tag = kind === 'err' ? 'ERROR' : kind === 'ok' ? 'OK' : 'INFO';
  console.log(`[Agent][${tag}] ${msg}`);
  hooks.onLog(entry);
};

export const updateAgentConfig = ({ enabled, sellDelaySeconds: sellDelay, taxPips, antiSnipeSeconds, maxFollowers, buyMin, buyMax, ponsTax, flapTax } = {}) => {
  if (typeof enabled === 'boolean') {
    const next = setBioAgent(enabled);
    if (!next) wakePaused();
    addLog(next ? '🤖 Agent diaktifkan: memantau akun baru di elysium_bio.' : '⏹ Agent dimatikan.', next ? 'ok' : 'warn');
    if (!state.running) {
      state.phase = 'idle';
      state.lastError = null;
    }
  }
  if (sellDelay !== undefined) {
    const prev = sellDelaySeconds();
    const next = setSellDelaySeconds(sellDelay);
    if (next !== prev) addLog(`⏱ Jeda jual diatur ke ${next.toLocaleString('id-ID')} detik (berlaku untuk agent, auto sell & Sell all).`, 'ok');
  }
  if (maxFollowers !== undefined && maxFollowers !== null && maxFollowers !== '') {
    const prev = agentMaxFollowers();
    const next = setAgentMaxFollowers(maxFollowers);
    if (next !== prev) addLog(`👥 Agent hanya launch akun dengan follower ≤ ${next.toLocaleString('id-ID')}.`, 'ok');
  }
  if (buyMin !== undefined && buyMax !== undefined) {
    const prev = buyLabel();
    setAgentBuyRange({ min: buyMin, max: buyMax });
    if (buyLabel() !== prev) addLog(`🛒 Buy agent saat launch: ${buyLabel()}.`, 'ok');
  }
  if (ponsTax !== undefined && ponsTax !== null && ponsTax !== '' && Number(ponsTax) !== ponsTaxBps()) {
    setPonsTaxBps(ponsTax);
    addLog(`🏷 Creator tax token Pons: ${(ponsTaxBps() / 100).toLocaleString('id-ID')}%.`, 'ok');
  }
  if (flapTax !== undefined && flapTax !== null && flapTax !== '' && Number(flapTax) !== flapTaxBps()) {
    setFlapTaxBps(flapTax);
    addLog(`🏷 Tax token Flap (BNB): ${(flapTaxBps() / 100).toLocaleString('id-ID')}% buy & sell, masuk ke wallet yang launch.`, 'ok');
  }
  // tier sudah divalidasi server terhadap config Montra
  if (taxPips !== undefined && antiSnipeSeconds !== undefined
    && (Number(taxPips) !== agentTaxPips() || Number(antiSnipeSeconds) !== agentAntiSnipeSeconds())) {
    setAgentTier({ taxPips, antiSnipeSeconds });
    addLog(`🏷 Launch agent berikutnya: tax ${taxLabel(agentTaxPips())} · ${antiSnipeLabel(agentAntiSnipeSeconds())}.`, 'ok');
  }
  emitStatus();
  return agentState();
};

export const setAgentEnabled = (enabled) => updateAgentConfig({ enabled: enabled === true });

// Agent tidak pernah launch tanpa link website (aturan dari pemilik, tanpa pengecualian).
// Website diambil dari profil X; kalau tidak ada, dari link di postingan akun itu (lihat siteFromTweets).
const websiteOf = (event) => {
  const site = String(event.website || '').trim();
  return /^https?:\/\/\S+$/i.test(site) ? site : '';
};

// Link di postingan yang bukan website proyek: media sosial, pemendek X, dan pelacak token.
const NOT_A_SITE = /(^|\.)(x\.com|twitter\.com|t\.co|t\.me|telegram\.(me|org)|discord\.(gg|com)|instagram\.com|tiktok\.com|youtube\.com|youtu\.be|facebook\.com|threads\.net|linkedin\.com|reddit\.com|medium\.com|dexscreener\.com|dextools\.io|geckoterminal\.com|coingecko\.com|coinmarketcap\.com|montramarkets\.xyz|pons\.family|pump\.fun|birdeye\.so|etherscan\.io|elysiumscan\.\w+)$/i;
const siteFromTweets = (tweets) => {
  for (const tweet of tweets) {
    // tweet panjang (>280 karakter): link-nya ada di note_tweet.entities, bukan di entities
    for (const u of [...(tweet.note_tweet?.entities?.urls || []), ...(tweet.entities?.urls || [])]) {
      const url = String(u.unwound_url || u.expanded_url || '').trim();
      let host;
      try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { continue; }
      if (!/^https?:/i.test(url) || NOT_A_SITE.test(host)) continue;
      return url.replace(/[?#].*$/, '').replace(/\/$/, '') || url;
    }
  }
  return '';
};

const bigAvatar = (url) => String(url || '').replace(/_(normal|bigger|mini|200x200)(\.\w+)$/, '_400x400$2');

// Alamat kontrak di teks, termasuk yang disamarkan: tanpa awalan 0x, diselingi spasi / titik / strip /
// karakter tak terlihat, atau huruf lebar (ｘ, ０). Contoh: 0x57ed10ccb45b976364afd2484e16bfe453646876.
const HEX40 = /(?:0x)?[0-9a-f]{40}(?![0-9a-f])/i;
const findAddress = (text) => {
  const plain = String(text || '').normalize('NFKC').replace(/[​-‍⁠﻿]/g, '');
  if (/0x[0-9a-f]{40}/i.test(plain)) return true;
  if (HEX40.test(plain.replace(/(?<![0-9a-z])0x/gi, ' 0x'))) return true; // 40 hex tanpa "0x"
  // disamarkan dengan pemisah: buang spasi/titik/strip/garis bawah di antara karakter hex
  return /0x[0-9a-f]{40}/i.test(plain.replace(/(?<=[0-9a-fx])[\s.\-_·•|]+(?=[0-9a-f])/gi, ''));
};

// Teks lengkap tweet: tweet panjang (>280 karakter) dipotong di "text", isi penuhnya ada di note_tweet.
const tweetText = (tweet) => {
  const urls = [...(tweet.note_tweet?.entities?.urls || []), ...(tweet.entities?.urls || [])]
    .flatMap((u) => [u.expanded_url, u.unwound_url, u.display_url]).filter(Boolean);
  return [tweet.note_tweet?.text || tweet.text || '', ...urls].join(' ');
};

// Cek apakah akun X baru pernah memposting tweet yang menyebut "0x" / alamat kontrak (kata "CA" saja tidak dihitung),
// termasuk jejak CA yang tweet-nya sudah dihapus (lihat checkCaTraces).
const hasPostedCa = async (event, xGet) => {
  let nextToken;
  let seen = 0;
  const all = [];
  for (let page = 0; page < MAX_TWEET_PAGES; page += 1) {
    const { data = [], meta } = await xGet(`/users/${event.id}/tweets`, {
      max_results: '100',
      'tweet.fields': 'text,entities,note_tweet',
      ...(nextToken && { pagination_token: nextToken }),
    });
    seen += data.length;
    all.push(...data);
    for (const tweet of data) {
      const haystack = tweetText(tweet);
      if (findAddress(haystack)) return { posted: true, reason: 'tweet berisi alamat kontrak (0x…)' };
      if (/0x/i.test(haystack.normalize('NFKC'))) return { posted: true, reason: 'tweet menyebut "0x"' };
    }
    nextToken = meta?.next_token;
    if (!nextToken) break;
  }
  if (!seen) return { posted: false, noPosts: true };
  const site = siteFromTweets(all);
  // tanpa website di profil maupun postingan → tidak perlu cek jejak CA (hemat kredit), pasti dilewati
  if (!websiteOf(event) && !site) return { posted: false, site: '' };
  return { ...(await checkCaTraces(event, xGet)), site };
};

// Dev kadang posting CA lalu menghapusnya, sehingga tidak terlihat di tweet-nya sendiri. Jejaknya tetap ada:
// 1) alamat 0x di bio / link profil, 2) balasan & mention orang lain yang menyalin CA-nya (pencarian 7 hari terakhir).
const checkCaTraces = async (event, xGet) => {
  const profile = [event.description, event.website, event.location].filter(Boolean).join(' ');
  if (findAddress(profile)) return { posted: true, reason: 'profil X mencantumkan alamat 0x' };

  const username = String(event.username || '').replace(/[^A-Za-z0-9_]/g, '');
  if (!username) return { posted: false };
  const search = (query) => xGet('/tweets/search/recent', { query, max_results: '100', 'tweet.fields': 'text,entities,author_id,note_tweet' });
  // Gagal cek (kredit habis, dll.) dilempar ke atas → akun dilewati, bukan di-launch tanpa dicek.
  const { data = [] } = await search(`(to:${username} OR @${username} OR url:"x.com/${username}") -is:retweet`)
    .catch((err) => {
      if (/^X API 400:/.test(err.message)) return search(`(to:${username} OR @${username}) -is:retweet`); // operator url: tidak didukung paket API
      throw err;
    });
  for (const tweet of data) {
    if (tweet.author_id === event.id) continue; // tweet akun itu sendiri sudah dicek di atas
    if (findAddress(tweetText(tweet))) {
      return { posted: true, reason: 'ada balasan / mention berisi alamat 0x (kemungkinan CA yang sudah dihapus)' };
    }
  }
  return { posted: false };
};

// Jumlah follower & postingan terbaru (data saat akun ditemukan bisa sudah usang, terutama untuk Launch all).
const currentMetrics = async (event, xGet) => {
  const { data } = await xGet(`/users/${event.id}`, { 'user.fields': 'public_metrics' });
  const m = data?.public_metrics || {};
  return { followers: m.followers_count ?? event.followers ?? 0, tweets: m.tweet_count ?? event.tweets ?? 0 };
};

const findAgentMontraTier = async () => {
  const cfg = await montraConfig();
  if (!cfg.launchEnabled) throw new Error('Launch di Montra sedang dimatikan');
  const tax = agentTaxPips();
  const snipe = agentAntiSnipeSeconds();
  const tier = cfg.configs.find((r) => r.totalFeePips === tax && r.earlyBuyFeeWindow === snipe);
  if (!tier) throw new Error(`Tier Montra tax ${taxLabel(tax)} + ${antiSnipeLabel(snipe)} tidak ditemukan di config`);
  return tier.id;
};

const randomBuyAmount = () => {
  const { min, max } = agentBuyRange();
  return (min + Math.random() * (max - min)).toFixed(4);
};
const buyLabel = () => {
  const { min, max } = agentBuyRange();
  const f = (v) => v.toLocaleString('id-ID', { maximumFractionDigits: 4 });
  const cur = PLATFORMS[agentChain()].currency;
  return min === max ? `${f(min)} ${cur}` : `${f(min)}–${f(max)} ${cur}`;
};

const buildMontraForm = (event, tierId) => {
  const name = truncateBytes(String(event.name || '').trim(), LIMITS.name)
    || truncateBytes(String(event.username || '').trim(), LIMITS.name);
  const ticker = tickerFromBio(event.description);
  const fallbackTicker = truncateBytes(name.replace(/^\$/, '').toUpperCase(), LIMITS.symbol)
    || truncateBytes(String(event.username || '').trim().toUpperCase(), LIMITS.symbol);
  return {
    name,
    symbol: ticker || fallbackTicker,
    description: truncateBytes(String(event.description || '').trim(), LIMITS.description),
    buyAmount: randomBuyAmount(),
    configId: String(tierId),
    creatorTaxBps: 0,
    avatar: bigAvatar(event.avatar),
    twitter: `https://x.com/${event.username}`,
    website: websiteOf(event),
  };
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Form launch Pons (Robinhood Chain): sama dengan Montra, tanpa tier; tax = creator tax setelan agent.
const buildPonsForm = (event) => {
  const { configId, ...form } = buildMontraForm(event, 0);
  return { ...form, creatorTaxBps: ponsTaxBps() };
};

// Form launch Flap (BNB Smart Chain): tax buy = sell = setelan agent, seluruh tax masuk ke wallet yang launch.
const buildFlapForm = (event) => {
  const { configId, ...form } = buildMontraForm(event, 0);
  return { ...form, creatorTaxBps: flapTaxBps() };
};

const NON_RETRYABLE_LAUNCH = /link website|foto profil X|terlalu panjang|maksimal 16|Launch di Montra sedang dimatikan|Tier Montra|Tax Flap/i;
const NON_RETRYABLE_X = /^X API (400|401|403|404):/;
// kredit X API habis (402): percuma diulang
const isCreditsError = (err) => err?.credits === true || /\(402\)/.test(err?.message || '');
const isFatalX = (err) => NON_RETRYABLE_X.test(err.message) || isCreditsError(err);

// Ulangi langkah yang gagal karena error sementara agar agent tidak macet.
const retryStep = async (label, fn, { maxAttempts = 5, delayMs = 4000, isFatal = () => false } = {}) => {
  for (let attempt = 1; ; attempt += 1) {
    if (!bioAgentEnabled()) throw new Error('Agent dimatikan');
    try {
      return await fn(attempt);
    } catch (err) {
      if (isFatal(err) || attempt >= maxAttempts) throw err;
      const waitMs = err.resetAt ? Math.min(60_000, Math.max(delayMs, err.resetAt - Date.now() + 2000)) : delayMs;
      const msg = readableError(err);
      state.lastError = msg;
      addLog(`⚠️ ${label} percobaan ${attempt} gagal (${msg}). Coba lagi dalam ${Math.ceil(waitMs / 1000)} detik…`, 'err');
      emitStatus();
      await sleep(waitMs);
    }
  }
};

// Jalankan alur agent untuk batch event baru dari elysium_bio.
// Dipanggil oleh server.js setelah scanBios menemukan hit baru saat agent aktif.
// recheck: Launch all mengabaikan catatan lama — tweet tiap akun dicek ulang, dan akun yang sudah pernah
// di-launch boleh di-launch lagi selama belum pernah posting CA.
// launchWithoutCredits: kalau kredit X API habis, pengecekan dilewati dan akun tetap di-launch (tombol Launch by agent).
export const runBioAgentBatch = async (events, xGet, { recheck = false, launchWithoutCredits = false } = {}) => {
  if (state.running || !bioAgentEnabled() || !events.length) return;
  state.running = true;
  state.lastError = null;
  emitStatus();

  const jobLog = (msg, kind = '') => {
    if (msg.includes('Menunggu') && msg.includes('sebelum jual')) {
      state.phase = 'waiting_sell';
      emitStatus();
    } else if (msg.includes('Auto sell aktif')) {
      state.phase = 'selling';
      emitStatus();
    }
    addLog(msg, kind);
  };

  try {
    for (let event of events) {
      await waitWhilePaused();
      if (!bioAgentEnabled()) {
        addLog('⏹ Agent dimatikan, sisa antrean dilewati.', 'warn');
        break;
      }
      // Follower di atas batas → tidak di-launch. Cek data tersimpan dulu (gratis), lalu angka terbaru dari X.
      const maxF = agentMaxFollowers();
      if ((event.followers ?? 0) > maxF) {
        if (state.queue) { state.queue.done += 1; emitStatus(); }
        addLog(`⏭ Skip @${event.username}: follower ${Number(event.followers).toLocaleString('id-ID')} (> ${maxF}).`, 'warn');
        continue;
      }
      if (state.queue) {
        state.queue.done += 1;
        emitStatus();
      }
      if (!recheck && checked[event.id]?.status === 'launched') {
        addLog(`⏭ Skip @${event.username}: sudah pernah di-launch.`, 'warn');
        continue;
      }
      if (!recheck && checked[event.id]?.status === 'posted') {
        addLog(`⏭ Skip @${event.username}: ${checked[event.id].reason || 'sudah pernah posting CA'} (cek sebelumnya).`, 'warn');
        continue;
      }
      state.currentTarget = { id: event.id, username: event.username, name: event.name };
      state.phase = 'checking';
      emitStatus();
      addLog(`🔍 Mengecek tweet @${event.username} (${event.name})…`);

      // cek yang sudah dilewati tetap selesai di latar belakang, tapi hasilnya diabaikan
      let cancelled = false;
      const log = (...args) => { if (!cancelled) addLog(...args); };
      const runChecks = async () => {
        let metrics;
        try {
          metrics = await retryStep(`Cek follower @${event.username}`, () => currentMetrics(event, xGet), {
            maxAttempts: 3,
            delayMs: 3000,
            isFatal: isFatalX,
          });
        } catch (err) {
          if (launchWithoutCredits && isCreditsError(err)) return NO_CREDITS;
          log(`⚠️ Gagal cek follower @${event.username} (${err.message}), dilewati.`, 'err');
          return false;
        }
        if (metrics.followers > agentMaxFollowers()) {
          log(`⏭ Skip @${event.username}: follower sekarang ${metrics.followers.toLocaleString('id-ID')} (> ${agentMaxFollowers()}).`, 'warn');
          return false;
        }
        if (!metrics.tweets) {
          log(`⏭ Skip @${event.username}: belum ada postingan sama sekali.`, 'warn');
          return false;
        }

        let check;
        try {
          check = await retryStep(`Cek tweet @${event.username}`, () => hasPostedCa(event, xGet), {
            maxAttempts: 4,
            delayMs: 3000,
            isFatal: isFatalX,
          });
        } catch (err) {
          if (launchWithoutCredits && isCreditsError(err)) return NO_CREDITS;
          log(`⚠️ Gagal cek tweet @${event.username} (${err.message}), dilewati.`, 'err');
          return false;
        }

        if (check.noPosts) {
          log(`⏭ Skip @${event.username}: tidak ada postingan yang bisa dibaca (kosong / sudah dihapus semua).`, 'warn');
          return false;
        }
        if (check.posted) {
          if (!cancelled) mark(event, 'posted', { reason: check.reason });
          log(`⏭ Skip @${event.username}: ${check.reason}.`, 'warn');
          return false;
        }
        if (!websiteOf(event)) {
          if (!check.site) {
            log(`⏭ Skip @${event.username}: tidak ada link website di profil maupun postingan.`, 'warn');
            return false;
          }
          log(`🌐 Website @${event.username} diambil dari postingan: ${check.site}`);
          if (!cancelled) event = { ...event, website: check.site };
          return true;
        }
        return true;
      };
      const skipped = new Promise((resolve) => { skipCheck = () => { cancelled = true; resolve(SKIPPED); }; });
      emitStatus();
      const passed = await Promise.race([runChecks(), skipped]).finally(() => { skipCheck = null; });
      if (passed === SKIPPED || passed === NO_CREDITS) {
        if (!websiteOf(event)) {
          addLog(`⏭ Pengecekan @${event.username} dilewati, tapi tidak ada link website di profil → akun dilewati.`, 'warn');
          emitStatus();
          continue;
        }
        addLog(passed === NO_CREDITS
          ? `⚠️ Kredit X API habis, pengecekan @${event.username} dilewati → tetap lanjut launch.`
          : `⏭ Pengecekan @${event.username} dilewati manual, langsung lanjut launch.`, 'warn');
      } else if (!passed) {
        emitStatus();
        continue;
      }
      if (agentPaused()) {
        state.phase = 'checking';
        addLog(`⏸ @${event.username} lolos cek, launch ditahan sampai agent dilanjutkan.`, 'warn');
        await waitWhilePaused();
      }
      if (!bioAgentEnabled()) break;

      // chain dikunci per akun (ganti chain hanya bisa saat agent diam)
      const chain = agentChain();
      const { currency, chain: chainInfo } = PLATFORMS[chain];
      // saldo native wallet sebelum launch → PnL bersih siklus = (saldo di wallet baru + sisa yang dikirim keluar) − ini
      const startHype = await (chain === 'montra' ? hypeAvailable(activeAddress()) : nativeBalance(chain)).catch(() => null);
      let launchResult;
      try {
        launchResult = await retryStep(`Launch @${event.username}`, async () => {
          let form;
          let detail;
          if (chain === 'pons') {
            form = buildPonsForm(event);
            detail = `creator tax ${(form.creatorTaxBps / 100).toLocaleString('id-ID')}% · Pons (${chainInfo.name})`;
          } else if (chain === 'flap') {
            form = buildFlapForm(event);
            detail = `tax ${(form.creatorTaxBps / 100).toLocaleString('id-ID')}% ke wallet launch · Flap (${chainInfo.name})`;
          } else {
            const tierId = await findAgentMontraTier();
            form = buildMontraForm(event, tierId);
            detail = `tax ${taxLabel(agentTaxPips())} · ${antiSnipeLabel(agentAntiSnipeSeconds())} (tier #${tierId})`;
          }
          if (!form.website) throw new Error('Tidak ada link website, launch dibatalkan.');
          state.phase = 'launching';
          emitStatus();
          addLog(`🚀 @${event.username} belum pernah posting CA! Launch ${form.name} ($${form.symbol}) · buy ${form.buyAmount} ${currency} · ${detail}…`);

          const result = await launch(chain, form, jobLog, {
            forceAutoSell: true,
            shouldContinue: () => bioAgentEnabled(),
          });
          if (!result.token) throw new Error('Launch tidak menghasilkan alamat token.');
          return { result, form };
        }, {
          maxAttempts: 5,
          delayMs: 4000,
          isFatal: (err) => NON_RETRYABLE_LAUNCH.test(err.message),
        });
      } catch (err) {
        const msg = readableError(err);
        state.lastError = msg;
        addLog(`❌ Launch @${event.username} dibatalkan setelah percobaan ulang: ${msg}`, 'err');
        emitStatus();
        continue;
      }

      mark(event, 'launched', { token: launchResult.result.token });
      if (state.queue) state.queue.launched += 1;
      if (!bioAgentEnabled()) break;

      if (!launchResult.result.autoSold) {
        addLog(`⚠️ Auto sell $${launchResult.form.symbol} berhenti (saldo 0 / tidak ada yang dipegang), lanjut rotasi wallet…`, 'warn');
      }

      // Setelah launch & sell, rotasi wallet wajib diulang sampai berhasil agar dana tidak tertinggal di tengah jalan.
      state.phase = 'rotating';
      emitStatus();
      addLog(`🔁 Rotasi wallet: claim fee $${launchResult.form.symbol} → bridge ${chainInfo.name} → Solana → ${chainInfo.name} wallet baru…`);
      try {
        const rotated = await retryStep('Rotasi wallet', () => rotateViaSolana(jobLog, chain), {
          maxAttempts: Infinity,
          delayMs: 5000,
        });
        state.lastError = null;
        addLog(`🎉 Selesai! Wallet baru ${rotated.to} menerima ${rotated.balance} ${currency}. Memantau lagi…`, 'ok');
        const swept = (await hooks.afterRotation?.(rotated.from, chain)) || 0;
        const endHype = Number(rotated.balance);
        hooks.onCycleDone?.({
          chain,
          username: event.username,
          form: launchResult.form,
          token: launchResult.result.token,
          from: rotated.from,
          to: rotated.to,
          swept,
          soldFor: launchResult.result.soldFor ?? null,
          buyAmount: Number(launchResult.form.buyAmount),
          net: startHype == null || !Number.isFinite(endHype) ? null : endHype + swept - startHype,
        });
      } catch (err) {
        const msg = readableError(err);
        state.lastError = msg;
        addLog(`⏹ Rotasi wallet berhenti: ${msg}`, 'err');
        break;
      }
    }
  } finally {
    state.running = false;
    state.currentTarget = null;
    state.phase = 'idle';
    if (state.queue) {
      addLog(`📋 Launch all selesai: ${state.queue.done}/${state.queue.total} akun diproses, ${state.queue.launched} di-launch.`, 'ok');
      state.queue = null;
    }
    emitStatus();
  }
};

// ---------- Launch all ----------
// Antrean kandidat: order 'oldest' = dari paling bawah (paling lama ditemukan) ke atas, 'newest' = dari paling atas.
// Semua akun ber-website masuk antrean, termasuk yang sudah pernah di-launch; yang menentukan hanya cek tweet.
// Launch all hanya mengecek 20 kandidat teratas (sesuai urutan) supaya kredit X API tidak habis sekali klik.
const LAUNCH_ALL_MAX = 20;

export const launchAllQueue = (events, order = 'oldest') => {
  const dir = order === 'newest' ? -1 : 1;
  return [...events]
    .filter((e) => (e.followers ?? 0) <= agentMaxFollowers()) // website bisa juga dari postingan, dicek saat diproses
    .sort((a, b) => dir * (Date.parse(a.detectedAt) - Date.parse(b.detectedAt)))
    .slice(0, LAUNCH_ALL_MAX);
};

export const runLaunchAll = async (queue, xGet, order = 'oldest') => {
  if (state.running) throw new Error('Agent sedang jalan');
  if (!queue.length) {
    addLog('📋 Launch all: tidak ada kandidat yang memenuhi batas follower.', 'warn');
    emitStatus();
    return;
  }
  state.queue = { total: queue.length, done: 0, launched: 0 };
  addLog(`📋 Launch all: ${queue.length} akun masuk antrean, mulai dari yang paling ${order === 'newest' ? 'baru' : 'lama'} ditemukan…`, 'ok');
  await runBioAgentBatch(queue, xGet, { recheck: true });
};

// ---------- ganti chain agent (Elysium / Robinhood / BNB) ----------
// Agent dikunci selama proses supaya tidak ada launch di tengah pemindahan modal.
export const switchAgentChain = async (target, moveFunds, log) => {
  if (state.running) throw new Error('Agent sedang jalan');
  const from = agentChain();
  const to = AGENT_CHAINS.includes(target) ? target : 'montra';
  const [A, B] = [PLATFORMS[from], PLATFORMS[to]];
  if (from === to) {
    log(`Agent sudah di ${B.chain.name}.`);
    return agentState();
  }
  state.running = true;
  state.phase = 'switching';
  emitStatus();
  try {
    if (moveFunds) {
      log(`💱 Pindahkan saldo ${A.currency} wallet aktif (${A.chain.name}) → ${B.currency} (${B.chain.name}) lewat Relay…`);
      const res = await moveCapital(from, to, log);
      if (res.bridged) log(`✅ ${Number(res.received).toLocaleString('id-ID', { maximumFractionDigits: 6 })} ${B.currency} masuk di ${B.chain.name}`, 'ok');
      else log(`⚠️ Saldo ${A.currency} tidak dipindah (kosong / terlalu kecil).`);
    }
    setAgentChain(to);
    const bal = await nativeBalance(to).catch(() => null);
    const need = agentBuyRange(to).max;
    addLog(`⛓ Agent sekarang launch di ${B.chain.name} (${B.label}) · buy ${buyLabel()}.`, 'ok');
    log(`⛓ Agent sekarang launch di ${B.chain.name} (${B.label}).`, 'ok');
    if (bal != null && bal < need) {
      const msg = `⚠️ Saldo wallet aktif ${bal.toLocaleString('id-ID', { maximumFractionDigits: 6 })} ${B.currency}, kurang dari buy maks ${need} ${B.currency}. Isi saldo dulu supaya agent bisa launch.`;
      addLog(msg, 'warn');
      log(msg, 'warn');
    }
    return agentState();
  } finally {
    state.running = false;
    state.phase = 'idle';
    emitStatus();
  }
};
