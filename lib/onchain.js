// Semua transaksi ditandatangani server dengan wallet aktif (lib/wallets.js), tanpa wallet browser.
import { readFileSync } from 'node:fs';
import {
  createPublicClient, createWalletClient, http, defineChain, parseEther, formatUnits, formatEther, parseAbi,
  parseEventLogs, toHex, zeroAddress, zeroHash, erc20Abi, BaseError, ContractFunctionRevertedError, isAddress, getAddress,
  keccak256, getContractAddress, encodeAbiParameters, parseAbiParameters,
} from 'viem';
import { PLATFORMS, PONS_ABI, LIMITS } from '../public/launch-config.js';
import {
  RPCS, prepareMetadata, montraConfig, montraTokensOf, ponsTokensOf, prefetchPonsTokens, rememberMontraLaunch, rememberPonsLaunch,
  prepareFlapMetadata, rememberFlapLaunch, flapTokensOf,
} from './platforms.js';
import { activeAccount, activeAddress, pendingAddress, accountOf, walletHistory, recentWallets, createNextWallet, activateWallet, withWalletLock } from './wallets.js';
import { relayQuote, waitForRelayFill } from './relay.js';
import { autoSellEnabled, sellDelaySeconds, countLaunch } from './settings.js';
import { appEvents } from './events.js';
import { SOLANA, solWallets, currentHop, hopWallet, finishHop, solBalance, solReserve, sendSolanaRelayItem, solKeypair, isSolAddress, sendAllSol } from './solana.js';

const MONTRA_ABI = JSON.parse(readFileSync(new URL('../public/abi/montra-factory.json', import.meta.url), 'utf8'));

// Montra: fee creator per pool di LaunchHook. Pons: fee per wallet di escrow; fee yang masih di curve
// bisa di-sweep sendiri oleh creator (sweepFees) tanpa menunggu sweep otomatis Pons.
const LENS_ABI = parseAbi(['function creatorClaimable(address hook, bytes32 poolId) view returns (uint256)']);
const HOOK_ABI = parseAbi([
  'function recipientOf(bytes32 poolId) view returns (address)',
  'function claim(bytes32 poolId, address to) returns (uint256 amount)',
  'event CreatorFeesClaimed(bytes32 indexed poolId, address indexed to, uint256 amount)',
  'error NotRecipient()',
]);
const ESCROW_ABI = parseAbi([
  'function balanceOf(address recipient) view returns (uint256)',
  'function claim()',
  'event Claimed(address indexed recipient, uint256 amount)',
  'error NoBalance()',
]);
const PONS_ESCROWS = [
  { label: 'Pons v2', address: '0xd3AFEB2a57f70eF218Aa82451c51B2fb0416Ac9e' },
  { label: 'Pons v3', address: '0xBb7CfC31ce0f041D8C63C6A21d8C1076e29EE95C' },
  { label: 'Pons v2 (stack lama)', address: '0xbc39B6502E1a6Ab36E4A5c5026A35F08342A0A9c' },
  { label: 'Pons v2 (legacy)', address: '0xB4aB0E615F13859fb612f4163d48D3aFE6bFAC78' },
];
const PONS_FACTORY_ABI = parseAbi([
  'struct LaunchedToken { address token; address curve; address deployer; address creatorFeeRecipient; address pairToken; uint256 graduationThreshold; uint24 poolFee; int24 tickSpacing; uint16 creatorTaxBps; bool buybackEnabled; uint8 phase; uint256 sweptQuote; uint256 sweptTokens; uint256 sweptAt; bool exists; }',
  'function getLaunchedToken(address token) view returns (LaunchedToken)',
  'function canLaunch(address launcher) view returns (bool)',
  'function hookOf(address token) view returns (address)',
]);
const CURVE_ABI = parseAbi([
  'function quoteFeeBalance() view returns (uint256)',
  'function creatorTaxBalance() view returns (uint256)',
  'function sweepFees(uint256)',
  'error NotFeeSweepOperator()',
]);
const TRANSFER_ABI = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 value)']);

// Pons v3: token langsung di pool Uniswap v4 (fee pool 0, fee & creator tax dipotong hook). Jual lewat UniversalRouter
// (V4_SWAP: SWAP_EXACT_IN_SINGLE → SETTLE_ALL → TAKE_ALL), token ditarik router lewat Permit2.
// Alamat dari docs Pons (developers/contracts); encoding dicek dengan simulasi swap di chain.
const PONS_V4 = {
  router: '0x8876789976dEcBfCbBbe364623C63652db8C0904',
  quoter: '0xe202BB8dd524eE9C5E679e5B5809f7A373a982Ef',
  permit2: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
};
const POOL_KEY = '(address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks)';
const V4_QUOTER_ABI = parseAbi([
  'struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }',
  'struct QuoteExactSingleParams { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }',
  'function quoteExactInputSingle(QuoteExactSingleParams params) returns (uint256 amountOut, uint256 gasEstimate)',
]);
const UNIVERSAL_ROUTER_ABI = parseAbi(['function execute(bytes commands, bytes[] inputs, uint256 deadline) payable']);
const PERMIT2_ABI = parseAbi([
  'function allowance(address owner, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)',
  'function approve(address token, address spender, uint160 amount, uint48 expiration)',
]);
const V4_SWAP = '0x10';
const V4_SELL_ACTIONS = '0x060c0f'; // SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE_ALL
const MAX_UINT160 = 2n ** 160n - 1n;
const PERMIT2_TTL_S = 30 * 24 * 3600;
const PONS_CREATOR_SHARE = 70n; // v2: fee dasar 1% dibagi 30% Pons / 70% creator

// Flap (BNB Smart Chain). Struct & urutan field dicocokkan dengan transaksi newTokenV6 asli di BscScan.
// Tax token V3: tax curve dikumpulkan di TaxProcessor per token (WBNB) lalu dispatch() mengirim bagian
// marketing sebagai BNB ke beneficiary. dispatch() boleh dipanggil siapa saja; bot Flap juga memanggilnya otomatis.
const FLAP_PORTAL_ABI = parseAbi([
  'struct NewTokenV6Params { string name; string symbol; string meta; uint8 dexThresh; bytes32 salt; uint8 migratorType; address quoteToken; uint256 quoteAmt; address beneficiary; bytes permitData; bytes32 extensionID; bytes extensionData; uint8 dexId; uint8 lpFeeProfile; uint16 buyTaxRate; uint16 sellTaxRate; uint64 taxDuration; uint64 antiFarmerDuration; uint16 mktBps; uint16 deflationBps; uint16 dividendBps; uint16 lpBps; uint256 minimumShareBalance; address dividendToken; address commissionReceiver; uint8 tokenVersion; }',
  'function newTokenV6(NewTokenV6Params params) payable returns (address token)',
  'struct TokenStateV8Safe { uint8 status; uint256 reserve; uint256 circulatingSupply; uint256 price; uint8 tokenVersion; uint256 r; uint256 h; uint256 k; uint256 dexSupplyThresh; address quoteTokenAddress; bool nativeToQuoteSwapEnabled; bytes32 extensionID; uint256 buyTaxRate; uint256 sellTaxRate; address pool; uint256 progress; uint8 lpFeeProfile; uint8 dexId; }',
  'function getTokenV8Safe(address token) view returns (TokenStateV8Safe state)',
  'struct QuoteExactInputParams { address inputToken; address outputToken; uint256 inputAmount; }',
  'function quoteExactInput(QuoteExactInputParams params) returns (uint256 outputAmount)',
  'struct ExactInputParams { address inputToken; address outputToken; uint256 inputAmount; uint256 minOutputAmount; bytes permitData; }',
  'function swapExactInput(ExactInputParams params) payable returns (uint256 outputAmount)',
  'event TokenCreated(uint256 ts, address creator, uint256 nonce, address token, string name, string symbol, string meta)',
  'error VanityAddressRequirementNotMet(address)',
  'error FlapSaltLockedByAnotherUser(bytes32, address)',
  'error InvalidTaxDistribution()',
  'error FeatureDisabled()',
]);
const FLAP_TAX_ABI = parseAbi([
  'function taxProcessor() view returns (address)',
  'function marketAddress() view returns (address)',
  'function marketQuoteBalance() view returns (uint256)',
  'function dispatch()',
]);
const FLAP_STATUS_TRADABLE = 1;
const FLAP_STATUS_DEX = 4;
// Tax berlaku "selamanya" (100 tahun, sama seperti token tax di situs Flap).
const FLAP_TAX_DURATION = 3_153_600_000n;
const FLAP_TOKEN_TAXED_V3 = 6;

const chains = { montra: defineChain(PLATFORMS.montra.chain), pons: defineChain(PLATFORMS.pons.chain), flap: defineChain(PLATFORMS.flap.chain) };
// RPC publik cepat kena limit (429), jadi panggilan digabung per batch dan diulang otomatis.
const transport = (key) => http(RPCS[key], { batch: { wait: 25, batchSize: 20 }, retryCount: 6, retryDelay: 700 });
const clients = {
  montra: createPublicClient({ chain: chains.montra, transport: transport('montra') }),
  pons: createPublicClient({ chain: chains.pons, transport: transport('pons') }),
  flap: createPublicClient({ chain: chains.flap, transport: transport('flap') }),
};
const walletFor = (key, account = activeAccount()) => createWalletClient({ account, chain: chains[key], transport: http(RPCS[key]) });

const fmt = (value, decimals = 18) => Number(formatUnits(value, decimals)).toLocaleString('id-ID', { maximumFractionDigits: 6 });
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const randomSalt = () => toHex(crypto.getRandomValues(new Uint8Array(32)));
const fromContract = (logs, address) => logs.filter((l) => same(l.address, address));
// Blok Elysium ~0,09 detik dan Robinhood ~0,25 detik, jadi receipt dicek sering supaya tidak menunggu sia-sia.
const waitOptions = {
  montra: { timeout: 180_000, pollingInterval: 200 },
  pons: { timeout: 180_000, pollingInterval: 250 },
  flap: { timeout: 180_000, pollingInterval: 500 },
};

