import { PLATFORMS, TARGET_PLATFORM, LIMITS, tickerFromBio, truncateBytes } from './launch-config.js';
import { esc, api, runJob, refreshWalletUi, storageGet, storageSet } from './wallet.js';

// Fee default yang dipilih otomatis di form (masih bisa diubah per launch).
const DEFAULT_MONTRA_FEE_PIPS = 30000; // 3%
const DEFAULT_PONS_CREATOR_TAX = '2'; // %
const DEFAULT_FLAP_TAX = '3'; // %

const $ = (id) => document.getElementById(id);
const bigAvatar = (url) => String(url || '').replace(/_(normal|bigger|mini|200x200)(\.\w+)$/, '_400x400$2');

let montraConfig = null;
const loadMontraConfig = async () => (montraConfig ??= await api('/api/launch/montra-config'));

// ---------- modal ----------

const modal = document.createElement('div');
modal.className = 'lm-backdrop';
modal.hidden = true;
document.body.append(modal);

const buyKey = (platform) => `buyAmount:${platform}`;

// Website diambil dari profil X. Follower lama belum menyimpannya, jadi dicek langsung ke X.
async function fillWebsite(event) {
  const show = (website) => {
    $('lmSite').value = website;
    $('lmSiteNote').textContent = website ? 'dari profil X' : 'profil X tidak mencantumkan website';
    $('lmSiteNote').className = website ? 'lm-ok' : 'lm-warn';
  };
  if (event.website !== undefined) return show(event.website);
  $('lmSiteNote').textContent = 'mengecek profil X…';
  try {
    event.website = (await api(`/api/x/website/${event.username}`)).website;
    if ($('lmSite')) show(event.website);
  } catch {
    if ($('lmSiteNote')) $('lmSiteNote').textContent = 'gagal cek profil X, isi manual';
  }
}

