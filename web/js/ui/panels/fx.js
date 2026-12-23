// FX workspace panel: searchable library with real rendered previews,
// categories, parameter controls, before/after, apply / cancel / reset.
import { h, clamp, makeCanvas } from '../../core/util.js';
import { slider, toggle, button, colorInput, segmented, select } from '../widgets.js';
import { EFFECTS, FX_CATEGORIES, evalCurve, sampleGradient } from '../../engine/fx.js';
import { icon } from '../icons.js';

export function buildFX(app, { panel }) {
  const s = app.fxSession;
  const root = h('div', { class: 'fx' });
  const search = h('input', { class: 'txt fx-search', placeholder: 'Search effects…' });
  search.addEventListener('keydown', (e) => e.stopPropagation());
  let cat = 'All';
  const cats = segmented({ options: ['All', ...FX_CATEGORIES].map((c) => ({ value: c, label: c })), value: 'All', cls: 'fx-cats', onChange: (v) => { cat = v; renderLib(); } });
  const lib = h('div', { class: 'fx-lib' });
  const cfg = h('div', { class: 'fx-cfg' });
  root.append(h('div', { class: 'fx-searchrow', html: icon('search') }, search), cats, lib, cfg);
  const thumbs = new Map();
  let thumbsStarted = false;
  search.addEventListener('input', () => renderLib());

  const renderLib = () => {
    lib.innerHTML = '';
    const q = search.value.trim().toLowerCase();
    const list = EFFECTS.filter((e) => (cat === 'All' || e.cat === cat) && (!q || e.name.toLowerCase().includes(q) || e.cat.toLowerCase().includes(q)));
    if (!list.length) lib.append(h('div', { class: 'empty' }, 'No effects match'));
    for (const e of list) {
      const th = h('div', { class: 'fx-thumb' });
      if (thumbs.has(e.id)) th.append(thumbs.get(e.id)); else th.classList.add('loading');
      const card = h('button', { class: 'fx-card' + (s.active && s.effect.id === e.id ? ' on' : ''), 'data-id': e.id }, th, h('span', {}, e.name), h('em', {}, e.cat));
      card.addEventListener('click', () => { if (s.start(e.id)) panel.querySelector('.fx-cfg')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
      lib.append(card);
    }
  };
  const startThumbs = () => {
    if (thumbsStarted) return;
    thumbsStarted = true;
    s.thumbnails((id, c) => {
      c.className = 'fx-thumb-c';
      thumbs.set(id, c);
      const card = lib.querySelector(`.fx-card[data-id="${id}"] .fx-thumb`);
      if (card) { card.classList.remove('loading'); card.innerHTML = ''; card.append(c.cloneNode ? cloneCanvas(c) : c); }
    });
  };
  const cloneCanvas = (c) => { const k = makeCanvas(c.width, c.height); k.className = c.className; k.getContext('2d').drawImage(c, 0, 0); return k; };

  let paramOffs = [];
  const renderCfg = () => {
    paramOffs.forEach((off) => off()); paramOffs = [];
    cfg.innerHTML = '';
    lib.querySelectorAll('.fx-card').forEach((c) => c.classList.toggle('on', s.active && c.dataset.id === s.effect.id));
    cfg.classList.toggle('on', s.active);
    if (!s.active) return;
    const e = s.effect;
    const controls = e.params.map((p) => paramControl(p));
    const compare = h('button', { class: 'btn', title: 'Press and hold to see the original' }, 'Hold: before');
    compare.addEventListener('pointerdown', () => { s.setCompare(true); compare.classList.add('on'); });
    const rel = () => { s.setCompare(false); compare.classList.remove('on'); };
    compare.addEventListener('pointerup', rel); compare.addEventListener('pointerleave', rel);
    const split = toggle({ label: 'Split view', value: !!s.split, onChange: (v) => s.setSplit(v) });
    let output = 'replace';
    const out = segmented({ options: [{ value: 'replace', label: 'Apply to layer' }, { value: 'new', label: 'As new layer' }], value: output, onChange: (v) => { output = v; } });
    const hasPoint = e.params.some((p) => p.type === 'point');
    cfg.append(
      h('div', { class: 'fx-cfg-head' }, h('span', { class: 'fx-live' }, 'LIVE PREVIEW'), h('b', {}, e.name), h('em', {}, `${e.cat} · ${app.doc.active?.name || ''}${app.doc.selection ? ' · in selection' : ''}`)),
      h('div', { class: 'fx-params' }, controls),
      hasPoint ? h('div', { class: 'hint' }, 'Click or drag on the canvas to position the center') : null,
      h('div', { class: 'fx-compare' }, compare, split),
      out,
      h('div', { class: 'fx-actions' },
        button({ label: 'Reset', onClick: () => { s.reset(); } }),
        button({ label: 'Cancel', title: 'Esc', onClick: () => s.cancel() }),
        button({ label: 'Apply', kind: 'primary', iconName: 'apply', onClick: () => s.apply(output === 'new') })));
  };
  const paramControl = (p) => {
    const v = s.params[p.id];
    if (p.type === 'range') return slider({ label: p.label, min: p.min, max: p.max, step: p.step, value: v, unit: p.unit, def: p.default, onInput: (x) => s.setParam(p.id, x) });
    if (p.type === 'bool') return toggle({ label: p.label, value: v, onChange: (x) => s.setParam(p.id, x) });
    if (p.type === 'color') return h('label', { class: 'field inline' }, h('span', { class: 'field-label' }, p.label), colorInput({ value: v, onInput: (x) => s.setParam(p.id, x) }), button({ label: 'Use FG', onClick: () => { s.setParam(p.id, app.colors.fgHex); renderCfg(); } }));
    if (p.type === 'point') {
      const sx = slider({ label: `${p.label} X`, min: 0, max: 100, value: v[0] * 100, unit: '%', onInput: (x) => s.setParam(p.id, [x / 100, s.params[p.id][1]]) });
      const sy = slider({ label: `${p.label} Y`, min: 0, max: 100, value: v[1] * 100, unit: '%', onInput: (y) => s.setParam(p.id, [s.params[p.id][0], y / 100]) });
      const off = s.on('param', (id) => { if (id === p.id) { sx.set(s.params[p.id][0] * 100); sy.set(s.params[p.id][1] * 100); } });
      const wrap = h('div', {}, sx, sy); paramOffs.push(off);
      return wrap;
    }
    if (p.type === 'curve') return curveEditor(p);
    if (p.type === 'gradient') return gradientParam(p);
    return h('span');
  };
  const curveEditor = (p) => {
    let ch = 'rgb';
    const cv = makeCanvas(440, 300); cv.className = 'curve';
    const tabs = segmented({ options: [{ value: 'rgb', label: 'RGB' }, { value: 'r', label: 'R' }, { value: 'g', label: 'G' }, { value: 'b', label: 'B' }], value: ch, onChange: (v) => { ch = v; draw(); } });
    const color = { rgb: '#eaf4ff', r: '#ff6b6b', g: '#5be38f', b: '#5ba8ff' };
    const draw = () => {
      const x = cv.getContext('2d'), W = cv.width, H = cv.height;
      x.clearRect(0, 0, W, H); x.fillStyle = '#0a0f18'; x.fillRect(0, 0, W, H);
      x.strokeStyle = '#1e2c3d'; x.lineWidth = 1;
      for (let i = 1; i < 4; i++) { x.beginPath(); x.moveTo((W * i) / 4, 0); x.lineTo((W * i) / 4, H); x.moveTo(0, (H * i) / 4); x.lineTo(W, (H * i) / 4); x.stroke(); }
      x.strokeStyle = '#26384b'; x.beginPath(); x.moveTo(0, H); x.lineTo(W, 0); x.stroke();
      const curve = s.params[p.id];
      for (const k of ['rgb', 'r', 'g', 'b']) {
        if (k !== ch && curve[k].length === 2 && curve[k][0][1] === 0 && curve[k][1][1] === 1) continue;
        x.strokeStyle = color[k]; x.globalAlpha = k === ch ? 1 : 0.35; x.lineWidth = k === ch ? 2 : 1.2;
        x.beginPath(); for (let i = 0; i <= W; i += 2) { const y = evalCurve(curve[k], i / W); i ? x.lineTo(i, H - y * H) : x.moveTo(i, H - y * H); } x.stroke();
      }
      x.globalAlpha = 1;
      for (const [px, py] of curve[ch]) { x.fillStyle = '#080b12'; x.strokeStyle = color[ch]; x.lineWidth = 2; x.beginPath(); x.arc(px * W, H - py * H, 6, 0, Math.PI * 2); x.fill(); x.stroke(); }
    };
    cv.addEventListener('pointerdown', (e) => {
      cv.setPointerCapture(e.pointerId);
      const r = cv.getBoundingClientRect();
      const toP = (ev) => [clamp((ev.clientX - r.left) / r.width), clamp(1 - (ev.clientY - r.top) / r.height)];
      const curve = structuredClone(s.params[p.id]);
      const pts = curve[ch];
      const [qx, qy] = toP(e);
      let idx = pts.findIndex(([a, b]) => Math.hypot(a - qx, b - qy) < 0.05);
      if (idx < 0) { pts.push([qx, qy]); pts.sort((a, b) => a[0] - b[0]); idx = pts.findIndex((pp) => pp[0] === qx && pp[1] === qy); }
      s.setParam(p.id, curve); draw();
      const mv = (ev) => {
        const [nx, ny] = toP(ev);
        const c2 = structuredClone(s.params[p.id]), pp = c2[ch];
        const lo = idx > 0 ? pp[idx - 1][0] + 0.01 : 0, hi = idx < pp.length - 1 ? pp[idx + 1][0] - 0.01 : 1;
        const out = (ny < -0.08 || ny > 1.08) && idx > 0 && idx < pp.length - 1;
        pp[idx] = [clamp(nx, lo, hi), clamp(ny)];
        if (Math.abs((ev.clientY - r.top) / r.height - 0.5) > 0.62 && idx > 0 && idx < pp.length - 1) { pp.splice(idx, 1); idx = -1; }
        void out;
        s.setParam(p.id, c2); draw();
        if (idx < 0) { cv.removeEventListener('pointermove', mv); }
      };
      const up = () => { cv.removeEventListener('pointermove', mv); cv.removeEventListener('pointerup', up); };
      cv.addEventListener('pointermove', mv); cv.addEventListener('pointerup', up);
    });
    cv.addEventListener('dblclick', (e) => {
      const r = cv.getBoundingClientRect(), qx = (e.clientX - r.left) / r.width, qy = 1 - (e.clientY - r.top) / r.height;
      const c2 = structuredClone(s.params[p.id]), pp = c2[ch];
      const i = pp.findIndex(([a, b]) => Math.hypot(a - qx, b - qy) < 0.05);
      if (i > 0 && i < pp.length - 1) { pp.splice(i, 1); s.setParam(p.id, c2); draw(); }
    });
    draw();
    return h('div', { class: 'curve-wrap' }, tabs, cv, h('div', { class: 'hint' }, 'Click to add · drag points · double-click to remove'));
  };
  const gradientParam = (p) => {
    const bar = makeCanvas(400, 24); bar.className = 'grad-bar small';
    const draw = () => { const x = bar.getContext('2d'); for (let i = 0; i < bar.width; i++) { const c = sampleGradient(s.params[p.id], i / (bar.width - 1)); x.fillStyle = `rgb(${c.r | 0},${c.g | 0},${c.b | 0})`; x.fillRect(i, 0, 1, bar.height); } };
    draw();
    const presets = [
      [{ pos: 0, color: '#0d1320' }, { pos: 0.45, color: '#8b78ff' }, { pos: 0.8, color: '#54d9ff' }, { pos: 1, color: '#f3fbff' }],
      [{ pos: 0, color: '#1b0b2e' }, { pos: 0.5, color: '#d7385e' }, { pos: 1, color: '#ffd166' }],
      [{ pos: 0, color: '#04293a' }, { pos: 0.5, color: '#2a9d8f' }, { pos: 1, color: '#e9f5db' }],
      [{ pos: 0, color: '#000000' }, { pos: 1, color: '#ffffff' }],
    ];
    return h('div', { class: 'field' }, h('span', { class: 'field-label' }, p.label), bar,
      h('div', { class: 'grad-actions' },
        select({ options: presets.map((_, i) => ({ value: i, label: `Map ${i + 1}` })), value: 0, onChange: (v) => { s.setParam(p.id, presets[+v]); draw(); } }),
        button({ label: 'Use Colors gradient', onClick: () => { s.setParam(p.id, structuredClone(app.colors.gradient)); draw(); } })));
  };

  s.on('change', renderCfg);
  app.on('panel', (id) => { if (id === 'fx' && !panel.classList.contains('collapsed')) startThumbs(); });
  if (!panel.classList.contains('collapsed')) setTimeout(startThumbs, 1500);
  renderLib(); renderCfg();
  return root;
}