// Docs Montra: fee cap 2x base fee, hanya base fee yang ditagih. Base fee di-cache beberapa detik
// supaya transaksi berurutan (approve lalu jual) tidak membaca blok berulang kali.
// BNB Smart Chain: base fee selalu 0, jadi pakai gas price legacy dari RPC.
const FEE_CACHE_MS = 3_000;
let montraFee = null;
let bscGas = null;
const bscGasPrice = async () => {
  if (!bscGas || Date.now() - bscGas.at > FEE_CACHE_MS) bscGas = { at: Date.now(), gasPrice: await clients.flap.getGasPrice() };
  return bscGas.gasPrice;
};
const feeOverrides = async (key) => {
  if (key === 'flap') return { gasPrice: await bscGasPrice() };
  if (key !== 'montra') return {};
  if (!montraFee || Date.now() - montraFee.at > FEE_CACHE_MS) {
    const block = await clients.montra.getBlock();
    montraFee = { at: Date.now(), fees: { maxFeePerGas: block.baseFeePerGas * 2n, maxPriorityFeePerGas: 0n } };
  }
  return montraFee.fees;
};

const send = async (key, request, log, label, account = activeAccount()) => {
  const hash = await walletFor(key, account).writeContract({ ...request, ...(await feeOverrides(key)) });
  log(`${label}: terkirim (${hash.slice(0, 10)}…), menunggu konfirmasi…`);
  const receipt = await clients[key].waitForTransactionReceipt({ hash, ...waitOptions[key] });
  if (receipt.status !== 'success') throw new Error(`${label}: transaksi gagal (reverted)`);
  return receipt;
};

export const readableError = (err) => {
  if (err instanceof BaseError && err.walk((e) => e.name === 'InsufficientFundsError')) {
    return 'Saldo tidak cukup untuk jumlah ini + biaya gas.';
  }
  if (err instanceof BaseError) {
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert?.data?.errorName) return `Kontrak menolak: ${revert.data.errorName}${revert.data.args?.length ? ` (${revert.data.args.join(', ')})` : ''}`;
    return err.shortMessage || err.message;
  }
  return err?.message || String(err);
};

// ---------- saldo ----------

export const balances = async (address = activeAddress()) => {
  const [hype, eth, bnb] = await Promise.all([
    clients.montra.getBalance({ address }).catch(() => null),
    clients.pons.getBalance({ address }).catch(() => null),
    clients.flap.getBalance({ address }).catch(() => null),
  ]);
  return {
    address,
    hype: hype === null ? null : formatEther(hype),
    eth: eth === null ? null : formatEther(eth),
    bnb: bnb === null ? null : formatEther(bnb),
  };
};

const ensureBalance = async (key, needed) => {
  const address = activeAddress();
  const bal = await clients[key].getBalance({ address });
  const { currency, chain } = PLATFORMS[key];
  if (bal <= needed) {
    throw new Error(`Saldo ${currency} di ${chain.name} kurang. Wallet ${address} punya ${fmt(bal)} ${currency}, butuh ${fmt(needed)} ${currency} + gas. Kirim ${currency} ke wallet itu di chain ${chain.name} atau kecilkan jumlah beli.`);
  }
};

// ---------- launch ----------

const validateForm = (form) => {
  const enc = (s) => new TextEncoder().encode(s).length;
  if (!form.name || !form.symbol) throw new Error('Nama dan ticker wajib diisi.');
  if (enc(form.name) > LIMITS.name) throw new Error('Nama token terlalu panjang.');
  if (enc(form.symbol) > LIMITS.symbol) throw new Error('Ticker maksimal 16 karakter.');
  if (enc(form.description || '') > LIMITS.description) throw new Error('Deskripsi terlalu panjang.');
  if (!/^\d*\.?\d+$/.test(form.buyAmount)) throw new Error('Jumlah beli tidak valid.');
  form.website = String(form.website || '').trim();
  if (form.website && !/^https?:\/\/\S+$/i.test(form.website)) throw new Error('Website harus diawali http:// atau https://');
  if (enc(form.website) > 256) throw new Error('Website terlalu panjang.');
  if (!Number.isInteger(form.creatorTaxBps) || form.creatorTaxBps < 0 || form.creatorTaxBps > 1000) throw new Error('Creator tax harus 0 sampai 10%.');
};

const launchMontra = async (form, log) => {
  const cfg = await montraConfig();
  if (!cfg.launchEnabled) throw new Error('Launch di Montra sedang dimatikan');
  if (!cfg.configs.some((r) => String(r.id) === String(form.configId))) throw new Error('Tier fee Montra tidak valid.');
  const account = activeAccount();
  const firstBuyAmount = parseEther(form.buyAmount);
  const launchFee = await clients.montra.readContract({ address: cfg.factory, abi: MONTRA_ABI, functionName: 'launchFee' });
  await ensureBalance('montra', launchFee + firstBuyAmount);

  log('Upload logo & metadata ke IPFS (Pinata)…');
  const meta = await prepareMetadata({ platform: 'montra', ...form });
  if (meta.warning) log(`⚠️ ${meta.warning}. Pakai cadangan: upload Montra.`);

  const params = {
    name: form.name,
    symbol: form.symbol,
    metadataURI: meta.metadataUri,
    profile: {
      logo: meta.imageUri,
      description: form.description,
      socials: { telegram: '', twitter: form.twitter, discord: '', website: form.website, extra: '' },
    },
    configId: BigInt(form.configId),
    supply: 0n,
    salt: randomSalt(),
    feeRecipients: [],
    feeShares: [],
    firstBuyAmount,
    // pool baru lahir di transaksi yang sama, jadi first buy tidak bisa didahului
    firstBuyMinOut: 0n,
    permit: { deadline: 0n, v: 0, r: zeroHash, s: zeroHash },
  };
  log('Simulasi transaksi…');
  const { request } = await clients.montra.simulateContract({
    address: cfg.factory, abi: MONTRA_ABI, functionName: 'launch', args: [params], account, value: launchFee + firstBuyAmount,
  });
  log('Mengirim transaksi (Montra biasanya butuh sampai ~30 detik)…');
  const receipt = await send('montra', request, log, 'Launch');
  const [launched] = parseEventLogs({ abi: MONTRA_ABI, eventName: 'TokenLaunched', logs: receipt.logs });
  if (launched) {
    const { token, poolId, quote, feeRecipient } = launched.args;
    rememberMontraLaunch(account.address, {
      address: token, name: form.name, symbol: form.symbol, imageUrl: meta.imageUrl, poolId, recipient: feeRecipient,
      quote: { address: quote, symbol: PLATFORMS.montra.currency, decimals: 18 },
    });
  }
  return {
    hash: receipt.transactionHash,
    token: launched?.args.token,
    tokenUrl: launched && PLATFORMS.montra.tokenUrl(launched.args.token),
    image: meta.imageUrl || null,
    bought: launched ? `${fmt(launched.args.firstBuyOut)} ${form.symbol}` : null,
  };
};

// Pons: v3 kalau wallet di-whitelist, selain itu v2 (jalur yang dipakai situs Pons sekarang).
const launchPons = async (form, log) => {
  const p = PLATFORMS.pons;
  const account = activeAccount();
  const read = (address, functionName, args) => clients.pons.readContract({ address, abi: PONS_ABI, functionName, args });
  const useV3 = await read(p.v3Factory, 'canLaunch', [account.address]);
  const factory = useV3 ? p.v3Factory : p.v2Factory;
  log(useV3 ? 'Pakai Pons v3 (pool Uniswap v4 langsung).' : 'Pakai Pons v2 (bonding curve), sama seperti situs Pons.');

  const buy = parseEther(form.buyAmount);
  const [launchFee, expectedEconomics] = await Promise.all([
    read(factory, 'launchFee'),
    read(factory, 'previewLaunchEconomics', [0n, zeroAddress]),
  ]);
  await ensureBalance('pons', launchFee + buy);

  log('Upload logo ke IPFS (Pinata)…');
  const meta = await prepareMetadata({ platform: 'pons', ...form });
  if (meta.warning) log(`⚠️ ${meta.warning}. Pakai cadangan: URL foto profil X.`);

  const params = {
    name: form.name,
    symbol: form.symbol,
    logo: meta.imageUri,
    description: form.description,
    socials: { twitter: form.twitter, telegram: '', discord: '', website: form.website, farcaster: '' },
    creatorFeeRecipient: account.address,
    creatorTaxBps: form.creatorTaxBps,
    buybackEnabled: false,
    expectedEconomics,
    salt: randomSalt(),
  };
  const value = launchFee + buy;
  log('Simulasi transaksi…');
  // Token & pool lahir di transaksi ini, jadi pembelian awal tidak bisa didahului (min out 0, sama seperti situs Pons).
  const { request, result } = useV3
    ? await clients.pons.simulateContract({
      address: p.v3Factory, abi: PONS_ABI, functionName: 'launchTokenInstant', args: [params, 0n, zeroAddress, buy, 0n], account, value,
    })
    : await clients.pons.simulateContract({
      address: p.v2Router, abi: PONS_ABI, functionName: 'launchAndBuy', args: [params, 0n, zeroAddress, buy, 0n, account.address, []], account, value,
    });
  if (!useV3 && buy) log(`Perkiraan dapat ${fmt(result[2])} ${form.symbol}.`);
  log('Mengirim transaksi…');
  const receipt = await send('pons', request, log, 'Launch');
  const [launched] = parseEventLogs({
    abi: PONS_ABI, eventName: useV3 ? 'TokenLaunchedInstant' : 'TokenLaunched', logs: fromContract(receipt.logs, factory),
  });
  const token = launched?.args.token;
  if (token) rememberPonsLaunch(account.address, { version: useV3 ? 'v3' : 'v2', token: token.toLowerCase(), block: Number(receipt.blockNumber), tx: receipt.transactionHash });
  const received = token
    ? parseEventLogs({ abi: TRANSFER_ABI, logs: fromContract(receipt.logs, token) })
      .filter((t) => same(t.args.to, account.address))
      .reduce((sum, t) => sum + t.args.value, 0n)
    : 0n;
  return {
    hash: receipt.transactionHash,
    txUrl: p.txUrl(receipt.transactionHash),
    token,
    version: useV3 ? 'v3' : 'v2',
    tokenUrl: token && p.tokenUrl(token),
    bought: received ? `${fmt(received)} ${form.symbol}` : null,
  };
};

