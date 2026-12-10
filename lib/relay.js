// Bridge lintas chain lewat Relay (https://docs.relay.link). Dipakai saat change wallet:
// saldo tidak dikirim langsung, tapi dibridge silang ke wallet baru (Robinhood ETH ⇄ Elysium HYPE).
const API = 'https://api.relay.link';
const NATIVE = '0x0000000000000000000000000000000000000000';

const call = async (path, init) => {
  const res = await fetch(`${API}${path}`, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Relay: ${body.message || body.errorCode || res.status}`);
  return body;
};

// Swap native coin chain asal → native coin chain tujuan, jumlah masuk persis `amount`.
// Solana memakai alamat native sendiri, jadi currency bisa diganti.
export const relayQuote = ({ user, recipient, fromChainId, toChainId, amount, fromCurrency = NATIVE, toCurrency = NATIVE }) =>
  call('/quote', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      user, recipient, originChainId: fromChainId, destinationChainId: toChainId,
      originCurrency: fromCurrency, destinationCurrency: toCurrency, amount: amount.toString(), tradeType: 'EXACT_INPUT',
    }),
  });

const FINAL_FAILURES = new Set(['failure', 'refund', 'refunded']);

// Tunggu sampai Relay selesai mengirim dana di chain tujuan. `check.endpoint` dari quote masih menunjuk
// /intents/status yang deprecated, jadi requestId-nya diambil lalu dicek lewat /intents/status/v3.
export const waitForRelayFill = async (check, { timeoutMs = 300_000, intervalMs = 3_000 } = {}) => {
  const requestId = new URL(check.endpoint, API).searchParams.get('requestId');
  if (!requestId) throw new Error('Relay: requestId tidak ditemukan di quote');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = await call(`/intents/status/v3?requestId=${requestId}`).catch(() => null);
    if (status?.status === 'success') return status;
    if (FINAL_FAILURES.has(status?.status)) throw new Error(`Relay: bridge gagal (${status.status}${status.revertReason ? `: ${status.revertReason}` : ''})`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error('Relay: bridge belum selesai setelah 5 menit, cek lagi nanti lalu ulangi change wallet');
};
