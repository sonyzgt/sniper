// Panel Agent otomatis (kanan halaman Monitor) + tombol di header:
// nyalakan/matikan via /api/agent, tampilkan fase siklus, statistik & log real-time dari SSE.
import { esc, api, runJob, refreshWalletUi } from './wallet.js';

// Chain tempat agent launch
const CHAIN_INFO = {
  montra: { name: 'Elysium', cur: 'HYPE', label: 'Montra' },
  pons: { name: 'Robinhood', cur: 'ETH', label: 'Pons' },
  flap: { name: 'BNB Smart Chain', cur: 'BNB', label: 'Flap' },
};

const $ = (id) => document.getElementById(id);

document.head.insertAdjacentHTML('beforeend', `<style>
  .agent-btn { font-weight: 600; color: var(--muted); }
  .agent-btn[aria-pressed="true"] { background: linear-gradient(135deg, rgb(142 162 255 / .22), rgb(192 139 255 / .16)); border-color: rgb(142 162 255 / .5); color: #e0e6ff; box-shadow: 0 0 18px rgb(142 162 255 / .2); }
  .agent-btn[aria-pressed="true"]::before { content: ''; width: 7px; height: 7px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 3px rgb(142 162 255 / .2); animation: pulse 1.6s infinite; }

  .agent-panel { display: flex; flex-direction: column; min-height: 0; }
  .ag-head { display: flex; align-items: center; gap: 12px; padding: 16px 18px 12px; }
  .ag-logo { width: 44px; height: 44px; border-radius: 14px; display: grid; place-items: center; font-size: 24px; flex: none;
    background: linear-gradient(135deg, var(--accent), var(--accent2) 60%, #ff8ac6);
    box-shadow: inset 1px 1px 0 rgb(255 255 255 / .55), 0 8px 24px rgb(142 120 255 / .45); }
  .ag-head .n { font-weight: 800; font-size: 17px; letter-spacing: -.01em; }
  .ag-head .sub { color: var(--muted); font-size: 12.5px; }
  .ag-switch { margin-left: auto; width: 62px; height: 34px; padding: 0; border-radius: 999px !important; position: relative; flex: none;
    background: rgb(255 255 255 / .08) !important; transition: background .25s, box-shadow .25s; }
  .ag-switch .knob { position: absolute; top: 3px; left: 3px; width: 26px; height: 26px; border-radius: 50%;
    background: linear-gradient(180deg, #fff, #cfd6f5); box-shadow: 0 3px 10px rgb(0 0 0 / .4), inset 0 -2px 3px rgb(0 0 0 / .12); transition: transform .3s cubic-bezier(.3, 1.5, .5, 1); }
  .ag-switch[aria-checked="true"] { background: linear-gradient(135deg, #3ddc97, #2bb3a0) !important; box-shadow: 0 0 22px rgb(61 220 151 / .45), inset 1px 1px 1px rgb(255 255 255 / .4) !important; }
  .ag-switch[aria-checked="true"] .knob { transform: translateX(28px); }

  .agent-panel { position: relative; }
  .ag-gear { width: 34px; height: 34px; padding: 0; border-radius: 11px !important; font-size: 16px; flex: none; margin-left: auto; }
  .ag-gear[aria-expanded="true"] { border-color: var(--accent) !important; box-shadow: 0 0 0 3px rgb(142 162 255 / .2) !important; }
  .ag-gear + .ag-switch, .ag-pause + .ag-switch { margin-left: 8px; }
  .ag-pause { margin-left: 8px; height: 34px; padding: 0 12px; font-size: 12.5px; font-weight: 800; border-radius: 11px !important; flex: none; }
  .ag-pause[hidden] { display: none; }
  .ag-pause.paused { color: #0b0d18; background: linear-gradient(135deg, #3ddc97, #8ea2ff) !important; border-color: transparent !important; }
  .ag-cfg { position: absolute; z-index: 20; top: 66px; left: 12px; right: 12px; padding: 16px; border-radius: 18px; display: flex; flex-direction: column; gap: 14px;
    max-height: calc(100% - 78px); overflow-y: auto; overscroll-behavior: contain;
    border: 1px solid transparent;
    background: radial-gradient(120% 80% at 0% 0%, rgb(255 255 255 / .14), transparent 45%) padding-box, linear-gradient(160deg, rgb(36 40 70 / .88), rgb(16 18 34 / .92)) padding-box,
      linear-gradient(135deg, rgb(255 255 255 / .55), rgb(255 255 255 / .08) 40%, rgb(200 180 255 / .4)) border-box;
    -webkit-backdrop-filter: blur(18px) saturate(180%); backdrop-filter: blur(18px) saturate(180%);
    box-shadow: inset 1.5px 1.5px 1px -1px rgb(255 255 255 / .6), 0 24px 60px rgb(0 0 0 / .6); animation: pop .18s cubic-bezier(.2, .9, .3, 1.2); }
  .ag-cfg[hidden] { display: none; }
  .ag-cfg h3 { position: sticky; top: -16px; z-index: 1; margin: -16px -16px 0; padding: 16px 16px 10px; background: rgb(26 29 52 / .96); border-radius: 18px 18px 0 0; font-size: 15px; display: flex; align-items: center; gap: 8px; }
  .ag-cfg h3 button { margin-left: auto; padding: 2px 8px; border: 0 !important; background: transparent !important; box-shadow: none !important; color: var(--muted); font-size: 16px; }
  .cfg-item { display: flex; flex-direction: column; gap: 7px; }
  .cfg-item .lbl { font-weight: 700; font-size: 13px; }
  .cfg-item .lbl small { display: block; font-weight: 400; color: var(--muted); font-size: 11.5px; margin-top: 1px; }
  .cfg-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .cfg-num { display: flex; align-items: center; background: var(--bg); border: 1px solid var(--line2); border-radius: 11px; overflow: hidden; }
  .cfg-num input { width: 78px; background: transparent; border: 0; color: var(--text); font: 700 15px var(--mono); padding: 7px 4px 7px 10px; text-align: right; }
  .cfg-num input:focus { outline: none; }
  .cfg-num:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px rgb(142 162 255 / .18); }
  .cfg-num span { color: var(--muted); font-size: 12px; padding-right: 10px; }
  .cfg-presets { display: flex; gap: 4px; flex-wrap: wrap; }
  .cfg-presets button { padding: 4px 9px; font-size: 12px; border-radius: 999px !important; }
  .cfg-presets button.on { border-color: var(--accent) !important; color: #e0e6ff; background: rgb(142 162 255 / .22) !important; }
  .cfg-foot { display: flex; align-items: center; gap: 10px; position: sticky; bottom: -16px; margin: 0 -16px -16px; padding: 10px 16px 16px; background: rgb(18 20 38 / .96); border-radius: 0 0 18px 18px; }
  .cfg-buy { display: flex; align-items: center; gap: 6px; }
  .cfg-buy .cfg-num input { width: 70px; }
  .cfg-foot .msg { font-size: 12px; color: var(--muted); flex: 1; }
  .cfg-foot .msg.ok { color: var(--new); }
  .cfg-foot .msg.err { color: var(--err); }
  .cfg-save { font-weight: 800; padding: 8px 18px; color: #0b0d18; background: linear-gradient(135deg, #3ddc97, #8ea2ff) !important; border-color: transparent !important; }
  .ag-chain { display: inline-flex; gap: 2px; padding: 3px; margin-top: 6px; border-radius: 11px; background: rgb(0 0 0 / .25); border: 1px solid var(--line); }
  .ag-chain button { padding: 3px 10px; font-size: 12px; font-weight: 700; border-radius: 8px !important; border-color: transparent !important; background: transparent !important; box-shadow: none !important; color: var(--muted); }
  .ag-chain button.on[data-chain="montra"] { color: #e0e6ff; background: rgb(142 162 255 / .25) !important; box-shadow: inset 1px 1px 1px -1px rgb(255 255 255 / .6) !important; }
  .ag-chain button.on[data-chain="pons"] { color: #d6ffe9; background: rgb(61 220 151 / .22) !important; box-shadow: inset 1px 1px 1px -1px rgb(255 255 255 / .6) !important; }
  .ag-chain button.on[data-chain="flap"] { color: #fff3c4; background: rgb(240 185 11 / .24) !important; box-shadow: inset 1px 1px 1px -1px rgb(255 255 255 / .6) !important; }
  .ag-switchbox { margin: 0 14px 12px; padding: 12px 14px; border-radius: 16px; border: 1px solid rgb(255 190 92 / .45); background: rgb(255 190 92 / .08); display: flex; flex-direction: column; gap: 8px; font-size: 13px; }
  .ag-switchbox[hidden] { display: none; }
  .ag-switchbox label { display: flex; gap: 8px; align-items: flex-start; font-size: 12.5px; color: #cdd2e4; }
  .ag-switchbox .row { display: flex; gap: 8px; justify-content: flex-end; }
  .ag-switchbox .go { font-weight: 800; color: #0b0d18; background: linear-gradient(135deg, #ffbe5c, #3ddc97) !important; border-color: transparent !important; }
  .ag-switchbox ul { margin: 0; padding-left: 18px; max-height: 140px; overflow-y: auto; font-size: 12px; color: var(--muted); }
  .ag-switchbox ul:empty { display: none; }
  .ag-switchbox .ok { color: var(--new); } .ag-switchbox .err { color: var(--err); } .ag-switchbox .warn { color: var(--warn); }
  .cfg-item[hidden] { display: none; }
  .ag-core { display: flex; align-items: center; gap: 16px; padding: 4px 18px 12px; }
  .ag-orb { position: relative; width: 72px; height: 72px; flex: none; display: grid; place-items: center; --c: 154 163 192; }
  .ag-orb.on { --c: 61 220 151; }
  .ag-orb.busy { --c: 255 190 92; }
  .ag-orb.err { --c: 255 107 125; }
  .ag-orb.paused { --c: 142 162 255; }
  .ag-orb .ring { position: absolute; inset: 0; border-radius: 50%; border: 2px solid rgb(var(--c) / .55);
    box-shadow: 0 0 30px rgb(var(--c) / .35), inset 0 0 24px rgb(var(--c) / .2); }
  .ag-orb .r2 { inset: -7px; border-width: 1px; border-color: rgb(var(--c) / .25); }
  .ag-orb.on .r2 { animation: agPing 2.4s ease-out infinite; }
  .ag-orb.busy .ring:first-child { border-color: transparent; border-top-color: rgb(var(--c)); border-right-color: rgb(var(--c) / .6); animation: agSpin 1s linear infinite; }
  .ag-orb .center { width: 50px; height: 50px; border-radius: 50%; display: grid; place-items: center; font-size: 22px;
    background: radial-gradient(circle at 32% 28%, rgb(255 255 255 / .35), rgb(var(--c) / .16) 45%, rgb(var(--c) / .05));
    box-shadow: inset 1px 1px 1px rgb(255 255 255 / .5), inset 0 0 18px rgb(var(--c) / .3); }
  .ag-state { min-width: 0; flex: 1; }
  .ag-state .lbl { font-size: 10.5px; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; color: rgb(var(--c, 154 163 192)); }
  .ag-state .txt { font-size: 14.5px; font-weight: 700; line-height: 1.3; margin-top: 2px; overflow-wrap: anywhere; }
  .ag-state .tgt { margin-top: 6px; font-size: 13px; color: var(--muted); }
  .ag-state .tgt a { font-weight: 600; }
  .ag-sellnow { margin-top: 8px; font-weight: 800; padding: 6px 14px; border-radius: 11px !important; color: #0b0d18;
    background: linear-gradient(135deg, #ffbe5c, #ff8a6b) !important; border-color: transparent !important;
    box-shadow: inset 1.5px 1.5px 1px -1px rgb(255 255 255 / .7), 0 6px 20px -6px rgb(255 160 92 / .8) !important; animation: agBeat 1.4s ease-in-out infinite; }
  .ag-sellnow[hidden] { display: none; }
  .ag-sellnow:disabled { animation: none; }
  .ag-state .errx { margin-top: 6px; font-size: 12px; color: var(--err); overflow-wrap: anywhere; }

  .ag-steps { list-style: none; margin: 0; padding: 0 18px 14px; display: grid; grid-template-columns: repeat(5, 1fr); gap: 6px; }
  .ag-steps li { position: relative; text-align: center; font-size: 10.5px; color: var(--muted); padding-top: 34px; line-height: 1.25; }
  .ag-steps li::before { content: attr(data-i); position: absolute; top: 0; left: 50%; translate: -50% 0; width: 26px; height: 26px; border-radius: 50%;
    display: grid; place-items: center; font-size: 13px; background: rgb(255 255 255 / .06); border: 1px solid var(--line2); }
  .ag-steps li:not(:last-child)::after { content: ''; position: absolute; top: 13px; left: calc(50% + 16px); right: calc(-50% + 13px); height: 2px; background: var(--line2); border-radius: 2px; }
  .ag-steps li.done { color: #cdd2e4; }
  .ag-steps li.done::before { background: rgb(61 220 151 / .18); border-color: rgb(61 220 151 / .55); }
  .ag-steps li.done::after { background: linear-gradient(90deg, #3ddc97, rgb(61 220 151 / .4)); }
  .ag-steps li.now { color: var(--warn); font-weight: 700; }
  .ag-steps li.now::before { background: rgb(255 190 92 / .22); border-color: var(--warn); box-shadow: 0 0 0 4px rgb(255 190 92 / .15), 0 0 18px rgb(255 190 92 / .5); animation: agBeat 1s ease-in-out infinite; }

  .ag-stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; padding: 0 18px 14px; }
  .ag-stats > div { background: rgb(0 0 0 / .16); border: 1px solid var(--line); border-radius: 14px; padding: 9px 11px; min-width: 0;
    box-shadow: inset 1px 1px 0 rgb(255 255 255 / .08); }
  .ag-stats .k { font-size: 11px; color: var(--muted); white-space: nowrap; }
  .ag-stats .v { font-size: 18px; font-weight: 800; font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ag-stats .v.mono { font: 700 13px var(--mono); padding-top: 4px; }
  .ag-chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 18px 14px; }
  .ag-chips span { font-size: 11.5px; padding: 3px 9px; border-radius: 999px; background: rgb(255 255 255 / .05); border: 1px solid var(--line); color: #cdd2e4; }
  .ag-chips span.must { border-color: rgb(255 190 92 / .45); color: var(--warn); background: rgb(255 190 92 / .08); }

  .pnl-hero { margin: 0 14px 10px; padding: 14px 16px; border-radius: 18px; position: relative; overflow: hidden; cursor: pointer;
    background: radial-gradient(120% 120% at 0% 0%, rgb(255 255 255 / .12), transparent 50%), linear-gradient(135deg, rgb(var(--pc) / .2), rgb(var(--pc) / .04));
    border: 1px solid rgb(var(--pc) / .4); box-shadow: inset 1.5px 1.5px 1px -1px rgb(255 255 255 / .6), 0 10px 34px -12px rgb(var(--pc) / .55); --pc: 154 163 192; }
  .pnl-hero.up { --pc: 61 220 151; }
  .pnl-hero.down { --pc: 255 107 125; }
  .pnl-hero .k { font-size: 10.5px; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; color: rgb(var(--pc)); display: flex; justify-content: space-between; }
  .pnl-hero .k span:last-child { color: var(--muted); letter-spacing: .02em; text-transform: none; font-weight: 600; }
  .pnl-hero .big { font-size: 34px; font-weight: 900; letter-spacing: -.02em; line-height: 1.1; margin-top: 4px; color: rgb(var(--pc)); font-variant-numeric: tabular-nums; text-shadow: 0 0 30px rgb(var(--pc) / .45); }
  .pnl-hero .big small { font-size: 15px; font-weight: 700; opacity: .8; margin-left: 6px; }
  .pnl-hero .alt { font-size: 13px; color: #cdd2e4; margin-top: 2px; font-variant-numeric: tabular-nums; }
  .pnl-hero .today { margin-top: 8px; font-size: 12px; color: var(--muted); }
  .pnl-hero .today b { font-variant-numeric: tabular-nums; }
  .pnl-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; padding: 0 14px 12px; }
  .pnl-grid > div { background: rgb(0 0 0 / .16); border: 1px solid var(--line); border-radius: 12px; padding: 7px 9px; min-width: 0; box-shadow: inset 1px 1px 0 rgb(255 255 255 / .07); }
  .pnl-grid .k { font-size: 10.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pnl-grid .v { font-size: 14px; font-weight: 800; font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .agent-panel .pos { color: var(--new); }
  .agent-panel .neg { color: var(--err); }
  .ag-tabs { display: flex; gap: 4px; margin: 0 14px; padding: 3px; border-radius: 12px; background: rgb(0 0 0 / .2); border: 1px solid var(--line); }
  .ag-tabs button { flex: 1; padding: 6px 8px; font-size: 12.5px; border-color: transparent !important; background: transparent !important; box-shadow: none !important; color: var(--muted); }
  .ag-tabs button[aria-selected="true"] { color: var(--text); background: linear-gradient(180deg, rgb(255 255 255 / .16), rgb(255 255 255 / .05)) !important; box-shadow: inset 1.5px 1.5px 1px -1px rgb(255 255 255 / .6), 0 2px 8px rgb(0 0 0 / .3) !important; }
  .ag-pane { flex: 1; min-height: 180px; overflow-y: auto; padding: 8px 12px 16px; }
  .ag-pane[hidden] { display: none; }
  .pt { display: grid; grid-template-columns: 34px minmax(0, 1fr) auto; gap: 10px; align-items: center; padding: 7px 8px; border-radius: 12px; animation: agIn .3s ease-out; }
  .pt:hover { background: rgb(255 255 255 / .05); }
  .pt img, .pt .ph { width: 34px; height: 34px; border-radius: 10px; object-fit: cover; background: var(--raise); display: grid; place-items: center; font-size: 10px; color: var(--muted); box-shadow: 0 0 0 1px var(--line2); }
  .pt .s { font-weight: 700; font-size: 13.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pt .s a { color: var(--text); }
  .pt .s time { font-weight: 400; color: var(--muted); font-size: 11.5px; margin-left: 6px; }
  .pt .d { font-size: 11.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
  .pt .r { text-align: right; font-variant-numeric: tabular-nums; }
  .pt .r .p { font-weight: 800; font-size: 14px; }
  .pt .r .u { font-size: 11px; color: var(--muted); }
  .pnl-note { font-size: 11px; color: var(--muted); padding: 8px 8px 0; }
  .ag-loghead { display: flex; align-items: center; gap: 8px; padding: 10px 18px; border-top: 1px solid var(--line); font-size: 12px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); }
  .ag-loghead .live { width: 7px; height: 7px; border-radius: 50%; background: var(--new); box-shadow: 0 0 0 3px rgb(61 220 151 / .2); animation: pulse 1.6s infinite; }
  .ag-loghead .cnt { margin-left: auto; font-weight: 500; letter-spacing: 0; text-transform: none; }
  .ag-logs { display: flex; flex-direction: column; gap: 2px; font-size: 12.5px; }
  .ag-log { display: flex; gap: 9px; align-items: baseline; padding: 5px 8px; border-radius: 9px; animation: agIn .3s ease-out; overflow-wrap: anywhere; }
  .ag-log:hover { background: rgb(255 255 255 / .04); }
  .ag-log time { color: var(--muted); font: 11px var(--mono); flex: none; }
  .ag-log .ok { color: var(--new); }
  .ag-log .warn { color: var(--warn); }
  .ag-log .err { color: var(--err); }
  .ag-log.launch { background: linear-gradient(90deg, rgb(142 162 255 / .14), transparent); }

  @keyframes agSpin { to { transform: rotate(360deg); } }
  @keyframes agPing { from { transform: scale(.9); opacity: 1; } to { transform: scale(1.25); opacity: 0; } }
  @keyframes agBeat { 50% { transform: scale(1.12); } }
  @keyframes agIn { from { opacity: 0; transform: translateY(-4px); } }
  @media (max-width: 860px) { .agent-panel { max-height: none; } .ag-logs { max-height: 320px; } }
</style>`);

