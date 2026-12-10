// Timer bundar di kiri tombol Sell all: hitung mundur ke scan bio berikutnya.
// Klik = cek sekarang. Di halaman Monitor status datang instan lewat SSE (event sniptwit:status),
// di halaman lain diambil berkala dari /api/status.
const btn = document.getElementById('refreshTimer');
const POLL_MS = 20_000;
const TICK_MS = 250;
const R = 15;
const RING = 2 * Math.PI * R;

document.head.insertAdjacentHTML('beforeend', `<style>
  .rtimer { position: relative; gap: 9px; padding: 4px 12px 4px 5px; border-radius: 999px; font-variant-numeric: tabular-nums;
    background: linear-gradient(135deg, rgb(142 162 255 / .14), rgb(192 139 255 / .08)); border-color: rgb(142 162 255 / .35); }
  .rtimer:hover:not(:disabled) { background: linear-gradient(135deg, rgb(142 162 255 / .24), rgb(192 139 255 / .16)); border-color: rgb(142 162 255 / .6); }
  .rtimer[hidden] { display: none; }
  .rtimer svg { width: 30px; height: 30px; flex: none; transform: rotate(-90deg); overflow: visible; }
  .rtimer .track { fill: none; stroke: rgb(255 255 255 / .1); stroke-width: 3.5; }
  .rtimer .prog { fill: none; stroke: url(#rtGrad); stroke-width: 3.5; stroke-linecap: round; stroke-dasharray: ${RING}; transition: stroke-dashoffset .25s linear; filter: drop-shadow(0 0 4px rgb(142 162 255 / .7)); }
  .rtimer .core { fill: rgb(142 162 255 / .9); transform-origin: 18px 18px; }
  .rtimer .txt { display: flex; flex-direction: column; align-items: flex-start; line-height: 1.1; }
  .rtimer .lbl { font-size: 10px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); }
  .rtimer .time { font: 700 14px var(--mono); color: #e0e6ff; }
  .rtimer.soon { border-color: rgb(61 220 151 / .55); box-shadow: 0 0 18px rgb(61 220 151 / .25); }
  .rtimer.soon .time { color: var(--new); }
  .rtimer.soon .core { fill: var(--new); animation: rtPulse 1s ease-in-out infinite; }
  .rtimer.busy svg { animation: rtSpin 1s linear infinite; }
  .rtimer.busy .prog { stroke-dasharray: ${RING * 0.3} ${RING * 0.7}; stroke-dashoffset: 0 !important; transition: none; }
  .rtimer.busy .time { color: var(--warn); }
  @keyframes rtSpin { from { transform: rotate(-90deg); } to { transform: rotate(270deg); } }
  @keyframes rtPulse { 50% { transform: scale(1.6); opacity: .5; } }
</style>`);

btn.innerHTML = `
  <svg viewBox="0 0 36 36" aria-hidden="true">
    <defs><linearGradient id="rtGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#8ea2ff"/><stop offset=".55" stop-color="#c08bff"/><stop offset="1" stop-color="#ff8ac6"/>
    </linearGradient></defs>
    <circle class="track" cx="18" cy="18" r="${R}"/>
    <circle class="prog" cx="18" cy="18" r="${R}"/>
    <circle class="core" cx="18" cy="18" r="2.5"/>
  </svg>
  <span class="txt"><span class="lbl">Refresh</span><span class="time">--:--</span></span>`;

const prog = btn.querySelector('.prog');
const lbl = btn.querySelector('.lbl');
const time = btn.querySelector('.time');
let status = null;

const mmss = (sec) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
const clock = (iso) => new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

// Jadwal scan bio berikutnya.
const upcoming = () => [
  status.bio?.nextScan && { name: 'Bio', at: Date.parse(status.bio.nextScan), period: status.bio.scanSeconds },
].filter(Boolean).sort((a, b) => a.at - b.at);

const render = () => {
  if (!status) return;
  btn.hidden = false;
  const busy = status.bio?.scanning;
  const list = upcoming();
  btn.title = [
    'Klik untuk cek sekarang',
    status.bio?.nextScan && `Bio berikutnya ${clock(status.bio.nextScan)} (tiap ${Math.round(status.bio.scanSeconds / 60)} mnt)`,
  ].filter(Boolean).join('\n');

  btn.classList.toggle('busy', Boolean(busy));
  if (busy) {
    lbl.textContent = 'Scan bio';
    time.textContent = 'cek…';
    btn.classList.remove('soon');
    return;
  }
  const next = list[0];
  if (!next) {
    lbl.textContent = 'Refresh';
    time.textContent = '--:--';
    prog.style.strokeDashoffset = RING;
    return;
  }
  const left = Math.max(0, (next.at - Date.now()) / 1000);
  lbl.textContent = list.length > 1 && list[1].at - next.at < 1000 ? 'Refresh' : `Refresh ${next.name.toLowerCase()}`;
  time.textContent = mmss(Math.ceil(left));
  prog.style.strokeDashoffset = RING * (1 - Math.min(1, left / (next.period || 1)));
  btn.classList.toggle('soon', left <= 15);
};

const load = async () => {
  try {
    const res = await fetch('/api/status');
    if (res.ok) { status = await res.json(); render(); }
  } catch {}
};

btn.addEventListener('click', () => {
  if (status) { status.bio && (status.bio.scanning = true); render(); }
  fetch('/api/check', { method: 'POST' }).then(() => setTimeout(load, 1500));
});
window.addEventListener('sniptwit:status', (ev) => { status = ev.detail; render(); });

load();
setInterval(load, POLL_MS);
setInterval(render, TICK_MS);
