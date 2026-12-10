// Wallet Solana perantara untuk bridge Elysium → Solana → Elysium (wallet baru). Key disimpan di data/sol-wallets.json
// dan tidak pernah dihapus. Wallet perantara yang sama dipakai sampai SOL-nya dibridge keluar, lalu diganti yang baru.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  Connection, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction, ComputeBudgetProgram,
} from '@solana/web3.js';

export const SOLANA = {
  chain: { id: 792703809, name: 'Solana' },
  currency: 'SOL',
  native: '11111111111111111111111111111111',
  decimals: 9,
};

const connection = () => new Connection(process.env.SOLANA_RPC || 'https://api.mainnet-beta.solana.com', 'confirmed');

const file = fileURLToPath(new URL('../data/sol-wallets.json', import.meta.url));
let store = null;

const save = () => {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
};

const load = () => {
  if (store) return;
  try {
    store = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    store = { pending: null, wallets: [] };
  }
};

const keypairOf = (entry) => Keypair.fromSecretKey(Buffer.from(entry.secretKey, 'hex'));

export const currentHop = () => {
  load();
  const pending = store.wallets[store.pending];
  return pending ? keypairOf(pending) : null;
};

export const hopWallet = () => {
  const current = currentHop();
  if (current) return current;
  const keypair = Keypair.generate();
  store.wallets.push({
    address: keypair.publicKey.toBase58(),
    secretKey: Buffer.from(keypair.secretKey).toString('hex'),
    createdAt: new Date().toISOString(),
  });
  store.pending = store.wallets.length - 1;
  save();
  return keypair;
};

export const finishHop = () => {
  if (store?.pending == null) return;
  store.wallets[store.pending].finishedAt = new Date().toISOString();
  store.pending = null;
  save();
};

// Jadikan wallet perantara lain sebagai wallet bridge (mis. yang masih ada SOL nyangkut), supaya langkah
// Solana → Elysium memakai wallet itu.
export const useSolWallet = (address) => {
  load();
  const index = store.wallets.findIndex((w) => w.address === address);
  if (index < 0) throw new Error('Wallet Solana tidak dikenal');
  delete store.wallets[index].finishedAt;
  const old = store.wallets[store.pending];
  if (old && store.pending !== index && !old.finishedAt) old.finishedAt = new Date().toISOString();
  store.pending = index;
  save();
  return address;
};

export const solKeypair = (address) => {
  load();
  const entry = store.wallets.find((w) => w.address === address);
  if (!entry) throw new Error('Wallet Solana tidak dikenal');
  return keypairOf(entry);
};

export const isSolAddress = (value) => {
  try { return Boolean(new PublicKey(value)); } catch { return false; }
};

const BASE_FEE = 5_000n;

// Kirim seluruh SOL (dikurangi biaya transaksi) ke alamat Solana lain. Wallet asal jadi 0, jadi tidak perlu sisa rent.
export const sendAllSol = async (keypair, to) => {
  const conn = connection();
  const balance = BigInt(await conn.getBalance(keypair.publicKey));
  if (balance <= BASE_FEE) throw new Error('Saldo SOL kosong');
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  const message = new TransactionMessage({
    payerKey: keypair.publicKey,
    recentBlockhash: blockhash,
    instructions: [SystemProgram.transfer({ fromPubkey: keypair.publicKey, toPubkey: new PublicKey(to), lamports: balance - BASE_FEE })],
  }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  tx.sign([keypair]);
  const raw = tx.serialize();
  const signature = await conn.sendRawTransaction(raw, { maxRetries: 0 });
  while ((await conn.getBlockHeight('confirmed')) <= lastValidBlockHeight) {
    const { value: [status] } = await conn.getSignatureStatuses([signature]);
    if (status?.err) throw new Error(`Transaksi Solana gagal: ${JSON.stringify(status.err)}`);
    if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') return { signature, lamports: balance - BASE_FEE };
    await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 2_000));
  }
  throw new Error(`Transaksi Solana ${signature} kedaluwarsa sebelum terkonfirmasi, ulangi`);
};

