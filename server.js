import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { montraConfig } from './lib/platforms.js';
import { usdPrices } from './lib/prices.js';
import { appEvents } from './lib/events.js';
import { launchedTokens } from './lib/launched.js';
import { pnlReport, tokenBreakdown } from './lib/pnl.js';
import { chainStats, startChainStats } from './lib/chainstats.js';
import { recordCycle, cyclesReport } from './lib/cycles.js';
import { setLastLaunch, lastLaunchState, startLastLaunch } from './lib/lastlaunch.js';
import { startTelegram, sendTelegram, broadcastTelegram, telegramState, cycleMessage } from './lib/telegram.js';
import { PLATFORMS } from './public/launch-config.js';
import { sweepState, updateSweepConfig, runSweep, startAutoSweep, sweepAfterRotation } from './lib/sweep.js';
import { autoSellEnabled, setAutoSell, bioAgentEnabled, sellDelaySeconds, SELL_DELAY_MAX, agentChain, bioKeywordsFor, setBioKeywordsFor, BIO_KEYWORDS_MAX } from './lib/settings.js';
import { initAgent, agentState, setAgentEnabled, updateAgentConfig, isAgentBusy, runBioAgentBatch, launchAllQueue, runLaunchAll, switchAgentChain, setAgentPaused, skipAgentCheck } from './lib/agent.js';
import { initWallets, activeAddress, activePrivateKey, walletHistory, recentWallets, useWallet, withWalletLock } from './lib/wallets.js';
import { balances, launch, claimOverview, claim, changeWallet, solanaBridgeInfo, bridgeToSolana, bridgeFromSolana, holdings, sellAll, walletsOverview, solanaWallets, sendFromSolana, sendFromWallets, readableError, skipSellDelay } from './lib/onchain.js';
import { useSolWallet } from './lib/solana.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
try {
  process.loadEnvFile(path.join(ROOT, '.env'));
} catch {
  // .env opsional; variabel bisa juga diset langsung di environment
}

const BEARER = (process.env.X_BEARER_TOKEN || '').trim();
const NEW_ACCOUNT_DAYS = Number(process.env.NEW_ACCOUNT_DAYS) || 30;
const PORT = Number(process.env.PORT) || 3000;
// Cari akun baru (di luar follower) yang bio-nya mengandung salah satu kata ini — per chain agent:
// Elysium (Montra) memakai BIO_KEYWORDS, Robinhood (Pons) BIO_KEYWORDS_PONS, BNB (Flap) BIO_KEYWORDS_FLAP. Hanya chain aktif yang di-scan.
const parseKeywords = (v) => String(v).split(',').map((k) => k.trim().replace(/^@/, '').toLowerCase()).filter(Boolean);
const BIO_PROFILES = {
  montra: { target: 'elysium_bio', keywords: parseKeywords(process.env.BIO_KEYWORDS ?? 'enter_elysium,elysium') },
  pons: { target: 'robinhood_bio', keywords: parseKeywords(process.env.BIO_KEYWORDS_PONS ?? 'robinhood,rh,@ponsdotfamily,@robinhoodapp') },
  flap: { target: 'bnb_bio', keywords: parseKeywords(process.env.BIO_KEYWORDS_FLAP ?? 'bnb,bsc,@flapdotsh,@bnbchain') },
};
const BIO_SCAN_SECONDS = Math.max(30, Number(process.env.BIO_SCAN_SECONDS) || 60);
let BIO_KEYWORDS = [];
let BIO_TARGET = null;

const DATA_DIR = path.join(ROOT, 'data');
const PUBLIC_DIR = path.join(ROOT, 'public');
const MAX_EVENTS = 1000;
const API = 'https://api.x.com/2';

if (!BEARER) {
  console.error('X_BEARER_TOKEN belum diisi. Salin .env.example ke .env lalu isi token-nya.');
  process.exit(1);
}

// ---------- penyimpanan ----------