function openModal(event) {
  const platform = TARGET_PLATFORM[event.target];
  const p = PLATFORMS[platform];
  const ticker = tickerFromBio(event.description);

  modal.innerHTML = `
    <div class="lm" role="dialog" aria-modal="true">
      <div class="lm-head">
        <img src="${esc(bigAvatar(event.avatar))}" alt="">
        <div>
          <div class="lm-title">Launch &amp; Buy di ${p.label}</div>
          <div class="lm-sub">dari <a href="https://x.com/${esc(event.username)}" target="_blank" rel="noopener">@${esc(event.username)}</a> · ${p.chain.name}</div>
        </div>
        <button class="lm-x" data-close aria-label="Tutup">✕</button>
      </div>
      <label>Nama token <input id="lmName" maxlength="64"></label>
      <label>Ticker ${ticker ? '<span class="lm-ok">dari bio</span>' : '<span class="lm-warn">tidak ada $TICKER di bio, isi manual</span>'}
        <input id="lmSymbol" maxlength="16" placeholder="TICKER"></label>
      <label>Deskripsi <textarea id="lmDesc" rows="3"></textarea></label>
      <label>Website <span id="lmSiteNote" class="lm-ok"></span>
        <input id="lmSite" inputmode="url" placeholder="https://… (kosongkan kalau tidak ada)"></label>
      ${platform === 'montra' ? '<label>Tier fee <select id="lmConfig"><option>Memuat…</option></select></label>' : ''}
      ${platform === 'pons' ? '<label>Creator tax (% tiap trade, masuk ke wallet kamu, maks 10) <input id="lmTax" inputmode="decimal"></label>' : ''}
      ${platform === 'flap' ? '<label>Tax buy &amp; sell (%, 1–10, 100% masuk ke wallet yang launch) <input id="lmTax" inputmode="decimal"></label>' : ''}
      <label>Beli di awal (${p.currency}) <input id="lmBuy" inputmode="decimal" placeholder="mis. 0.5"></label>
      <div class="lm-wallet" id="lmWallet" data-platform="${platform}"></div>
      <div class="lm-fee">${{
        pons: 'Pons: otomatis v3 kalau wallet di-whitelist, selain itu v2 (jalur situs Pons). Biaya launch 0.0005 ETH + jumlah beli.',
        flap: 'Flap (BNB Smart Chain): tax token V3, alamat berakhiran 7777. Biaya = jumlah beli + gas. Tax dikirim Flap ke wallet launch sebagai BNB.',
      }[platform] || 'Biaya launch Montra saat ini 0 HYPE + jumlah beli.'} Transaksi langsung ditandatangani wallet web, tanpa popup.</div>
      <button class="lm-go" id="lmGo">🚀 Launch &amp; Buy</button>
      <div class="lm-log" id="lmLog"></div>
    </div>`;
  modal.hidden = false;

  $('lmName').value = truncateBytes(event.name, LIMITS.name);
  $('lmSymbol').value = ticker;
  $('lmDesc').value = truncateBytes(event.description, LIMITS.description);
  fillWebsite(event);
  $('lmBuy').value = storageGet(buyKey(platform)) ?? '';
  if ($('lmTax')) $('lmTax').value = platform === 'flap' ? DEFAULT_FLAP_TAX : DEFAULT_PONS_CREATOR_TAX;
  (ticker ? $('lmBuy') : $('lmSymbol')).focus();
  refreshWalletUi();

  if (platform === 'montra') {
    loadMontraConfig().then((cfg) => {
      const preferred = cfg.configs.find((r) => r.totalFeePips === DEFAULT_MONTRA_FEE_PIPS && !r.earlyBuyFeeWindow)
        ?? cfg.configs.find((r) => r.totalFeePips === DEFAULT_MONTRA_FEE_PIPS);
      $('lmConfig').innerHTML = cfg.configs.map((r) => {
        const fee = r.totalFeePips / 10000;
        const snipe = r.earlyBuyFeeWindow ? ` · anti-snipe ${r.earlyBuyFeeWindow} dtk` : '';
        return `<option value="${r.id}" ${r === preferred ? 'selected' : ''}>#${r.id} · fee ${fee}%${snipe}</option>`;
      }).join('');
    }).catch((err) => { $('lmConfig').innerHTML = `<option value="">${esc(err.message)}</option>`; });
  }

  const log = (msg, kind = '') => {
    $('lmLog').insertAdjacentHTML('beforeend', `<div class="${kind}">${esc(msg)}</div>`);
  };

  $('lmGo').onclick = async () => {
    const form = {
      name: $('lmName').value.trim(),
      symbol: $('lmSymbol').value.trim().replace(/^\$/, '').toUpperCase(),
      description: $('lmDesc').value.trim(),
      buyAmount: $('lmBuy').value.trim().replace(',', '.') || '0',
      configId: $('lmConfig')?.value,
      creatorTaxBps: Math.round(Number(($('lmTax')?.value || '0').replace(',', '.')) * 100),
      avatar: bigAvatar(event.avatar),
      twitter: `https://x.com/${event.username}`,
      website: $('lmSite').value.trim(),
    };
    $('lmLog').innerHTML = '';
    storageSet(buyKey(platform), $('lmBuy').value.trim());
    $('lmGo').disabled = true;
    try {
      const result = await runJob('/api/launch/run', { platform, form }, log);
      const links = [
        result.tokenUrl && `<a href="${esc(result.tokenUrl)}" target="_blank" rel="noopener">Buka token ${esc(form.symbol)} ↗</a>`,
        result.txUrl && `<a href="${esc(result.txUrl)}" target="_blank" rel="noopener">Lihat transaksi ↗</a>`,
      ].filter(Boolean).join(' · ');
      $('lmLog').insertAdjacentHTML('beforeend', `<div class="ok">✅ Berhasil! ${result.token ? `Token <code>${esc(result.token)}</code>` : ''}${result.bought ? `<br>Dibeli: ${esc(result.bought)}` : ''}${result.autoSold ? '<br>🤖 Sudah dijual otomatis' : ''}<br>${links}</div>`);
    } catch (err) {
      log(`❌ ${err.message}`, 'err');
    } finally {
      $('lmGo').disabled = false;
      refreshWalletUi();
    }
  };
}

modal.addEventListener('click', (ev) => {
  if (ev.target === modal || ev.target.closest('[data-close]')) modal.hidden = true;
});
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') modal.hidden = true; });

document.addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-launch]');
  if (!btn) return;
  const event = window.sniptwit?.getEvent(btn.dataset.target, btn.dataset.launch);
  if (event) openModal(event);
});