// Alamat token tax V3 Flap wajib berakhiran 7777 (CREATE2 minimal proxy dari Portal). Rata-rata ±65 ribu percobaan.
const findFlapSalt = () => {
  const { portal, taxTokenImpl } = PLATFORMS.flap;
  const bytecodeHash = keccak256(`0x3d602d80600a3d3981f3363d3d373d3d3d363d73${taxTokenImpl.slice(2).toLowerCase()}5af43d82803e903d91602b57fd5bf3`);
  const predict = (salt) => getContractAddress({ from: portal, salt, bytecodeHash, opcode: 'CREATE2' });
  let salt = randomSalt();
  while (!predict(salt).toLowerCase().endsWith('7777')) salt = keccak256(salt);
  return { salt, token: predict(salt) };
};

// Flap (BNB Smart Chain): tax token V3, buy = sell = creatorTaxBps, 100% bagian tax ke wallet yang launch (beneficiary).
const launchFlap = async (form, log) => {
  const p = PLATFORMS.flap;
  const account = activeAccount();
  if (form.creatorTaxBps < 100 || form.creatorTaxBps > 1000) throw new Error('Tax Flap harus 1 sampai 10%.');
  const quoteAmt = parseEther(form.buyAmount);
  await ensureBalance('flap', quoteAmt);

  log('Upload logo & metadata ke IPFS Flap…');
  const meta = await prepareFlapMetadata({ ...form, creator: account.address });
  const { salt, token: predicted } = findFlapSalt();
  log(`Alamat token: ${predicted}`);

  const params = {
    name: form.name,
    symbol: form.symbol,
    meta: meta.cid,
    dexThresh: 1, // FOUR_FIFTHS: satu-satunya yang diterima
    salt,
    migratorType: 1, // V2: wajib untuk tax token
    quoteToken: zeroAddress, // BNB
    quoteAmt,
    beneficiary: account.address,
    permitData: '0x',
    extensionID: zeroHash,
    extensionData: '0x',
    dexId: 0, // PancakeSwap
    lpFeeProfile: 0,
    buyTaxRate: form.creatorTaxBps,
    sellTaxRate: form.creatorTaxBps,
    taxDuration: FLAP_TAX_DURATION,
    antiFarmerDuration: 3600n,
    mktBps: 10_000, // seluruh tax → beneficiary
    deflationBps: 0,
    dividendBps: 0,
    lpBps: 0,
    minimumShareBalance: parseEther('10000'),
    dividendToken: zeroAddress,
    commissionReceiver: zeroAddress,
    tokenVersion: FLAP_TOKEN_TAXED_V3,
  };
  log('Simulasi transaksi…');
  // Token & curve lahir di transaksi ini, jadi pembelian awal tidak bisa didahului.
  const { request } = await clients.flap.simulateContract({
    address: p.portal, abi: FLAP_PORTAL_ABI, functionName: 'newTokenV6', args: [params], account, value: quoteAmt,
  });
  log('Mengirim transaksi…');
  const receipt = await send('flap', request, log, 'Launch');
  const [created] = parseEventLogs({ abi: FLAP_PORTAL_ABI, eventName: 'TokenCreated', logs: fromContract(receipt.logs, p.portal) });
  const token = created?.args.token || predicted;
  rememberFlapLaunch(account.address, {
    token, name: form.name, symbol: form.symbol, block: Number(receipt.blockNumber), tx: receipt.transactionHash,
  });
  const received = parseEventLogs({ abi: TRANSFER_ABI, logs: fromContract(receipt.logs, token) })
    .filter((t) => same(t.args.to, account.address))
    .reduce((sum, t) => sum + t.args.value, 0n);
  return {
    hash: receipt.transactionHash,
    txUrl: p.txUrl(receipt.transactionHash),
    token,
    tokenUrl: p.tokenUrl(token),
    image: meta.imageUrl,
    bought: received ? `${fmt(received)} ${form.symbol}` : null,
  };
};

const AUTO_SELL_RETRY_MS = 500;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Gagal yang tidak akan pulih dengan mencoba ulang (token tidak bisa dijual dari web, atau saldo sudah habis).
class StopAutoSell extends Error {}

// Jual terus sampai berhasil. Berhenti hanya kalau sukses, auto sell dimatikan, atau StopAutoSell.
// Wallet lock dilepas di antara percobaan supaya launch/claim lain tetap bisa jalan.
const autoSellLoop = async (platform, launched, form, log, opts = {}) => {
  const canContinue = opts.shouldContinue || (() => (opts.forceAutoSell ? true : autoSellEnabled()));
  for (let attempt = 1; ; attempt += 1) {
    if (!canContinue()) {
      log(`⏹ Auto sell dimatikan, berhenti mencoba jual ${form.symbol}.`);
      return false;
    }
    try {
      await withWalletLock(() => sellLaunched(platform, launched, form, log, attempt));
      return true;
    } catch (err) {
      if (err instanceof StopAutoSell) {
        log(`⏹ Auto sell ${form.symbol} berhenti: ${err.message}`, 'err');
        return false;
      }
      log(`❌ Auto sell ${form.symbol} percobaan ${attempt} gagal: ${readableError(err)}. Coba lagi…`, 'err');
      await sleep(AUTO_SELL_RETRY_MS);
    }
  }
};

// Jeda sebelum auto sell yang sedang berjalan; skipSellDelay() memotongnya supaya token langsung dijual.
const sellWaiters = new Set();
const waitBeforeSell = (ms) => new Promise((resolve) => {
  const done = (skipped) => {
    clearTimeout(timer);
    sellWaiters.delete(done);
    resolve(skipped);
  };
  const timer = setTimeout(() => done(false), ms);
  sellWaiters.add(done);
});
export const skipSellDelay = () => {
  const n = sellWaiters.size;
  [...sellWaiters].forEach((done) => done(true));
  return n;
};

