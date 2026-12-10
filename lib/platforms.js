// Upload logo/metadata dan data token per platform (Montra di Elysium, Pons di Robinhood Chain).
import fs from 'node:fs';
import sharp from 'sharp';
import { createPublicClient, http, parseAbi, stringToHex } from 'viem';
import { activeAddress, walletHistory } from './wallets.js';

export const MONTRA_API = 'https://api.montramarkets.xyz';
export const RPCS = {
  montra: 'https://rpc.montramarkets.xyz',
  pons: 'https://rpc.mainnet.chain.robinhood.com',
  flap: process.env.BSC_RPC || 'https://bsc-rpc.publicnode.com',
};
// ---------- akses API Montra (satu pintu) ----------
// API Montra di belakang Cloudflare: terlalu banyak permintaan beruntun membuat IP diblokir (403 halaman HTML).
// Setelah 403, semua permintaan ke Montra dihentikan sementara supaya blokirnya tidak makin lama.
const MONTRA_BLOCK_PAUSE_MS = 10 * 60_000;
let montraBlockedUntil = 0;
const blockedError = () => new Error(`API Montra memblokir IP ini (Cloudflare 403). Permintaan ke Montra dihentikan sampai ${new Date(montraBlockedUntil).toLocaleTimeString('id-ID')}.`);

export const montraFetch = async (path, init = {}, attempt = 0) => {
  if (Date.now() < montraBlockedUntil) throw blockedError();
  const res = await fetch(`${MONTRA_API}${path}`, { signal: AbortSignal.timeout(15_000), ...init });
  if (res.status === 403) {
    montraBlockedUntil = Date.now() + MONTRA_BLOCK_PAUSE_MS;
    console.error(`Montra 403 di ${path}: diblokir Cloudflare, jeda ${MONTRA_BLOCK_PAUSE_MS / 60_000} menit`);
    throw blockedError();
  }
  if ((res.status === 429 || res.status === 503) && attempt < 3) {
    await new Promise((r) => setTimeout(r, 800 * 2 ** attempt));
    return montraFetch(path, init, attempt + 1);
  }
  return res;
};

export const montraJson = async (path, label = 'Montra') => {
  const res = await montraFetch(path);
  if (!res.ok) throw new Error(`${label} ${res.status}`);
  return res.json();
};

const pinataGateway = () => (process.env.PINATA_GATEWAY || 'https://gateway.pinata.cloud').replace(/\/$/, '');

// ---------- launch: upload logo & metadata ke Pinata ----------