const PHASE_LABEL = {
  idle: 'Memantau akun baru…',
  checking: 'Cek riwayat tweet CA…',
  launching: 'Launch token di Montra…',
  selling: 'Menjual token…',
  rotating: 'Claim fee & bridge ke wallet baru…',
  switching: 'Ganti chain & pindahkan saldo…',
  paused: 'Dijeda · tekan ▶ Lanjut untuk jalan lagi',
  error: 'Error pada siklus terakhir',
};
const STEPS = [
  { phase: 'checking', icon: '🔎', label: 'Cek tweet' },
  { phase: 'launching', icon: '🚀', label: 'Launch' },
  { phase: 'waiting_sell', icon: '⏳', label: 'Jeda' },
  { phase: 'selling', icon: '💸', label: 'Sell' },
  { phase: 'rotating', icon: '🔁', label: 'Rotasi wallet' },
];

const delayText = () => `${Number(state.sellDelaySeconds ?? 3).toLocaleString('id-ID', { maximumFractionDigits: 1 })} dtk`;
const phaseLabel = (phase) => (phase === 'waiting_sell' ? `Menunggu ${delayText()} sebelum sell…` : PHASE_LABEL[phase] || phase);
const buyText = () => {
  const f = (v) => Number(v ?? 0).toLocaleString('id-ID', { maximumFractionDigits: 4 });
  const cur = state.currency || 'HYPE';
  return state.buyMin === state.buyMax ? `${f(state.buyMin)} ${cur}` : `${f(state.buyMin ?? 1)}–${f(state.buyMax ?? 1.5)} ${cur}`;
};
const taxText = (pips) => `${(pips / 10000).toLocaleString('id-ID')}%`;
const snipeText = (sec) => (!sec ? 'Tanpa' : sec % 60 === 0 ? `${sec / 60} mnt` : `${sec} dtk`);