let BIO_FILE = null;
let bioState = { found: [], sinceId: null, events: [] };
let bioFound = new Set();
// Muat kandidat chain `chain` (file data/<target>.json terpisah per chain).
const loadBioProfile = (chain) => {
  const profile = BIO_PROFILES[chain] || BIO_PROFILES.montra;
  // kata kunci yang diatur dari dashboard menggantikan default .env
  BIO_KEYWORDS = bioKeywordsFor(chain) || profile.keywords;
  BIO_TARGET = profile.target;
  BIO_FILE = path.join(DATA_DIR, `${BIO_TARGET}.json`);
  try {
    bioState = JSON.parse(fs.readFileSync(BIO_FILE, 'utf8'));
  } catch {
    bioState = { found: [], sinceId: null, events: [] };
  }
  // kandidat hanya dari scan bio — buang entri yang dulu ditambahkan dari follower
  const fromFollow = new Set(bioState.events.filter((e) => e.via).map((e) => e.id));
  if (fromFollow.size) {
    bioState.events = bioState.events.filter((e) => !fromFollow.has(e.id));
    bioState.found = (bioState.found || []).filter((id) => !fromFollow.has(id));
  }
  bioFound = new Set(bioState.found);
};
loadBioProfile(agentChain());

const saveBio = () => {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  bioState.found = [...bioFound];
  fs.writeFileSync(`${BIO_FILE}.tmp`, JSON.stringify(bioState));
  fs.renameSync(`${BIO_FILE}.tmp`, BIO_FILE);
};

const status = {
  newAccountDays: NEW_ACCOUNT_DAYS,
  bio: BIO_KEYWORDS.length
    ? { target: BIO_TARGET, keywords: BIO_KEYWORDS, scanSeconds: BIO_SCAN_SECONDS, lastScan: null, scanning: false, error: null }
    : null,
};

// Ganti kolom kandidat & kata kunci scan saat chain agent berganti, lalu langsung scan.
const useBioProfile = (chain) => {
  if (BIO_PROFILES[chain]?.target === BIO_TARGET) return;
  clearTimeout(bioTimer);
  loadBioProfile(chain);
  status.bio = BIO_KEYWORDS.length
    ? { target: BIO_TARGET, keywords: BIO_KEYWORDS, scanSeconds: BIO_SCAN_SECONDS, lastScan: null, scanning: false, error: null }
    : null;
  console.log(`Kandidat agent: bio berisi ${BIO_KEYWORDS.join(' / ')} (${BIO_TARGET})`);
  broadcast('status', status);
  bioTimer = setTimeout(scanBios, 1_000);
};

// Kata kunci baru dari dashboard (kolom Kandidat agent) untuk chain agent sekarang, lalu langsung scan ulang.
// Minimal satu kata, supaya kolom kandidat tidak hilang.
const setBioKeywords = (input) => {
  const keywords = [...new Set(parseKeywords((Array.isArray(input) ? input : []).join(',')))]
    .filter((k) => k.length <= 50);
  if (!keywords.length) throw new Error('Minimal harus ada satu kata kunci');
  if (keywords.length > BIO_KEYWORDS_MAX) throw new Error(`Maksimal ${BIO_KEYWORDS_MAX} kata kunci`);
  BIO_KEYWORDS = setBioKeywordsFor(agentChain(), keywords);
  // pencarian tweet memakai kata kunci baru, jadi mulai lagi dari tweet terbaru (bukan lanjut dari since_id lama)
  bioState.sinceId = null;
  saveBio();
  status.bio = { ...status.bio, keywords: BIO_KEYWORDS, error: null };
  console.log(`Kata kunci bio kandidat agent: ${BIO_KEYWORDS.join(' / ')}`);
  broadcast('status', status);
  clearTimeout(bioTimer);
  bioTimer = setTimeout(scanBios, 1_000);
  return status.bio;
};

const allEvents = () => bioState.events;

// ---------- X API ----------

