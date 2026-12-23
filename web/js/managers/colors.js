// Color Manager: foreground / background, history, palettes, gradient.
import { Emitter } from '../core/events.js';
import { Storage } from '../core/host.js';
import { hsvToRgb, rgbToHsv, rgbToHex, hexToRgb, debounce } from '../core/util.js';

export const DEFAULT_PALETTES = [
  { name: 'Aether', colors: ['#080b12', '#111a28', '#26384b', '#54d9ff', '#8b78ff', '#b5f4ff', '#eaf4ff', '#ff6fae', '#ffd166', '#06d6a0'] },
  { name: 'Skin tones', colors: ['#ffe0cc', '#f7c8a8', '#eab08a', '#d39570', '#b77a58', '#8d5a3f', '#5f3b29', '#3a2419'] },
  { name: 'Grayscale', colors: ['#000000', '#1f1f1f', '#3d3d3d', '#5c5c5c', '#7a7a7a', '#999999', '#b8b8b8', '#d6d6d6', '#f5f5f5', '#ffffff'] },
];
export const DEFAULT_GRADIENT = [{ pos: 0, color: '#54d9ff', alpha: 1 }, { pos: 1, color: '#8b78ff', alpha: 1 }];

export class ColorManager extends Emitter {
  constructor() {
    super();
    this.fg = { h: 196, s: 0.67, v: 1, a: 1 };
    this.bg = { h: 0, s: 0, v: 1, a: 1 };
    this.history = [];
    this.palettes = structuredClone(DEFAULT_PALETTES);
    this.gradient = structuredClone(DEFAULT_GRADIENT);
    this.gradientPresets = [
      structuredClone(DEFAULT_GRADIENT),
      [{ pos: 0, color: '#0d1320', alpha: 1 }, { pos: 0.5, color: '#8b78ff', alpha: 1 }, { pos: 1, color: '#ffd166', alpha: 1 }],
      [{ pos: 0, color: '#ff6fae', alpha: 1 }, { pos: 1, color: '#ff6fae', alpha: 0 }],
      [{ pos: 0, color: '#000000', alpha: 1 }, { pos: 1, color: '#ffffff', alpha: 1 }],
      [{ pos: 0, color: '#ff4d4d', alpha: 1 }, { pos: 0.2, color: '#ffd166', alpha: 1 }, { pos: 0.4, color: '#06d6a0', alpha: 1 }, { pos: 0.6, color: '#54d9ff', alpha: 1 }, { pos: 0.8, color: '#8b78ff', alpha: 1 }, { pos: 1, color: '#ff6fae', alpha: 1 }],
    ];
    this._save = debounce(() => Storage.setJSON('colors.json', { fg: this.fg, bg: this.bg, history: this.history, palettes: this.palettes, gradient: this.gradient }), 600);
  }
  async load() {
    const d = await Storage.getJSON('colors.json', null);
    if (d) Object.assign(this, { fg: d.fg || this.fg, bg: d.bg || this.bg, history: d.history || [], palettes: d.palettes || this.palettes, gradient: d.gradient || this.gradient });
    this.emit('change');
  }
  rgbOf(c) { const o = hsvToRgb(c.h, c.s, c.v); return { r: o.r, g: o.g, b: o.b, a: c.a }; }
  get fgRGB() { return this.rgbOf(this.fg); }
  get bgRGB() { return this.rgbOf(this.bg); }
  get fgHex() { const c = this.fgRGB; return rgbToHex(c.r, c.g, c.b); }
  get bgHex() { const c = this.bgRGB; return rgbToHex(c.r, c.g, c.b); }
  setFG(patch, src) {
    if (patch.hex) { const c = hexToRgb(patch.hex); if (!c) return; patch = { ...rgbToHsv(c.r, c.g, c.b), ...(patch.a != null ? { a: patch.a } : {}) }; if (patch.s === 0 || patch.v === 0) patch.h = this.fg.h; }
    if (patch.r != null) { const hsv = rgbToHsv(patch.r, patch.g, patch.b); if (hsv.s === 0 || hsv.v === 0) hsv.h = this.fg.h; patch = { ...hsv, ...(patch.a != null ? { a: patch.a } : {}) }; }
    Object.assign(this.fg, patch);
    this.emit('change', src);
    this._save();
  }
  setBG(patch) {
    if (patch.hex) { const c = hexToRgb(patch.hex); if (!c) return; patch = rgbToHsv(c.r, c.g, c.b); }
    Object.assign(this.bg, patch); this.emit('change'); this._save();
  }
  swap() { [this.fg, this.bg] = [this.bg, this.fg]; this.emit('change'); this._save(); }
  reset() { this.fg = { h: 0, s: 0, v: 0, a: 1 }; this.bg = { h: 0, s: 0, v: 1, a: 1 }; this.emit('change'); this._save(); }
  pushHistory(hex = this.fgHex) {
    if (this.history[0] === hex) return;
    this.history = [hex, ...this.history.filter((h) => h !== hex)].slice(0, 24);
    this.emit('history'); this._save();
  }
  addToPalette(i, hex = this.fgHex) { const p = this.palettes[i]; if (!p || p.colors.includes(hex)) return; p.colors.push(hex); this.emit('palettes'); this._save(); }
  removeFromPalette(i, hex) { const p = this.palettes[i]; if (!p) return; p.colors = p.colors.filter((c) => c !== hex); this.emit('palettes'); this._save(); }
  newPalette(name) { this.palettes.push({ name, colors: [] }); this.emit('palettes'); this._save(); }
  deletePalette(i) { this.palettes.splice(i, 1); this.emit('palettes'); this._save(); }
  setGradient(stops) { this.gradient = stops; this.emit('gradient'); this._save(); }
}
