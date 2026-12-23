// Brush preset management: built-in library, per-tool live brush, automatic
// History of recently used brushes and user Custom presets (create, duplicate,
// edit, delete, reorder, import / export).
import { Emitter } from '../core/events.js';
import { Storage } from '../core/host.js';
import { BUILTIN_BRUSHES, BRUSH_DEFAULTS, registerCustomTip, customTipDataURL, hasCustomTip } from '../engine/brushtips.js';
import { uid, debounce } from '../core/util.js';

export const PAINT_TOOLS = ['brush', 'eraser', 'blur', 'smudge'];
const DEFAULT_FOR = { brush: 'pen-hard', eraser: 'eraser-hard', blur: 'blur-soft', smudge: 'smudge-soft' };
const SETTING_KEYS = Object.keys(BRUSH_DEFAULTS);

export const builtinById = (id) => BUILTIN_BRUSHES.find((b) => b.id === id);
const settingsOf = (b) => Object.fromEntries(SETTING_KEYS.map((k) => [k, b[k]]));
const sameSettings = (a, b) => SETTING_KEYS.every((k) => a[k] === b[k]);

export class BrushManager extends Emitter {
  constructor() {
    super();
    this.custom = [];
    this.history = [];
    this.current = {};
    for (const t of PAINT_TOOLS) this.current[t] = this._instantiate(builtinById(DEFAULT_FOR[t]));
    this._save = debounce(() => this.save(), 500);
  }
  _instantiate(preset, isCustom = false) {
    return { ...BRUSH_DEFAULTS, ...structuredClone(preset), sourceId: preset.id, sourceCustom: isCustom || !!preset.custom, tool: preset.tool };
  }
  async load() {
    const d = await Storage.getJSON('brushes.json', null);
    if (d) {
      for (const [id, url] of Object.entries(d.tips || {})) {
        try { registerCustomTip(id, await createImageBitmap(await (await fetch(url)).blob())); } catch {}
      }
      this.custom = (d.custom || []).map((b) => ({ ...BRUSH_DEFAULTS, ...b }));
      this.history = d.history || [];
      for (const t of PAINT_TOOLS) if (d.current?.[t]) this.current[t] = { ...BRUSH_DEFAULTS, ...d.current[t] };
    } else this._seed();
    this.emit('change'); this.emit('history'); this.emit('custom');
  }
  // First run: reproduce the reference brush-history organisation.
  _seed() {
    const custom = { ...structuredClone(builtinById('pen-hard')), id: uid('cb'), custom: true, builtin: false, name: 'Pen (Hard)', size: 30 };
    this.custom = [custom];
    const mk = (p, isCustom) => ({ id: uid('h'), name: p.name, tool: p.tool, sourceId: p.id, custom: !!isCustom, settings: settingsOf({ ...BRUSH_DEFAULTS, ...p }), time: Date.now() });
    this.history = [
      mk(builtinById('pencil-blur')),
      mk(builtinById('marker-hard')),
      mk(builtinById('airbrush-trap')),
      mk(builtinById('pen-hard')),
      mk(custom, true),
    ];
    this.save();
  }
  save() {
    const tips = {};
    const collect = (b) => { if (b.tip?.startsWith('custom:')) { const id = b.tip.slice(7); if (hasCustomTip(id)) tips[id] = customTipDataURL(id); } };
    this.custom.forEach(collect); Object.values(this.current).forEach(collect); this.history.forEach((h) => collect(h.settings));
    return Storage.setJSON('brushes.json', { custom: this.custom, history: this.history, current: this.current, tips });
  }