export const solBalance = async (address) => BigInt(await connection().getBalance(new PublicKey(address)));

// Saldo yang harus tertinggal: minimum rent (akun yang tidak kosong wajib di atas ini) + biaya transaksi.
export const solReserve = async () => BigInt(await connection().getMinimumBalanceForRentExemption(0)) + 100_000n;

const PRIORITY_MICROLAMPORTS = 50_000;

const buildTx = async (conn, keypair, data) => {
  const instructions = data.instructions.map((ix) => new TransactionInstruction({
    programId: new PublicKey(ix.programId),
    keys: ix.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable })),
    data: Buffer.from(ix.data, 'hex'),
  }));
  const tables = await Promise.all((data.addressLookupTableAddresses || [])
    .map(async (a) => (await conn.getAddressLookupTable(new PublicKey(a))).value));
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  const message = new TransactionMessage({
    payerKey: keypair.publicKey,
    recentBlockhash: blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICROLAMPORTS }), ...instructions],
  }).compileToV0Message(tables.filter(Boolean));
  const tx = new VersionedTransaction(message);
  tx.sign([keypair]);
  return { tx, lastValidBlockHeight };
};

// RPC publik sering membuang transaksi, jadi transaksi dikirim ulang sampai terkonfirmasi atau blockhash kedaluwarsa.
export const sendSolanaRelayItem = async (keypair, data) => {
  const conn = connection();
  const { tx, lastValidBlockHeight } = await buildTx(conn, keypair, data);
  const raw = tx.serialize();
  const signature = await conn.sendRawTransaction(raw, { maxRetries: 0 });
  while ((await conn.getBlockHeight('confirmed')) <= lastValidBlockHeight) {
    const { value: [status] } = await conn.getSignatureStatuses([signature]);
    if (status?.err) throw new Error(`Transaksi Solana gagal: ${JSON.stringify(status.err)}`);
    if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') return signature;
    await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 2_000));
  }
  throw new Error(`Transaksi Solana ${signature} kedaluwarsa sebelum terkonfirmasi, ulangi prosesnya`);
};

// Hanya wallet perantara terbaru yang tampil di web; sisanya disalin ke data/sol-wallets-archive.json
// (tetap ada juga di sol-wallets.json).
const VISIBLE_SOL = 20;

const writeArchive = () => {
  const old = store.wallets.slice(0, -VISIBLE_SOL);
  const target = fileURLToPath(new URL('../data/sol-wallets-archive.json', import.meta.url));
  fs.writeFileSync(`${target}.tmp`, JSON.stringify({
    note: `Wallet Solana lama yang tidak ditampilkan di web (hanya ${VISIBLE_SOL} terbaru). Tetap tersimpan juga di sol-wallets.json.`,
    updatedAt: new Date().toISOString(), count: old.length, wallets: old,
  }, null, 2), { mode: 0o600 });
  fs.renameSync(`${target}.tmp`, target);
};

// Wallet perantara terbaru beserta saldo SOL-nya, untuk halaman Cek wallet. Private key tidak ikut.
export const solWallets = async () => {
  load();
  if (!store.wallets.length) return { wallets: [], total: 0 };
  writeArchive();
  const start = Math.max(0, store.wallets.length - VISIBLE_SOL);
  const shown = store.wallets.map((w, i) => ({ w, i })).filter(({ i }) => i >= start || i === store.pending);
  const infos = await connection().getMultipleAccountsInfo(shown.map(({ w }) => new PublicKey(w.address)));
  const wallets = shown.map(({ w, i }, k) => ({
    address: w.address,
    createdAt: w.createdAt,
    finishedAt: w.finishedAt || null,
    active: i === store.pending,
    sol: (infos[k]?.lamports ?? 0) / 10 ** SOLANA.decimals,
  })).reverse();
  return { wallets, total: store.wallets.length };
};