const pinFile = async (blob, name) => {
  const PINATA_JWT = (process.env.PINATA_JWT || '').trim();
  if (!PINATA_JWT) throw new Error('PINATA_JWT belum diisi di .env');
  const form = new FormData();
  form.append('network', 'public');
  form.append('name', name);
  form.append('file', blob, name);
  const res = await fetch('https://uploads.pinata.cloud/v3/files', {
    method: 'POST',
    headers: { Authorization: `Bearer ${PINATA_JWT}` },
    body: form,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.data?.cid) throw new Error(`Pinata ${res.status}: ${body.error?.message || body.error || res.statusText}`);
  return body.data.cid;
};

// Resize acak tipis & encode ulang agar byte/hash/CID gambar selalu unik di tiap launch tanpa mengubah tampilan.
const repackAvatar = async (buf, fallbackType) => {
  try {
    const meta = await sharp(buf).metadata();
    const baseW = meta.width || 400;
    const baseH = meta.height || 400;
    const shrink = Math.random() < 0.5;
    const scale = shrink ? 0.9 + Math.random() * 0.07 : 1.03 + Math.random() * 0.07;
    const width = Math.max(64, Math.round(baseW * scale) || baseW + 1);
    const height = Math.max(64, Math.round(baseH * scale) || baseH + 1);
    const brightness = 0.994 + Math.random() * 0.012;

    let pipe = sharp(buf).resize(width, height, { fit: 'fill' }).modulate({ brightness });
    let type;
    if (meta.hasAlpha) {
      pipe = pipe.png({ compressionLevel: 6 + Math.floor(Math.random() * 4), palette: false });
      type = 'image/png';
    } else {
      pipe = pipe.jpeg({
        quality: 88 + Math.floor(Math.random() * 8),
        chromaSubsampling: Math.random() < 0.5 ? '4:4:4' : '4:2:0',
      });
      type = 'image/jpeg';
    }
    const out = await pipe.toBuffer();
    return { type, blob: new Blob([out], { type }) };
  } catch (err) {
    console.error(`Resize avatar gagal, pakai gambar asli: ${err.message}`);
    return { type: fallbackType, blob: new Blob([buf], { type: fallbackType }) };
  }
};

// Foto profil X diambil versi 400x400 lalu di-resize tipis agar CID selalu baru.
const fetchAvatar = async (avatarUrl) => {
  const url = new URL(avatarUrl);
  if (url.hostname !== 'pbs.twimg.com') throw new Error('Logo hanya boleh dari foto profil X (pbs.twimg.com)');
  const full = url.href.replace(/_(normal|bigger|mini|200x200)(\.\w+)$/, '_400x400$2');
  const res = await fetch(full);
  if (!res.ok) throw new Error(`Gagal ambil foto profil (${res.status})`);
  const fallbackType = res.headers.get('content-type') || 'image/jpeg';
  const raw = Buffer.from(await res.arrayBuffer());
  const { type, blob } = await repackAvatar(raw, fallbackType);
  return { url: full, type, blob };
};

const pinAvatar = async (image) => {
  const ext = image.type.split('/')[1]?.replace('jpeg', 'jpg') || 'jpg';
  return pinFile(image.blob, `logo-${Date.now()}.${ext}`);
};

const montraUpload = async (endpoint, body, contentType) => {
  const res = await montraFetch(endpoint, { method: 'POST', headers: { 'content-type': contentType }, body });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.uri) throw new Error(`Upload Montra ${res.status}: ${json.error || res.statusText}`);
  return json.uri;
};

const viaPinata = async (platform, image, doc) => {
  const cid = await pinAvatar(image);
  const result = { storage: 'pinata', imageUri: `ipfs://${cid}`, imageUrl: `${pinataGateway()}/ipfs/${cid}` };
  if (platform === 'montra') {
    const blob = new Blob([JSON.stringify({ ...doc, image: result.imageUri })], { type: 'application/json' });
    result.metadataUri = `ipfs://${await pinFile(blob, `metadata-${doc.symbol}-${Date.now()}.json`)}`;
  }
  return result;
};

// Cadangan kalau Pinata gagal: Montra punya upload sendiri, Pons cukup URL gambar.
const viaFallback = async (platform, image, doc) => {
  if (platform !== 'montra') return { storage: 'x', imageUri: image.url, imageUrl: image.url };
  const imageUri = await montraUpload('/api/metadata/image', image.blob, image.type);
  const metadataUri = await montraUpload('/api/metadata', JSON.stringify({ ...doc, image: imageUri }), 'application/json');
  return { storage: 'montra', imageUri, imageUrl: imageUri, metadataUri };
};

export const prepareMetadata = async ({ platform, avatar, name, symbol, description, twitter, website }) => {
  const image = await fetchAvatar(avatar);
  const doc = { name, symbol, description, twitter, ...(website && { website }) };
  try {
    return await viaPinata(platform, image, doc);
  } catch (err) {
    console.error(`Pinata gagal, pakai cadangan: ${err.message}`);
    return { ...(await viaFallback(platform, image, doc)), warning: `Pinata gagal (${err.message})` };
  }
};

// Flap: indexer & terminal Flap hanya membaca IPFS Flap, jadi logo + metadata wajib di-upload lewat API Flap
// (GraphQL multipart). Hasilnya CID metadata untuk field `meta` di newTokenV6.
const FLAP_UPLOAD = 'https://funcs.flap.sh/api/upload';
export const FLAP_GATEWAY = 'https://flap.mypinata.cloud/ipfs';

