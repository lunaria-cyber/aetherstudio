// Layer Manager + document model.
// Layer types: raster, folder, text (editable, re-rendered), vector
// (editable strokes, re-rendered). All non-folder layers keep a raster cache
// in `canvas` which the compositor uploads to the GPU.
import { Emitter } from '../core/events.js';
import { makeCanvas, uid, clipRect, hexToRgb } from '../core/util.js';
import { History } from './history.js';

const LAYER_PROPS = ['type', 'name', 'visible', 'opacity', 'blend', 'clip', 'alphaLock', 'locked', 'expanded'];

export class Layer {
  constructor(type, w, h, props = {}) {
    this.id = props.id || uid('L');
    this.type = type;
    this.name = props.name || 'Layer';
    this.visible = props.visible ?? true;
    this.opacity = props.opacity ?? 1;
    this.blend = props.blend || 'normal';
    this.clip = props.clip ?? false;
    this.alphaLock = props.alphaLock ?? false;
    this.locked = props.locked ?? false;
    this.version = 1;
    this.preview = null;
    if (type === 'folder') {
      this.children = [];
      this.expanded = props.expanded ?? true;
    } else {
      this.canvas = makeCanvas(w, h);
      this.ctx = this.canvas.getContext('2d');
    }
    if (type === 'text') this.text = { content: 'Text', font: 'Inter', size: 64, color: '#eaf4ff', bold: false, italic: false, align: 'left', lineHeight: 1.2, letter: 0, x: w / 2, y: h / 2, rot: 0, sx: 1, sy: 1, ...(props.text || {}) };
    if (type === 'vector') this.strokes = props.strokes ? props.strokes.slice() : [];
  }
  get isPaintable() { return this.type === 'raster' || this.type === 'vector'; }
}

export class Document extends Emitter {
  constructor(w, h, { name = 'Untitled', paper = '#ffffff', paperVisible = true, dpi = 300 } = {}) {
    super();
    this.width = w; this.height = h; this.dpi = dpi;
    this.name = name;
    this.paper = { visible: paperVisible, color: paper, rgb: Object.values(hexToRgb(paper) || { r: 255, g: 255, b: 255 }) };
    this.root = new Layer('folder', w, h, { name: 'root', id: 'root' });
    this.activeId = null;
    this.history = new History();
    this.selection = null; // { canvas, bounds }
    this.guides = [];
    this.layerRenderers = {};
    this.gpu = null; // set by app: renderer used for merges
    this.modified = false;
    this.filePath = null;
  }

  // ---------- tree helpers ----------
  *walk(node = this.root) {
    for (const c of node.children) { yield c; if (c.children) yield* this.walk(c); }
  }
  find(id) { for (const l of this.walk()) if (l.id === id) return l; return null; }
  parentOf(layer, node = this.root) {
    for (const c of node.children) {
      if (c === layer) return node;
      if (c.children) { const p = this.parentOf(layer, c); if (p) return p; }
    }
    return null;
  }
  get active() { return this.find(this.activeId) || null; }
  setActive(id) { if (this.activeId !== id) { this.activeId = id; this.emit('active'); this.emit('structure'); } }
  allLayers() { return [...this.walk()]; }
  countLayers() { return this.allLayers().filter((l) => l.type !== 'folder').length; }
  isEffectivelyVisible(layer) {
    let n = layer;
    while (n && n !== this.root) { if (!n.visible) return false; n = this.parentOf(n); }
    return true;
  }

  touch(layer) {
    layer.version++;
    this.modified = true;
    this.emit('pixels', layer);
  }
  markModified() { this.modified = true; this.emit('modified'); }

  rerender(layer) {
    const fn = this.layerRenderers[layer.type];
    if (fn) fn(layer);
    this.touch(layer);
  }