export const launch = async (platform, form, log, opts = {}) => {
  validateForm(form);
  const run = { montra: launchMontra, pons: launchPons, flap: launchFlap }[platform];
  if (!run) throw new Error('Platform tidak dikenal');
  const result = await withWalletLock(() => run(form, log));
  if (result.token) {
    countLaunch();
    // notifikasi + bunyi bel di browser (manual maupun agent)
    appEvents.emit('launched', {
      platform, token: result.token, name: form.name, symbol: form.symbol,
      url: PLATFORMS[platform].tokenUrl(result.token),
      image: [result.image, form.avatar].find((u) => /^https?:\/\//.test(u || '')) || null,
      by: opts.forceAutoSell ? 'agent' : 'manual', at: new Date().toISOString(),
    });
  }
  const shouldSell = opts.forceAutoSell ? true : autoSellEnabled();
  if (!shouldSell || !result.token) return result;

  const startedAt = Date.now();
  // Jeda dibaca setelah launch selesai, jadi perubahan setelan saat launch berjalan tetap terpakai.
  const delayMs = opts.sellDelayMs ?? sellDelaySeconds() * 1000;
  if (delayMs > 0) {
    log(`⏱ Menunggu ${(delayMs / 1000).toLocaleString('id-ID')} detik sebelum jual ${form.symbol}…`);
    if (await waitBeforeSell(delayMs)) log(`⚡ Jeda dilewati: jual ${form.symbol} sekarang (tombol Jual sekarang).`);
  }
  log(`🤖 Auto sell aktif: langsung jual ${form.symbol}…`);
  result.autoSold = await autoSellLoop(platform, result, form, log, opts);
  if (result.autoSold) log(`⏱ ${form.symbol} terjual ${((Date.now() - startedAt) / 1000).toLocaleString('id-ID', { maximumFractionDigits: 1 })} detik setelah launch terkonfirmasi`, 'ok');
  return result;
};

// ---------- claim ----------

const montraClaimables = async (address) => {
  const cfg = await montraConfig();
  const hook = cfg.hooks[0];
  const tokens = await montraTokensOf(address);
  const claimable = tokens.filter((t) => t.recipientKind !== 'holders' && t.recipientKind !== 'splitter');
  const items = await Promise.all(claimable.map(async (t) => {
    const [recipient, amount] = await Promise.all([
      clients.montra.readContract({ address: hook, abi: HOOK_ABI, functionName: 'recipientOf', args: [t.poolId] }),
      clients.montra.readContract({ address: cfg.lens, abi: LENS_ABI, functionName: 'creatorClaimable', args: [hook, t.poolId] }),
    ]);
    return { ...t, amount, mine: same(recipient, address) };
  }));
  return { hook, items: items.filter((t) => t.mine), skipped: tokens.length - claimable.length };
};

const ponsEscrowBalances = (address) =>
  Promise.all(PONS_ESCROWS.map(async (e) => ({
    ...e,
    amount: await clients.pons.readContract({ address: e.address, abi: ESCROW_ABI, functionName: 'balanceOf', args: [address] }),
  })));

const ponsTokenInfo = async (address) => {
  const read = (to, abi, functionName, args) => clients.pons.readContract({ address: to, abi, functionName, args });
  return Promise.all((await ponsTokensOf(address)).map(async (t) => {
    const factory = t.version === 'v3' ? PLATFORMS.pons.v3Factory : PLATFORMS.pons.v2Factory;
    const [name, symbol, info] = await Promise.all([
      read(t.token, erc20Abi, 'name').catch(() => '?'),
      read(t.token, erc20Abi, 'symbol').catch(() => '?'),
      read(factory, PONS_FACTORY_ABI, 'getLaunchedToken', [t.token]),
    ]);
    let pending = null;
    // Sebelum lulus bonding curve, fee yang belum di-sweep masih ada di curve (hanya v2).
    if (t.version === 'v2' && info.phase === 0 && !same(info.curve, zeroAddress)) {
      const [baseFee, tax] = await Promise.all([read(info.curve, CURVE_ABI, 'quoteFeeBalance'), read(info.curve, CURVE_ABI, 'creatorTaxBalance')]);
      pending = tax + (baseFee * PONS_CREATOR_SHARE) / 100n;
    }
    return {
      ...t, name, symbol, curve: info.curve, taxBps: info.creatorTaxBps, mine: same(info.creatorFeeRecipient, address),
      graduated: info.phase !== 0, pending, tokenUrl: PLATFORMS.pons.tokenUrl(t.token),
    };
  }));
};

// Flap: tax token yang beneficiary-nya wallet ini + tax BNB yang masih tertahan di TaxProcessor (belum di-dispatch).
const flapClaimables = async (address) => {
  const read = (to, functionName) => clients.flap.readContract({ address: to, abi: FLAP_TAX_ABI, functionName });
  const items = await Promise.all(flapTokensOf(address).map(async (t) => {
    const processor = await read(t.token, 'taxProcessor');
    const [market, amount] = await Promise.all([read(processor, 'marketAddress'), read(processor, 'marketQuoteBalance')]);
    return { ...t, processor, amount, mine: same(market, address) };
  }));
  return items.filter((t) => t.mine);
};

const sumAmounts = (list) => list.reduce((s, x) => s + x.amount, 0n);

// Saldo HYPE native + fee creator Montra yang belum di-claim di satu wallet.
export const hypeParts = async (address) => {
  const [balance, fees] = await Promise.all([
    clients.montra.getBalance({ address }),
    montraClaimables(address).then(({ items }) => sumAmounts(items)).catch(() => 0n),
  ]);
  return { native: Number(formatEther(balance)), fees: Number(formatEther(fees)) };
};

// HYPE yang bisa diambil dari satu wallet: saldo native + fee creator Montra yang belum di-claim.
export const hypeAvailable = async (address) => {
  const { native, fees } = await hypeParts(address);
  return native + fees;
};

// Kirim sedikit HYPE dari wallet aktif ke wallet lama sebagai gas untuk claim fee.
export const fundGas = (to, amount, log) => withWalletLock(async () => {
  const account = activeAccount();
  if (same(account.address, to)) throw new Error('Wallet tujuan gas sama dengan wallet aktif');
  const value = parseEther(String(amount));
  const balance = await clients.montra.getBalance({ address: account.address });
  if (balance < value + parseEther('0.02')) throw new Error(`HYPE wallet aktif tidak cukup untuk kirim gas ${amount} HYPE`);
  log(`⛽ Kirim ${amount} HYPE gas dari wallet aktif → ${to.slice(0, 8)}…`);
  const hash = await walletFor('montra', account).sendTransaction({ to, value });
  const receipt = await clients.montra.waitForTransactionReceipt({ hash, ...waitOptions.montra });
  if (receipt.status !== 'success') throw new Error('Kirim gas gagal');
});
const sweepable = (tokens) => tokens.filter((t) => t.mine && t.pending > 0n);

export const claimOverview = async () => {
  const address = activeAddress();
  const [montra, escrows, tokens, flap] = await Promise.all([
    montraClaimables(address),
    ponsEscrowBalances(address),
    ponsTokenInfo(address),
    flapClaimables(address),
  ]);
  return {
    address,
    flap: {
      total: fmt(sumAmounts(flap)),
      items: flap.map(({ amount, ...t }) => ({
        ...t, amount: fmt(amount), claimable: amount > 0n, tokenUrl: PLATFORMS.flap.tokenUrl(t.token),
      })),
    },
    montra: {
      total: fmt(sumAmounts(montra.items)),
      skipped: montra.skipped,
      items: montra.items
        .sort((a, b) => (b.amount > a.amount ? 1 : -1))
        .map(({ amount, ...t }) => ({ ...t, amount: fmt(amount, t.quote.decimals), claimable: amount > 0n, tokenUrl: PLATFORMS.montra.tokenUrl(t.address) })),
    },
    pons: {
      // termasuk fee yang masih di curve: ikut di-sweep otomatis saat claim
      total: fmt(sumAmounts(escrows) + sweepable(tokens).reduce((sum, t) => sum + t.pending, 0n)),
      escrows: escrows.map(({ amount, ...e }) => ({ ...e, amount: fmt(amount), claimable: amount > 0n })),
      tokens: tokens.map(({ pending, ...t }) => ({
        ...t, pending: pending === null ? null : fmt(pending), claimable: t.mine && pending > 0n,
      })),
    },
  };
};

const claimMontraPool = async (hook, item, to, log, account = activeAccount()) => {
  const { request } = await clients.montra.simulateContract({
    address: hook, abi: HOOK_ABI, functionName: 'claim', args: [item.poolId, to], account,
  });
  log(`Claim fee ${item.symbol} (${fmt(item.amount)} ${item.quote.symbol || 'HYPE'})…`);
  const receipt = await send('montra', request, log, `Claim ${item.symbol}`, account);
  const [event] = parseEventLogs({ abi: HOOK_ABI, eventName: 'CreatorFeesClaimed', logs: receipt.logs });
  log(`✅ ${item.symbol}: ${fmt(event?.args.amount ?? item.amount)} ${item.quote.symbol || 'HYPE'} di-claim`, 'ok');
};

const claimPonsEscrow = async (escrow, log, account = activeAccount()) => {
  const { request } = await clients.pons.simulateContract({
    address: escrow.address, abi: ESCROW_ABI, functionName: 'claim', args: [], account,
  });
  log(`Claim ${escrow.label} (${fmt(escrow.amount)} ETH)…`);
  const receipt = await send('pons', request, log, `Claim ${escrow.label}`, account);
  const [event] = parseEventLogs({ abi: ESCROW_ABI, eventName: 'Claimed', logs: receipt.logs });
  log(`✅ ${escrow.label}: ${fmt(event?.args.amount ?? escrow.amount)} ETH di-claim`, 'ok');
};

// dispatch() mengirim tax yang tertahan di TaxProcessor ke beneficiary (wallet yang launch) sebagai BNB.
const dispatchFlapTax = async (item, log, account = activeAccount()) => {
  const { request } = await clients.flap.simulateContract({
    address: item.processor, abi: FLAP_TAX_ABI, functionName: 'dispatch', args: [], account,
  });
  log(`Kirim tax ${item.symbol} (${fmt(item.amount)} BNB) ke wallet launch…`);
  await send('flap', request, log, `Dispatch ${item.symbol}`, account);
  log(`✅ ${item.symbol}: tax ${fmt(item.amount)} BNB masuk ke wallet launch`, 'ok');
};

const dispatchAllFlap = async (address, target, log, account = activeAccount()) => {
  const picked = (await flapClaimables(address)).filter((t) => t.amount > 0n && (target === 'all' || same(t.processor, target)));
  for (const item of picked) await dispatchFlapTax(item, log, account);
  return picked.length;
};

// Pindahkan fee dari curve ke escrow atas nama creator. Hanya creator (operator sweep) yang boleh memanggil.
const sweepPonsCurve = async (token, log, account = activeAccount()) => {
  const { request } = await clients.pons.simulateContract({
    address: token.curve, abi: CURVE_ABI, functionName: 'sweepFees', args: [0n], account,
  });
  log(`Sweep fee ${token.symbol} (≈ ${fmt(token.pending)} ETH) ke escrow…`);
  await send('pons', request, log, `Sweep ${token.symbol}`, account);
};

const sweepPonsCurves = async (address, target, log, account = activeAccount()) => {
  const tokens = sweepable(await ponsTokenInfo(address)).filter((t) => target === 'all' || same(t.curve, target));
  for (const token of tokens) await sweepPonsCurve(token, log, account);
  return tokens.length;
};

// target: poolId (Montra) / alamat escrow atau curve (Pons) / alamat TaxProcessor (Flap) / 'all'
export const claim = (platform, target, log) => withWalletLock(async () => {
  const address = activeAddress();
  if (platform === 'flap') {
    if (!(await dispatchAllFlap(address, target, log))) throw new Error('Tidak ada tax Flap yang tertahan. Tax biasanya sudah otomatis masuk ke wallet.');
    return;
  }
  if (platform === 'montra') {
    const { hook, items } = await montraClaimables(address);
    const picked = items.filter((t) => t.amount > 0n && (target === 'all' || t.poolId === target));
    if (!picked.length) throw new Error('Tidak ada fee Montra yang bisa di-claim.');
    for (const item of picked) await claimMontraPool(hook, item, address, log);
    return;
  }
  const swept = await sweepPonsCurves(address, target, log);
  const escrows = (await ponsEscrowBalances(address))
    .filter((e) => e.amount > 0n && (target === 'all' || swept > 0 || same(e.address, target)));
  if (!escrows.length) throw new Error('Tidak ada fee Pons yang bisa di-claim.');
  for (const escrow of escrows) await claimPonsEscrow(escrow, log);
});

// ---------- Change wallet ----------

// Bridge saldo native chain `fromKey` ke chain `toKey` (montra, pons, atau solana) milik `recipient` lewat Relay.
// 2% saldo ditinggal untuk gas, karena gas di quote final bisa lebih tinggi dari quote sebelumnya.
const BRIDGE_RESERVE_PCT = 2n;
const bridgeAll = async (fromKey, toKey, recipient, log) => {
  const [from, to] = [PLATFORMS[fromKey], toKey === 'solana' ? SOLANA : PLATFORMS[toKey]];
  const account = activeAccount();
  const route = {
    user: account.address, recipient, fromChainId: from.chain.id, toChainId: to.chain.id, ...(toKey === 'solana' && { toCurrency: SOLANA.native }),
  };
  const balance = await clients[fromKey].getBalance({ address: account.address });
  const skip = (why) => {
    log(`⚠️ ${from.currency} di ${from.chain.name} tidak dibridge (${why}), tetap di wallet lama.`);
    return false;
  };
  if (balance === 0n) {
    log(`Saldo ${from.currency} di ${from.chain.name} kosong, dilewati.`);
    return false;
  }

  const gasCost = (quote) => quote.steps.flatMap((s) => s.items)
    .reduce((sum, item) => sum + BigInt(item.data.gas ?? 0) * BigInt(item.data.maxFeePerGas ?? 0), 0n);
  let quote;
  try {
    const amount = (balance * (100n - BRIDGE_RESERVE_PCT)) / 100n;
    quote = await relayQuote({ ...route, amount });
    if (amount + gasCost(quote) > balance) return skip('sisa 2% tidak cukup untuk gas');
  } catch (err) {
    return skip(err.message);
  }

  const { currencyIn, currencyOut } = quote.details;
  log(`Bridge ${currencyIn.amountFormatted} ${from.currency} (${from.chain.name}) → ≈ ${Number(currencyOut.amountFormatted).toLocaleString('id-ID', { maximumFractionDigits: 6 })} ${to.currency} (${to.chain.name}) via Relay…`);
  for (const step of quote.steps) {
    if (step.kind !== 'transaction') throw new Error(`Relay: langkah "${step.id}" (${step.kind}) belum didukung`);
    for (const { data, check } of step.items) {
      if (data.chainId !== from.chain.id) throw new Error('Relay: chain transaksi tidak sesuai');
      const hash = await walletFor(fromKey).sendTransaction({
        to: data.to, data: data.data, value: BigInt(data.value ?? 0), gas: data.gas && BigInt(data.gas),
        maxFeePerGas: data.maxFeePerGas && BigInt(data.maxFeePerGas), maxPriorityFeePerGas: data.maxPriorityFeePerGas && BigInt(data.maxPriorityFeePerGas),
      });
      log(`Deposit bridge terkirim (${hash.slice(0, 10)}…), menunggu konfirmasi…`);
      const receipt = await clients[fromKey].waitForTransactionReceipt({ hash, ...waitOptions[fromKey] });
      if (receipt.status !== 'success') throw new Error('Deposit bridge gagal (reverted)');
      if (check) {
        log(`Menunggu Relay mengirim ${to.currency} di ${to.chain.name}…`);
        await waitForRelayFill(check);
      }
    }
  }
  log(`✅ ${to.currency} sampai di ${toKey === 'solana' ? 'wallet perantara' : 'wallet baru'} (${to.chain.name})`, 'ok');
  return true;
};

// Bridge seluruh SOL wallet perantara ke native coin chain `toKey` milik `recipient` (wallet EVM baru).
const bridgeSolanaAll = async (keypair, toKey, recipient, log) => {
  const to = PLATFORMS[toKey];
  const address = keypair.publicKey.toBase58();
  const [balance, reserve] = await Promise.all([solBalance(address), solReserve()]);
  if (balance <= reserve) return log(`⚠️ SOL di wallet perantara terlalu sedikit untuk dibridge (${formatUnits(balance, SOLANA.decimals)} SOL).`);
  const quote = await relayQuote({
    user: address, recipient, fromChainId: SOLANA.chain.id, toChainId: to.chain.id, amount: balance - reserve, fromCurrency: SOLANA.native,
  });
  const { currencyIn, currencyOut } = quote.details;
  log(`Bridge ${currencyIn.amountFormatted} SOL (Solana) → ≈ ${Number(currencyOut.amountFormatted).toLocaleString('id-ID', { maximumFractionDigits: 6 })} ${to.currency} (${to.chain.name}) via Relay…`);
  for (const step of quote.steps) {
    if (step.kind !== 'transaction') throw new Error(`Relay: langkah "${step.id}" (${step.kind}) belum didukung`);
    for (const { data, check } of step.items) {
      if (!data.instructions) throw new Error('Relay: transaksi Solana tidak dikenali');
      const signature = await sendSolanaRelayItem(keypair, data);
      log(`Deposit bridge Solana terkonfirmasi (${signature.slice(0, 10)}…)`);
      if (check) {
        log(`Menunggu Relay mengirim ${to.currency} di ${to.chain.name}…`);
        await waitForRelayFill(check);
      }
    }
  }
  log(`✅ ${to.currency} sampai di wallet baru (${to.chain.name})`, 'ok');
  return true;
};

// Semua fee di-claim ke wallet lama dulu, lalu ikut dibridge, jadi tidak ada transfer langsung lama → baru.
const claimEverything = async (from, log) => {
  const { hook, items } = await montraClaimables(from);
  for (const item of items.filter((t) => t.amount > 0n)) await claimMontraPool(hook, item, from, log);
  await sweepPonsCurves(from, 'all', log);
  for (const escrow of (await ponsEscrowBalances(from)).filter((e) => e.amount > 0n)) await claimPonsEscrow(escrow, log);
  await dispatchAllFlap(from, 'all', log);
};

export const changeWallet = (log) => withWalletLock(async () => {
  const from = activeAddress();
  const to = createNextWallet();
  log(`Wallet baru dibuat: ${to}`);
  await claimEverything(from, log);
  // Silang: ETH Robinhood jadi HYPE di Elysium, HYPE Elysium jadi ETH di Robinhood.
  await bridgeAll('pons', 'montra', to, log);
  await bridgeAll('montra', 'pons', to, log);

  activateWallet(to);
  log(`🎉 Selesai. Wallet aktif sekarang ${to}`, 'ok');
  return { from, to };
});

// ---------- Bridge lewat Solana ----------

export const solanaBridgeInfo = async () => {
  const hop = currentHop();
  if (!hop) return { address: null, balance: '0', bridgeable: false };
  const address = hop.publicKey.toBase58();
  const [balance, reserve] = await Promise.all([solBalance(address), solReserve()]);
  return { address, balance: formatUnits(balance, SOLANA.decimals), bridgeable: balance > reserve };
};

// Langkah 1: claim fee Montra lalu kirim seluruh HYPE wallet aktif ke wallet perantara Solana. Wallet aktif tidak berubah.
// Claim fee creator chain `key` ke wallet `from` (Montra: pool hook; Pons: bonding curve + escrow).
const claimChainFees = async (key, from, log) => {
  if (key === 'flap') {
    await dispatchAllFlap(from, 'all', log);
    return;
  }
  if (key === 'pons') {
    await sweepPonsCurves(from, 'all', log);
    for (const escrow of (await ponsEscrowBalances(from)).filter((e) => e.amount > 0n)) await claimPonsEscrow(escrow, log);
    return;
  }
  const { hook, items } = await montraClaimables(from);
  for (const item of items.filter((t) => t.amount > 0n)) await claimMontraPool(hook, item, from, log);
};

export const bridgeToSolana = (log, key = 'montra') => withWalletLock(async () => {
  const from = activeAddress();
  await claimChainFees(key, from, log);
  const hop = hopWallet().publicKey.toBase58();
  log(`Wallet perantara Solana: ${hop}`);
  const bridged = await bridgeAll(key, 'solana', hop, log);
  return { hop, bridged };
});

// Langkah 2: buat wallet baru, kirim seluruh SOL wallet perantara ke HYPE Elysium wallet baru, lalu aktifkan wallet baru.
export const bridgeFromSolana = (log, key = 'montra') => withWalletLock(async () => {
  const hop = currentHop();
  const chainName = PLATFORMS[key].chain.name;
  if (!hop) throw new Error(`Belum ada SOL di wallet perantara. Jalankan ${chainName} → Solana dulu.`);
  const [balance, reserve] = await Promise.all([solBalance(hop.publicKey.toBase58()), solReserve()]);
  if (balance <= reserve) throw new Error(`SOL di wallet perantara terlalu sedikit (${formatUnits(balance, SOLANA.decimals)} SOL). Tunggu bridge ${chainName} → Solana selesai dulu.`);
  const from = activeAddress();
  const to = createNextWallet();
  log(`Wallet baru dibuat: ${to}`);
  await bridgeSolanaAll(hop, key, to, log);
  activateWallet(to);
  finishHop();
  log(`🎉 Selesai. Wallet aktif sekarang ${to}, fee recipient launch berikutnya ke wallet ini.`, 'ok');
  return { from, to };
});

// Rotasi penuh agent: claim fee Montra → bridge Elysium ke Solana → tunggu SOL masuk → bridge Solana ke Elysium wallet baru → konfirmasi HYPE diterima.
// Aman dipanggil ulang saat terjadi error: cek apakah bridge sebelumnya sudah selesai di Solana atau sudah masuk ke wallet pending.
export const rotateViaSolana = async (log, key = 'montra') => {
  const { currency, chain } = PLATFORMS[key];
  const pending = pendingAddress();
  const existingHop = currentHop();
  if (pending) {
    const [pendingBal, hopSol, reserve] = await Promise.all([
      clients[key].getBalance({ address: pending }).catch(() => 0n),
      existingHop ? solBalance(existingHop.publicKey.toBase58()).catch(() => 0n) : Promise.resolve(0n),
      existingHop ? solReserve().catch(() => 0n) : Promise.resolve(0n),
    ]);
    if (pendingBal > 0n && (!existingHop || hopSol <= reserve)) {
      const from = activeAddress();
      await withWalletLock(async () => {
        activateWallet(pending);
        finishHop();
      });
      log(`✅ Pemulihan rotasi: wallet baru ${pending} sudah menerima ${fmt(pendingBal)} ${currency} di ${chain.name}`, 'ok');
      return { from, to: pending, hop: existingHop?.publicKey.toBase58() || null, balance: formatEther(pendingBal) };
    }
  }

  let hop = existingHop?.publicKey.toBase58() || null;
  let solReady = false;
  if (hop) {
    const [bal, reserve] = await Promise.all([solBalance(hop), solReserve()]);
    solReady = bal > reserve;
    if (solReady) {
      log(`ℹ️ Wallet perantara Solana (${hop}) sudah berisi ${formatUnits(bal, SOLANA.decimals)} SOL, lanjut bridge ke ${chain.name}…`);
      await withWalletLock(async () => {
        await claimChainFees(key, activeAddress(), log);
      });
    }
  }

  if (!solReady) {
    const res = await bridgeToSolana(log, key);
    hop = res.hop;
    const deadlineSol = Date.now() + (res.bridged ? 60_000 : 0);
    for (;;) {
      const [bal, reserve] = await Promise.all([solBalance(hop), solReserve()]);
      if (bal > reserve) {
        solReady = true;
        break;
      }
      if (Date.now() >= deadlineSol) break;
      await sleep(2_000);
    }
    if (!solReady) {
      throw new Error(`Bridge ${chain.name} → Solana belum menghasilkan SOL yang cukup di wallet perantara.`);
    }
  }

  const { from, to } = await bridgeFromSolana(log, key);
  const deadlineHype = Date.now() + 30_000;
  let hypeBal = 0n;
  for (;;) {
    hypeBal = await clients[key].getBalance({ address: to }).catch(() => 0n);
    if (hypeBal > 0n || Date.now() >= deadlineHype) break;
    await sleep(1_500);
  }
  if (hypeBal === 0n) {
    throw new Error(`Wallet baru ${to} aktif, tetapi saldo ${currency} di ${chain.name} belum terbaca.`);
  }
  log(`✅ Wallet baru ${to} menerima ${fmt(hypeBal)} ${currency} di ${chain.name}`, 'ok');
  return { from, to, hop, balance: formatEther(hypeBal) };
};

export const rotateElysiumViaSolana = (log) => rotateViaSolana(log, 'montra');

// Pindahkan modal wallet aktif ke chain lain (alamat sama) lewat Relay, mis. HYPE Elysium → ETH Robinhood.
export const moveCapital = (fromKey, toKey, log) => withWalletLock(async () => {
  const address = activeAddress();
  const before = await clients[toKey].getBalance({ address });
  const bridged = await bridgeAll(fromKey, toKey, address, log);
  if (!bridged) return { bridged: false };
  const deadline = Date.now() + 90_000;
  let after = before;
  while (after <= before && Date.now() < deadline) {
    await sleep(2_000);
    after = await clients[toKey].getBalance({ address }).catch(() => before);
  }
  return { bridged: true, received: formatEther(after - before) };
});

export const nativeBalance = async (key, address = activeAddress()) => Number(formatEther(await clients[key].getBalance({ address })));

// ---------- Sell all ----------

const MONTRA_LENS_ABI = JSON.parse(readFileSync(new URL('../public/abi/montra-lens.json', import.meta.url), 'utf8'));
const MONTRA_ROUTER_ABI = JSON.parse(readFileSync(new URL('../public/abi/montra-router.json', import.meta.url), 'utf8'));
const PONS_CURVE_ABI = parseAbi([
  'function sell(uint256 tokensIn, uint256 minQuoteOut, address recipient) returns (uint256 quoteOut)',
  'function getReserves() view returns (uint256 quoteReserve, uint256 tokenReserve)',
  'function feeBps() view returns (uint256)',
  'function creatorTaxBps() view returns (uint256)',
  'function readyToGraduate() view returns (bool)',
  'error SlippageExceeded(uint256, uint256)',
  'error CurveGraduated()',
]);
const BPS = 10_000n;
// Toleransi harga: Montra dari quote router (bisa bergeser), Pons dihitung persis dari reserve curve.
const MIN_OUT_PCT = { montra: 95n, pons: 97n, flap: 95n };

// Saldo banyak token sekaligus lewat Multicall3 (ada di kedua chain): satu panggilan RPC per 200 token,
// bukan satu per token. Kalau satu saldo gagal dibaca, seluruh pengecekan dianggap gagal (data parsial).
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
const MULTICALL_CHUNK = 200;
const balancesOf = async (key, tokens, address) => {
  const out = [];
  for (let i = 0; i < tokens.length; i += MULTICALL_CHUNK) {
    const chunk = tokens.slice(i, i + MULTICALL_CHUNK);
    out.push(...await clients[key].multicall({
      multicallAddress: MULTICALL3,
      allowFailure: false,
      contracts: chunk.map((token) => ({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [address] })),
    }));
  }
  return out;
};

// Saldo dicek dulu: sebagian besar token kandidat saldonya 0, jadi data pool & harga hanya diambil kalau perlu.
// balance bisa dikirim dari pemanggil (hasil multicall) supaya tidak dibaca dua kali.
const montraHolding = async (cfg, address, t, balance) => {
  balance ??= await clients.montra.readContract({ address: t.address, abi: erc20Abi, functionName: 'balanceOf', args: [address] });
  if (balance === 0n) return null;
  const view = await clients.montra.readContract({ address: cfg.lens, abi: MONTRA_LENS_ABI, functionName: 'tokenView', args: [t.address] });
  // beli = zeroForOne == quoteIsCurrency0, jadi jual kebalikannya
  const zeroForOne = !view.config.quoteIsCurrency0;
  const quote = await clients.montra.simulateContract({
    address: cfg.router, abi: MONTRA_ROUTER_ABI, functionName: 'quoteExactIn', args: [view.key, zeroForOne, balance], account: address,
  }).then((r) => r.result).catch(() => null);
  return {
    platform: 'montra', token: t.address, name: t.name, symbol: t.symbol, balance, router: cfg.router,
    key: view.key, zeroForOne, quote, currency: t.quote?.symbol || 'HYPE', url: PLATFORMS.montra.tokenUrl(t.address),
    reason: quote === null ? 'Gagal mengambil harga dari router Montra' : null,
  };
};

// Token kandidat = token yang di-launch wallet ini + token yang di-launch semua wallet lain milik web ini,
// karena token bisa pindah wallet lewat sapu wallet, kirim massal, atau "Pakai wallet ini".
// Daftar gabungan dihitung sekali lalu dipakai bersama (cek semua wallet = puluhan wallet sekaligus),
// supaya API Montra tidak dibanjiri permintaan yang sama dan membalas 429.
const CANDIDATES_TTL_MS = 60_000;
const uniqueBy = (list, key) => [...new Map(list.map((t) => [t[key].toLowerCase(), t])).values()];
let sharedCandidates = null;

const allLaunchedTokens = () => {
  if (sharedCandidates && Date.now() - sharedCandidates.at < CANDIDATES_TTL_MS) return sharedCandidates.promise;
  const wallets = walletHistory().map((w) => w.address);
  const promise = (async () => {
    const montra = await Promise.all(wallets.map((a) => montraTokensOf(a).catch(() => [])));
    await prefetchPonsTokens(wallets).catch((err) => console.error(`Pons scan: ${err.message}`));
    const pons = await Promise.all(wallets.map((a) => ponsTokensOf(a).catch(() => [])));
    return { montra: montra.flat(), pons: pons.flat().filter(Boolean), flap: wallets.flatMap(flapTokensOf) };
  })();
  sharedCandidates = { at: Date.now(), promise };
  promise.catch(() => { sharedCandidates = null; });
  return promise;
};

// Daftar milik wallet itu sendiri tetap diambil langsung, supaya token yang baru di-launch langsung ikut.
const montraCandidates = async (address) => {
  const [own, all] = await Promise.all([montraTokensOf(address), allLaunchedTokens()]);
  return uniqueBy([...own, ...all.montra], 'address');
};

const ponsCandidates = async (address) => {
  const [own, all] = await Promise.all([ponsTokensOf(address), allLaunchedTokens()]);
  return uniqueBy([...(own || []), ...all.pons], 'token');
};

const montraHoldings = async (address) => {
  const [cfg, tokens] = await Promise.all([montraConfig(), montraCandidates(address)]);
  const bals = await balancesOf('montra', tokens.map((t) => t.address), address);
  return Promise.all(tokens.map((t, i) => (bals[i] > 0n ? montraHolding(cfg, address, t, bals[i]) : null)));
};

// Token v3: pool key dibangun ulang dari factory (pool id tidak disimpan), lalu harga jual dari Quoter v4
// (sudah termasuk fee hook & creator tax). ETH native = address(0), jadi selalu currency0 kalau pair-nya ETH.
const ponsV4Holding = async (base, token) => {
  const read = (functionName) => clients.pons.readContract({ address: PLATFORMS.pons.v3Factory, abi: PONS_FACTORY_ABI, functionName, args: [token] });
  const [info, hooks] = await Promise.all([read('getLaunchedToken'), read('hookOf')]);
  const tokenFirst = BigInt(token) < BigInt(info.pairToken);
  const poolKey = {
    currency0: tokenFirst ? token : info.pairToken,
    currency1: tokenFirst ? info.pairToken : token,
    fee: info.poolFee,
    tickSpacing: info.tickSpacing,
    hooks,
  };
  const zeroForOne = tokenFirst; // jual = token → pair
  const quote = await clients.pons.simulateContract({
    address: PONS_V4.quoter, abi: V4_QUOTER_ABI, functionName: 'quoteExactInputSingle',
    args: [{ poolKey, zeroForOne, exactAmount: base.balance, hookData: '0x' }],
  }).then((r) => r.result[0]).catch(() => null);
  return {
    ...base, v4: { poolKey, zeroForOne, pairToken: info.pairToken }, quote,
    reason: quote === null ? 'Gagal mengambil harga dari Quoter Uniswap v4' : null,
  };
};

// Router v4 menarik token lewat Permit2: token → Permit2 (approve ERC-20), lalu Permit2 → router (izin + kedaluwarsa).
const approvePermit2IfNeeded = async (token, amount, symbol, log) => {
  await approveIfNeeded('pons', token, PONS_V4.permit2, amount, symbol, log);
  const account = activeAccount();
  const [allowed, expiration] = await clients.pons.readContract({
    address: PONS_V4.permit2, abi: PERMIT2_ABI, functionName: 'allowance', args: [account.address, token, PONS_V4.router],
  });
  const now = Math.floor(Date.now() / 1000);
  if (allowed >= amount && expiration > now + 600) return;
  log(`Izinkan router Uniswap v4 menjual ${symbol}…`);
  await send('pons', {
    address: PONS_V4.permit2, abi: PERMIT2_ABI, functionName: 'approve', args: [token, PONS_V4.router, MAX_UINT160, now + PERMIT2_TTL_S], account,
  }, log, `Permit2 ${symbol}`);
};

const ponsV4SellRequest = (h, minOut) => {
  const { poolKey, zeroForOne, pairToken } = h.v4;
  const swap = encodeAbiParameters(
    parseAbiParameters(`(${POOL_KEY} poolKey, bool zeroForOne, uint128 amountIn, uint128 amountOutMinimum, bytes hookData)`),
    [{ poolKey, zeroForOne, amountIn: h.balance, amountOutMinimum: minOut, hookData: '0x' }],
  );
  const settle = encodeAbiParameters(parseAbiParameters('address, uint256'), [h.token, h.balance]);
  const take = encodeAbiParameters(parseAbiParameters('address, uint256'), [pairToken, minOut]);
  const input = encodeAbiParameters(parseAbiParameters('bytes, bytes[]'), [V4_SELL_ACTIONS, [swap, settle, take]]);
  return {
    address: PONS_V4.router, abi: UNIVERSAL_ROUTER_ABI, functionName: 'execute', account: activeAccount(),
    args: [V4_SWAP, [input], BigInt(Math.floor(Date.now() / 1000) + 600)],
  };
};

const ponsHolding = async (address, t, balance) => {
  const read = (to, abi, functionName, args) => clients.pons.readContract({ address: to, abi, functionName, args });
  balance ??= await read(t.token, erc20Abi, 'balanceOf', [address]);
  if (balance === 0n) return null;
  const symbol = await read(t.token, erc20Abi, 'symbol').catch(() => '?');
  const base = { platform: 'pons', token: t.token, name: symbol, symbol, balance, currency: 'ETH', url: PLATFORMS.pons.tokenUrl(t.token) };
  if (t.version === 'v3') return ponsV4Holding(base, t.token);
  const info = await read(PLATFORMS.pons.v2Factory, PONS_FACTORY_ABI, 'getLaunchedToken', [t.token]);
  if (info.phase !== 0) return { ...base, permanent: true, reason: 'Sudah lulus ke Uniswap v4, jual lewat situs Pons' };
  if (await read(info.curve, PONS_CURVE_ABI, 'readyToGraduate')) return { ...base, reason: 'Sedang proses lulus, belum bisa dijual sementara' };
  // Rumus jual dari docs Pons: harga dihitung dulu, fee & creator tax dipotong dari hasilnya.
  const [[quoteReserve, tokenReserve], feeBps, taxBps] = await Promise.all([
    read(info.curve, PONS_CURVE_ABI, 'getReserves'), read(info.curve, PONS_CURVE_ABI, 'feeBps'), read(info.curve, PONS_CURVE_ABI, 'creatorTaxBps'),
  ]);
  const gross = (balance * quoteReserve) / (tokenReserve + balance);
  return { ...base, curve: info.curve, quote: gross - (gross * feeBps) / BPS - (gross * taxBps) / BPS, reason: null };
};

const ponsHoldings = async (address) => {
  const tokens = await ponsCandidates(address);
  const bals = await balancesOf('pons', tokens.map((t) => t.token), address);
  return Promise.all(tokens.map((t, i) => (bals[i] > 0n ? ponsHolding(address, t, bals[i]) : null)));
};

// Flap: jual lewat Portal hanya selama token masih di bonding curve; setelah migrasi diperdagangkan di PancakeSwap.
const flapHolding = async (address, t, balance) => {
  const p = PLATFORMS.flap;
  balance ??= await clients.flap.readContract({ address: t.token, abi: erc20Abi, functionName: 'balanceOf', args: [address] });
  if (balance === 0n) return null;
  const [symbol, info] = await Promise.all([
    t.symbol ? t.symbol : clients.flap.readContract({ address: t.token, abi: erc20Abi, functionName: 'symbol' }).catch(() => '?'),
    clients.flap.readContract({ address: p.portal, abi: FLAP_PORTAL_ABI, functionName: 'getTokenV8Safe', args: [t.token] }),
  ]);
  const base = { platform: 'flap', token: t.token, name: t.name || symbol, symbol, balance, currency: 'BNB', url: p.tokenUrl(t.token) };
  if (info.status === FLAP_STATUS_DEX) return { ...base, permanent: true, reason: 'Sudah migrasi ke PancakeSwap, jual lewat situs Flap' };
  if (info.status !== FLAP_STATUS_TRADABLE) return { ...base, reason: `Belum bisa dijual (status Flap ${info.status})` };
  const quote = await clients.flap.simulateContract({
    address: p.portal, abi: FLAP_PORTAL_ABI, functionName: 'quoteExactInput',
    args: [{ inputToken: t.token, outputToken: zeroAddress, inputAmount: balance }], account: address,
  }).then((r) => r.result).catch(() => null);
  return { ...base, quote, reason: quote === null ? 'Gagal mengambil harga dari Portal Flap' : null };
};

const flapHoldings = async (address) => {
  const [own, all] = [flapTokensOf(address), (await allLaunchedTokens()).flap];
  const tokens = uniqueBy([...own, ...all], 'token');
  const bals = await balancesOf('flap', tokens.map((t) => t.token), address);
  return Promise.all(tokens.map((t, i) => (bals[i] > 0n ? flapHolding(address, t, bals[i]) : null)));
};

const allHoldings = async (address) => {
  const [montra, pons, flap] = await Promise.all([montraHoldings(address), ponsHoldings(address), flapHoldings(address)]);
  return [...montra, ...pons, ...flap].filter(Boolean);
};

export const holdings = async () => (await allHoldings(activeAddress())).map((h) => ({
  platform: h.platform, token: h.token, name: h.name, symbol: h.symbol, url: h.url, currency: h.currency,
  balance: fmt(h.balance), estimate: h.quote == null ? null : fmt(h.quote), sellable: !h.reason, reason: h.reason,
}));

const approveIfNeeded = async (key, token, spender, amount, symbol, log) => {
  const account = activeAccount();
  const allowance = await clients[key].readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [account.address, spender] });
  if (allowance >= amount) return;
  log(`Izinkan penjualan ${symbol}…`);
  await send(key, { address: token, abi: erc20Abi, functionName: 'approve', args: [spender, amount], account }, log, `Approve ${symbol}`);
};

