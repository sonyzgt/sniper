// Wallet yang dibuat & dipegang server. Private key disimpan di data/wallets.json dan tidak pernah dihapus,
// jadi wallet lama tetap bisa dipulihkan kalau ada dana yang tertinggal.
import fs from 'node:fs';
import path from 'node:path';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

let file = null;
let store = null;

// Halaman web hanya menampilkan wallet terbaru supaya cek saldo tidak berat; wallet lama tetap utuh di
// data/wallets.json dan salinannya (lengkap dengan private key) ditulis ke data/wallets-archive.json.
export const VISIBLE_WALLETS = 20;

const writeJson = (target, value) => {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, target);
};

const writeArchive = () => {
  const old = store.wallets.slice(0, -VISIBLE_WALLETS);
  writeJson(path.join(path.dirname(file), 'wallets-archive.json'), {
    note: `Wallet lama yang tidak ditampilkan di web (hanya ${VISIBLE_WALLETS} terbaru yang tampil). Tetap tersimpan juga di wallets.json.`,
    updatedAt: new Date().toISOString(),
    count: old.length,
    wallets: old,
  });
};

const save = () => {
  writeJson(file, store);
  writeArchive();
};

const createEntry = () => {
  const privateKey = generatePrivateKey();
  return { address: privateKeyToAccount(privateKey).address, privateKey, createdAt: new Date().toISOString() };
};

export const initWallets = (dataDir) => {
  file = path.join(dataDir, 'wallets.json');
  try {
    store = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    store = { active: 0, wallets: [createEntry()] };
    save();
    console.log(`Wallet baru dibuat: ${store.wallets[0].address}`);
  }
  writeArchive();
  return activeAddress();
};

const active = () => store.wallets[store.active];
export const activeAddress = () => active().address;
export const activeAccount = () => privateKeyToAccount(active().privateKey);
export const activePrivateKey = () => active().privateKey;
export const accountOf = (address) => {
  const wallet = store.wallets.find((w) => w.address.toLowerCase() === String(address).toLowerCase());
  if (!wallet) throw new Error(`Wallet ${address} tidak ada di data/wallets.json`);
  return privateKeyToAccount(wallet.privateKey);
};

export const walletHistory = () =>
  store.wallets.map(({ address, createdAt, retiredAt, movedTo }, i) => ({
    address, createdAt, retiredAt, movedTo, active: i === store.active,
  }));

// Wallet terbaru (urutan sama dengan walletHistory); wallet aktif & pending selalu ikut.
export const recentWallets = () => {
  const all = walletHistory();
  const keep = new Set(all.slice(-VISIBLE_WALLETS).map((w) => w.address));
  [activeAddress(), pendingAddress()].filter(Boolean).forEach((a) => keep.add(a));
  return all.filter((w) => keep.has(w.address));
};

// Wallet baru disimpan dulu sebelum dana dipindah, supaya key-nya aman walau prosesnya terputus.
// Kalau proses sebelumnya terputus, wallet tujuan yang sama dipakai lagi, jadi dana tidak tersebar.
export const pendingAddress = () => (store.pending != null ? store.wallets[store.pending]?.address || null : null);

export const createNextWallet = () => {
  if (store.pending != null) return store.wallets[store.pending].address;
  store.wallets.push(createEntry());
  store.pending = store.wallets.length - 1;
  save();
  return store.wallets[store.pending].address;
};

export const activateWallet = (address) => {
  const index = store.wallets.findIndex((w) => w.address === address);
  if (index < 0) throw new Error('Wallet tidak dikenal');
  const old = active();
  old.retiredAt = new Date().toISOString();
  old.movedTo = address;
  store.active = index;
  store.pending = null;
  save();
};

// Pindah manual ke wallet lama (tanpa memindah dana). Urutan di data/wallets.json ikut diubah:
// wallet pilihan jadi paling akhir (tampil paling atas sebagai terbaru), wallet aktif sebelumnya tepat di bawahnya.
export const useWallet = (address) => {
  const chosen = store.wallets.find((w) => w.address.toLowerCase() === String(address).toLowerCase());
  if (!chosen) throw new Error('Wallet tidak dikenal');
  const old = active();
  if (chosen === old) return chosen.address;
  const pending = store.pending != null ? store.wallets[store.pending] : null;
  old.retiredAt = new Date().toISOString();
  delete chosen.retiredAt;
  delete chosen.movedTo;
  store.wallets = [...store.wallets.filter((w) => w !== chosen && w !== old), old, chosen];
  store.active = store.wallets.length - 1;
  // pending disimpan sebagai indeks, jadi dicari ulang setelah urutan berubah
  store.pending = pending ? store.wallets.indexOf(pending) : null;
  save();
  return chosen.address;
};

// Semua transaksi wallet dijalankan satu per satu supaya nonce tidak bentrok
// (RPC Montra juga hanya menerima satu transaksi per akun dalam satu waktu).
let queue = Promise.resolve();
export const withWalletLock = (job) => {
  const run = queue.then(job, job);
  queue = run.catch(() => {});
  return run;
};