  // ---------- structural snapshots for undo ----------
  snapStructure() {
    const walk = (l) => ({
      layer: l,
      props: Object.fromEntries(LAYER_PROPS.map((p) => [p, l[p]])),
      text: l.text ? { ...l.text } : null,
      strokes: l.strokes ? l.strokes.slice() : null,
      children: l.children ? l.children.map(walk) : null,
    });
    return { root: walk(this.root), activeId: this.activeId, paper: { ...this.paper, rgb: this.paper.rgb.slice() } };
  }
  restoreStructure(s) {
    const apply = (n) => {
      const l = n.layer;
      Object.assign(l, n.props);
      let dataChanged = false;
      if (n.text && JSON.stringify(n.text) !== JSON.stringify(l.text)) { l.text = { ...n.text }; dataChanged = true; }
      if (n.strokes && (n.strokes.length !== l.strokes.length || n.strokes.some((s, i) => s !== l.strokes[i]))) { l.strokes = n.strokes.slice(); dataChanged = true; }
      if (n.children) l.children = n.children.map(apply);
      if (dataChanged) this.rerender(l); else l.version++;
      return l;
    };
    apply(s.root);
    this.activeId = s.activeId;
    this.paper = { ...s.paper, rgb: s.paper.rgb.slice() };
    this.modified = true;
    this.emit('structure');
    this.emit('pixels', null);
  }
  // Wrap a structural change (and optional pixel changes) in one undo step.
  structural(label, fn, { pixelLayers = [], coalesce } = {}) {
    const before = this.snapStructure();
    const pxBefore = pixelLayers.map((l) => ({ l, data: l.ctx.getImageData(0, 0, this.width, this.height) }));
    const res = fn();
    const after = this.snapStructure();
    const pxAfter = pixelLayers.map((l) => ({ l, data: l.ctx.getImageData(0, 0, this.width, this.height) }));
    const put = (arr) => arr.forEach(({ l, data }) => { l.ctx.putImageData(data, 0, 0); });
    this.history.push({
      label, coalesce,
      bytes: pixelLayers.length * this.width * this.height * 8 + 2048,
      undo: () => { put(pxBefore); this.restoreStructure(before); },
      redo: () => { put(pxAfter); this.restoreStructure(after); },
    });
    this.modified = true;
    this.emit('structure');
    this.emit('pixels', null);
    return res;
  }

  // Record a pixel change on a layer for a region; before/after are ImageData
  pushPixelHistory(label, layer, rect, before, after) {
    const put = (img) => { layer.ctx.putImageData(img, rect.x, rect.y); this.touch(layer); };
    this.history.push({ label, bytes: rect.w * rect.h * 8, undo: () => put(before), redo: () => put(after) });
    this.modified = true;
  }
  // Convenience: run fn that modifies layer.ctx pixels inside rect
  editPixels(label, layer, fn, rect = null) {
    const r = rect ? clipRect(rect, this.width, this.height) : { x: 0, y: 0, w: this.width, h: this.height };
    if (!r) return;
    const before = layer.ctx.getImageData(r.x, r.y, r.w, r.h);
    fn(layer.ctx);
    const after = layer.ctx.getImageData(r.x, r.y, r.w, r.h);
    this.touch(layer);
    this.pushPixelHistory(label, layer, r, before, after);
  }

  // ---------- layer operations ----------
  _uniqueName(base) {
    const names = new Set(this.allLayers().map((l) => l.name));
    let i = 1; while (names.has(`${base} ${i}`)) i++;
    return `${base} ${i}`;
  }
  _insertAbove(layer, ref) {
    if (ref && ref.type === 'folder' && ref.expanded && ref !== this.root && !ref._insertBeside) {
      ref.children.push(layer); return;
    }
    const parent = (ref && this.parentOf(ref)) || this.root;
    const idx = ref ? parent.children.indexOf(ref) + 1 : parent.children.length;
    parent.children.splice(idx, 0, layer);
  }
  addLayer(type = 'raster', props = {}, { label, silentHistory } = {}) {
    const base = { raster: 'Layer', folder: 'Folder', text: 'Text', vector: 'Vector' }[type];
    const layer = new Layer(type, this.width, this.height, { name: this._uniqueName(base), ...props });
    const doIt = () => { this._insertAbove(layer, this.active); this.activeId = layer.id; };
    if (silentHistory) { doIt(); this.emit('structure'); }
    else this.structural(label || `New ${base.toLowerCase()}`, doIt);
    if (type === 'text' || type === 'vector') this.rerender(layer);
    return layer;
  }
  removeLayer(layer = this.active) {
    if (!layer) return;
    this.structural('Delete layer', () => {
      const parent = this.parentOf(layer);
      const i = parent.children.indexOf(layer);
      parent.children.splice(i, 1);
      const next = parent.children[Math.min(i, parent.children.length - 1)] || (parent !== this.root ? parent : this.root.children[0]);
      this.activeId = next ? next.id : null;
      if (!this.root.children.length) {
        const l = new Layer('raster', this.width, this.height, { name: this._uniqueName('Layer') });
        this.root.children.push(l); this.activeId = l.id;
      }
    });
  }
  cloneLayer(src) {
    const l = new Layer(src.type, this.width, this.height, {
      name: src.name + ' copy', visible: src.visible, opacity: src.opacity, blend: src.blend, clip: src.clip,
      alphaLock: src.alphaLock, expanded: src.expanded, text: src.text, strokes: src.strokes,
    });
    if (src.children) l.children = src.children.map((c) => { const k = this.cloneLayer(c); k.name = c.name; return k; });
    else l.ctx.drawImage(src.canvas, 0, 0);
    return l;
  }
  duplicateLayer(layer = this.active) {
    if (!layer) return;
    this.structural('Duplicate layer', () => {
      const copy = this.cloneLayer(layer);
      const parent = this.parentOf(layer);
      parent.children.splice(parent.children.indexOf(layer) + 1, 0, copy);
      this.activeId = copy.id;
    });
  }
  // Move layer into parent at index (index in bottom->top order)
  moveLayer(layer, parent, index) {
    if (layer === parent) return;
    for (let p = parent; p; p = this.parentOf(p)) if (p === layer) return; // no moving into itself
    this.structural('Move layer', () => {
      const old = this.parentOf(layer);
      const oi = old.children.indexOf(layer);
      old.children.splice(oi, 1);
      if (old === parent && oi < index) index--;
      parent.children.splice(Math.max(0, Math.min(index, parent.children.length)), 0, layer);
    });
  }
  moveUpDown(layer, dir) {
    const parent = this.parentOf(layer);
    const i = parent.children.indexOf(layer);
    const j = i + dir;
    if (j < 0 || j >= parent.children.length) {
      // step out of a folder
      if (parent === this.root) return;
      const gp = this.parentOf(parent);
      const pi = gp.children.indexOf(parent);
      this.moveLayer(layer, gp, dir > 0 ? pi + 1 : pi);
      return;
    }
    this.moveLayer(layer, parent, dir > 0 ? j + 1 : j);
  }
  setProp(layer, prop, value, coalesce = true) {
    if (layer[prop] === value) return;
    this.structural(`Layer ${prop}`, () => { layer[prop] = value; layer.version++; }, { coalesce: coalesce ? `${layer.id}:${prop}` : undefined });
  }
  setPaper(patch) {
    this.structural('Paper', () => {
      if (patch.color) { this.paper.color = patch.color; this.paper.rgb = Object.values(hexToRgb(patch.color)); }
      if (patch.visible != null) this.paper.visible = patch.visible;
    }, { coalesce: 'paper' });
  }