const sellOne = async (h, log) => {
  const account = activeAccount();
  const minOut = (h.quote * MIN_OUT_PCT[h.platform]) / 100n;
  if (h.v4) {
    await approvePermit2IfNeeded(h.token, h.balance, h.symbol, log);
    log(`Jual ${fmt(h.balance)} ${h.symbol} lewat Uniswap v4 (perkiraan ${fmt(h.quote)} ${h.currency})…`);
    await send('pons', ponsV4SellRequest(h, minOut), log, `Jual ${h.symbol}`);
    log(`✅ ${h.symbol} terjual`, 'ok');
    return;
  }
  const spender = { montra: h.router, pons: h.curve, flap: PLATFORMS.flap.portal }[h.platform];
  await approveIfNeeded(h.platform, h.token, spender, h.balance, h.symbol, log);
  const request = {
    montra: () => ({
      address: h.router, abi: MONTRA_ROUTER_ABI, functionName: 'swapExactIn', account,
      args: [{ key: h.key, zeroForOne: h.zeroForOne, amountIn: h.balance, minAmountOut: minOut, recipient: account.address, deadline: BigInt(Math.floor(Date.now() / 1000) + 600) }],
    }),
    pons: () => ({ address: h.curve, abi: PONS_CURVE_ABI, functionName: 'sell', args: [h.balance, minOut, account.address], account }),
    flap: () => ({
      address: spender, abi: FLAP_PORTAL_ABI, functionName: 'swapExactInput', account,
      args: [{ inputToken: h.token, outputToken: zeroAddress, inputAmount: h.balance, minOutputAmount: minOut, permitData: '0x' }],
    }),
  }[h.platform]();
  log(`Jual ${fmt(h.balance)} ${h.symbol} (perkiraan ${fmt(h.quote)} ${h.currency})…`);
  await send(h.platform, request, log, `Jual ${h.symbol}`);
  log(`✅ ${h.symbol} terjual`, 'ok');
};

