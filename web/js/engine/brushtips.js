// Brush tip shapes, canvas textures and the built-in preset library.
import { makeCanvas, mulberry32, clamp } from '../core/util.js';

const TIP = 256;
const tipCache = new Map();
const customTips = new Map(); // id -> canvas (white RGB, alpha = shape)

function alphaTip(fn, seed = 7, size = TIP) {
  const c = makeCanvas(size, size), x = c.getContext('2d');
  const img = x.createImageData(size, size), d = img.data;
  const rnd = mulberry32(seed);
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const u = (i + 0.5) / size * 2 - 1, v = (j + 0.5) / size * 2 - 1;
    const a = clamp(fn(u, v, rnd, i, j));
    const k = (j * size + i) * 4;
    d[k] = d[k + 1] = d[k + 2] = 255; d[k + 3] = a * 255;
  }
  x.putImageData(img, 0, 0);
  return c;
}
const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };

// value noise used by several tips & textures (tileable over `period`)
function valueNoise(period, seed) {
  const r = mulberry32(seed), g = new Float32Array(period * period).map(() => r());
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const at = (a, b) => g[(((b % period) + period) % period) * period + (((a % period) + period) % period)];
    const sx = xf * xf * (3 - 2 * xf), sy = yf * yf * (3 - 2 * yf);
    const a = at(xi, yi) + (at(xi + 1, yi) - at(xi, yi)) * sx;
    const b = at(xi, yi + 1) + (at(xi + 1, yi + 1) - at(xi, yi + 1)) * sx;
    return a + (b - a) * sy;
  };
}