let state = { sellDelaySeconds: 3, enabled: false, running: false, phase: 'idle', currentTarget: null, lastError: null, activeWallet: null, logs: [] };
let toggling = false;
let pausing = false;
let lastWallet = null;

// Tombol di header (di sebelah Sell all)
const headerBtn = document.createElement('button');
headerBtn.className = 'agent-btn';
headerBtn.disabled = true;
const anchor = document.querySelector('.autosell') || $('sellAllBtn');
anchor?.after(headerBtn);

const syncBtn = () => {
  headerBtn.disabled = toggling;
  headerBtn.textContent = `🤖 Agent: ${!state.enabled ? 'OFF' : state.paused ? '⏸ JEDA' : 'ON'}`;
  headerBtn.title = `Agent otomatis: cek tweet CA → launch tax ${taxText(state.taxPips ?? 30000)} / anti-snipe ${snipeText(state.antiSnipeSeconds ?? 5).toLowerCase()} → sell ${delayText()} → claim & bridge ke wallet baru. Atur lewat ⚙️ di panel agent.`;
  headerBtn.setAttribute('aria-pressed', String(state.enabled));
};

const mood = () => {
  if (state.enabled && state.paused && (!state.running || state.phase === 'paused')) {
    return { cls: 'paused', icon: '⏸️', lbl: 'Dijeda', text: state.running ? 'Berhenti di titik aman · antrean & posisi tersimpan' : PHASE_LABEL.paused };
  }
  if (state.running && state.paused) return { cls: 'busy', icon: '⏳', lbl: 'Selesaikan siklus, lalu jeda', text: phaseLabel(state.phase) };
  if (state.running) return { cls: 'busy', icon: STEPS.find((s) => s.phase === state.phase)?.icon || '⚙️', lbl: 'Sedang bekerja', text: phaseLabel(state.phase) };
  if (!state.enabled) return { cls: '', icon: '💤', lbl: 'Nonaktif', text: 'Nyalakan saklar untuk mulai otomatis' };
  if (state.lastError) return { cls: 'err', icon: '⚠️', lbl: 'Aktif · ada error', text: PHASE_LABEL.idle };
  return { cls: 'on', icon: '🛰️', lbl: 'Aktif', text: PHASE_LABEL.idle };
};