class RateLimitError extends Error {
  constructor(resetAt) {
    super(`Kena rate limit X API, lanjut lagi ${new Date(resetAt).toLocaleTimeString('id-ID')}`);
    this.resetAt = resetAt;
  }
}

// 402 = kredit X API habis; pesannya dibuat jelas supaya tidak dikira error akun.
class CreditsError extends Error {
  constructor() {
    super('Kredit X API habis (402). Isi ulang kredit di developer portal X.');
    this.credits = true;
  }
}

const xGet = async (endpoint, params = {}) => {
  const url = new URL(API + endpoint);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const res = await fetch(url, { headers: { Authorization: `Bearer ${BEARER}` } });

  if (res.status === 429) {
    const reset = Number(res.headers.get('x-rate-limit-reset'));
    throw new RateLimitError(reset ? reset * 1000 : Date.now() + 15 * 60 * 1000);
  }
  if (res.status === 402) throw new CreditsError();
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = body.detail || body.title || body.errors?.[0]?.message || res.statusText;
    throw new Error(`X API ${res.status}: ${detail}`);
  }
  return body;
};

// Kolom website profil X disimpan sebagai t.co; alamat aslinya ada di entities.url.
const websiteOf = (user) => user.entities?.url?.urls?.[0]?.expanded_url || '';

// Untuk kandidat lama yang tercatat sebelum website ikut disimpan.
const lookupWebsite = async (username) => {
  if (!/^\w{1,15}$/.test(username)) throw new Error('username tidak valid');
  const { data } = await xGet(`/users/by/username/${username}`, { 'user.fields': 'url,entities' });
  return data ? websiteOf(data) : '';
};

const toEvent = (user, target) => ({
  target,
  id: user.id,
  username: user.username,
  name: user.name,
  description: user.description || '',
  location: user.location || '',
  website: websiteOf(user),
  avatar: (user.profile_image_url || '').replace('_normal', '_bigger'),
  createdAt: user.created_at || null,
  followers: user.public_metrics?.followers_count ?? 0,
  following: user.public_metrics?.following_count ?? 0,
  tweets: user.public_metrics?.tweet_count ?? 0,
  verified: Boolean(user.verified),
  detectedAt: new Date().toISOString(),
});

// ---------- realtime ke browser (SSE) ----------

const clients = new Set();

const broadcast = (type, payload) => {
  const msg = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
  clients.forEach((res) => {
    try {
      res.write(msg);
    } catch {
      clients.delete(res);
    }
  });
};

appEvents.on('launched', (info) => {
  broadcast('launched', info);
  setLastLaunch(info); // kotak mcap kiri bawah pindah ke token baru
});

// ---------- scan bio akun baru ----------

const USER_FIELDS = 'created_at,description,profile_image_url,public_metrics,verified,location,url,entities';
const BIO_SEARCH_PAGES = 2;

// Kata pendek (mis. "rh") dicocokkan sebagai kata utuh supaya "rhythm" / "rhino" tidak ikut; kata panjang cukup terkandung.
const keywordRe = (k) => new RegExp(`(^|[^a-z0-9_])@?${k.replace(/\./g, '\\.')}($|[^a-z0-9_])`, 'i');
const bioMatches = (user) => {
  const bio = (user.description || '').toLowerCase();
  return BIO_KEYWORDS.some((k) => (k.length <= 3 ? keywordRe(k).test(bio) : bio.includes(k)));
};
const isNewAccount = (user) =>
  user.created_at && Date.now() - new Date(user.created_at) <= NEW_ACCOUNT_DAYS * 864e5;

// Pencarian user X lebih condong ke nama/username, jadi ditambah penulis tweet terbaru yang
// menyebut kata kunci; keduanya lalu disaring berdasarkan isi bio dan umur akun.
const searchUsers = async (keyword) => {
  const users = [];
  let nextToken;
  for (let page = 0; page < BIO_SEARCH_PAGES; page++) {
    const { data = [], meta } = await xGet('/users/search', {
      query: keyword,
      max_results: '100',
      'user.fields': USER_FIELDS,
      ...(nextToken && { next_token: nextToken }),
    });
    users.push(...data);
    nextToken = meta?.next_token;
    if (!nextToken) break;
  }
  return users;
};