const GENERATORS = {
  round: (hard) => alphaTip((u, v) => { const r = Math.hypot(u, v); return 1 - smooth(Math.min(hard, 0.985), 1, r); }),
  trapezoid: (hard) => alphaTip((u, v) => { const r = Math.hypot(u, v); return r >= 1 ? 0 : r <= hard ? 1 : (1 - r) / (1 - hard); }),
  gauss: () => alphaTip((u, v) => { const r2 = u * u + v * v; return r2 >= 1 ? 0 : Math.exp(-r2 * 4.5) * (1 - r2); }),
  pencil: (hard) => {
    const n = valueNoise(64, 3);
    return alphaTip((u, v, rnd, i, j) => {
      const r = Math.hypot(u, v); if (r > 1) return 0;
      const base = 1 - smooth(hard * 0.7, 1, r);
      const grain = 0.45 + 0.55 * n(i / 3, j / 3);
      return base * (rnd() < 0.82 ? grain : grain * 0.25);
    }, 11);
  },
  bristle: () => {
    const c = makeCanvas(TIP, TIP), x = c.getContext('2d'), r = mulberry32(5);
    x.fillStyle = '#fff';
    for (let k = 0; k < 140; k++) {
      const a = r() * Math.PI * 2, d = Math.sqrt(r()) * 0.9;
      const px = TIP / 2 + Math.cos(a) * d * TIP / 2, py = TIP / 2 + Math.sin(a) * d * TIP / 2;
      x.globalAlpha = 0.25 + r() * 0.55;
      x.beginPath(); x.ellipse(px, py, 3 + r() * 7, 2 + r() * 4, 0, 0, Math.PI * 2); x.fill();
    }
    return c;
  },
  charcoal: () => {
    const n = valueNoise(32, 9), n2 = valueNoise(128, 2);
    return alphaTip((u, v, rnd, i, j) => {
      const r = Math.hypot(u, v * 1.15) + (n(i / 10, j / 10) - 0.5) * 0.45;
      if (r > 1) return 0;
      const streak = 0.5 + 0.5 * n2(i / 1.5, j / 16);
      return (1 - smooth(0.4, 1, r)) * streak * (rnd() < 0.9 ? 1 : 0.2);
    }, 4);
  },
  chalk: () => {
    const n = valueNoise(48, 21);
    return alphaTip((u, v, rnd, i, j) => {
      const r = Math.hypot(u, v); if (r > 1) return 0;
      const g = n(i / 5, j / 5);
      return (1 - smooth(0.75, 1, r)) * (g > 0.42 ? 0.95 : g * 0.6) * (rnd() < 0.93 ? 1 : 0);
    }, 6);
  },
  spray: () => {
    const c = makeCanvas(TIP, TIP), x = c.getContext('2d'), r = mulberry32(17);
    x.fillStyle = '#fff';
    for (let k = 0; k < 420; k++) {
      const a = r() * Math.PI * 2, d = Math.min(1, Math.abs((r() + r() + r()) / 1.5 - 1)) * 0.95;
      x.globalAlpha = 0.5 + r() * 0.5;
      x.beginPath(); x.arc(TIP / 2 + Math.cos(a) * d * TIP / 2, TIP / 2 + Math.sin(a) * d * TIP / 2, 0.8 + r() * 2.2, 0, Math.PI * 2); x.fill();
    }
    return c;
  },
  watercolor: (hard) => {
    const n = valueNoise(32, 13);
    return alphaTip((u, v, rnd, i, j) => {
      const wob = (n(i / 14, j / 14) - 0.5) * 0.18;
      const r = Math.hypot(u, v) + wob; if (r > 1) return 0;
      const rim = smooth(0.55 + hard * 0.2, 0.93, r) * 0.55;
      const body = 0.42 + 0.18 * n(i / 4, j / 4);
      return (body + rim) * (1 - smooth(0.9, 1, r));
    }, 13);
  },
  star: () => {
    const c = makeCanvas(TIP, TIP), x = c.getContext('2d');
    x.fillStyle = '#fff'; x.beginPath();
    for (let k = 0; k < 10; k++) {
      const a = -Math.PI / 2 + (k * Math.PI) / 5, rr = k % 2 ? TIP * 0.2 : TIP * 0.48;
      x.lineTo(TIP / 2 + Math.cos(a) * rr, TIP / 2 + Math.sin(a) * rr);
    }
    x.closePath(); x.fill();
    return c;
  },
  leaf: () => {
    const c = makeCanvas(TIP, TIP), x = c.getContext('2d');
    x.fillStyle = '#fff';
    x.beginPath(); x.moveTo(TIP / 2, TIP * 0.04);
    x.bezierCurveTo(TIP * 0.95, TIP * 0.35, TIP * 0.7, TIP * 0.85, TIP / 2, TIP * 0.96);
    x.bezierCurveTo(TIP * 0.3, TIP * 0.85, TIP * 0.05, TIP * 0.35, TIP / 2, TIP * 0.04); x.fill();
    x.globalCompositeOperation = 'destination-out'; x.lineWidth = 4; x.strokeStyle = '#fff';
    x.beginPath(); x.moveTo(TIP / 2, TIP * 0.12); x.lineTo(TIP / 2, TIP * 0.9); x.stroke();
    return c;
  },
  square: (hard) => alphaTip((u, v) => 1 - smooth(Math.min(hard, 0.97), 1, Math.max(Math.abs(u), Math.abs(v)))),
};

export const TIP_SHAPES = [
  { id: 'round', label: 'Round' }, { id: 'trapezoid', label: 'Trapezoid' }, { id: 'gauss', label: 'Airbrush (Gauss)' },
  { id: 'pencil', label: 'Pencil grain' }, { id: 'bristle', label: 'Bristle' }, { id: 'charcoal', label: 'Charcoal' },
  { id: 'chalk', label: 'Chalk' }, { id: 'spray', label: 'Spray' }, { id: 'watercolor', label: 'Watercolor rim' },
  { id: 'star', label: 'Star' }, { id: 'leaf', label: 'Leaf' }, { id: 'square', label: 'Square' },
];

// Returns {big: canvas(256), small: canvas(64)}
export function getTip(tip, hardness = 0.9) {
  const usesHard = ['round', 'trapezoid', 'pencil', 'watercolor', 'square'].includes(tip);
  const hq = usesHard ? Math.round(clamp(hardness) * 20) / 20 : 0;
  const key = `${tip}|${hq}`;
  let t = tipCache.get(key);
  if (t) return t;
  let big;
  if (tip.startsWith('custom:')) big = customTips.get(tip.slice(7)) || GENERATORS.round(0.9);
  else big = (GENERATORS[tip] || GENERATORS.round)(hq);
  const small = makeCanvas(64, 64);
  const sx = small.getContext('2d'); sx.imageSmoothingQuality = 'high'; sx.drawImage(big, 0, 0, 64, 64);
  t = { big, small, key };
  tipCache.set(key, t);
  return t;
}

