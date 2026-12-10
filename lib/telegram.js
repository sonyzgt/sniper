// Notifikasi Telegram (bot publik): tiap siklus agent selesai (launch → sell → ganti wallet), bot mengirim profit token itu
// ke semua pelanggan. Siapa saja bisa /start untuk ikut dan /stop untuk berhenti; bot juga mengirim ke grup / channel
// yang menambahkannya (di channel bot harus jadi admin). Token bot dari .env (TELEGRAM_BOT_TOKEN), pelanggan di data/settings.json.
import { telegramChatId, telegramSubscribers, addTelegramSubscriber, removeTelegramSubscriber } from './settings.js';

const token = () => (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const api = async (method, body) => {
  const res = await fetch(`https://api.telegram.org/bot${token()}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) {
    const err = new Error(`Telegram ${method}: ${data.description || res.status}`);
    err.code = data.error_code;
    throw err;
  }
  return data.result;
};

let botName = null;
let offset = 0;
let lastError = null;

export const telegramState = () => ({
  configured: Boolean(token()),
  bot: botName,
  connected: telegramSubscribers().length > 0,
  subscribers: telegramSubscribers().length,
  lastError,
});

const sendTo = (chatId, html) => api('sendMessage', { chat_id: chatId, text: html, parse_mode: 'HTML', disable_web_page_preview: true });

// Kirim ke semua pelanggan. Chat yang memblokir bot / sudah hilang dikeluarkan dari daftar.
export const broadcastTelegram = async (html) => {
  if (!token()) return 0;
  let sent = 0;
  for (const id of telegramSubscribers()) {
    try {
      await sendTo(id, html);
      sent += 1;
    } catch (err) {
      if (err.code === 403 || /chat not found|bot was kicked|user is deactivated/i.test(err.message)) removeTelegramSubscriber(id);
      else { lastError = err.message; console.error(err.message); }
    }
    await new Promise((r) => setTimeout(r, 50)); // batas kirim Telegram ±30 pesan/detik
  }
  if (sent) lastError = null;
  return sent;
};

// Pesan tes / sistem hanya ke pemilik (chat pertama yang terhubung).
export const sendTelegram = async (html) => {
  const owner = telegramChatId() || telegramSubscribers()[0];
  if (!token() || !owner) return false;
  try {
    await sendTo(owner, html);
    lastError = null;
    return true;
  } catch (err) {
    lastError = err.message;
    return false;
  }
};

const WELCOME = '✅ <b>Langganan aktif.</b>\nKamu akan menerima profit tiap token yang di-launch Agent Sony.\nKetik /stop untuk berhenti.';

const pollUpdates = async () => {
  try {
    const updates = await api('getUpdates', { offset, timeout: 0, allowed_updates: ['message', 'my_chat_member'] });
    for (const u of updates) {
      offset = u.update_id + 1;
      // bot ditambahkan / dikeluarkan dari grup atau channel
      const member = u.my_chat_member;
      if (member && member.chat.type !== 'private') {
        const status = member.new_chat_member?.status;
        if (['member', 'administrator'].includes(status)) {
          if (addTelegramSubscriber(member.chat.id)) console.log(`Telegram: bot ditambahkan ke ${member.chat.title || member.chat.id}`);
        } else if (['left', 'kicked'].includes(status)) removeTelegramSubscriber(member.chat.id);
        continue;
      }
      const msg = u.message;
      if (!msg?.chat || msg.chat.type !== 'private') continue;
      const text = String(msg.text || '').trim();
      if (/^\/stop\b/i.test(text)) {
        removeTelegramSubscriber(msg.chat.id);
        await sendTo(msg.chat.id, '👋 Berhenti langganan. Ketik /start untuk ikut lagi.').catch(() => {});
      } else if (/^\/start\b/i.test(text)) {
        const added = addTelegramSubscriber(msg.chat.id);
        if (added) console.log(`Telegram: pelanggan baru ${msg.chat.username ? '@' + msg.chat.username : msg.chat.id}`);
        await sendTo(msg.chat.id, added ? WELCOME : '🤖 Kamu sudah berlangganan. Ketik /stop untuk berhenti.').catch(() => {});
      } else {
        const subscribed = telegramSubscribers().includes(msg.chat.id);
        await sendTo(msg.chat.id, subscribed ? '🤖 Kamu sudah berlangganan. Ketik /stop untuk berhenti.' : 'Ketik /start untuk menerima notif profit tiap token.').catch(() => {});
      }
    }
    lastError = null;
  } catch (err) {
    lastError = err.message;
  }
};

export const startTelegram = async () => {
  if (!token()) return;
  try {
    botName = (await api('getMe')).username;
    console.log(`Telegram bot publik @${botName} · ${telegramSubscribers().length} pelanggan`);
  } catch (err) {
    lastError = err.message;
    console.error(err.message);
  }
  setInterval(pollUpdates, 5_000);
  pollUpdates();
};

// ---------- pesan PnL per siklus ----------
const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const num = (v, d = 4) => Number(v).toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: d });
const signed = (v, d = 4) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${num(Math.abs(v), d)}`;

// Pesan simpel: profit token = hasil jual + claim fee − modal beli (dalam HYPE).
export const cycleMessage = ({ form, breakdown, hypeUsd, currency = 'HYPE', chainName = '' }) => {
  if (!breakdown) return `📊 <b>$${esc(form.symbol)}</b>\nProfit belum terbaca dari Montra.`;
  const profit = breakdown.sell + breakdown.fees - breakdown.buy;
  const usd = hypeUsd ? ` (≈ ${profit < 0 ? '−' : '+'}$${num(Math.abs(profit * hypeUsd), 2)})` : '';
  const d = currency === 'ETH' ? 6 : 4;
  return [
    `${profit >= 0 ? '🟢' : '🔴'} <b>$${esc(form.symbol)}</b>${chainName ? ` · ${esc(chainName)}` : ''}`,
    `Profit: <b>${signed(profit, d)} ${currency}</b>${usd}`,
    `<i>jual ${num(breakdown.sell, d)} + fee ${num(breakdown.fees, d)} − beli ${num(breakdown.buy, d)}</i>`,
  ].join('\n');
};