const panel = $('agentPanel');
if (panel) {
  panel.innerHTML = `
    <div class="ag-head">
      <div class="ag-logo">🤖</div>
      <div><div class="n">Agent otomatis</div><div class="sub" data-f="chainsub">Akun baru (bio) → launch Montra → sell → rotasi</div>
        <div class="ag-chain" role="group" aria-label="Chain launch agent"><button data-chain="montra">🟣 Elysium</button><button data-chain="pons">🟢 Robinhood</button><button data-chain="flap">🟡 BNB</button></div></div>
      <button class="ag-gear" data-cfg-open aria-expanded="false" title="Pengaturan agent">⚙️</button>
      <button class="ag-pause" data-agent-pause hidden title="Jeda agent tanpa menghapus antrean">⏸ Jeda</button>
      <button class="ag-switch" role="switch" aria-checked="false" aria-label="Agent ON/OFF" data-agent-toggle><span class="knob"></span></button>
    </div>
    <div class="ag-cfg" data-cfg hidden>
      <h3>⚙️ Pengaturan agent <button data-cfg-close aria-label="Tutup">✕</button></h3>
      <div class="cfg-item">
        <div class="lbl">💸 Sell setelah launch<small>Berapa detik token ditahan sebelum dijual. Berlaku juga untuk auto sell & Sell all.</small></div>
        <div class="cfg-row">
          <label class="cfg-num"><input type="number" data-cfg-sell min="0" step="0.5" inputmode="decimal"><span>detik</span></label>
          <div class="cfg-presets" data-presets="sell">${[0, 1, 3, 5, 10, 30, 60].map((v) => `<button type="button" data-v="${v}">${v}s</button>`).join('')}</div>
        </div>
      </div>
      <div class="cfg-item">
        <div class="lbl">🛒 Buy saat launch<small>Jumlah HYPE yang dibeli agent tiap launch, diacak antara min–max. Isi sama untuk jumlah tetap.</small></div>
        <div class="cfg-row">
          <div class="cfg-buy">
            <label class="cfg-num"><input type="number" data-cfg-buymin min="0.0001" step="0.01" inputmode="decimal" aria-label="Buy minimal"><span>min</span></label>
            <span class="muted">–</span>
            <label class="cfg-num"><input type="number" data-cfg-buymax min="0.0001" step="0.01" inputmode="decimal" aria-label="Buy maksimal"><span data-f="buyunit">max HYPE</span></label>
          </div>
          <div class="cfg-presets" data-presets="buy"></div>
        </div>
      </div>
      <div class="cfg-item">
        <div class="lbl">👥 Follower maksimal<small>Akun dengan follower di atas angka ini tidak di-launch (dicek ulang ke X sebelum launch).</small></div>
        <div class="cfg-row">
          <label class="cfg-num"><input type="number" data-cfg-maxf min="0" step="1" inputmode="numeric"><span>follower</span></label>
          <div class="cfg-presets" data-presets="maxf">${[0, 5, 10, 20, 50, 100].map((v) => `<button type="button" data-v="${v}">${v}</button>`).join('')}</div>
        </div>
      </div>
      <div class="cfg-item" data-only="pons" hidden>
        <div class="lbl">🏷 Creator tax (Pons)<small>Persen tiap trade token yang masuk ke wallet kamu (maks 10%). Pons tidak punya anti-snipe.</small></div>
        <div class="cfg-presets" data-presets="ponstax">${[0, 100, 200, 300, 500, 1000].map((v) => `<button type="button" data-v="${v}">${v / 100}%</button>`).join('')}</div>
      </div>
      <div class="cfg-item" data-only="flap" hidden>
        <div class="lbl">🏷 Tax (Flap)<small>Tax buy &amp; sell token yang 100% masuk ke wallet yang launch (setelah fee protokol Flap). Flap hanya menerima 1–10%.</small></div>
        <div class="cfg-presets" data-presets="flaptax">${[100, 200, 300, 500, 1000].map((v) => `<button type="button" data-v="${v}">${v / 100}%</button>`).join('')}</div>
      </div>
      <div class="cfg-item" data-only="montra">
        <div class="lbl">🏷 Tax fee<small>Fee tiap transaksi token yang di-launch agent; sebagian besar masuk ke kamu sebagai fee creator.</small></div>
        <div class="cfg-presets" data-presets="tax"><span class="muted">Memuat pilihan Montra…</span></div>
      </div>
      <div class="cfg-item" data-only="montra">
        <div class="lbl">🛡 Anti-snipe<small>Berapa lama setelah launch pembeli lain kena fee awal tinggi (99%, turun bertahap) supaya bot sniper rugi.</small></div>
        <div class="cfg-presets" data-presets="snipe"></div>
      </div>
      <div class="cfg-item">
        <div class="lbl">📨 Notif Telegram<small>Bot publik: siapa saja yang /start ke bot (atau grup/channel yang menambahkan bot) menerima profit tiap token setelah siklus selesai.</small></div>
        <div class="cfg-row"><span class="muted" data-tg-status style="flex:1">Memuat…</span><button type="button" data-tg-test>Kirim tes</button></div>
      </div>
      <div class="cfg-foot"><span class="msg" data-cfg-msg>Perubahan langsung berlaku, termasuk saat agent sedang jalan.</span>
        <button class="cfg-save" data-cfg-save>Simpan</button></div>
    </div>
    <div class="ag-switchbox" data-f="switchbox" hidden>
      <div data-f="switchtitle"></div>
      <label><input type="checkbox" data-f="movefunds" checked> <span data-f="movetext"></span></label>
      <ul data-f="switchlog"></ul>
      <div class="row"><button data-switch-cancel>Batal</button><button class="go" data-switch-go>Ganti chain</button></div>
    </div>
    <div class="ag-core">
      <div class="ag-orb" data-f="orb"><div class="ring"></div><div class="ring r2"></div><div class="center" data-f="icon">💤</div></div>
      <div class="ag-state" data-f="state">
        <div class="lbl" data-f="lbl">Memuat…</div>
        <div class="txt" data-f="txt">Memuat status agent…</div>
        <div class="tgt" data-f="tgt" hidden></div>
        <button class="ag-sellnow" data-sell-now hidden>💸 Jual sekarang</button>
        <button class="ag-sellnow" data-skip-check hidden title="Lewati cek follower / tweet akun ini dan langsung launch">⏭ Lewati pengecekan</button>
        <div class="errx" data-f="err" hidden></div>
      </div>
    </div>
    <ol class="ag-steps" data-f="steps">${STEPS.map((s) => `<li data-i="${s.icon}" data-phase="${s.phase}">${s.label}</li>`).join('')}</ol>
    <div class="pnl-hero" data-f="hero" title="Klik untuk ganti mata uang / USD">
      <div class="k"><span>📈 PnL semua token</span><span data-f="pcount">memuat…</span></div>
      <div class="big" data-f="pbig">…</div>
      <div class="alt" data-f="palt"></div>
      <div class="today" data-f="ptoday"></div>
    </div>
    <div class="pnl-grid">
      <div><div class="k">Modal beli</div><div class="v" data-f="pbuy">–</div></div>
      <div><div class="k">Hasil jual</div><div class="v" data-f="psell">–</div></div>
      <div><div class="k">Fee creator</div><div class="v pos" data-f="pfee">–</div></div>
      <div><div class="k">Win rate</div><div class="v" data-f="pwin">–</div></div>
    </div>
    <div class="ag-tabs" role="tablist">
      <button role="tab" data-tab="pnl" aria-selected="true">🪙 Token</button>
      <button role="tab" data-tab="log" aria-selected="false">📜 Log agent <span data-f="cnt"></span></button>
    </div>
    <div class="ag-pane" data-pane="pnl"><div data-f="plist"><div class="muted" style="padding:8px">Menghitung PnL… (pertama kali bisa ~1 menit)</div></div>
      <div class="pnl-note">PnL = hasil jual + fee creator − modal beli (+ nilai token yang belum terjual). Gas belum dihitung. Hanya token Montra.</div></div>
    <div class="ag-pane" data-pane="log" hidden><div class="ag-logs" data-f="logs"></div></div>`;
}
const f = (name) => panel?.querySelector(`[data-f="${name}"]`);