// Jual seluruh saldo satu token yang baru di-launch. Saldo 0 di awal bisa karena RPC belum sinkron,
// jadi baru dianggap habis setelah beberapa percobaan.
const ZERO_BALANCE_ATTEMPTS = 3;
const sellLaunched = async (platform, launched, form, log, attempt) => {
  const address = activeAddress();
  const h = await {
    montra: async () => montraHolding(await montraConfig(), address, { address: launched.token, name: form.name, symbol: form.symbol, quote: { symbol: PLATFORMS.montra.currency } }),
    pons: () => ponsHolding(address, { token: launched.token, version: launched.version }),
    flap: () => flapHolding(address, { token: launched.token, name: form.name, symbol: form.symbol }),
  }[platform]();
  if (!h) {
    if (attempt >= ZERO_BALANCE_ATTEMPTS) throw new StopAutoSell(`saldo ${form.symbol} 0 (sudah terjual atau tidak ada yang dibeli)`);
    throw new Error(`saldo ${form.symbol} masih terbaca 0`);
  }
  if (h.reason) throw new (h.permanent ? StopAutoSell : Error)(h.reason);
  const client = clients[platform];
  const before = await client.getBalance({ address }).catch(() => null);
  await sellOne(h, log);
  const after = await client.getBalance({ address }).catch(() => null);
  // hasil jual sebenarnya (sudah dipotong gas), dipakai notif profit tanpa menunggu indeks Montra
  if (before != null && after != null) launched.soldFor = (launched.soldFor || 0) + Number(formatEther(after - before));
};