const searchTweetAuthors = async () => {
  const run = () => xGet('/tweets/search/recent', {
    query: `(${BIO_KEYWORDS.map((k) => (/\s/.test(k) ? `"${k}"` : k)).join(' OR ')}) -is:retweet`,
    max_results: '100',
    expansions: 'author_id',
    'user.fields': USER_FIELDS,
    ...(bioState.sinceId && { since_id: bioState.sinceId }),
  });
  let res;
  try {
    res = await run();
  } catch (err) {
    if (bioState.sinceId && /^X API 400:/.test(err.message)) {
      bioState.sinceId = null;
      res = await run();
    } else throw err;
  }
  if (res.meta?.newest_id) bioState.sinceId = res.meta.newest_id;
  return res.includes?.users || [];
};

let bioTimer = null;

const scanBios = async () => {
  if (!status.bio || status.bio.scanning) return;
  // agent sedang sibuk (mis. Launch all): tunda scan, jangan sampai jadwalnya hilang
  if (isAgentBusy()) {
    clearTimeout(bioTimer);
    bioTimer = setTimeout(scanBios, 30_000);
    return;
  }
  status.bio.scanning = true;
  broadcast('status', status);
  const scanStartedAt = Date.now();
  let delay = BIO_SCAN_SECONDS * 1000;
  let newEvents = [];

  try {
    const candidates = new Map();
    for (const keyword of BIO_KEYWORDS) (await searchUsers(keyword)).forEach((u) => candidates.set(u.id, u));
    (await searchTweetAuthors()).forEach((u) => candidates.set(u.id, u));

    const hits = [...candidates.values()].filter((u) => !bioFound.has(u.id) && isNewAccount(u) && bioMatches(u));
    if (hits.length) {
      hits.forEach((u) => bioFound.add(u.id));
      newEvents = hits.map((u) => toEvent(u, BIO_TARGET));
      bioState.events = [...newEvents, ...bioState.events].slice(0, MAX_EVENTS);
      newEvents.forEach((e) => console.log(`Akun baru dengan bio cocok: @${e.username} (${e.name})`));
      broadcast('followers', newEvents);
    }
    status.bio.error = null;
    saveBio();
  } catch (err) {
    status.bio.error = err.message;
    console.error(`scan bio: ${err.message}`);
    if (err instanceof RateLimitError) delay = Math.max(delay, err.resetAt - Date.now() + 5000);
  }

  status.bio.scanning = false;
  status.bio.lastScan = new Date().toISOString();

  if (newEvents.length && bioAgentEnabled()) {
    clearTimeout(bioTimer);
    status.bio.nextScan = null;
    broadcast('status', status);
    try {
      await runBioAgentBatch(newEvents, xGet);
    } catch (err) {
      console.error(`agent: ${err.message}`);
    }
    delay = Math.max(5_000, scanStartedAt + delay - Date.now());
  }

  status.bio.nextScan = new Date(Date.now() + delay).toISOString();
  broadcast('status', status);
  clearTimeout(bioTimer);
  bioTimer = setTimeout(scanBios, delay);
};

const readBody = (req, limit = 64 * 1024) =>
  new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('Body terlalu besar'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });

// Server memegang private key, jadi API wallet hanya untuk browser di komputer ini:
// Host harus localhost (cegah DNS rebinding) dan POST wajib header khusus (cegah situs lain mengirim form).
const LOCAL_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const isTrusted = (req) =>
  LOCAL_HOSTS.has(req.headers.host) && (req.method === 'GET' || req.headers['x-sniptwit'] === '1');

