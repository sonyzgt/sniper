// Catatan tiap siklus agent yang selesai (launch → sell → rotasi), per chain, di data/agent-cycles.json.
// Dipakai panel PnL untuk Robinhood & BNB (Pons & Flap tidak punya API trade); Elysium tetap memakai data Montra.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PLATFORMS } from '../public/launch-config.js';
import { usdPrices } from './prices.js';

const file = fileURLToPath(new URL('../data/agent-cycles.json', import.meta.url));
const MAX = 2000;
let cycles = [];
try { cycles = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}

export const recordCycle = (entry) => {
  cycles = [{ ...entry, at: new Date().toISOString() }, ...cycles].slice(0, MAX);
  try {
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(cycles, null, 1));
    fs.renameSync(`${file}.tmp`, file);
  } catch (err) {
    console.error(`agent-cycles: ${err.message}`);
  }
};

// Laporan PnL dari catatan siklus, bentuknya sama dengan pnlReport() supaya panel bisa memakai keduanya.
export const cyclesReport = async (chain) => {
  const { currency } = PLATFORMS[chain];
  const prices = await usdPrices().catch(() => ({}));
  const priceUsd = { montra: prices.hype, pons: prices.eth, flap: prices.bnb }[chain] ?? null;
  const rows = cycles.filter((c) => c.chain === chain).map((c) => {
    const pnl = (c.sell || 0) + (c.fees || 0) - (c.buy || 0);
    return {
      address: c.token, name: c.name, symbol: c.symbol, image: c.image || null, url: c.url, launchedAt: c.at,
      buy: c.buy || 0, sell: c.sell || 0, fees: c.fees || 0, feesClaimed: c.fees || 0, heldValue: 0, realized: pnl, pnl,
    };
  });
  const sum = (k) => rows.reduce((s, r) => s + (r[k] || 0), 0);
  const today = new Date().toDateString();
  const todayRows = rows.filter((r) => new Date(r.launchedAt).toDateString() === today);
  return {
    chain,
    currency,
    priceUsd,
    hypeUsd: priceUsd,
    note: { pons: 'Dari catatan siklus agent di Robinhood. Fee creator Pons belum terhitung.', flap: 'Dari catatan siklus agent di BNB Smart Chain. Tax Flap belum terhitung.' }[chain] || null,
    totals: {
      tokens: rows.length, buy: sum('buy'), sell: sum('sell'), fees: sum('fees'), feesClaimed: sum('fees'), heldValue: 0,
      realized: sum('pnl'), pnl: sum('pnl'), wins: rows.filter((r) => r.pnl > 0).length,
      today: { tokens: todayRows.length, pnl: todayRows.reduce((s, r) => s + r.pnl, 0) },
    },
    tokens: rows,
    updatedAt: new Date().toISOString(),
  };
};