let renderedLogs = '';
const renderPanel = () => {
  if (!panel) return;
  const m = mood();
  f('orb').className = `ag-orb ${m.cls}`;
  f('state').style.setProperty('--c', getComputedStyle(f('orb')).getPropertyValue('--c'));
  f('icon').textContent = m.icon;
  f('lbl').textContent = m.lbl;
  f('txt').textContent = m.text;
  const sw = panel.querySelector('[data-agent-toggle]');
  sw.setAttribute('aria-checked', String(state.enabled));
  sw.disabled = toggling;
  const pauseBtn = panel.querySelector('[data-agent-pause]');
  pauseBtn.hidden = !state.enabled;
  pauseBtn.disabled = pausing;
  pauseBtn.classList.toggle('paused', !!state.paused);
  pauseBtn.textContent = state.paused ? '▶ Lanjut' : '⏸ Jeda';
  pauseBtn.title = state.paused ? 'Lanjutkan agent dari posisi terakhir' : 'Jeda agent tanpa menghapus antrean';

  const t = state.currentTarget;
  f('tgt').hidden = !(state.running && t);
  if (t) f('tgt').innerHTML = `Target: <a href="https://x.com/${esc(t.username)}" target="_blank" rel="noopener">@${esc(t.username)}</a>${t.name ? ` · ${esc(t.name)}` : ''}`;
  const chain = state.chain || 'montra';
  panel.querySelectorAll('[data-chain]').forEach((b) => {
    b.classList.toggle('on', b.dataset.chain === chain);
    b.disabled = state.running || chainBusy;
  });
  f('chainsub').textContent = `Akun baru (bio) → launch ${CHAIN_INFO[chain].label} (${CHAIN_INFO[chain].name}) → sell → rotasi`;
  const sellNow = panel.querySelector('[data-sell-now]');
  const waiting = state.running && state.phase === 'waiting_sell';
  if (sellNow.hidden === waiting) {
    sellNow.hidden = !waiting;
    sellNow.disabled = false;
    sellNow.textContent = '💸 Jual sekarang';
  }
  const skipBtn = panel.querySelector('[data-skip-check]');
  const checking = state.running && !!state.canSkipCheck;
  if (skipBtn.hidden === checking) {
    skipBtn.hidden = !checking;
    skipBtn.disabled = false;
    skipBtn.textContent = '⏭ Lewati pengecekan';
  }
  f('err').hidden = !state.lastError;
  f('err').textContent = state.lastError ? `Error terakhir: ${state.lastError}` : '';

  const idx = state.running ? STEPS.findIndex((s) => s.phase === state.phase) : -1;
  [...f('steps').children].forEach((li, i) => {
    li.classList.toggle('done', idx > i);
    li.classList.toggle('now', idx === i);
  });

  const logs = state.logs || [];
  f('cnt').textContent = logs.length ? `(${logs.length})` : '';

  const key = logs.length ? `${logs.length}:${logs[0].at}` : '0';
  if (key === renderedLogs) return;
  renderedLogs = key;
  f('logs').innerHTML = logs.length
    ? logs.map((l) => `
      <div class="ag-log ${/🚀/.test(l.msg) ? 'launch' : ''}">
        <time>${esc(new Date(l.at).toLocaleTimeString('id-ID'))}</time>
        <span class="${esc(l.kind || '')}">${esc(l.msg)}</span>
      </div>`).join('')
    : '<div class="muted" style="padding:8px">Belum ada aktivitas agent.</div>';
};

const render = () => {
  syncBtn();
  renderPanel();
};