export const sellAll = (log) => withWalletLock(async () => {
  const list = await allHoldings(activeAddress());
  if (!list.length) throw new Error('Tidak ada token yang dipegang wallet ini.');
  let sold = 0;
  for (const h of list) {
    if (h.reason) {
      log(`⏭ ${h.symbol}: ${h.reason}`);
      continue;
    }
    try {
      await sellOne(h, log);
      sold += 1;
    } catch (err) {
      // satu token gagal tidak menghentikan token lain
      log(`❌ ${h.symbol}: ${readableError(err)}`, 'err');
    }
  }
  log(`Selesai: ${sold} dari ${list.length} token terjual.`, sold ? 'ok' : '');
  return { sold, total: list.length };
});

// ---------- Cek semua wallet & kirim massal ----------

// Token yang di-launch wallet lama tetap mengalirkan fee creator ke wallet itu, jadi fee ikut dicek.
// RPC publik sering menolak (rate limit) saat banyak wallet dicek, jadi tiap bagian dicoba ulang sekali.
const retryOnce = (fn) => fn().catch(() => new Promise((r) => setTimeout(r, 1500)).then(fn)).catch(() => null);

const walletReport = async ({ address, createdAt, retiredAt, active }) => {
  const [bal, held, montraFees, escrows, ponsTokens, flapFees] = await Promise.all([
    balances(address),
    retryOnce(() => allHoldings(address)),
    retryOnce(() => montraClaimables(address)),
    retryOnce(() => ponsEscrowBalances(address)),
    retryOnce(() => ponsTokenInfo(address)),
    retryOnce(() => flapClaimables(address)),
  ]);
  const feeHype = montraFees && sumAmounts(montraFees.items);
  const feeEth = escrows && ponsTokens && sumAmounts(escrows) + sweepable(ponsTokens).reduce((sum, t) => sum + t.pending, 0n);
  const feeBnb = flapFees && sumAmounts(flapFees);
  const tokens = (held || []).map((h) => ({
    platform: h.platform, token: h.token, symbol: h.symbol, url: h.url, currency: h.currency,
    balance: fmt(h.balance), estimate: h.quote == null ? null : fmt(h.quote),
  }));
  const hasFunds = [bal.eth, bal.hype, bal.bnb].some((v) => v !== null && Number(v) > 0) || tokens.length > 0 || feeHype > 0n || feeEth > 0n || feeBnb > 0n;
  return {
    address, createdAt, retiredAt, active,
    eth: bal.eth, hype: bal.hype, bnb: bal.bnb, tokens, hasFunds,
    feeHype: feeHype === null ? null : formatEther(feeHype),
    feeEth: feeEth == null ? null : formatEther(feeEth),
    feeBnb: feeBnb === null ? null : formatEther(feeBnb),
    partial: [held, montraFees, escrows, ponsTokens, flapFees].some((x) => x === null),
  };
};

