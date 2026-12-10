// Liquid glass: kaca bening yang membiaskan latar di pinggirannya seperti lensa.
// Tiap permukaan kaca dapat filter SVG sendiri: peta displacement seukuran elemen (tepi membulat → latar
// tertarik ke dalam, makin kuat dekat tepi) + sedikit pecahan warna (chromatic aberration).
// backdrop-filter: url(#…) hanya jalan di Chromium; browser lain tetap memakai gaya kaca dari base.css.
const SURFACES = [
  { sel: 'header', bezel: 22, scale: 46, blur: 1.5 },
  { sel: ':is(.col, .panel)', bezel: 30, scale: 70, blur: 4 },
  { sel: ':is(.lm, .sl, .mg)', bezel: 30, scale: 70, blur: 6 },
  { sel: '.wallet-menu', bezel: 18, scale: 44, blur: 6 },
];
const MAP_SCALE = 0.5; // peta dihitung setengah resolusi lalu direntangkan, cukup halus dan jauh lebih cepat
const NS = 'http://www.w3.org/2000/svg';

const supported = Boolean(window.chrome) && CSS.supports('backdrop-filter', 'url(#a)');

let svg = null;
let nextId = 0;
const states = new WeakMap(); // elemen → { id, filter, key }

const ensureSvg = () => {
  if (svg) return svg;
  svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
  document.body.append(svg);
  return svg;
};

// Peta displacement: R = geser x, G = geser y (0.5 = diam). Arah = normal tepi ke dalam, kekuatan naik
// melengkung (seperti tepi lensa cembung) di dalam pita selebar `bezel` dari tepi.
const buildMap = (w, h, radius, bezel) => {
  const cw = Math.max(1, Math.round(w * MAP_SCALE));
  const ch = Math.max(1, Math.round(h * MAP_SCALE));
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(cw, ch);
  const r = Math.min(radius, w / 2, h / 2);
  const hw = w / 2, hh = h / 2;
  for (let py = 0; py < ch; py++) {
    for (let px = 0; px < cw; px++) {
      const x = (px + 0.5) / MAP_SCALE - hw;
      const y = (py + 0.5) / MAP_SCALE - hh;
      const qx = Math.abs(x) - (hw - r);
      const qy = Math.abs(y) - (hh - r);
      let nx = 0, ny = 0, inside;
      if (qx > 0 && qy > 0) {
        const len = Math.hypot(qx, qy) || 1;
        inside = r - len;
        nx = (qx / len) * Math.sign(x);
        ny = (qy / len) * Math.sign(y);
      } else if (qx > qy) {
        inside = r - qx;
        nx = Math.sign(x);
      } else {
        inside = r - qy;
        ny = Math.sign(y);
      }
      let dx = 0, dy = 0;
      if (inside < bezel) {
        const t = 1 - Math.max(0, inside) / bezel; // 1 di tepi, 0 di batas dalam pita
        const mag = 1 - Math.sqrt(1 - t * t);      // profil lingkaran: landai di dalam, curam di tepi
        dx = -nx * mag;
        dy = -ny * mag;
      }
      const i = (py * cw + px) * 4;
      img.data[i] = 128 + dx * 127;
      img.data[i + 1] = 128 + dy * 127;
      img.data[i + 2] = 128;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL();
};

// Tiga displacement dengan skala sedikit beda per kanal warna → tepi berpelangi tipis seperti kaca tebal.
const filterMarkup = (id, w, h, href, scale) => `
  <filter id="${id}" x="0" y="0" width="${w}" height="${h}" filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
    <feImage href="${href}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="map"/>
    <feDisplacementMap in="SourceGraphic" in2="map" scale="${scale}" xChannelSelector="R" yChannelSelector="G" result="dR"/>
    <feDisplacementMap in="SourceGraphic" in2="map" scale="${scale * 1.06}" xChannelSelector="R" yChannelSelector="G" result="dG"/>
    <feDisplacementMap in="SourceGraphic" in2="map" scale="${scale * 1.12}" xChannelSelector="R" yChannelSelector="G" result="dB"/>
    <feColorMatrix in="dR" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="r"/>
    <feColorMatrix in="dG" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="g"/>
    <feColorMatrix in="dB" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="b"/>
    <feBlend in="r" in2="g" mode="screen" result="rg"/>
    <feBlend in="rg" in2="b" mode="screen"/>
  </filter>`;

const apply = (el, cfg) => {
  const w = Math.round(el.offsetWidth), h = Math.round(el.offsetHeight);
  if (!w || !h) return;
  const radius = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
  const key = `${w}x${h}x${radius}`;
  let state = states.get(el);
  if (state?.key === key) return;
  if (!state) {
    state = { id: `lg-${nextId++}` };
    states.set(el, state);
  }
  state.key = key;
  const holder = document.createElementNS(NS, 'g');
  holder.innerHTML = filterMarkup(state.id, w, h, buildMap(w, h, radius, cfg.bezel), cfg.scale);
  state.filter?.remove();
  state.filter = holder.firstElementChild;
  ensureSvg().append(state.filter);
  const value = `url(#${state.id}) blur(${cfg.blur}px) saturate(175%) brightness(1.06)`;
  el.style.setProperty('backdrop-filter', value, 'important');
  el.style.setProperty('-webkit-backdrop-filter', value, 'important');
  el.classList.add('liquid');
};

const resizeObserver = supported && new ResizeObserver((entries) => {
  for (const { target } of entries) {
    const cfg = SURFACES.find((s) => target.matches(s.sel));
    if (cfg) apply(target, cfg);
  }
});

const scan = () => {
  for (const cfg of SURFACES) {
    for (const el of document.querySelectorAll(cfg.sel)) {
      if (states.has(el)) continue;
      apply(el, cfg);
      resizeObserver.observe(el);
    }
  }
};

if (supported) {
  document.documentElement.classList.add('liquid-on');
  const start = () => {
    scan();
    // modal & menu dibuat / dibuka belakangan
    let queued = false;
    new MutationObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; scan(); });
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
}