// ---------- PnL ----------
let pnl = null;
let unit = localStorage.getItem('pnlUnit') === 'usd' ? 'usd' : 'hype';
let pnlLoading = false;
const num = (v, d = 2) => v.toLocaleString('id-ID', { minimumFractionDigits: d, maximumFractionDigits: d });
const signed = (v, d = 2) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${num(Math.abs(v), d)}`;
const usd = (v) => (pnl?.hypeUsd ? v * pnl.hypeUsd : null);
const cur = () => pnl?.currency || 'HYPE';
// nilai dalam satuan pilihan: "+1,23 HYPE" atau "+$85,90"
const money = (v, { sign = true, d = 2 } = {}) => {
  if (unit === 'usd' && pnl?.hypeUsd) {
    const x = v * pnl.hypeUsd;
    return `${sign ? (x > 0 ? '+' : x < 0 ? '−' : '') : ''}$${num(Math.abs(x), d)}`;
  }
  return `${sign ? signed(v, d) : num(v, d)} ${cur()}`;
};
// ETH & BNB bernilai besar per unit → tampilkan lebih banyak desimal
const pricey = () => cur() === 'ETH' || cur() === 'BNB';
const pnlDigits = () => (pricey() ? 5 : 2);
const cls = (v) => (v > 0.0005 ? 'pos' : v < -0.0005 ? 'neg' : '');
const ago = (iso) => {
  const sec = (Date.now() - new Date(iso).getTime()) / 1000;
  if (!Number.isFinite(sec)) return '';
  if (sec < 3600) return `${Math.max(1, Math.round(sec / 60))} mnt`;
  if (sec < 86400) return `${Math.round(sec / 3600)} jam`;
  return `${Math.round(sec / 86400)} hr`;
};

const renderPnl = () => {
  if (!panel || !pnl) return;
  const t = pnl.totals;
  f('hero').className = `pnl-hero ${t.pnl > 0 ? 'up' : t.pnl < 0 ? 'down' : ''}`;
  f('pcount').textContent = `${t.tokens} token`;
  f('pbig').innerHTML = unit === 'usd' && pnl.hypeUsd
    ? esc(money(t.pnl))
    : `${esc(signed(t.pnl, pnlDigits()))}<small>${cur()}</small>`;
  const alt = unit === 'usd' && pnl.hypeUsd ? `${signed(t.pnl, pnlDigits())} ${cur()}` : usd(t.pnl) != null ? `≈ ${signed(usd(t.pnl))} $` : '';
  f('palt').textContent = `${alt}${t.heldValue > 0.0005 ? ` · termasuk ${num(t.heldValue)} ${cur()} belum terjual` : ''}`;
  f('ptoday').innerHTML = `Hari ini: <b class="${cls(t.today.pnl)}">${esc(money(t.today.pnl, { d: pnlDigits() }))}</b> dari ${t.today.tokens} launch`;
  f('pbuy').textContent = money(-t.buy, { d: pricey() ? 4 : 1 });
  f('pbuy').className = 'v neg';
  f('psell').textContent = money(t.sell, { d: pricey() ? 4 : 1 });
  f('psell').className = 'v pos';
  f('pfee').textContent = money(t.fees);
  f('pfee').title = `Sudah di-claim ${num(t.feesClaimed, 3)} ${cur()} dari ${num(t.fees, 3)} ${cur()}`;
  f('pcount').textContent = `${t.tokens} token · ${CHAIN_INFO[pnl.chain]?.name || 'Elysium'}`;
  const note = panel.querySelector('.pnl-note');
  if (note) note.textContent = pnl.note || 'PnL = hasil jual + fee creator − modal beli (+ nilai token yang belum terjual). Gas belum dihitung. Hanya token Montra.';
  f('pwin').textContent = t.tokens ? `${Math.round((t.wins / t.tokens) * 100)}%` : '–';
  f('pwin').title = `${t.wins} dari ${t.tokens} token untung`;

  f('plist').innerHTML = pnl.tokens.length ? pnl.tokens.map((r) => `
    <div class="pt">
      ${r.image ? `<img src="${esc(r.image)}" alt="" loading="lazy" data-ph="${esc((r.symbol || '?').slice(0, 3))}">` : `<div class="ph">${esc((r.symbol || '?').slice(0, 3))}</div>`}
      <div style="min-width:0">
        <div class="s"><a href="${esc(r.url)}" target="_blank" rel="noopener">$${esc(r.symbol)}</a>${r.launchedAt ? `<time>${esc(ago(r.launchedAt))}</time>` : ''}</div>
        <div class="d">beli ${num(r.buy)} · jual ${num(r.sell)} · fee ${num(r.fees, 3)}${r.heldValue > 0.0005 ? ` · sisa ${num(r.heldValue)}` : ''}</div>
      </div>
      <div class="r"><div class="p ${cls(r.pnl)}">${esc(money(r.pnl, { d: unit === 'usd' ? 2 : pricey() ? 5 : 3 }))}</div>
        ${unit === 'hype' && usd(r.pnl) != null ? `<div class="u">${esc(signed(usd(r.pnl)))} $</div>` : ''}</div>
    </div>`).join('') : '<div class="muted" style="padding:8px">Belum ada token yang di-launch.</div>';
};

const loadPnl = async () => {
  if (!panel || pnlLoading) return;
  pnlLoading = true;
  try {
    pnl = await api(`/api/tokens/pnl?chain=${state.chain || 'montra'}`);
    renderPnl();
  } catch (err) {
    if (!pnl) f('plist').innerHTML = `<div class="muted" style="padding:8px;color:var(--err)">Gagal memuat PnL: ${esc(err.message)}</div>`;
  } finally {
    pnlLoading = false;
  }
};

// ---------- Launch all (tombol di kolom kandidat) ----------
let laConfirm = null; // { count, timer }
// urutan antrean Launch all: 'oldest' (dari bawah) / 'newest' (dari atas), diingat per browser
let laOrder = (() => { try { return localStorage.getItem('laOrder') === 'newest' ? 'newest' : 'oldest'; } catch { return 'oldest'; } })();
const orderText = () => (laOrder === 'newest' ? 'Cek dari kandidat paling atas (terbaru)' : 'Cek dari kandidat paling bawah (terlama)');
let laBusy = false;
const marksKey = (m) => Object.keys(m || {}).length + ':' + Object.values(m || {}).join('').length;
let lastMarksKey = '';
let lastCurrent = null;

const renderLaunchAll = () => {
  const btn = document.querySelector('[data-launch-all]');
  if (!btn) return;
  const info = document.querySelector('[data-la-info]');
  const prog = document.querySelector('[data-la-prog]');
  const orderBtn = document.querySelector('[data-la-order]');
  if (orderBtn) {
    orderBtn.textContent = laOrder === 'newest' ? '⇅ Terbaru dulu' : '⇅ Terlama dulu';
    orderBtn.classList.toggle('newest', laOrder === 'newest');
    orderBtn.disabled = Boolean(state.queue) || laBusy;
  }
  const q = state.queue;
  btn.classList.toggle('confirm', Boolean(laConfirm));
  btn.classList.toggle('stop', Boolean(q));
  btn.disabled = laBusy || (state.running && !q);
  prog.hidden = !q;
  if (q) {
    btn.textContent = '⏹ Stop';
    btn.title = 'Matikan agent untuk menghentikan antrean';
    info.innerHTML = `Antrean <b>${q.done}/${q.total}</b> · <b>${q.launched}</b> di-launch${state.currentTarget ? ` · sekarang @${esc(state.currentTarget.username)}` : ''}`;
    document.querySelector('[data-la-fill]').style.width = `${Math.round((q.done / q.total) * 100)}%`;
  } else if (laBusy) {
    btn.textContent = '⏳ Menyiapkan…';
    info.textContent = 'Menghitung antrean kandidat…';
  } else if (laConfirm) {
    btn.textContent = `Yakin? Launch ${laConfirm.count} akun`;
    info.innerHTML = laConfirm.count
      ? `Klik lagi untuk mulai. Tiap akun: cek tweet → launch → sell → rotasi wallet (beberapa menit per akun, buy ${buyText()}).`
      : 'Tidak ada kandidat baru untuk di-launch.';
  } else {
    btn.textContent = '🚀 Launch all';
    btn.title = state.running ? 'Agent sedang menjalankan siklus, tombol aktif lagi setelah selesai' : '';
    info.textContent = state.running ? 'Agent sedang jalan (launch / sell / rotasi), tombol aktif setelah selesai…' : `${orderText()} · launch yang belum posting 0x / CA`;
  }
};

const clickLaunchAll = async () => {
  if (laBusy) return;
  if (state.queue) return toggleAgent(); // Stop = matikan agent
  laBusy = true;
  renderLaunchAll();
  try {
    if (!laConfirm) {
      const { count } = await api(`/api/agent/launch-all?order=${laOrder}`);
      laConfirm = { count, timer: setTimeout(() => { laConfirm = null; renderLaunchAll(); }, 8000) };
    } else {
      clearTimeout(laConfirm.timer);
      const go = laConfirm.count > 0;
      laConfirm = null;
      if (go) await api('/api/agent/launch-all', { order: laOrder });
    }
  } catch (err) {
    const info = document.querySelector('[data-la-info]');
    laConfirm = null;
    laBusy = false;
    renderLaunchAll();
    if (info) info.textContent = `Gagal: ${err.message}`;
    return;
  }
  laBusy = false;
  renderLaunchAll();
};

// Tombol "Launch by agent" di kartu kandidat
const launchByAgent = async (btn) => {
  btn.disabled = true;
  btn.parentElement.querySelector('.agent-launch-err')?.remove();
  btn.textContent = '⏳ Menyerahkan…';
  try {
    const { queued } = await api('/api/agent/launch-one', { id: btn.dataset.agentLaunch });
    btn.classList.add('sent');
    btn.textContent = `✓ Diproses agent`;
    btn.title = `@${queued} sedang diproses agent — lihat panel kanan & tab Log agent`;
  } catch (err) {
    btn.disabled = false;
    btn.textContent = '🤖 Launch by agent';
    btn.insertAdjacentHTML('afterend', `<div class="agent-launch-err">${esc(err.message)}</div>`);
  }
};

const syncCandidates = () => {
  window.sniptwitAgent = { marks: state.marks || {}, current: state.currentTarget?.id || null, maxFollowers: state.maxFollowers, chain: state.chain || 'montra' };
  const key = `${marksKey(state.marks)}|${state.maxFollowers}|${state.chain}`;
  const current = state.currentTarget?.id || null;
  if (key !== lastMarksKey || current !== lastCurrent) {
    lastMarksKey = key;
    lastCurrent = current;
    window.render?.(); // render ulang kartu kandidat (fungsi dari halaman Monitor)
  }
  renderLaunchAll();
};

const applyState = (next) => {
  const prevWallet = lastWallet;
  const wasRunning = state.running;
  const prevChain = state.chain;
  state = { ...state, ...next };
  if (prevChain && state.chain && prevChain !== state.chain) setTimeout(() => loadPnl(), 0);
  syncCandidates();
  lastWallet = state.activeWallet || lastWallet;
  render();
  if ((prevWallet && state.activeWallet && prevWallet !== state.activeWallet) || (wasRunning && !state.running)) {
    refreshWalletUi();
    setTimeout(loadPnl, 35_000); // tunggu cache PnL server (30 dtk) habis supaya siklus barusan ikut terhitung
  }
};

const toggleAgent = async () => {
  if (toggling) return;
  toggling = true;
  render();
  try {
    applyState(await api('/api/agent', { enabled: !state.enabled }));
  } catch (err) {
    headerBtn.textContent = `🤖 Agent: gagal (${err.message})`;
  } finally {
    toggling = false;
    render();
  }
};

const togglePause = async () => {
  if (pausing) return;
  pausing = true;
  render();
  try {
    applyState(await api('/api/agent/pause', { paused: !state.paused }));
  } catch (err) {
    f('err').hidden = false;
    f('err').textContent = `Gagal ${state.paused ? 'melanjutkan' : 'menjeda'} agent: ${err.message}`;
  } finally {
    pausing = false;
    render();
  }
};

document.addEventListener('click', (ev) => {
  if (ev.target.closest('[data-agent-pause]')) togglePause();
  if (ev.target === headerBtn || ev.target.closest('[data-agent-toggle]')) toggleAgent();
  if (ev.target.closest('[data-launch-all]')) clickLaunchAll();
  const sellBtn = ev.target.closest('[data-sell-now]');
  if (sellBtn && !sellBtn.disabled) {
    sellBtn.disabled = true;
    sellBtn.textContent = '⏳ Menjual…';
    api('/api/agent/sell-now', {}).catch((err) => { sellBtn.textContent = err.message; });
  }
  const skipBtn = ev.target.closest('[data-skip-check]');
  if (skipBtn && !skipBtn.disabled) {
    skipBtn.disabled = true;
    skipBtn.textContent = '⏳ Melewati…';
    api('/api/agent/skip-check', {}).catch((err) => { skipBtn.textContent = err.message; });
  }
  const one = ev.target.closest('[data-agent-launch]');
  if (one) launchByAgent(one);
  if (ev.target.closest('[data-la-order]') && !state.queue) {
    laOrder = laOrder === 'newest' ? 'oldest' : 'newest';
    try { localStorage.setItem('laOrder', laOrder); } catch {}
    if (laConfirm) { clearTimeout(laConfirm.timer); laConfirm = null; } // urutan berubah → konfirmasi ulang
    renderLaunchAll();
  }
  const tab = ev.target.closest('[data-tab]');
  if (tab && panel) {
    panel.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b === tab)));
    panel.querySelectorAll('[data-pane]').forEach((pane) => { pane.hidden = pane.dataset.pane !== tab.dataset.tab; });
  }
  if (ev.target.closest('[data-f="hero"]')) {
    unit = unit === 'usd' ? 'hype' : 'usd';
    try { localStorage.setItem('pnlUnit', unit); } catch {}
    renderPnl();
  }
});
// logo token gagal dimuat → kotak inisial
document.addEventListener('error', (ev) => {
  const img = ev.target;
  if (img.tagName === 'IMG' && img.dataset.ph) img.replaceWith(Object.assign(document.createElement('div'), { className: 'ph', textContent: img.dataset.ph }));
}, true);

window.addEventListener('sniptwit:agent', (ev) => applyState(ev.detail));
window.addEventListener('sniptwit:agent_log', (ev) => {
  state.logs = [ev.detail, ...(state.logs || [])].slice(0, 120);
  render();
});

api('/api/agent').then(applyState).catch(() => { headerBtn.textContent = '🤖 Agent: ?'; });
loadPnl();
setInterval(loadPnl, 60_000);
window.addEventListener('sniptwit:launched', () => setTimeout(loadPnl, 35_000));
const cols = document.getElementById('columns');
if (cols) new MutationObserver(() => renderLaunchAll()).observe(cols, { childList: true });

// ---------- pengaturan agent (tombol ⚙️) ----------
const cfgBox = panel?.querySelector('[data-cfg]');
const cfgSell = panel?.querySelector('[data-cfg-sell]');
const cfgMaxF = panel?.querySelector('[data-cfg-maxf]');
const cfgBuyMin = panel?.querySelector('[data-cfg-buymin]');
const cfgBuyMax = panel?.querySelector('[data-cfg-buymax]');
const BUY_PRESETS = {
  montra: [[0.5, 0.5], [0.5, 1], [1, 1.5], [1.5, 2], [2, 3]],
  pons: [[0.01, 0.01], [0.01, 0.02], [0.03, 0.05], [0.05, 0.08], [0.1, 0.15]],
  flap: [[0.02, 0.02], [0.03, 0.05], [0.05, 0.1], [0.1, 0.2], [0.2, 0.3]],
};
let cfgPonsTax = 300;
let cfgFlapTax = 300;
let cfgTax = null;
let cfgSnipe = null;
let tiers = null; // [{ totalFeePips, earlyBuyFeeWindow }] dari config Montra
const loadTiers = async () => {
  if (tiers) return;
  try {
    tiers = (await api('/api/launch/montra-config')).configs || [];
  } catch {
    tiers = null;
    panel.querySelector('[data-presets="tax"]').innerHTML = '<span class="muted">Gagal memuat pilihan Montra, tutup & buka lagi.</span>';
  }
};
const available = (tax, snipe) => tiers?.some((c) => c.totalFeePips === tax && c.earlyBuyFeeWindow === snipe);
const renderTierChips = () => {
  if (!tiers) return;
  const taxes = [...new Set(tiers.map((c) => c.totalFeePips))].sort((a, b) => a - b);
  const snipes = [...new Set(tiers.map((c) => c.earlyBuyFeeWindow))].sort((a, b) => a - b);
  panel.querySelector('[data-presets="tax"]').innerHTML = taxes.map((v) =>
    `<button type="button" data-v="${v}" class="${v === cfgTax ? 'on' : ''}">${taxText(v)}</button>`).join('');
  panel.querySelector('[data-presets="snipe"]').innerHTML = snipes.map((v) =>
    `<button type="button" data-v="${v}" class="${v === cfgSnipe ? 'on' : ''}" ${available(cfgTax, v) ? '' : 'disabled title="Tidak tersedia untuk tax ini"'}>${snipeText(v)}</button>`).join('');
};
const cfgMsg = panel?.querySelector('[data-cfg-msg]');
const markPresets = () => {
  panel.querySelectorAll('[data-presets="buy"] button').forEach((b) => b.classList.toggle('on',
    Number(b.dataset.min) === Number(cfgBuyMin.value) && Number(b.dataset.max) === Number(cfgBuyMax.value)));
  panel.querySelectorAll('[data-presets="maxf"] button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === Number(cfgMaxF.value)));
  panel.querySelectorAll('[data-presets="sell"] button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === Number(cfgSell.value)));
};
const openCfg = (open) => {
  cfgBox.hidden = !open;
  panel.querySelector('[data-cfg-open]').setAttribute('aria-expanded', String(open));
  if (!open) return;
  cfgSell.value = state.sellDelaySeconds ?? 3;
  cfgSell.max = state.limits?.sellDelay ?? 600;
  cfgMaxF.value = state.maxFollowers ?? 10;
  cfgBuyMin.value = state.buyMin ?? 1;
  cfgBuyMax.value = state.buyMax ?? 1.5;
  const chain = state.chain || 'montra';
  panel.querySelector('[data-f="buyunit"]').textContent = `max ${state.currency || 'HYPE'}`;
  panel.querySelector('[data-presets="buy"]').innerHTML = BUY_PRESETS[chain]
    .map(([a, b]) => `<button type="button" data-min="${a}" data-max="${b}">${a === b ? a : `${a}–${b}`}</button>`).join('');
  panel.querySelectorAll('[data-only]').forEach((el) => { el.hidden = el.dataset.only !== chain; });
  cfgPonsTax = state.ponsTaxBps ?? 300;
  panel.querySelectorAll('[data-presets="ponstax"] button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === cfgPonsTax));
  cfgFlapTax = state.flapTaxBps ?? 300;
  panel.querySelectorAll('[data-presets="flaptax"] button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === cfgFlapTax));
  cfgTax = state.taxPips ?? 30000;
  cfgSnipe = state.antiSnipeSeconds ?? 5;
  loadTiers().then(renderTierChips);
  loadTelegram();
  cfgMsg.className = 'msg';
  cfgMsg.textContent = 'Perubahan langsung berlaku, termasuk saat agent sedang jalan.';
  markPresets();
};
const loadTelegram = async () => {
  const el = panel.querySelector('[data-tg-status]');
  try {
    const t = await api('/api/telegram');
    el.textContent = !t.configured ? 'Token bot belum diisi di .env'
      : t.connected ? `✓ Bot publik @${t.bot || 'bot'} · ${t.subscribers} pelanggan${t.lastError ? ` · error terakhir: ${t.lastError}` : ''}`
      : `Belum terhubung: buka @${t.bot || 'bot'} di Telegram lalu kirim /start`;
  } catch (err) {
    el.textContent = `Gagal memuat: ${err.message}`;
  }
};
const testTelegram = async (btn) => {
  btn.disabled = true;
  try {
    await api('/api/telegram/test', {});
    btn.textContent = '✓ Terkirim';
  } catch (err) {
    panel.querySelector('[data-tg-status]').textContent = err.message;
  } finally {
    setTimeout(() => { btn.disabled = false; btn.textContent = 'Kirim tes'; }, 3000);
  }
};
const saveCfg = async () => {
  const btn = panel.querySelector('[data-cfg-save]');
  btn.disabled = true;
  try {
    applyState(await api('/api/agent/config', {
      sellDelaySeconds: Number(cfgSell.value), maxFollowers: Number(cfgMaxF.value), buyMin: Number(cfgBuyMin.value), buyMax: Number(cfgBuyMax.value),
      ...({ pons: { ponsTaxBps: cfgPonsTax }, flap: { flapTaxBps: cfgFlapTax } }[state.chain] || { taxPips: cfgTax, antiSnipeSeconds: cfgSnipe }),
    }));
    cfgSell.value = state.sellDelaySeconds;
    cfgMaxF.value = state.maxFollowers;
    cfgBuyMin.value = state.buyMin;
    cfgBuyMax.value = state.buyMax;
    markPresets();
    cfgMsg.className = 'msg ok';
    cfgMsg.textContent = state.chain === 'flap'
      ? `✓ Tersimpan: BNB · tax ${(state.flapTaxBps / 100).toLocaleString('id-ID')}% ke wallet launch · sell ${delayText()} setelah launch · buy ${buyText()} · follower ≤ ${state.maxFollowers}`
      : state.chain === 'pons'
      ? `✓ Tersimpan: Robinhood · creator tax ${(state.ponsTaxBps / 100).toLocaleString('id-ID')}% · sell ${delayText()} setelah launch · buy ${buyText()} · follower ≤ ${state.maxFollowers}`
      : `✓ Tersimpan: tax ${taxText(state.taxPips)} · anti-snipe ${snipeText(state.antiSnipeSeconds).toLowerCase()} · sell ${delayText()} setelah launch · buy ${buyText()} · follower ≤ ${state.maxFollowers}`;
  } catch (err) {
    cfgMsg.className = 'msg err';
    cfgMsg.textContent = `Gagal menyimpan: ${err.message}`;
  } finally {
    btn.disabled = false;
  }
};
if (cfgBox) {
  panel.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-cfg-open]')) openCfg(cfgBox.hidden);
    else if (ev.target.closest('[data-cfg-close]')) openCfg(false);
    else if (ev.target.closest('[data-cfg-save]')) saveCfg();
    else if (ev.target.closest('[data-tg-test]')) testTelegram(ev.target.closest('[data-tg-test]'));
    const preset = ev.target.closest('[data-presets] button');
    if (preset && !preset.disabled) {
      const kind = preset.parentElement.dataset.presets;
      const v = Number(preset.dataset.v);
      if (kind === 'sell') { cfgSell.value = v; markPresets(); }
      if (kind === 'maxf') { cfgMaxF.value = v; markPresets(); }
      if (kind === 'buy') { cfgBuyMin.value = preset.dataset.min; cfgBuyMax.value = preset.dataset.max; markPresets(); }
      if (kind === 'flaptax') {
        cfgFlapTax = v;
        panel.querySelectorAll('[data-presets="flaptax"] button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === v));
      }
      if (kind === 'ponstax') {
        cfgPonsTax = v;
        panel.querySelectorAll('[data-presets="ponstax"] button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === v));
      }
      if (kind === 'tax') {
        cfgTax = v;
        // anti-snipe yang dipilih tidak ada untuk tax ini → pakai yang terdekat yang tersedia
        if (!available(cfgTax, cfgSnipe)) {
          const ok = tiers.filter((c) => c.totalFeePips === v).map((c) => c.earlyBuyFeeWindow);
          cfgSnipe = ok.sort((a, b) => Math.abs(a - cfgSnipe) - Math.abs(b - cfgSnipe))[0] ?? 0;
        }
        renderTierChips();
      }
      if (kind === 'snipe') { cfgSnipe = v; renderTierChips(); }
    }
  });
  cfgBox.addEventListener('input', markPresets);
  cfgBox.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') saveCfg(); if (ev.key === 'Escape') openCfg(false); });
}

// ---------- ganti chain (Elysium / Robinhood / BNB) ----------
let chainBusy = false;
let chainTarget = null;
const openSwitch = (target) => {
  const from = CHAIN_INFO[state.chain || 'montra'];
  const to = CHAIN_INFO[target];
  chainTarget = target;
  f('switchtitle').innerHTML = `<b>Ganti agent ke ${to.name} (${to.label})?</b> Alur tetap sama: cek akun → launch → sell → rotasi wallet lewat Solana.`;
  f('movetext').textContent = `Pindahkan saldo ${from.cur} wallet aktif ke ${to.cur} di ${to.name} lewat Relay (alamat wallet sama). Tanpa ini agent butuh ${to.cur} untuk launch.`;
  f('switchlog').innerHTML = '';
  f('switchbox').hidden = false;
  panel.querySelector('[data-switch-go]').disabled = false;
};
const runSwitch = async () => {
  if (!chainTarget || chainBusy) return;
  chainBusy = true;
  const go = panel.querySelector('[data-switch-go]');
  go.disabled = true;
  go.textContent = 'Memproses…';
  const list = f('switchlog');
  const log = (msg, kind = '') => { list.insertAdjacentHTML('beforeend', `<li class="${esc(kind)}">${esc(msg)}</li>`); list.scrollTop = list.scrollHeight; };
  try {
    const next = await runJob('/api/agent/chain', { chain: chainTarget, moveFunds: f('movefunds').checked }, log);
    if (next) applyState(next);
    window.syncFollowers?.(); // kolom kandidat ikut chain baru
    log('Selesai.', 'ok');
    refreshWalletUi();
    loadPnl();
    setTimeout(() => { f('switchbox').hidden = true; }, 4000);
  } catch (err) {
    log(`❌ ${err.message}`, 'err');
  } finally {
    chainBusy = false;
    go.textContent = 'Ganti chain';
    go.disabled = false;
    render();
  }
};
if (panel) {
  panel.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-chain]');
    if (b && !b.disabled && b.dataset.chain !== (state.chain || 'montra')) openSwitch(b.dataset.chain);
    if (ev.target.closest('[data-switch-cancel]') && !chainBusy) f('switchbox').hidden = true;
    if (ev.target.closest('[data-switch-go]')) runSwitch();
  });
}