// API Montra dan RPC (batch) kuat diakses paralel; 2 sekaligus membuat 30 wallet butuh ~20 detik.
const WALLET_REPORT_CONCURRENCY = 6;

export const solanaWallets = solWallets;

// Kirim seluruh SOL satu wallet perantara: ke alamat Solana = transfer biasa, ke alamat 0x = bridge Relay jadi HYPE di Elysium.
export const sendFromSolana = ({ from, to }, log) => withWalletLock(async () => {
  const keypair = solKeypair(from);
  const dest = String(to || '').trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(dest)) {
    log(`— Bridge SOL ${from.slice(0, 6)}… → HYPE Elysium ${dest}`);
    const ok = await bridgeSolanaAll(keypair, 'montra', dest, log);
    if (!ok) throw new Error('SOL terlalu sedikit untuk dibridge');
    return { to: dest };
  }
  if (!isSolAddress(dest)) throw new Error('Alamat tujuan tidak valid (isi alamat Solana atau 0x…)');
  if (dest === from) throw new Error('Alamat tujuan sama dengan wallet asal');
  log(`— Kirim SOL ${from.slice(0, 6)}… → ${dest}`);
  const { signature, lamports } = await sendAllSol(keypair, dest);
  log(`✅ ${formatUnits(lamports, SOLANA.decimals)} SOL terkirim (${signature.slice(0, 10)}…)`, 'ok');
  return { to: dest, signature };
});

export const walletsOverview = async () => {
  const wallets = recentWallets();
  await prefetchPonsTokens(wallets.map((w) => w.address)).catch(() => {});
  const reports = new Array(wallets.length);
  let next = 0;
  const worker = async () => {
    while (next < wallets.length) {
      const i = next++;
      reports[i] = await walletReport(wallets[i]);
    }
  };
  await Promise.all(Array.from({ length: WALLET_REPORT_CONCURRENCY }, worker));
  return { active: activeAddress(), wallets: reports.reverse(), total: walletHistory().length };
};

// Kirim seluruh saldo native, sisakan biaya gas (fee cap 2x base fee).
const sendAllNative = async (key, account, to, log) => {
  const { currency, chain } = PLATFORMS[key];
  const client = clients[key];
  const balance = await client.getBalance({ address: account.address });
  if (balance === 0n) return;
  // BNB Smart Chain: base fee 0, jadi biaya gas = gas price legacy
  const fees = key === 'flap'
    ? { gasPrice: await bscGasPrice() }
    : { maxFeePerGas: (await client.getBlock()).baseFeePerGas * 2n, maxPriorityFeePerGas: 0n };
  const gas = await client.estimateGas({ account, to, value: 1n });
  const value = balance - gas * (fees.gasPrice ?? fees.maxFeePerGas);
  if (value <= 0n) return log(`${currency} di ${chain.name} terlalu sedikit untuk gas, dilewati.`);
  log(`Kirim ${fmt(value)} ${currency} (${chain.name})…`);
  const hash = await walletFor(key, account).sendTransaction({ to, value, gas, ...fees });
  const receipt = await client.waitForTransactionReceipt({ hash, ...waitOptions[key] });
  if (receipt.status !== 'success') throw new Error(`Transfer ${currency} gagal`);
  log(`✅ ${fmt(value)} ${currency} terkirim`, 'ok');
};

const sendToken = async (h, account, to, log) => {
  const { request } = await clients[h.platform].simulateContract({
    address: h.token, abi: erc20Abi, functionName: 'transfer', args: [to, h.balance], account,
  });
  log(`Kirim ${fmt(h.balance)} ${h.symbol}…`);
  await send(h.platform, request, log, `Kirim ${h.symbol}`, account);
  log(`✅ ${h.symbol} terkirim`, 'ok');
};

// Urutan per wallet: claim fee (menambah saldo native) → token (butuh gas) → native terakhir.
const drainWallet = async (account, to, opts, log) => {
  const from = account.address;
  if (opts.fees) {
    const { hook, items } = await montraClaimables(from);
    for (const item of items.filter((t) => t.amount > 0n)) await claimMontraPool(hook, item, to, log, account);
    await sweepPonsCurves(from, 'all', log, account);
    for (const escrow of (await ponsEscrowBalances(from)).filter((e) => e.amount > 0n)) await claimPonsEscrow(escrow, log, account);
    // tax Flap masuk ke wallet ini sebagai BNB, lalu ikut terkirim bersama BNB di bawah
    await dispatchAllFlap(from, 'all', log, account);
  }
  if (opts.tokens) {
    for (const h of await allHoldings(from)) {
      try {
        await sendToken(h, account, to, log);
      } catch (err) {
        log(`❌ ${h.symbol}: ${readableError(err)}`, 'err');
      }
    }
  }
  if (opts.native) {
    await sendAllNative('montra', account, to, log);
    await sendAllNative('pons', account, to, log);
    await sendAllNative('flap', account, to, log);
  }
};

export const sendFromWallets = ({ from, to, fees = true, tokens = true, native = true }, log) => withWalletLock(async () => {
  if (!isAddress(to)) throw new Error('Alamat tujuan tidak valid');
  if (!Array.isArray(from) || !from.length) throw new Error('Pilih minimal satu wallet');
  if (!fees && !tokens && !native) throw new Error('Pilih minimal satu jenis aset untuk dikirim');
  const dest = getAddress(to);
  const accounts = from.map(accountOf); // alamat tak dikenal ditolak sebelum ada transaksi
  let done = 0;
  for (const account of accounts) {
    if (same(account.address, dest)) {
      log(`⏭ ${account.address} sama dengan tujuan, dilewati.`);
      continue;
    }
    log(`— Wallet ${account.address}`);
    try {
      await drainWallet(account, dest, { fees, tokens, native }, log);
      done += 1;
    } catch (err) {
      // satu wallet gagal tidak menghentikan wallet lain
      log(`❌ ${account.address}: ${readableError(err)}`, 'err');
    }
  }
  log(`Selesai: ${done} dari ${from.length} wallet diproses.`, done ? 'ok' : '');
  return { done, total: from.length };
});
