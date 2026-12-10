// Cek read-only semua wallet: HYPE native, fee creator Montra yang belum di-claim, token Montra (yang di-launch wallet itu) yang masih dipegang.
import path from 'node:path';
import fs from 'node:fs';
process.loadEnvFile(path.resolve('.env'));
const { initWallets, walletHistory } = await import('./lib/wallets.js');
initWallets(path.resolve('data'));
const { montraClaimables, balancesOf, nativeBalance } = await import('./lib/onchain.js');
const { montraTokensOf } = await import('./lib/platforms.js');
const { formatEther } = await import('viem');

const outFile = process.argv[2];
fs.writeFileSync(outFile, '');
const emit = (line) => { fs.appendFileSync(outFile, line + '\n'); console.log(line); };
const retry = async (fn, n = 3) => { for (let i = 0; ; i++) { try { return await fn(); } catch (e) { if (i >= n - 1) throw e; await new Promise((r) => setTimeout(r, 1500 * (i + 1))); } } };
const list = walletHistory();
let next = 0, done = 0, sumHype = 0, sumFee = 0, hits = 0;
const worker = async () => {
  while (next < list.length) {
    const w = list[next++];
    const p = [];
    await Promise.all([
      retry(() => nativeBalance('montra', w.address)).then((v) => { if (v > 0) { sumHype += v; p.push(`HYPE ${v}`); } }).catch((e) => p.push(`GAGAL saldo: ${e.message.slice(0, 60)}`)),
      retry(() => montraClaimables(w.address)).then(({ items }) => {
        for (const t of items.filter((t) => t.amount > 0n)) { const a = Number(formatEther(t.amount)); sumFee += a; p.push(`FEE belum claim ${t.symbol} ${a} HYPE`); }
      }).catch((e) => p.push(`GAGAL fee: ${e.message.slice(0, 60)}`)),
      retry(async () => {
        const tokens = await montraTokensOf(w.address);
        const bals = await balancesOf('montra', tokens.map((t) => t.address), w.address);
        tokens.forEach((t, i) => { if (bals[i] > 0n) p.push(`token ${t.symbol} ${Number(formatEther(bals[i]))}`); });
      }).catch((e) => p.push(`GAGAL token: ${e.message.slice(0, 60)}`)),
    ]);
    done++;
    if (p.length) { hits++; emit(`${w.active ? '[AKTIF] ' : ''}${w.address}  ${p.join(' | ')}`); }
    if (done % 50 === 0) console.log(`… ${done}/${list.length}`);
  }
};
await Promise.all(Array.from({ length: 8 }, worker));
emit(`SELESAI: ${list.length} wallet dicek, ${hits} ada isi/gagal. Total HYPE di wallet ${sumHype.toFixed(4)}, fee belum claim ${sumFee.toFixed(4)} HYPE`);
process.exit(0);