export const prepareFlapMetadata = async ({ avatar, description, twitter, website, creator }) => {
  const image = await fetchAvatar(avatar);
  const ext = image.type.split('/')[1]?.replace('jpeg', 'jpg') || 'jpg';
  const form = new FormData();
  form.append('operations', JSON.stringify({
    query: 'mutation Create($file: Upload!, $meta: MetadataInput!) { create(file: $file, meta: $meta) }',
    variables: {
      file: null,
      meta: { description: description || null, website: website || null, twitter: twitter || null, telegram: null, creator },
    },
  }));
  form.append('map', JSON.stringify({ 0: ['variables.file'] }));
  form.append('0', image.blob, `logo.${ext}`);
  const res = await fetch(FLAP_UPLOAD, { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) });
  const body = await res.json().catch(() => ({}));
  const cid = body.data?.create;
  if (!res.ok || !cid) throw new Error(`Upload Flap ${res.status}: ${body.errors?.[0]?.message || res.statusText}`);
  return { cid, imageUrl: image.url };
};

// Token Flap yang di-launch web ini dicatat dari receipt (creator di event TokenCreated tidak di-index,
// jadi tidak bisa dicari per wallet lewat getLogs).
const FLAP_LAUNCH_FILE = new URL('../data/flap-launches.json', import.meta.url);
const localFlap = (() => {
  try {
    return JSON.parse(fs.readFileSync(FLAP_LAUNCH_FILE, 'utf8'));
  } catch {
    return {};
  }
})();

export const rememberFlapLaunch = (wallet, token) => {
  const key = wallet.toLowerCase();
  localFlap[key] = [token, ...(localFlap[key] || []).filter((t) => t.token.toLowerCase() !== token.token.toLowerCase())];
  try {
    fs.writeFileSync(FLAP_LAUNCH_FILE, JSON.stringify(localFlap));
  } catch (err) {
    console.error(`Gagal menyimpan launch Flap: ${err.message}`);
  }
};

export const flapTokensOf = (wallet) => localFlap[wallet.toLowerCase()] || [];

// Config Montra dibaca langsung dari chain, tanpa API Montra: semua alamat dari registry on-chain
// (https://montramarkets.xyz/docs/contracts: get(name) dengan nama bytes32, hooks()), tier dari factory.getConfig.
// Factory punya ratusan tier, jadi dibaca lewat Multicall3 per 100 (±7 permintaan RPC, ±20 detik).
// Hasil disimpan ke disk dan dipakai langsung; pembacaan ulang berjalan di belakang tiap MONTRA_CONFIG_TTL_MS.
const MONTRA_REGISTRY = '0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7';
const MONTRA_CHAIN_ID = 99901;
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
const MONTRA_CONFIG_TTL_MS = 60 * 60_000;
const CONFIG_CHUNK = 100;
const REGISTRY_ABI = parseAbi(['function get(bytes32 name) view returns (address)', 'function hooks() view returns (address[])']);
const MONTRA_FACTORY_ABI = JSON.parse(fs.readFileSync(new URL('../public/abi/montra-factory.json', import.meta.url), 'utf8'));
const montraChain = createPublicClient({ transport: http(RPCS.montra, { retryCount: 3, retryDelay: 2000, timeout: 30_000 }) });

const MONTRA_CONFIG_FILE = new URL('../data/montra-config.json', import.meta.url);
let montraConfigCache = (() => {
  try {
    return JSON.parse(fs.readFileSync(MONTRA_CONFIG_FILE, 'utf8')); // { at, data }
  } catch {
    return null;
  }
})();
let montraConfigLoading = null;

