// Colors panel: hue ring + saturation/value square, synchronized RGB / HSV /
// HEX / alpha controls, foreground / background, history, palettes and the
// gradient editor.
import { h, clamp, hsvToRgb, rgbToHex, makeCanvas, hexToRgb } from '../../core/util.js';
import { iconButton, button, select } from '../widgets.js';
import { sampleGradient } from '../../engine/fx.js';

function colorSlider(label, max, onInput) {
  const track = h('div', { class: 'cs-track' });
  const thumb = h('div', { class: 'cs-thumb' });
  const num = h('input', { class: 'cs-num', type: 'number', min: 0, max });
  track.append(thumb);
  const el = h('div', { class: 'cslider' }, h('span', { class: 'cs-label' }, label), track, num);
  let v = 0;
  const pos = () => { thumb.style.left = `${(v / max) * 100}%`; if (document.activeElement !== num) num.value = Math.round(v); };
  track.addEventListener('pointerdown', (e) => {
    track.setPointerCapture(e.pointerId);
    const r = track.getBoundingClientRect();
    const go = (ev) => { v = clamp((ev.clientX - r.left) / r.width) * max; pos(); onInput(v); };
    go(e);
    const mv = (ev) => go(ev), up = () => { track.removeEventListener('pointermove', mv); track.removeEventListener('pointerup', up); };
    track.addEventListener('pointermove', mv); track.addEventListener('pointerup', up);
  });
  num.addEventListener('keydown', (e) => e.stopPropagation());
  num.addEventListener('change', () => { v = clamp(+num.value || 0, 0, max); pos(); onInput(v); });
  el.set = (x, grad) => { v = x; pos(); if (grad) track.style.background = grad; };
  return el;
}