// Import an image as a brush tip. Dark / opaque pixels become paint.
export function registerCustomTip(id, source) {
  const c = makeCanvas(TIP, TIP), x = c.getContext('2d', { willReadFrequently: true });
  const s = Math.min(TIP / source.width, TIP / source.height);
  const w = source.width * s, hgt = source.height * s;
  x.fillStyle = '#fff'; x.fillRect(0, 0, TIP, TIP);
  x.drawImage(source, (TIP - w) / 2, (TIP - hgt) / 2, w, hgt);
  const img = x.getImageData(0, 0, TIP, TIP), d = img.data;
  // detect if the image has real transparency
  const orig = makeCanvas(TIP, TIP), ox = orig.getContext('2d', { willReadFrequently: true });
  ox.drawImage(source, (TIP - w) / 2, (TIP - hgt) / 2, w, hgt);
  const od = ox.getImageData(0, 0, TIP, TIP).data;
  let transparent = false;
  for (let i = 3; i < od.length; i += 16) if (od[i] < 250) { transparent = true; break; }
  for (let i = 0; i < d.length; i += 4) {
    const lumA = 1 - (d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11) / 255;
    const a = transparent ? od[i + 3] / 255 : lumA;
    d[i] = d[i + 1] = d[i + 2] = 255; d[i + 3] = a * 255;
  }
  x.putImageData(img, 0, 0);
  customTips.set(id, c);
  for (const k of [...tipCache.keys()]) if (k.startsWith('custom:' + id)) tipCache.delete(k);
  return c;
}
export const hasCustomTip = (id) => customTips.has(id);
export const customTipDataURL = (id) => customTips.get(id)?.toDataURL('image/png');

// ---------- canvas-anchored grain textures ----------
const texCache = new Map();
export const TEXTURES = [
  { id: 'none', label: 'None' }, { id: 'paper', label: 'Paper' }, { id: 'canvas', label: 'Canvas weave' },
  { id: 'grain', label: 'Coarse grain' }, { id: 'rough', label: 'Rough' },
];
export function getTexture(id) {
  if (id === 'none') return null;
  if (texCache.has(id)) return texCache.get(id);
  const S = 256;
  const c = makeCanvas(S, S), x = c.getContext('2d');
  const img = x.createImageData(S, S), d = img.data;
  const n1 = valueNoise(64, 31), n2 = valueNoise(16, 77), n3 = valueNoise(128, 5), rnd = mulberry32(99);
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
    let g;
    if (id === 'paper') g = 0.55 * n1(i / 4, j / 4) + 0.3 * n3(i / 2, j / 2) + 0.15 * rnd();
    else if (id === 'canvas') { const a = Math.sin(i * 0.55) * 0.5 + 0.5, b = Math.sin(j * 0.55) * 0.5 + 0.5; g = ((i >> 3) + (j >> 3)) % 2 ? a : b; g = g * 0.7 + 0.3 * n1(i / 4, j / 4); }
    else if (id === 'grain') g = n3(i / 1.4, j / 1.4) * 0.6 + rnd() * 0.4;
    else g = n2(i / 16, j / 16) * 0.5 + n1(i / 3, j / 3) * 0.5;
    const k = (j * S + i) * 4;
    d[k] = d[k + 1] = d[k + 2] = 255; d[k + 3] = clamp(g) * 255;
  }
  x.putImageData(img, 0, 0);
  texCache.set(id, c);
  return c;
}

// ---------- presets ----------
export const BRUSH_DEFAULTS = {
  engine: 'normal', tip: 'round', hardness: 0.95, roundness: 1, angle: 0, rotationMode: 'fixed', rotationJitter: 0,
  size: 20, minSize: 0.2, opacity: 1, density: 1, spacing: 0.08, stabilization: 0.2,
  pressureSize: 1, pressureOpacity: 0, pressureDensity: 0, pressureGamma: 1,
  tiltSize: 0, tiltAngle: 0, velocitySize: 0,
  taperStart: 0, taperEnd: 0, taperMin: 0.05, taperOpacity: false,
  scatter: 0, count: 1, texture: 'none', textureScale: 1, textureDepth: 0.5,
  colorBlend: 0, colorLoad: 1, hueJitter: 0, satJitter: 0, valJitter: 0, jitterPerDab: true,
  strength: 0.6,
};