export const montraConfig = async () => {
  const fresh = montraConfigCache && Date.now() - montraConfigCache.at < MONTRA_CONFIG_TTL_MS;
  if (fresh) return montraConfigCache.data;
  montraConfigLoading ??= readMontraConfig()
    .then((data) => {
      montraConfigCache = { at: Date.now(), data };
      try {
        fs.writeFileSync(MONTRA_CONFIG_FILE, JSON.stringify(montraConfigCache));
      } catch (err) {
        console.error(`Gagal menyimpan config Montra: ${err.message}`);
      }
      return data;
    })
    .finally(() => { montraConfigLoading = null; });
  // config lama tetap dipakai selama pembacaan ulang berjalan (alamat & tier jarang berubah)
  if (montraConfigCache) {
    montraConfigLoading.catch((err) => console.error(`Baca config Montra dari chain gagal: ${err.message}`));
    return montraConfigCache.data;
  }
  return montraConfigLoading;
};

const readMontraConfig = async () => {
  const name = (n) => stringToHex(n, { size: 32 });
  const read = (address, abi, functionName, args = []) => montraChain.readContract({ address, abi, functionName, args });
  const [factory, router, lens, hooks] = await Promise.all([
    read(MONTRA_REGISTRY, REGISTRY_ABI, 'get', [name('factory')]),
    read(MONTRA_REGISTRY, REGISTRY_ABI, 'get', [name('router')]),
    read(MONTRA_REGISTRY, REGISTRY_ABI, 'get', [name('lens')]),
    read(MONTRA_REGISTRY, REGISTRY_ABI, 'hooks'),
  ]);
  const [launchEnabled, launchFee, count] = await Promise.all([
    read(factory, MONTRA_FACTORY_ABI, 'launchEnabled'),
    read(factory, MONTRA_FACTORY_ABI, 'launchFee'),
    read(factory, MONTRA_FACTORY_ABI, 'configCount'),
  ]);
  const configs = [];
  for (let start = 0; start < Number(count); start += CONFIG_CHUNK) {
    const ids = Array.from({ length: Math.min(CONFIG_CHUNK, Number(count) - start) }, (_, k) => BigInt(start + k));
    const results = await montraChain.multicall({
      multicallAddress: MULTICALL3,
      allowFailure: true,
      contracts: ids.map((id) => ({ address: factory, abi: MONTRA_FACTORY_ABI, functionName: 'getConfig', args: [id] })),
    });
    results.forEach((r, k) => {
      const c = r.status === 'success' ? r.result : null;
      // hanya tier aktif berpasangan HYPE native (quote = address(0)), sama seperti filter API dulu
      if (!c?.exists || !c.enabled || !/^0x0{40}$/i.test(c.quote)) return;
      configs.push({
        id: Number(ids[k]),
        totalFeePips: Number(c.totalFeePips),
        earlyBuyFeeStartPips: Number(c.earlyBuyFeeStartPips),
        earlyBuyFeeWindow: Number(c.earlyBuyFeeWindow),
      });
    });
  }
  if (!configs.length) throw new Error('Tidak ada tier Montra aktif terbaca dari chain');
  return { chainId: MONTRA_CHAIN_ID, factory, router, lens, hooks, launchFee: launchFee.toString(), launchEnabled, configs };
};

// ---------- claim: daftar token milik wallet ----------

export const isAddress = (a) => /^0x[0-9a-fA-F]{40}$/.test(a);

// Token hasil launch dari app ini dicatat langsung dari receipt, karena indexer Montra sering telat
// atau membalas 503 "busy" tepat setelah launch, sehingga token baru tidak muncul di sell/claim.
const LOCAL_LAUNCH_FILE = new URL('../data/montra-launches.json', import.meta.url);
const localMontra = (() => {
  try {
    return JSON.parse(fs.readFileSync(LOCAL_LAUNCH_FILE, 'utf8'));
  } catch {
    return {};
  }
})();

export const rememberMontraLaunch = (wallet, token) => {
  const key = wallet.toLowerCase();
  montraTokensCache.delete(key);
  localMontra[key] = [...(localMontra[key] || []).filter((t) => t.poolId !== token.poolId), token];
  try {
    fs.writeFileSync(LOCAL_LAUNCH_FILE, JSON.stringify(localMontra));
  } catch (err) {
    console.error(`Gagal menyimpan launch Montra: ${err.message}`);
  }
};

const fetchMontraList = async (wallet, kind) => (await montraJson(`/api/wallets/${wallet}/${kind}?limit=100`, `Montra ${kind}`)).tokens || [];