export function buildColors(app) {
  const cm = app.colors;
  const root = h('div', { class: 'colors' });
  // --- wheel ---
  const S = 220;
  const wheel = makeCanvas(S * 2, S * 2);
  wheel.className = 'cwheel';
  const wx = wheel.getContext('2d');
  const ringOuter = S - 4, ringInner = S - 34, sq = Math.floor(ringInner * 1.38);
  const ringImg = (() => {
    const c = makeCanvas(S * 2, S * 2), x = c.getContext('2d'), img = x.createImageData(S * 2, S * 2), d = img.data;
    for (let j = 0; j < S * 2; j++) for (let i = 0; i < S * 2; i++) {
      const dx = i - S, dy = j - S, r = Math.hypot(dx, dy);
      if (r < ringInner - 1 || r > ringOuter + 1) continue;
      const a = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
      const c2 = hsvToRgb(a, 1, 1), k = (j * S * 2 + i) * 4;
      const aa = clamp(Math.min(r - ringInner + 1, ringOuter + 1 - r));
      d[k] = c2.r; d[k + 1] = c2.g; d[k + 2] = c2.b; d[k + 3] = aa * 255;
    }
    x.putImageData(img, 0, 0);
    return c;
  })();
  const drawWheel = () => {
    const { h: hue, s, v } = cm.fg;
    wx.clearRect(0, 0, S * 2, S * 2);
    wx.drawImage(ringImg, 0, 0);
    const x0 = S - sq / 2, y0 = S - sq / 2;
    const base = hsvToRgb(hue, 1, 1);
    wx.fillStyle = `rgb(${base.r},${base.g},${base.b})`; wx.fillRect(x0, y0, sq, sq);
    let g = wx.createLinearGradient(x0, 0, x0 + sq, 0); g.addColorStop(0, '#fff'); g.addColorStop(1, 'rgba(255,255,255,0)');
    wx.fillStyle = g; wx.fillRect(x0, y0, sq, sq);
    g = wx.createLinearGradient(0, y0, 0, y0 + sq); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, '#000');
    wx.fillStyle = g; wx.fillRect(x0, y0, sq, sq);
    // markers
    const a = ((hue - 90) * Math.PI) / 180, rr = (ringInner + ringOuter) / 2;
    wx.lineWidth = 4; wx.strokeStyle = '#fff';
    wx.beginPath(); wx.arc(S + Math.cos(a) * rr, S + Math.sin(a) * rr, 12, 0, Math.PI * 2); wx.stroke();
    wx.lineWidth = 2; wx.strokeStyle = '#080b12'; wx.beginPath(); wx.arc(S + Math.cos(a) * rr, S + Math.sin(a) * rr, 15, 0, Math.PI * 2); wx.stroke();
    const px = x0 + s * sq, py = y0 + (1 - v) * sq;
    wx.lineWidth = 4; wx.strokeStyle = v > 0.5 && s < 0.4 ? '#080b12' : '#fff';
    wx.beginPath(); wx.arc(px, py, 10, 0, Math.PI * 2); wx.stroke();
  };
  let dragMode = null;
  const pick = (e) => {
    const r = wheel.getBoundingClientRect(), k = (S * 2) / r.width;
    const x = (e.clientX - r.left) * k, y = (e.clientY - r.top) * k;
    if (!dragMode) { const d = Math.hypot(x - S, y - S); dragMode = d >= ringInner - 6 ? 'hue' : 'sv'; }
    if (dragMode === 'hue') cm.setFG({ h: ((((Math.atan2(y - S, x - S) * 180) / Math.PI + 90) % 360) + 360) % 360 });
    else { const x0 = S - sq / 2, y0 = S - sq / 2; cm.setFG({ s: clamp((x - x0) / sq), v: clamp(1 - (y - y0) / sq) }); }
  };
  wheel.addEventListener('pointerdown', (e) => { wheel.setPointerCapture(e.pointerId); dragMode = null; pick(e); });
  wheel.addEventListener('pointermove', (e) => { if (wheel.hasPointerCapture(e.pointerId)) pick(e); });
  wheel.addEventListener('pointerup', () => { dragMode = null; cm.pushHistory(); });

  // --- fg/bg + hex ---
  const fgSw = h('button', { class: 'csw fg', title: 'Foreground' }), bgSw = h('button', { class: 'csw bg', title: 'Background (click to swap)' });
  bgSw.addEventListener('click', () => cm.swap());
  const hex = h('input', { class: 'txt hex', maxlength: 7, spellcheck: false });
  hex.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') hex.blur(); });
  hex.addEventListener('change', () => { const v = hex.value.startsWith('#') ? hex.value : '#' + hex.value; if (hexToRgb(v)) { cm.setFG({ hex: v }); cm.pushHistory(); } else hex.value = cm.fgHex; });
  const pickBtn = iconButton('eyedropper', 'Eyedropper (I) · hold Alt while painting', () => app.setTool('eyedropper'));
  const swapBtn = iconButton('swap', 'Swap (X)', () => cm.swap());
  const top = h('div', { class: 'c-top' }, h('div', { class: 'c-sw' }, bgSw, fgSw), hex, pickBtn, swapBtn);

  // --- sliders ---
  const mode = { v: 'hsv' };
  const tabs = h('div', { class: 'seg' }, ...['hsv', 'rgb'].map((m) => { const b = h('button', { class: 'seg-btn' + (m === mode.v ? ' on' : '') }, m.toUpperCase()); b.addEventListener('click', () => { mode.v = m; tabs.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.textContent.toLowerCase() === m)); sliders(); }); return b; }));
  const sH = colorSlider('H', 360, (v) => cm.setFG({ h: v }, 'slider'));
  const sS = colorSlider('S', 100, (v) => cm.setFG({ s: v / 100 }, 'slider'));
  const sV = colorSlider('V', 100, (v) => cm.setFG({ v: v / 100 }, 'slider'));
  const rgbSet = (k) => (v) => { const c = cm.fgRGB; c[k] = v; cm.setFG({ r: c.r, g: c.g, b: c.b }, 'slider'); };
  const sR = colorSlider('R', 255, rgbSet('r')), sG = colorSlider('G', 255, rgbSet('g')), sB = colorSlider('B', 255, rgbSet('b'));
  const sA = colorSlider('A', 100, (v) => cm.setFG({ a: v / 100 }, 'slider'));
  const slWrap = h('div', { class: 'c-sliders' });
  const sliders = () => { slWrap.innerHTML = ''; slWrap.append(...(mode.v === 'hsv' ? [sH, sS, sV] : [sR, sG, sB]), sA); sync(); };

  // --- history & palettes ---
  const histEl = h('div', { class: 'swatches hist' });
  const palSel = h('select', { class: 'sel' });
  palSel.addEventListener('keydown', (e) => e.stopPropagation());
  let palIdx = 0;
  palSel.addEventListener('change', () => { palIdx = +palSel.value; renderPal(); });
  const palEl = h('div', { class: 'swatches' });
  const palBar = h('div', { class: 'pal-bar' }, palSel,
    iconButton('plus', 'Add current color to palette', () => cm.addToPalette(palIdx)),
    iconButton('folderPlus', 'New palette', async () => { const n = await app.ui.dialogs.prompt('New palette', 'Name', 'Palette ' + (cm.palettes.length + 1)); if (n) { cm.newPalette(n); palIdx = cm.palettes.length - 1; renderPal(); } }),
    iconButton('trash', 'Delete palette', async () => { if (cm.palettes.length <= 1) return; if ((await app.ui.dialogs.confirm('Delete palette', `Delete “${cm.palettes[palIdx].name}”?`, [{ id: 'y', label: 'Delete', kind: 'danger' }, { id: 'n', label: 'Cancel' }])) === 'y') { cm.deletePalette(palIdx); palIdx = 0; renderPal(); } }));
  const sw = (hexc, onRemove) => {
    const b = h('button', { class: 'swatch', style: { background: hexc }, title: hexc + (onRemove ? ' · right-click to remove' : '') });
    b.addEventListener('click', () => cm.setFG({ hex: hexc }));
    if (onRemove) b.addEventListener('contextmenu', (e) => { e.preventDefault(); onRemove(); });
    return b;
  };
  const renderHist = () => { histEl.innerHTML = ''; if (!cm.history.length) histEl.append(h('span', { class: 'hint' }, 'Used colors appear here')); cm.history.forEach((c) => histEl.append(sw(c))); };
  const renderPal = () => {
    palSel.innerHTML = '';
    cm.palettes.forEach((p, i) => palSel.append(h('option', { value: i }, p.name)));
    palIdx = Math.min(palIdx, cm.palettes.length - 1); palSel.value = palIdx;
    palEl.innerHTML = '';
    (cm.palettes[palIdx]?.colors || []).forEach((c) => palEl.append(sw(c, () => cm.removeFromPalette(palIdx, c))));
  };

  // --- gradient editor ---
  const gradBar = makeCanvas(600, 40); gradBar.className = 'grad-bar';
  const stopsEl = h('div', { class: 'grad-stops' });
  let selStop = 0;
  const gradWrap = h('div', { class: 'grad-wrap' }, gradBar, stopsEl);
  const drawGrad = () => {
    const x = gradBar.getContext('2d'), W = gradBar.width, H = gradBar.height;
    x.clearRect(0, 0, W, H);
    for (let i = 0; i < W; i += 10) for (let j = 0; j < H; j += 10) { x.fillStyle = ((i + j) / 10) % 2 ? '#2b3d52' : '#1a2636'; x.fillRect(i, j, 10, 10); }
    for (let i = 0; i < W; i++) { const c = sampleGradient(cm.gradient, i / (W - 1)); x.fillStyle = `rgba(${c.r | 0},${c.g | 0},${c.b | 0},${c.a})`; x.fillRect(i, 0, 1, H); }
    stopsEl.innerHTML = '';
    cm.gradient.forEach((s, i) => {
      const st = h('div', { class: 'gstop' + (i === selStop ? ' on' : ''), style: { left: `${s.pos * 100}%`, '--c': s.color } });
      st.addEventListener('pointerdown', (e) => {
        e.stopPropagation(); selStop = i; st.setPointerCapture(e.pointerId);
        const r = stopsEl.getBoundingClientRect();
        const mv = (ev) => { const g = cm.gradient.map((x) => ({ ...x })); g[i].pos = clamp((ev.clientX - r.left) / r.width); cm.setGradient(g); };
        const up = () => { st.removeEventListener('pointermove', mv); st.removeEventListener('pointerup', up); };
        st.addEventListener('pointermove', mv); st.addEventListener('pointerup', up);
        drawGrad();
      });
      stopsEl.append(st);
    });
  };
  gradBar.addEventListener('click', (e) => {
    const r = gradBar.getBoundingClientRect(), t = clamp((e.clientX - r.left) / r.width);
    const g = [...cm.gradient.map((x) => ({ ...x })), { pos: t, color: cm.fgHex, alpha: cm.fg.a }];
    selStop = g.length - 1; cm.setGradient(g);
  });
  const gradPresets = select({ options: cm.gradientPresets.map((g, i) => ({ value: i, label: `Preset ${i + 1}` })), value: '', onChange: (v) => { selStop = 0; cm.setGradient(structuredClone(cm.gradientPresets[+v])); } });
  const gradActions = h('div', { class: 'grad-actions' },
    button({ label: 'Stop = FG', title: 'Set the selected stop to the foreground color', onClick: () => { const g = cm.gradient.map((x) => ({ ...x })); if (g[selStop]) { g[selStop].color = cm.fgHex; g[selStop].alpha = cm.fg.a; cm.setGradient(g); } } }),
    button({ label: 'Remove stop', onClick: () => { if (cm.gradient.length <= 2) return; const g = cm.gradient.filter((_, i) => i !== selStop); selStop = 0; cm.setGradient(g); } }),
    button({ label: 'Reverse', onClick: () => cm.setGradient(cm.gradient.map((s) => ({ ...s, pos: 1 - s.pos }))) }),
    gradPresets);
  cm.on('gradient', drawGrad);

  const sec = (t, ...k) => h('div', { class: 'c-sec' }, h('div', { class: 'c-sec-title' }, t), ...k);
  root.append(wheel, top, tabs, slWrap, sec('History', histEl), sec('Palettes', palBar, palEl), sec('Gradient editor', gradWrap, gradActions));

  const sync = () => {
    const { h: H, s, v, a } = cm.fg, c = cm.fgRGB;
    const hx = cm.fgHex;
    fgSw.style.background = hx; bgSw.style.background = cm.bgHex;
    if (document.activeElement !== hex) hex.value = hx.toUpperCase();
    const rgbStr = (o) => `rgb(${o.r | 0},${o.g | 0},${o.b | 0})`;
    sH.set(H, 'linear-gradient(90deg,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)');
    sS.set(s * 100, `linear-gradient(90deg,${rgbStr(hsvToRgb(H, 0, v))},${rgbStr(hsvToRgb(H, 1, v))})`);
    sV.set(v * 100, `linear-gradient(90deg,#000,${rgbStr(hsvToRgb(H, s, 1))})`);
    sR.set(c.r, `linear-gradient(90deg,rgb(0,${c.g | 0},${c.b | 0}),rgb(255,${c.g | 0},${c.b | 0}))`);
    sG.set(c.g, `linear-gradient(90deg,rgb(${c.r | 0},0,${c.b | 0}),rgb(${c.r | 0},255,${c.b | 0}))`);
    sB.set(c.b, `linear-gradient(90deg,rgb(${c.r | 0},${c.g | 0},0),rgb(${c.r | 0},${c.g | 0},255))`);
    sA.set(a * 100, `linear-gradient(90deg,transparent,${hx}), repeating-conic-gradient(#2b3d52 0 25%, #1a2636 0 50%) 0 0/10px 10px`);
    drawWheel();
  };
  cm.on('change', sync); cm.on('history', renderHist); cm.on('palettes', renderPal);
  sliders(); renderHist(); renderPal(); drawGrad();
  void rgbToHex;
  return root;
}