  get(tool) { return this.current[tool]; }
  select(preset, tool = preset.tool || 'brush') {
    this.current[tool] = this._instantiate(preset, !!preset.custom);
    this.current[tool].tool = tool;
    this.emit('change', tool); this._save();
  }
  selectHistory(entry) {
    const base = entry.custom ? this.custom.find((c) => c.id === entry.sourceId) : builtinById(entry.sourceId);
    this.current[entry.tool] = { ...BRUSH_DEFAULTS, ...(base ? structuredClone(base) : {}), ...structuredClone(entry.settings), name: entry.name, sourceId: entry.sourceId, sourceCustom: entry.custom, tool: entry.tool };
    this.emit('change', entry.tool); this._save();
  }
  update(tool, patch) {
    Object.assign(this.current[tool], patch);
    this.emit('change', tool, patch); this._save();
  }
  isModified(tool) {
    const c = this.current[tool];
    const src = c.sourceCustom ? this.custom.find((b) => b.id === c.sourceId) : builtinById(c.sourceId);
    return src ? !sameSettings({ ...BRUSH_DEFAULTS, ...src }, c) : true;
  }
  resetToPreset(tool) {
    const c = this.current[tool];
    const src = c.sourceCustom ? this.custom.find((b) => b.id === c.sourceId) : builtinById(c.sourceId);
    if (src) this.select(src, tool);
  }
  // Called after each completed stroke.
  recordUse(tool) {
    const c = this.current[tool];
    const top = this.history[0];
    if (top && top.tool === tool && top.sourceId === c.sourceId && sameSettings(top.settings, c)) return;
    const idx = this.history.findIndex((h) => h.tool === tool && h.sourceId === c.sourceId && sameSettings(h.settings, c));
    let entry;
    if (idx >= 0) { entry = this.history.splice(idx, 1)[0]; entry.time = Date.now(); }
    else entry = { id: uid('h'), name: c.name, tool, sourceId: c.sourceId, custom: !!c.sourceCustom, settings: settingsOf(c), time: Date.now() };
    this.history.unshift(entry);
    this.history = this.history.slice(0, 40);
    this.emit('history'); this._save();
  }
  clearHistory() { this.history = []; this.emit('history'); this._save(); }
  removeHistory(id) { this.history = this.history.filter((h) => h.id !== id); this.emit('history'); this._save(); }

  // ----- custom presets -----
  saveCurrentAsCustom(tool, name) {
    const c = this.current[tool];
    const preset = { ...settingsOf(c), id: uid('cb'), tool, name: name || c.name, custom: true, builtin: false };
    this.custom.push(preset);
    this.current[tool].sourceId = preset.id; this.current[tool].sourceCustom = true; this.current[tool].name = preset.name;
    this.emit('custom'); this.emit('change', tool); this._save();
    return preset;
  }
  overwriteCustom(id, tool) {
    const p = this.custom.find((b) => b.id === id);
    if (!p) return;
    Object.assign(p, settingsOf(this.current[tool]));
    this.emit('custom'); this._save();
  }
  duplicateCustom(id) {
    const i = this.custom.findIndex((b) => b.id === id);
    if (i < 0) return;
    const copy = { ...structuredClone(this.custom[i]), id: uid('cb'), name: this.custom[i].name + ' copy' };
    this.custom.splice(i + 1, 0, copy);
    this.emit('custom'); this._save();
  }
  renameCustom(id, name) { const p = this.custom.find((b) => b.id === id); if (p && name) { p.name = name; this.emit('custom'); this._save(); } }
  deleteCustom(id) { this.custom = this.custom.filter((b) => b.id !== id); this.emit('custom'); this._save(); }
  moveCustom(id, toIndex) {
    const i = this.custom.findIndex((b) => b.id === id);
    if (i < 0) return;
    const [p] = this.custom.splice(i, 1);
    this.custom.splice(Math.max(0, Math.min(toIndex, this.custom.length)), 0, p);
    this.emit('custom'); this._save();
  }
  exportPresets(ids) {
    const list = ids ? this.custom.filter((b) => ids.includes(b.id)) : this.custom;
    const tips = {};
    for (const b of list) if (b.tip?.startsWith('custom:') && hasCustomTip(b.tip.slice(7))) tips[b.tip.slice(7)] = customTipDataURL(b.tip.slice(7));
    return new Blob([JSON.stringify({ format: 'aether-brush', version: 1, brushes: list, tips }, null, 1)], { type: 'application/json' });
  }
  async importPresets(blob) {
    const d = JSON.parse(await blob.text());
    if (d.format !== 'aether-brush' || !Array.isArray(d.brushes)) throw new Error('Not an Aether brush preset file');
    for (const [id, url] of Object.entries(d.tips || {})) registerCustomTip(id, await createImageBitmap(await (await fetch(url)).blob()));
    let n = 0;
    for (const b of d.brushes) {
      if (!b || typeof b !== 'object') continue;
      const clean = { ...BRUSH_DEFAULTS };
      for (const k of SETTING_KEYS) if (k in b && typeof b[k] === typeof BRUSH_DEFAULTS[k]) clean[k] = b[k];
      this.custom.push({ ...clean, id: uid('cb'), tool: ['brush', 'eraser', 'blur', 'smudge'].includes(b.tool) ? b.tool : 'brush', name: String(b.name || 'Imported').slice(0, 60), custom: true, builtin: false });
      n++;
    }
    this.emit('custom'); this._save();
    return n;
  }
}
