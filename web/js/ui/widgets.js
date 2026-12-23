// Reusable instrument-style controls.
import { h, clamp } from '../core/util.js';
import { icon } from './icons.js';

const fmt = (v, step) => {
  const d = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  return Number(v).toFixed(d);
};

// Slider with label, live value, drag anywhere, wheel, double-click reset, click-to-type.
export function slider({ label, min = 0, max = 100, step = 1, value = 0, unit = '', def, curve = 1, onInput, onChange, compact = false, title }) {
  let v = value;
  const fill = h('div', { class: 'sl-fill' });
  const thumb = h('div', { class: 'sl-thumb' });
  const track = h('div', { class: 'sl-track' }, fill, thumb);
  const val = h('span', { class: 'sl-val', title: 'Click to type a value' });
  const el = h('div', { class: 'slider' + (compact ? ' compact' : ''), title: title || '' }, h('div', { class: 'sl-head' }, h('span', { class: 'sl-label' }, label), val), track);
  const toT = (x) => Math.pow((x - min) / (max - min), 1 / curve);
  const fromT = (t) => min + Math.pow(clamp(t), curve) * (max - min);
  const snap = (x) => clamp(Math.round(x / step) * step, min, max);
  const paint = () => {
    const t = clamp(toT(v));
    fill.style.transform = `scaleX(${t})`;
    thumb.style.left = `${t * 100}%`;
    val.textContent = fmt(v, step) + unit;
  };
  const set = (x, fire = 'input') => {
    x = snap(x);
    if (x === v && fire !== 'change') { paint(); return; }
    v = x; paint();
    if (fire === 'input') onInput?.(v);
    if (fire === 'change') onChange?.(v);
  };
  let drag = null;
  track.addEventListener('pointerdown', (e) => {
    track.setPointerCapture(e.pointerId);
    const r = track.getBoundingClientRect();
    drag = { r, fine: e.shiftKey };
    set(fromT((e.clientX - r.left) / r.width));
    el.classList.add('active');
  });
  track.addEventListener('pointermove', (e) => { if (drag) set(fromT((e.clientX - drag.r.left) / drag.r.width)); });
  const end = () => { if (drag) { drag = null; el.classList.remove('active'); onChange?.(v); } };
  track.addEventListener('pointerup', end); track.addEventListener('pointercancel', end);
  el.addEventListener('wheel', (e) => { e.preventDefault(); set(v + (e.deltaY < 0 ? step : -step) * (e.shiftKey ? 10 : 1)); onChange?.(v); }, { passive: false });
  track.addEventListener('dblclick', () => { if (def != null) { set(def); onChange?.(v); } });
  val.addEventListener('click', () => {
    const inp = h('input', { class: 'sl-input', value: fmt(v, step) });
    val.replaceWith(inp); inp.focus(); inp.select();
    const done = (ok) => { if (ok) { const n = parseFloat(inp.value); if (!isNaN(n)) { set(n); onChange?.(v); } } inp.replaceWith(val); };
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); });
    inp.addEventListener('blur', () => done(true));
  });
  paint();
  el.set = (x) => { v = clamp(x, min, max); paint(); };
  el.get = () => v;
  return el;
}

export function toggle({ label, value = false, onChange, title }) {
  const box = h('span', { class: 'tg-box' });
  const el = h('label', { class: 'toggle' + (value ? ' on' : ''), title: title || '' }, box, h('span', {}, label));
  el.addEventListener('click', (e) => { e.preventDefault(); value = !value; el.classList.toggle('on', value); onChange?.(value); });
  el.set = (x) => { value = !!x; el.classList.toggle('on', value); };
  return el;
}

export function select({ label, options, value, onChange, title, cls = '' }) {
  const s = h('select', { class: 'sel ' + cls, title: title || '' }, options.map((o) => (o.group ? h('optgroup', { label: o.group }, o.options.map((x) => h('option', { value: x.value }, x.label))) : h('option', { value: o.value }, o.label))));
  s.value = value;
  s.addEventListener('change', () => onChange?.(s.value));
  s.addEventListener('keydown', (e) => e.stopPropagation());
  if (!label) return s;
  const el = h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), s);
  el.set = (x) => { s.value = x; };
  el.select = s;
  return el;
}

export function segmented({ options, value, onChange, cls = '' }) {
  const el = h('div', { class: 'seg ' + cls });
  const btns = options.map((o) => {
    const b = h('button', { class: 'seg-btn' + (o.value === value ? ' on' : ''), title: o.title || o.label, html: o.icon ? icon(o.icon) + (o.text ? `<span>${o.text}</span>` : '') : o.label });
    b.addEventListener('click', () => { value = o.value; btns.forEach((x, i) => x.classList.toggle('on', options[i].value === value)); onChange?.(value); });
    return b;
  });
  el.append(...btns);
  el.set = (v) => { value = v; btns.forEach((x, i) => x.classList.toggle('on', options[i].value === v)); };
  return el;
}

export function button({ label, iconName, onClick, kind = '', title, disabled }) {
  const b = h('button', { class: `btn ${kind}`, title: title || label || '', html: (iconName ? icon(iconName) : '') + (label ? `<span>${label}</span>` : '') });
  if (disabled) b.disabled = true;
  b.addEventListener('click', (e) => onClick?.(e));
  return b;
}
export function iconButton(iconName, title, onClick, cls = '') {
  const b = h('button', { class: `ibtn ${cls}`, title, html: icon(iconName) });
  b.addEventListener('click', (e) => { e.stopPropagation(); onClick?.(e); });
  return b;
}

export function textInput({ value = '', placeholder = '', onInput, onChange, cls = '' }) {
  const i = h('input', { class: 'txt ' + cls, value, placeholder });
  i.addEventListener('input', () => onInput?.(i.value));
  i.addEventListener('change', () => onChange?.(i.value));
  i.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') i.blur(); });
  return i;
}

export function colorInput({ value = '#000000', onInput, title }) {
  const i = h('input', { type: 'color', class: 'colorin', value, title: title || 'Color' });
  i.addEventListener('input', () => onInput?.(i.value));
  return i;
}

export function group(title, kids, { open = true, tag } = {}) {
  const body = h('div', { class: 'grp-body' }, kids);
  const head = h('button', { class: 'grp-head', html: `${icon('chevron', 'grp-chev')}<span>${title}</span>${tag ? `<em>${tag}</em>` : ''}` });
  const el = h('section', { class: 'grp' + (open ? ' open' : '') }, head, body);
  head.addEventListener('click', () => el.classList.toggle('open'));
  return el;
}