  // Composite a set of layers (bottom->top) into a straight-alpha ImageData using the GPU.
  _gpuComposite(list) {
    const r = this.gpu;
    r.setDocSize(this.width, this.height);
    const tex = r.compositeGroup(list, null);
    const img = r.texToImageData(tex);
    r.release(tex);
    return img;
  }
  _rasterizeIfNeeded(l) {
    if (l.type === 'text' || l.type === 'vector') { l.type = 'raster'; delete l.text; delete l.strokes; }
  }
  mergeDown(layer = this.active) {
    if (!layer || layer.type === 'folder') return false;
    const parent = this.parentOf(layer);
    const i = parent.children.indexOf(layer);
    const below = parent.children[i - 1];
    if (!below || below.type === 'folder') return false;
    this.structural('Merge down', () => {
      const proxyBelow = Object.assign(Object.create(below), { opacity: 1, blend: 'normal', clip: false, visible: true });
      const proxyTop = Object.assign(Object.create(layer), { clip: layer.clip && !below.clip });
      this.gpu.layerTex(below); this.gpu.layerTex(layer);
      const img = this._gpuComposite([proxyBelow, proxyTop]);
      below.ctx.clearRect(0, 0, this.width, this.height);
      below.ctx.putImageData(img, 0, 0);
      this._rasterizeIfNeeded(below);
      parent.children.splice(i, 1);
      below.version++;
      this.activeId = below.id;
    }, { pixelLayers: [below] });
    return true;
  }
  mergeFolder(folder) {
    if (!folder || folder.type !== 'folder') return;
    const parent = this.parentOf(folder);
    this.structural('Merge folder', () => {
      for (const l of this.walk(folder)) if (l.type !== 'folder') this.gpu.layerTex(l);
      const img = this._gpuComposite(folder.children);
      const l = new Layer('raster', this.width, this.height, { name: folder.name, opacity: folder.opacity, blend: folder.blend, visible: folder.visible, clip: folder.clip });
      l.ctx.putImageData(img, 0, 0);
      parent.children.splice(parent.children.indexOf(folder), 1, l);
      this.activeId = l.id;
    });
  }
  mergeVisible() {
    const vis = this.root.children.filter((l) => l.visible);
    if (vis.length < 2) return false;
    this.structural('Merge visible', () => {
      for (const l of this.walk()) if (l.type !== 'folder') this.gpu.layerTex(l);
      const img = this._gpuComposite(this.root.children);
      const l = new Layer('raster', this.width, this.height, { name: 'Merged' });
      l.ctx.putImageData(img, 0, 0);
      const idx = this.root.children.indexOf(vis[vis.length - 1]);
      const kept = this.root.children.filter((c) => !c.visible);
      this.root.children = [...kept.filter((c) => this.root.children.indexOf(c) < idx), l, ...kept.filter((c) => this.root.children.indexOf(c) > idx)];
      this.activeId = l.id;
    });
    return true;
  }
  rasterize(layer) {
    if (!layer || (layer.type !== 'text' && layer.type !== 'vector')) return;
    this.structural('Rasterize', () => { this._rasterizeIfNeeded(layer); layer.version++; });
  }
  clearLayer(layer = this.active) {
    if (!layer || !layer.canvas || layer.type === 'text') return;
    if (layer.type === 'vector') { this.structural('Clear', () => { layer.strokes = []; this.rerender(layer); }); return; }
    const sel = this.selection;
    this.editPixels('Clear', layer, (ctx) => {
      if (sel) { ctx.save(); ctx.globalCompositeOperation = 'destination-out'; ctx.drawImage(sel.canvas, 0, 0); ctx.restore(); }
      else ctx.clearRect(0, 0, this.width, this.height);
    }, sel ? sel.bounds : null);
  }
  fillLayer(color, layer = this.active) {
    if (!layer || layer.type !== 'raster') return;
    const sel = this.selection;
    this.editPixels('Fill', layer, (ctx) => {
      ctx.save();
      if (layer.alphaLock) ctx.globalCompositeOperation = 'source-atop';
      if (sel) {
        const t = makeCanvas(this.width, this.height), tc = t.getContext('2d');
        tc.drawImage(sel.canvas, 0, 0); tc.globalCompositeOperation = 'source-in'; tc.fillStyle = color; tc.fillRect(0, 0, this.width, this.height);
        ctx.drawImage(t, 0, 0);
      } else { ctx.fillStyle = color; ctx.fillRect(0, 0, this.width, this.height); }
      ctx.restore();
    }, sel ? sel.bounds : null);
  }