// Proses panjang (launch, claim, change wallet) mengirim progres baris per baris (NDJSON).
const streamJob = async (res, job) => {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache' });
  const write = (obj) => res.write(`${JSON.stringify(obj)}\n`);
  const log = (msg, kind = '') => write({ type: 'log', msg, kind });
  try {
    write({ type: 'done', result: (await job(log)) ?? null });
  } catch (err) {
    console.error(`job: ${err.message}`);
    write({ type: 'error', error: readableError(err) });
  }
  res.end();
};

const sellSettings = () => ({ enabled: autoSellEnabled(), delaySeconds: sellDelaySeconds(), maxDelaySeconds: SELL_DELAY_MAX });

const handleWalletApi = async (req, res, pathname) => {
  if (!isTrusted(req)) return sendJson(res, 403, { error: 'Hanya bisa diakses dari komputer ini' });
  try {
    const body = req.method === 'POST' ? JSON.parse((await readBody(req)) || '{}') : null;
    switch (`${req.method} ${pathname}`) {
      case 'GET /api/launch/montra-config':
        return sendJson(res, 200, await montraConfig());
      case 'GET /api/wallet': {
        const [bal, prices] = await Promise.all([balances(), usdPrices()]);
        return sendJson(res, 200, { ...bal, prices: { hype: prices.hype, eth: prices.eth, bnb: prices.bnb }, history: recentWallets() });
      }
      case 'POST /api/wallet/use': {
        // jangan ganti wallet di tengah siklus agent / sapu: keduanya membaca wallet aktif di beberapa langkah
        if (isAgentBusy()) return sendJson(res, 409, { error: 'Agent sedang jalan (launch / jual / rotasi). Tunggu sampai selesai.' });
        if (sweepState().running) return sendJson(res, 409, { error: 'Sapu wallet sedang berjalan. Tunggu sampai selesai.' });
        // lewat wallet lock supaya tidak ada transaksi wallet lama yang masih jalan saat pindah
        const address = await withWalletLock(() => useWallet(body.address));
        console.log(`Wallet aktif diganti manual ke ${address}`);
        return sendJson(res, 200, { active: address });
      }
      case 'POST /api/wallet/export':
        return sendJson(res, 200, { address: activeAddress(), privateKey: activePrivateKey() });
      case 'GET /api/wallet/holdings':
        return sendJson(res, 200, await holdings());
      case 'GET /api/wallet/auto-sell':
        return sendJson(res, 200, sellSettings());
      case 'POST /api/wallet/auto-sell':
        if (typeof body.enabled === 'boolean') setAutoSell(body.enabled);
        // lewat agent supaya perubahan jeda tercatat di log agent & tersiar ke semua tab
        if (body.delaySeconds !== undefined) updateAgentConfig({ sellDelaySeconds: body.delaySeconds });
        return sendJson(res, 200, sellSettings());
      case 'POST /api/wallet/sell-all':
        return streamJob(res, sellAll);
      case 'POST /api/wallet/change':
        return streamJob(res, changeWallet);
      case 'GET /api/bridge/solana':
        return sendJson(res, 200, await solanaBridgeInfo());
      case 'POST /api/bridge/to-solana':
        return streamJob(res, bridgeToSolana);
      case 'POST /api/bridge/from-solana':
        return streamJob(res, bridgeFromSolana);
      case 'GET /api/wallet/solana':
        return sendJson(res, 200, await solanaWallets());
      case 'POST /api/wallet/solana/use':
        // rotasi agent membaca wallet perantara di beberapa langkah
        if (isAgentBusy()) return sendJson(res, 409, { error: 'Agent sedang jalan (launch / jual / rotasi). Tunggu sampai selesai.' });
        return sendJson(res, 200, { active: await withWalletLock(() => useSolWallet(body.address)) });
      case 'POST /api/wallet/solana/send':
        if (isAgentBusy()) return sendJson(res, 409, { error: 'Agent sedang jalan (launch / jual / rotasi). Tunggu sampai selesai.' });
        return streamJob(res, (log) => sendFromSolana(body, log));
      case 'GET /api/wallet/all':
        return sendJson(res, 200, await walletsOverview());
      case 'POST /api/wallet/send':
        return streamJob(res, (log) => sendFromWallets(body, log));
      case 'POST /api/launch/run':
        return streamJob(res, (log) => launch(body.platform, body.form, log));
      case 'GET /api/claim':
        return sendJson(res, 200, await claimOverview());
      case 'POST /api/claim':
        return streamJob(res, (log) => claim(body.platform, body.target, log));
      case 'GET /api/tokens/pnl': {
        // PnL mengikuti chain: Elysium dari data Montra, Robinhood & BNB dari catatan siklus agent
        const chain = new URL(req.url, 'http://x').searchParams.get('chain') || agentChain();
        if (chain === 'pons' || chain === 'flap') return sendJson(res, 200, await cyclesReport(chain));
        return sendJson(res, 200, { ...(await pnlReport()), chain: 'montra', currency: 'HYPE' });
      }
      case 'GET /api/tokens/launched':
        return sendJson(res, 200, await launchedTokens());
      case 'GET /api/sweep':
        return sendJson(res, 200, sweepState());
      case 'POST /api/sweep':
        return sendJson(res, 200, updateSweepConfig({ enabled: body.enabled, every: body.every, target: body.target }));
      case 'POST /api/sweep/run':
        // tidak ditunggu: hasilnya mengalir ke log agent lewat SSE
        if (sweepState().running) return sendJson(res, 409, { error: 'Sapu wallet sedang berjalan' });
        runSweep('Sapu manual').catch((err) => console.error(`sweep: ${err.message}`));
        return sendJson(res, 200, { ...sweepState(), running: true });
      case 'GET /api/last-launch':
        return sendJson(res, 200, lastLaunchState());
      case 'GET /api/chains':
        return sendJson(res, 200, chainStats());
      case 'GET /api/telegram':
        return sendJson(res, 200, telegramState());
      case 'POST /api/telegram/test': {
        const ok = await sendTelegram('🔔 <b>Tes notif Agent Sony</b>\nKalau pesan ini masuk, notif PnL tiap siklus agent akan dikirim ke sini.');
        return ok ? sendJson(res, 200, telegramState()) : sendJson(res, 400, { error: telegramState().connected ? telegramState().lastError || 'Gagal kirim' : 'Belum terhubung: kirim /start ke bot dulu' });
      }
      case 'GET /api/agent':
        return sendJson(res, 200, agentState());
      case 'GET /api/agent/launch-all':
      case 'POST /api/agent/launch-all': {
        if (!status.bio) return sendJson(res, 400, { error: 'Scan bio tidak aktif' });
        // tidak perlu data token: Launch all mengecek ulang semua akun ber-website, jadi jawabannya instan
        const order = (body?.order || new URL(req.url, 'http://x').searchParams.get('order')) === 'newest' ? 'newest' : 'oldest';
        const queue = launchAllQueue(bioState.events, order);
        if (req.method === 'GET') return sendJson(res, 200, { count: queue.length, total: bioState.events.length });
        if (isAgentBusy()) return sendJson(res, 409, { error: 'Agent sedang jalan. Tunggu sampai selesai.' });
        // Launch all memakai alur agent, jadi agent dinyalakan (mematikan agent = menghentikan antrean)
        if (!bioAgentEnabled()) setAgentEnabled(true);
        clearTimeout(bioTimer);
        runLaunchAll(queue, xGet, order)
          .catch((err) => console.error(`launch all: ${err.message}`))
          .finally(() => { clearTimeout(bioTimer); bioTimer = setTimeout(scanBios, 5_000); });
        return sendJson(res, 200, { queued: queue.length });
      }
      case 'POST /api/agent/chain':
        // ganti chain agent (Elysium / Robinhood / BNB); opsional pindahkan modal wallet aktif lewat Relay
        if (isAgentBusy()) return sendJson(res, 409, { error: 'Agent sedang jalan. Ganti chain setelah siklusnya selesai.' });
        if (sweepState().running) return sendJson(res, 409, { error: 'Sapu wallet sedang berjalan. Tunggu selesai dulu.' });
        return streamJob(res, async (log) => {
          const next = await switchAgentChain(body.chain, body.moveFunds === true, log);
          useBioProfile(agentChain()); // kandidat ikut chain: Elysium / Robinhood / BNB
          log(`🎯 Kandidat agent sekarang: akun baru dengan bio berisi ${BIO_KEYWORDS.join(' / ')}`, 'ok');
          return next;
        });
      case 'POST /api/agent/pause':
        // jeda / lanjut tanpa menghapus antrean (beda dengan saklar ON/OFF)
        return sendJson(res, 200, setAgentPaused(body.paused === true));
      case 'POST /api/agent/keywords':
        if (!status.bio) return sendJson(res, 400, { error: 'Scan bio tidak aktif' });
        return sendJson(res, 200, setBioKeywords(body.keywords));
      case 'POST /api/agent/sell-now': {
        const skipped = skipSellDelay();
        return skipped ? sendJson(res, 200, { skipped }) : sendJson(res, 409, { error: 'Tidak ada token yang sedang menunggu jeda jual' });
      }
      case 'POST /api/agent/skip-check':
        // potong cek follower / tweet akun yang sedang diproses → langsung launch
        return skipAgentCheck() ? sendJson(res, 200, { skipped: true }) : sendJson(res, 409, { error: 'Tidak ada akun yang sedang dicek' });
      case 'POST /api/agent/launch-one': {
        // satu kandidat diserahkan ke agent (alur & pengecekan sama dengan agent otomatis)
        const event = bioState.events.find((e) => e.id === String(body.id));
        if (!event) return sendJson(res, 404, { error: 'Kandidat tidak ditemukan' });
        if (isAgentBusy()) return sendJson(res, 409, { error: 'Agent sedang memproses akun lain. Coba lagi setelah selesai.' });
        if (!bioAgentEnabled()) setAgentEnabled(true);
        // kredit X API habis → pengecekan tidak bisa jalan, tapi launch manual tetap diteruskan
        runBioAgentBatch([event], xGet, { recheck: true, launchWithoutCredits: true }).catch((err) => console.error(`launch by agent: ${err.message}`));
        return sendJson(res, 200, { queued: event.username });
      }
      case 'POST /api/agent/config': {
        const patch = { sellDelaySeconds: body.sellDelaySeconds, maxFollowers: body.maxFollowers, buyMin: body.buyMin, buyMax: body.buyMax, ponsTax: body.ponsTaxBps, flapTax: body.flapTaxBps };
        if (body.taxPips !== undefined || body.antiSnipeSeconds !== undefined) {
          const { configs = [] } = await montraConfig();
          const tier = configs.find((c) => c.totalFeePips === Number(body.taxPips) && c.earlyBuyFeeWindow === Number(body.antiSnipeSeconds));
          if (!tier) return sendJson(res, 400, { error: 'Kombinasi tax + anti-snipe itu tidak tersedia di Montra' });
          Object.assign(patch, { taxPips: tier.totalFeePips, antiSnipeSeconds: tier.earlyBuyFeeWindow });
        }
        return sendJson(res, 200, updateAgentConfig(patch));
      }
      case 'POST /api/agent': {
        const next = setAgentEnabled(body.enabled === true);
        if (next.enabled) scanBios();
        return sendJson(res, 200, next);
      }
      default:
        return sendJson(res, 404, { error: 'not found' });
    }
  } catch (err) {
    console.error(`${pathname}: ${err.message}`);
    sendJson(res, 500, { error: readableError(err) });
  }
};