// Hanya wallet aktif & beberapa wallet terbaru yang dicek ke API Montra. Wallet lama memakai catatan lokal
// (semua launch web ini tercatat dari receipt), karena ratusan wallet × 2 endpoint membuat IP diblokir Cloudflare.
const REMOTE_WALLETS = 5;
const wantsRemote = (wallet) => {
  try {
    const key = wallet.toLowerCase();
    if (key === activeAddress().toLowerCase()) return true;
    return walletHistory().slice(-REMOTE_WALLETS).some((w) => w.address.toLowerCase() === key);
  } catch {
    return true; // wallet belum dimuat
  }
};

// Montra: token yang diluncurkan wallet + pool yang fee-nya dibayar ke wallet (lanes) + catatan lokal.
// Satu endpoint gagal tidak boleh menyembunyikan hasil endpoint lain.
const MONTRA_TOKENS_TTL_MS = 5_000;
const montraTokensCache = new Map();

export const montraTokensOf = (wallet) => {
  const key = wallet.toLowerCase();
  const hit = montraTokensCache.get(key);
  if (hit && Date.now() - hit.at < MONTRA_TOKENS_TTL_MS) return hit.promise;
  const promise = fetchMontraTokens(wallet);
  montraTokensCache.set(key, { at: Date.now(), promise });
  promise.catch(() => montraTokensCache.delete(key));
  return promise;
};

const fetchMontraTokens = async (wallet) => {
  const local = localMontra[wallet.toLowerCase()] || [];
  if (!wantsRemote(wallet)) return local;
  const results = await Promise.allSettled(['launches', 'lanes'].map((kind) => fetchMontraList(wallet, kind)));
  // API gagal / diblokir: catatan lokal tetap dipakai (bisa kosong untuk wallet baru), supaya claim & rotasi agent
  // tidak macet hanya karena daftar dari API tidak bisa diambil
  results.filter((r) => r.status === 'rejected').forEach((r) => console.error(`Montra API: ${r.reason.message}`));
  const lists = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  const byPool = new Map(local.map((t) => [t.poolId, t]));
  lists.flat().forEach((t) => byPool.set(t.poolId, {
    address: t.address,
    name: t.name,
    symbol: t.symbol,
    imageUrl: t.imageUrl,
    poolId: t.poolId,
    recipient: t.recipient,
    recipientKind: t.recipientKind,
    quote: { address: t.quote?.address, symbol: t.quote?.symbol, decimals: t.quote?.decimals ?? 18 },
  }));
  return [...byPool.values()];
};

const PONS = {
  v2Factory: '0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e',
  v3Factory: '0x134216dE473810945cD63d6c874e7a5c42E64ced',
  firstBlock: 26_841_846,
  // TokenLaunched(token, curve, deployer, ...) dan TokenLaunchedInstant(token, deployer, pairToken, ...)
  v2Topic: '0x8d4aad4953d0ca700d468f3753aa14432d1b35b43ec6409f051fb6aa43a89607',
  v3Topic: '0x842c5bda411a0e2bd89d5c6ff6127908991b5ace838b8ffea29341800846f331',
};

