// Shared math, color and DOM helpers.

export const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const dist = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);
export const uid = (() => { let n = Date.now() % 100000; return (p = 'id') => `${p}${(++n).toString(36)}${Math.random().toString(36).slice(2, 6)}`; })();

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- color ----------
export function hsvToRgb(h, s, v) {
  h = ((h % 360) + 360) % 360 / 60;
  const i = Math.floor(h), f = h - i;
  const p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f));
  const m = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6];
  return { r: m[0] * 255, g: m[1] * 255, b: m[2] * 255 };
}
export function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  return { h, s: max ? d / max : 0, v: max };
}
export const toHex2 = (n) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0');
export const rgbToHex = (r, g, b) => `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`;
export function hexToRgb(hex) {
  let h = String(hex).trim().replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  const n = parseInt(h, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
export const rgba = (c, a = 1) => `rgba(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)},${a})`;

// ---------- rect helpers ----------
export const emptyRect = () => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
export function growRect(r, x, y, pad = 0) {
  if (x - pad < r.x0) r.x0 = x - pad; if (y - pad < r.y0) r.y0 = y - pad;
  if (x + pad > r.x1) r.x1 = x + pad; if (y + pad > r.y1) r.y1 = y + pad;
  return r;
}
export function unionRect(a, b) {
  if (!b || b.x0 > b.x1) return a;
  a.x0 = Math.min(a.x0, b.x0); a.y0 = Math.min(a.y0, b.y0);
  a.x1 = Math.max(a.x1, b.x1); a.y1 = Math.max(a.y1, b.y1); return a;
}
export function clipRect(r, w, h) {
  const x = Math.max(0, Math.floor(r.x0)), y = Math.max(0, Math.floor(r.y0));
  const x2 = Math.min(w, Math.ceil(r.x1)), y2 = Math.min(h, Math.ceil(r.y1));
  if (x2 <= x || y2 <= y) return null;
  return { x, y, w: x2 - x, h: y2 - y };
}

// ---------- canvas ----------
export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, w | 0); c.height = Math.max(1, h | 0);
  return c;
}
export function ctx2d(c, readFrequently = false) {
  return c.getContext('2d', readFrequently ? { willReadFrequently: true } : undefined);
}
export function cloneCanvas(src) {
  const c = makeCanvas(src.width, src.height);
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}
export function canvasToBlob(c, type = 'image/png', q) {
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('encode failed'))), type, q));
}
export function blobToImage(blob) {
  return createImageBitmap(blob);
}

// ---------- DOM ----------
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

export function debounce(fn, ms) {
  let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}
export function fmtNum(v, d = 1) {
  return Number(v).toFixed(d).replace(/\.0+$/, (m) => (d ? '.0' : ''));
}
export function isTypingTarget(el) {
  if (!el) return false;
  const t = el.tagName;
  if (t === 'TEXTAREA' || el.isContentEditable) return true;
  if (t === 'INPUT') {
    const type = (el.type || 'text').toLowerCase();
    return !['range', 'checkbox', 'radio', 'button', 'color'].includes(type);
  }
  if (t === 'SELECT') return true;
  return false;
}