// ---------- HTTP server ----------

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };

const sendJson = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
};

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');

  if (pathname === '/api/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(`event: status\ndata: ${JSON.stringify(status)}\n\n`);
    res.write(`event: agent\ndata: ${JSON.stringify(agentState())}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (/^\/api\/(launch|wallet|claim|bridge|agent|sweep|tokens|telegram|chains|last-launch)(\/|$)/.test(pathname)) return handleWalletApi(req, res, pathname);
  const site = pathname.match(/^\/api\/x\/website\/(\w{1,15})$/);
  if (site) {
    return lookupWebsite(site[1])
      .then((website) => sendJson(res, 200, { website }))
      .catch((err) => sendJson(res, 502, { error: err.message }));
  }
  if (pathname === '/api/followers') return sendJson(res, 200, { status, events: allEvents() });
  if (pathname === '/api/status') return sendJson(res, 200, status);
  if (pathname === '/api/check' && req.method === 'POST') {
    scanBios();
    return sendJson(res, 202, { ok: true });
  }

  const PAGES = { '/': 'index.html', '/claim': 'claim.html', '/wallets': 'wallets.html', '/tokens': 'tokens.html' };
  const file = path.join(PUBLIC_DIR, PAGES[pathname] || pathname);
  if (!file.startsWith(PUBLIC_DIR)) return sendJson(res, 403, { error: 'forbidden' });
  fs.readFile(file, (err, buf) => {
    if (err) return sendJson(res, 404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
});

// jaga koneksi SSE tetap hidup
setInterval(() => clients.forEach((res) => res.write(': ping\n\n')), 25000);

const wallet = initWallets(DATA_DIR);
initAgent({
  onStatus: (s) => broadcast('agent', s),
  onLog: (entry) => broadcast('agent_log', entry),
  // sisa HYPE wallet yang baru ditinggal → wallet luar (lewat hook: sweep.js sudah mengimpor agent.js)
  afterRotation: sweepAfterRotation,
  // notif Telegram PnL bersih token setelah siklus selesai (tunggu sebentar supaya trade & fee terindeks Montra)
  onCycleDone: (cycle) => setTimeout(async () => {
    const chain = cycle.chain || 'montra';
    const pons = chain !== 'montra';
    const [breakdown, prices] = await Promise.all([
      // Pons & Flap tidak punya API trade: pakai beli & hasil jual dari transaksi agent sendiri (fee creator belum terhitung)
      pons ? { buy: cycle.buyAmount, sell: cycle.soldFor ?? 0, fees: 0 }
        : tokenBreakdown(cycle.token, cycle.from, { soldFor: cycle.soldFor, buyAmount: cycle.buyAmount }).catch(() => null),
      usdPrices().catch(() => ({})),
    ]);
    recordCycle({
      chain: cycle.chain || 'montra', token: cycle.token, symbol: cycle.form.symbol, name: cycle.form.name, image: cycle.form.avatar || null,
      url: PLATFORMS[cycle.chain || 'montra'].tokenUrl(cycle.token), username: cycle.username,
      buy: breakdown?.buy ?? cycle.buyAmount, sell: breakdown?.sell ?? cycle.soldFor ?? 0, fees: breakdown?.fees ?? 0,
    });
    await broadcastTelegram(cycleMessage({
      ...cycle, breakdown, hypeUsd: { montra: prices.hype, pons: prices.eth, flap: prices.bnb }[chain],
      currency: PLATFORMS[chain].currency, chainName: { montra: '', pons: 'Robinhood', flap: 'BNB' }[chain],
    }));
  }, 45_000),
});
startTelegram();
startChainStats();
startLastLaunch();
startAutoSweep();

// Hanya dengarkan koneksi dari komputer ini, karena server memegang private key.
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Wallet aktif: ${wallet}`);
  console.log(`Dashboard: http://localhost:${PORT}`);
  if (status.bio) console.log(`Scan akun baru dengan bio berisi ${BIO_KEYWORDS.join(' / ')} tiap ${BIO_SCAN_SECONDS} detik`);
  scanBios();
});