const rpcCall = async (key, method, params, attempt = 0) => {
  const res = await fetch(RPCS[key], {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (res.status === 429 && attempt < 6) {
    await new Promise((r) => setTimeout(r, 700 * 2 ** attempt));
    return rpcCall(key, method, params, attempt + 1);
  }
  const body = await res.json();
  if (body.error) throw new Error(`RPC ${method}: ${body.error.message}`);
  return body.result;
};

// Hasil scan disimpan ke disk beserta blok terakhir yang sudah dipindai, jadi scan berikutnya
// hanya membaca blok baru (scan penuh dari firstBlock butuh puluhan panggilan getLogs dan sering kena 429).
const PONS_SCAN_FILE = new URL('../data/pons-launches.json', import.meta.url);
const PONS_FRESH_MS = 60 * 1000;
const ponsCache = (() => {
  try {
    return new Map(Object.entries(JSON.parse(fs.readFileSync(PONS_SCAN_FILE, 'utf8'))));
  } catch {
    return new Map();
  }
})();
const savePonsCache = () => {
  try {
    fs.writeFileSync(PONS_SCAN_FILE, JSON.stringify(Object.fromEntries(ponsCache)));
  } catch (err) {
    console.error(`Gagal menyimpan cache Pons: ${err.message}`);
  }
};
const cachedPons = (wallet) => {
  const hit = ponsCache.get(wallet.toLowerCase());
  return hit && Date.now() - hit.at < PONS_FRESH_MS ? hit.tokens : null;
};

// Pons tidak punya API daftar token per creator, jadi baca event launch dari factory.
// Banyak wallet dipindai dalam satu kali scan (topic berisi daftar alamat) supaya RPC publik tidak membalas 429.
const scanPonsLaunches = async (wallets, fromBlock, latest) => {
  const whos = wallets.map((w) => `0x${w.slice(2).toLowerCase().padStart(64, '0')}`);
  const hex = (n) => `0x${n.toString(16)}`;
  const found = [];
  for (let from = fromBlock; from <= latest; from += 9_000_000) {
    const range = { fromBlock: hex(from), toBlock: hex(Math.min(from + 8_999_999, latest)) };
    const [v2, v3] = await Promise.all([
      rpcCall('pons', 'eth_getLogs', [{ ...range, address: PONS.v2Factory, topics: [PONS.v2Topic, null, null, whos] }]),
      rpcCall('pons', 'eth_getLogs', [{ ...range, address: PONS.v3Factory, topics: [PONS.v3Topic, null, whos] }]),
    ]);
    found.push(
      ...v2.map((log) => ({ version: 'v2', creator: log.topics[3], log })),
      ...v3.map((log) => ({ version: 'v3', creator: log.topics[2], log })),
    );
  }
  return wallets.map((wallet, i) => found.filter((f) => f.creator.toLowerCase() === whos[i]).map(({ version, log }) => ({
    version,
    token: `0x${log.topics[1].slice(26)}`,
    block: parseInt(log.blockNumber, 16),
    tx: log.transactionHash,
  })));
};

// Wallet dikelompokkan per blok awal scan, supaya wallet baru (scan penuh) tidak memperlambat wallet lama.
const refreshPons = async (wallets) => {
  const latest = parseInt(await rpcCall('pons', 'eth_blockNumber', []), 16);
  const groups = new Map();
  wallets.forEach((w) => {
    const from = (ponsCache.get(w.toLowerCase())?.scannedTo ?? PONS.firstBlock - 1) + 1;
    groups.set(from, [...(groups.get(from) || []), w]);
  });
  const at = Date.now();
  for (const [from, group] of groups) {
    const results = from > latest ? group.map(() => []) : await scanPonsLaunches(group, from, latest);
    group.forEach((w, i) => {
      const old = ponsCache.get(w.toLowerCase())?.tokens || [];
      const seen = new Set(old.map((t) => t.token));
      const tokens = [...old, ...results[i].filter((t) => !seen.has(t.token))].sort((a, b) => b.block - a.block);
      ponsCache.set(w.toLowerCase(), { at, scannedTo: latest, tokens });
    });
  }
  savePonsCache();
};

// Token yang baru diluncurkan langsung masuk cache, tanpa menunggu cache 60 detik habis.
export const rememberPonsLaunch = (wallet, token) => {
  const hit = ponsCache.get(wallet.toLowerCase());
  if (!hit) return;
  if (!hit.tokens.some((t) => t.token.toLowerCase() === token.token.toLowerCase())) hit.tokens.unshift(token);
  savePonsCache();
};

export const prefetchPonsTokens = async (wallets) => {
  const stale = wallets.filter((w) => !cachedPons(w));
  if (stale.length) await refreshPons(stale);
};

export const ponsTokensOf = async (wallet) => {
  await prefetchPonsTokens([wallet]);
  return cachedPons(wallet);
};