  // ---------- canvas reshaping (size / rotate / flip / resample) ----------
  // pixelFn(layer, newCtx, oldCanvas) draws old pixels into the new canvas;
  // dataFn(layer) adjusts text / vector data. Undoable as one step.
  reshape(label, W2, H2, pixelFn, dataFn) {
    const layers = this.allLayers().filter((l) => l.canvas);
    const state = () => ({ w: this.width, h: this.height, canv: layers.map((l) => l.canvas), struct: this.snapStructure(), guides: this.guides.slice() });
    const before = state();
    const beforeSel = this.selection;
    this.width = W2; this.height = H2;
    for (const l of layers) {
      const c = makeCanvas(W2, H2);
      pixelFn(l, c.getContext('2d'), l.canvas);
      l.canvas = c; l.ctx = c.getContext('2d'); l.version++;
    }
    for (const l of layers) if (dataFn && (l.type === 'text' || l.type === 'vector')) { dataFn(l); this.layerRenderers[l.type]?.(l); }
    this.selection = null;
    this.guides = [];
    const after = state();
    const apply = (s, sel) => {
      this.width = s.w; this.height = s.h;
      layers.forEach((l, i) => { l.canvas = s.canv[i]; l.ctx = l.canvas.getContext('2d'); l.version++; });
      this.guides = s.guides.slice();
      this.selection = sel;
      this.emit('resize');
      this.restoreStructure(s.struct);
      this.emit('selection');
    };
    this.history.push({ label, bytes: layers.length * W2 * H2 * 4, undo: () => apply(before, beforeSel), redo: () => apply(after, null) });
    this.modified = true;
    this.emit('resize');
    this.emit('structure');
    this.emit('selection');
    this.emit('pixels', null);
  }

  // ---------- selection ----------
  setSelection(canvas, label = 'Selection') {
    const before = this.selection;
    const after = canvas ? { canvas, bounds: maskBounds(canvas) } : null;
    if (after && !after.bounds) return this.setSelection(null, label);
    this.selection = after;
    this.history.push({ label, bytes: canvas ? this.width * this.height * 4 : 64, undo: () => { this.selection = before; this.emit('selection'); }, redo: () => { this.selection = after; this.emit('selection'); } });
    this.emit('selection');
  }
  selectAll() {
    const c = makeCanvas(this.width, this.height); const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, this.width, this.height);
    this.setSelection(c, 'Select all');
  }
  deselect() { if (this.selection) this.setSelection(null, 'Deselect'); }
  invertSelection() {
    const c = makeCanvas(this.width, this.height); const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, this.width, this.height);
    if (this.selection) { x.globalCompositeOperation = 'destination-out'; x.drawImage(this.selection.canvas, 0, 0); }
    this.setSelection(c, 'Invert selection');
  }
}

// Bounding box of non-transparent pixels in a mask canvas.
export function maskBounds(canvas) {
  const w = canvas.width, h = canvas.height;
  // downsampled scan for speed, then refine
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      if (d[row + x * 4 + 3] > 8) {
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  return { x0, y0, x1: x1 + 1, y1: y1 + 1 };
}