const P = (id, tool, name, size, props) => ({ id, tool, name, builtin: true, ...BRUSH_DEFAULTS, size, ...props });

export const BUILTIN_BRUSHES = [
  // ---- drawing brushes
  P('pen-hard', 'brush', 'Pen (Hard)', 30, { hardness: 0.98, minSize: 0.25, spacing: 0.05, stabilization: 0.25 }),
  P('pen-fade', 'brush', 'Pen (Fade In/Out)', 18, { hardness: 0.97, minSize: 0.3, taperStart: 40, taperEnd: 70, stabilization: 0.3 }),
  P('dip-pen', 'brush', 'Dip Pen', 12, { hardness: 0.99, minSize: 0.04, pressureGamma: 1.6, taperStart: 25, taperEnd: 35, stabilization: 0.35, spacing: 0.04 }),
  P('mapping-pen', 'brush', 'Mapping Pen', 4, { hardness: 1, minSize: 0.1, pressureSize: 0.9, stabilization: 0.5, spacing: 0.05 }),
  P('pencil', 'brush', 'Pencil', 7, { tip: 'pencil', hardness: 0.75, pressureSize: 0.35, pressureOpacity: 0.85, rotationMode: 'random', texture: 'paper', textureDepth: 0.65, spacing: 0.12, density: 0.9, stabilization: 0.1 }),
  P('pencil-blur', 'brush', 'Pencil (Blurred)', 46, { tip: 'round', hardness: 0.35, pressureSize: 0.4, pressureOpacity: 0.75, density: 0.55, texture: 'paper', textureDepth: 0.5, spacing: 0.1, stabilization: 0.15 }),
  P('marker-hard', 'brush', 'Marker (Hard)', 9.1, { hardness: 0.9, opacity: 0.7, pressureSize: 0, spacing: 0.05, stabilization: 0.2 }),
  P('marker-chisel', 'brush', 'Marker (Chisel)', 26, { hardness: 0.92, roundness: 0.32, angle: 45, opacity: 0.65, pressureSize: 0.15, spacing: 0.04 }),
  P('airbrush-trap', 'brush', 'Airbrush (Trapezoid 20%)', 560, { tip: 'trapezoid', hardness: 0.2, density: 0.08, pressureSize: 0, pressureDensity: 1, spacing: 0.1, stabilization: 0.1 }),
  P('airbrush-soft', 'brush', 'Airbrush (Soft)', 200, { tip: 'gauss', density: 0.06, pressureSize: 0.2, pressureDensity: 1, spacing: 0.1, stabilization: 0.1 }),
  P('watercolor-wet', 'brush', 'Watercolor (Wet)', 60, { engine: 'watercolor', tip: 'watercolor', hardness: 0.6, density: 0.22, colorBlend: 0.55, colorLoad: 0.8, texture: 'paper', textureDepth: 0.35, spacing: 0.12, pressureSize: 0.5, pressureDensity: 0.6, stabilization: 0.25 }),
  P('watercolor-bleed', 'brush', 'Watercolor (Bleed)', 90, { engine: 'watercolor', tip: 'watercolor', hardness: 0.3, density: 0.15, colorBlend: 0.8, colorLoad: 0.55, scatter: 0.08, spacing: 0.14, pressureDensity: 0.7, pressureSize: 0.3 }),
  P('oil-flat', 'brush', 'Oil (Flat Bristle)', 48, { engine: 'oil', tip: 'bristle', roundness: 0.45, rotationMode: 'direction', angle: 90, colorBlend: 0.45, colorLoad: 0.7, density: 0.9, texture: 'canvas', textureDepth: 0.25, spacing: 0.06, pressureSize: 0.4, strength: 0.35 }),
  P('oil-round', 'brush', 'Oil (Round)', 36, { engine: 'oil', tip: 'bristle', colorBlend: 0.6, colorLoad: 0.6, density: 0.85, spacing: 0.06, rotationMode: 'random', pressureSize: 0.5, strength: 0.4 }),
  P('charcoal', 'brush', 'Charcoal', 28, { tip: 'charcoal', rotationMode: 'random', pressureOpacity: 0.6, pressureSize: 0.4, texture: 'grain', textureDepth: 0.7, spacing: 0.1, density: 0.85 }),
  P('chalk', 'brush', 'Chalk', 34, { tip: 'chalk', rotationMode: 'random', texture: 'rough', textureDepth: 0.6, pressureOpacity: 0.5, spacing: 0.12 }),
  P('spray', 'brush', 'Spray', 80, { tip: 'spray', rotationMode: 'random', scatter: 0.35, count: 2, density: 0.7, spacing: 0.25, pressureDensity: 0.8, pressureSize: 0 }),
  P('stars', 'brush', 'Star Scatter', 26, { tip: 'star', rotationMode: 'random', scatter: 1.6, spacing: 1.3, hueJitter: 0.15, valJitter: 0.2, minSize: 0.4 }),
  P('foliage', 'brush', 'Foliage', 40, { tip: 'leaf', rotationMode: 'random', scatter: 1.1, spacing: 0.7, hueJitter: 0.06, satJitter: 0.15, valJitter: 0.3, minSize: 0.5 }),
  P('calligraphy', 'brush', 'Calligraphy', 22, { roundness: 0.18, angle: 35, hardness: 0.97, pressureSize: 0.8, minSize: 0.3, spacing: 0.03, stabilization: 0.35 }),
  // ---- erasers
  P('eraser-hard', 'eraser', 'Eraser (Hard)', 40, { hardness: 0.97, pressureSize: 0.3 }),
  P('eraser-soft', 'eraser', 'Eraser (Soft)', 120, { tip: 'gauss', density: 0.5, pressureSize: 0.2, pressureDensity: 0.6, spacing: 0.1 }),
  P('eraser-pencil', 'eraser', 'Eraser (Pencil)', 10, { tip: 'pencil', hardness: 0.7, texture: 'paper', textureDepth: 0.6, pressureOpacity: 0.7, rotationMode: 'random' }),
  // ---- blur / smudge
  P('blur-soft', 'blur', 'Blur (Soft)', 80, { engine: 'blur', tip: 'gauss', strength: 0.5, spacing: 0.2, pressureSize: 0.2, stabilization: 0.1 }),
  P('blur-strong', 'blur', 'Blur (Strong)', 120, { engine: 'blur', tip: 'round', hardness: 0.4, strength: 0.9, spacing: 0.2, pressureSize: 0.2 }),
  P('smudge-soft', 'smudge', 'Smudge (Soft)', 50, { engine: 'smudge', tip: 'gauss', strength: 0.75, spacing: 0.06, pressureSize: 0.3 }),
  P('smudge-finger', 'smudge', 'Smudge (Fingertip)', 30, { engine: 'smudge', tip: 'round', hardness: 0.5, strength: 0.88, spacing: 0.05, pressureSize: 0.4 }),
  P('smudge-bristle', 'smudge', 'Smudge (Bristle)', 44, { engine: 'smudge', tip: 'bristle', strength: 0.8, spacing: 0.05, rotationMode: 'direction' }),
];

export const BRUSH_CATEGORIES = {
  brush: [
    { label: 'Pens', ids: ['pen-hard', 'pen-fade', 'dip-pen', 'mapping-pen', 'calligraphy'] },
    { label: 'Pencils & dry media', ids: ['pencil', 'pencil-blur', 'charcoal', 'chalk'] },
    { label: 'Markers', ids: ['marker-hard', 'marker-chisel'] },
    { label: 'Airbrush', ids: ['airbrush-trap', 'airbrush-soft', 'spray'] },
    { label: 'Paint', ids: ['watercolor-wet', 'watercolor-bleed', 'oil-flat', 'oil-round'] },
    { label: 'Texture & stamps', ids: ['stars', 'foliage'] },
  ],
};
