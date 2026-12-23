// Eyedropper, Bucket Fill, Hand, Ruler, Gradient, Shape and Text tools.
import { Tool } from './base.js';
import { slider, toggle, segmented, button, select, textInput, colorInput } from '../ui/widgets.js';
import { makeCanvas, h, rgbToHex, clamp } from '../core/util.js';
import { floodRegion, maskToCanvas } from '../engine/fill.js';
import { StrokeSession, DIRECT_ENGINES } from '../engine/brushengine.js';
import { RULER_TYPES, SYMMETRY_MODES } from '../managers/rulers.js';
import { sampleGradient } from '../engine/fx.js';

// ---------------- Eyedropper ----------------
export class EyedropperTool extends Tool {
  constructor(app) { super(app); this.id = 'eyedropper'; this.opts = { source: 'canvas' }; }
  sample(e) {
    const app = this.app, doc = this.doc;
    let c;
    if (this.opts.source === 'layer' && doc.active?.canvas) {
      const x = Math.floor(e.x), y = Math.floor(e.y);
      if (x < 0 || y < 0 || x >= doc.width || y >= doc.height) return;
      const d = doc.active.ctx.getImageData(x, y, 1, 1).data;
      if (!d[3]) return;
      c = { r: d[0], g: d[1], b: d[2] };
    } else {
      c = app.renderer.samplePixel(e.x, e.y);
      if (!c || c.a === 0) return;
    }
    app.colors.setFG({ r: c.r, g: c.g, b: c.b });
    this.last = { sx: e.sx, sy: e.sy, hex: rgbToHex(c.r, c.g, c.b) };
    app.requestRender();
  }
  down(e) { this.busy = true; this.sample(e); }
  move(e) { if (this.busy) this.sample(e); }
  up() { this.busy = false; this.last = null; this.app.colors.pushHistory(); this.app.requestRender(); }
  drawOverlay(ctx) {
    if (!this.last) return;
    const { sx, sy, hex } = this.last;
    ctx.save();
    ctx.lineWidth = 10; ctx.strokeStyle = hex; ctx.beginPath(); ctx.arc(sx, sy - 46, 26, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(84,217,255,0.8)'; ctx.beginPath(); ctx.arc(sx, sy - 46, 31.5, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }
  options() {
    return h('div', { class: 'opts' }, h('span', { class: 'opt-label' }, 'Sample'),
      segmented({ options: [{ value: 'canvas', label: 'Canvas' }, { value: 'layer', label: 'Current layer' }], value: this.opts.source, onChange: (v) => { this.opts.source = v; } }),
      h('span', { class: 'opt-info' }, 'Tip: hold Alt with any paint tool to pick a color'));
  }
}

// ---------------- Bucket fill ----------------
export class FillTool extends Tool {
  constructor(app) { super(app); this.id = 'fill'; this.opts = { tolerance: 24, ref: 'layer', expand: 1, antialias: true, contiguous: true, opacity: 100 }; }
  down(e) {
    const app = this.app, doc = this.doc, o = this.opts;
    const layer = this.pixelLayer();
    if (!layer) return;
    const W = doc.width, H = doc.height;
    if (e.x < 0 || e.y < 0 || e.x >= W || e.y >= H) return;
    const data = o.ref === 'canvas' ? app.compositeImageData(false) : layer.ctx.getImageData(0, 0, W, H);
    const mask = floodRegion(data.data, W, H, e.x, e.y, o.tolerance, o.contiguous);
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let y = 0; y < H; y++) { const row = y * W; for (let x = 0; x < W; x++) if (mask[row + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; } }
    if (x1 < 0) return;
    const mc = maskToCanvas(mask, W, H, { expand: o.expand, antialias: o.antialias });
    const mx = mc.getContext('2d');
    if (doc.selection) { mx.globalCompositeOperation = 'destination-in'; mx.drawImage(doc.selection.canvas, 0, 0); }
    mx.globalCompositeOperation = 'source-in';
    const c = app.colors.fgRGB;
    mx.fillStyle = `rgba(${c.r | 0},${c.g | 0},${c.b | 0},${c.a})`;
    mx.fillRect(0, 0, W, H);
    const pad = o.expand + 2;
    doc.editPixels('Bucket fill', layer, (ctx) => {
      ctx.save();
      ctx.globalAlpha = o.opacity / 100;
      if (layer.alphaLock) ctx.globalCompositeOperation = 'source-atop';
      ctx.drawImage(mc, 0, 0);
      ctx.restore();
    }, { x0: x0 - pad, y0: y0 - pad, x1: x1 + 1 + pad, y1: y1 + 1 + pad });
    app.colors.pushHistory();
  }
  options() {
    const o = this.opts;
    return h('div', { class: 'opts' },
      h('span', { class: 'opt-label' }, 'Reference'),
      segmented({ options: [{ value: 'layer', label: 'Layer' }, { value: 'canvas', label: 'Canvas' }], value: o.ref, onChange: (v) => { o.ref = v; } }),
      slider({ label: 'Tolerance', min: 0, max: 255, value: o.tolerance, compact: true, onInput: (v) => { o.tolerance = v; } }),
      slider({ label: 'Expand', min: 0, max: 20, value: o.expand, unit: 'px', compact: true, onInput: (v) => { o.expand = v; } }),
      slider({ label: 'Opacity', min: 0, max: 100, value: o.opacity, unit: '%', compact: true, onInput: (v) => { o.opacity = v; } }),
      toggle({ label: 'Anti-alias', value: o.antialias, onChange: (v) => { o.antialias = v; } }),
      toggle({ label: 'Contiguous', value: o.contiguous, onChange: (v) => { o.contiguous = v; } }));
  }
}

// ---------------- Hand ----------------
export class HandTool extends Tool {
  constructor(app) { super(app); this.id = 'hand'; }
  cursor() { return this.busy ? 'grabbing' : 'grab'; }
  down(e) { this.busy = true; this.last = { x: e.sx, y: e.sy }; this.rotating = e.shift; this.a0 = Math.atan2(e.sy - this.app.view.cy, e.sx - this.app.view.cx); this.r0 = this.app.view.rot; }
  move(e) {
    if (!this.busy) return;
    const v = this.app.view;
    if (this.rotating) {
      const a = Math.atan2(e.sy - v.cy, e.sx - v.cx);
      let r = this.r0 + a - this.a0;
      if (e.ctrl) r = Math.round(r / (Math.PI / 12)) * (Math.PI / 12);
      v.rotateAt(r, v.cx, v.cy);
    } else { v.panBy(e.sx - this.last.x, e.sy - this.last.y); this.last = { x: e.sx, y: e.sy }; }
  }
  up() { this.busy = false; }
  options() {
    const app = this.app;
    return h('div', { class: 'opts' },
      button({ iconName: 'fit', label: 'Fit', onClick: () => app.run('view.fit') }),
      button({ label: '100%', onClick: () => app.run('view.actual') }),
      button({ iconName: 'rotate', label: 'Reset rotation', onClick: () => app.run('view.resetRotation') }),
      button({ iconName: 'flipH', label: 'Flip view', onClick: () => app.run('view.flip') }),
      h('span', { class: 'opt-info' }, 'Drag to pan · Shift+drag to rotate the view · Space works with any tool'));
  }
}

// ---------------- Ruler ----------------
export class RulerTool extends Tool {
  constructor(app) { super(app); this.id = 'ruler'; }
  activate() { const r = this.app.rulers; if (r.type === 'none') r.setType('straight'); this.app.requestRender(); }
  down(e) {
    const r = this.app.rulers, v = this.app.view;
    if (r.type === 'none') r.setType('straight');
    const hit = r.handles().find((hd) => { const p = v.docToScreen(hd.x, hd.y); return Math.hypot(p.x - e.sx, p.y - e.sy) < 12; });
    this.busy = true;
    if (hit) { this.drag = { id: hit.id, start: { x: e.x, y: e.y }, orig: r.type === 'straight' ? { ...r.straight } : null }; return; }
    // define a new ruler by dragging
    if (r.type === 'straight') { r.straight = { x1: e.x, y1: e.y, x2: e.x + 1, y2: e.y }; this.drag = { id: 'p2' }; }
    else if (r.type === 'circle') { r.circle = { cx: e.x, cy: e.y, r: 4 }; this.drag = { id: 'r' }; }
    else if (r.type === 'symmetry') { r.sym.cx = e.x; r.sym.cy = e.y; this.drag = { id: 'c' }; }
    r.emit('change');
  }
  move(e) {
    if (!this.drag) return;
    let p = { x: e.x, y: e.y };
    const r = this.app.rulers;
    if (e.shift && r.type === 'straight' && this.drag.id !== 'mid') {
      const o = this.drag.id === 'p1' ? { x: r.straight.x2, y: r.straight.y2 } : { x: r.straight.x1, y: r.straight.y1 };
      const a = Math.round(Math.atan2(p.y - o.y, p.x - o.x) / (Math.PI / 12)) * (Math.PI / 12), L = Math.hypot(p.x - o.x, p.y - o.y);
      p = { x: o.x + Math.cos(a) * L, y: o.y + Math.sin(a) * L };
    }
    r.dragHandle(this.drag.id, p, this.drag.start, this.drag.orig);
    this.app.requestRender();
  }
  up() { this.drag = null; this.busy = false; }
  options() {
    const r = this.app.rulers, app = this.app;
    const kids = [h('span', { class: 'opt-label' }, 'Ruler'),
      segmented({ options: RULER_TYPES.map((t) => ({ value: t.id, label: t.label })), value: r.type, onChange: (v) => { r.setType(v); app.ui.refreshOptions(); app.requestRender(); } })];
    if (r.type === 'symmetry') {
      kids.push(select({ options: SYMMETRY_MODES.map((m) => ({ value: m.id, label: m.label })), value: r.sym.mode, onChange: (v) => { r.sym.mode = v; r.emit('change'); app.ui.refreshOptions(); app.requestRender(); } }));
      if (r.sym.mode === 'radial' || r.sym.mode === 'kaleido') kids.push(slider({ label: 'Segments', min: 2, max: 24, value: r.sym.count, compact: true, onInput: (v) => { r.sym.count = v; r.emit('change'); app.requestRender(); } }));
    }
    kids.push(button({ label: 'Center ruler', onClick: () => { r.resetFor(app.doc); app.requestRender(); } }));
    kids.push(h('span', { class: 'opt-info' }, r.type === 'none' ? 'Rulers are off' : 'Drag handles to adjust · strokes follow the ruler with any brush'));
    return h('div', { class: 'opts' }, kids);
  }
}

// helper: render a preview by redrawing base + something
function previewWith(app, layer, draw) {
  const p = layer.preview, x = p.getContext('2d');
  x.save(); x.setTransform(1, 0, 0, 1, 0, 0); x.globalCompositeOperation = 'copy'; x.drawImage(layer.canvas, 0, 0); x.restore();
  draw(x);
  layer.version++;
  app.markDirty();
}
function maskedLayerDraw(doc, layer, x, paint) {
  // paint into a temp so selection masking applies, then composite (alpha lock aware)
  const t = makeCanvas(doc.width, doc.height), tx = t.getContext('2d');
  paint(tx);
  if (doc.selection) { tx.globalCompositeOperation = 'destination-in'; tx.drawImage(doc.selection.canvas, 0, 0); }
  x.save();
  if (layer.alphaLock) x.globalCompositeOperation = 'source-atop';
  x.drawImage(t, 0, 0);
  x.restore();
}

// ---------------- Gradient ----------------
export class GradientTool extends Tool {
  constructor(app) { super(app); this.id = 'gradient'; this.opts = { type: 'linear', source: 'fgbg', opacity: 100 }; }
  stops() {
    const c = this.app.colors;
    if (this.opts.source === 'fgbg') return [{ pos: 0, color: c.fgHex, alpha: 1 }, { pos: 1, color: c.bgHex, alpha: 1 }];
    if (this.opts.source === 'fgclear') return [{ pos: 0, color: c.fgHex, alpha: 1 }, { pos: 1, color: c.fgHex, alpha: 0 }];
    return c.gradient;
  }
  fill(ctx, a, b) {
    const o = this.opts, st = this.stops(), W = this.doc.width, H = this.doc.height;
    let g;
    const L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    if (o.type === 'radial') g = ctx.createRadialGradient(a.x, a.y, 0, a.x, a.y, L);
    else if (o.type === 'angle') g = ctx.createConicGradient(Math.atan2(b.y - a.y, b.x - a.x), a.x, a.y);
    else if (o.type === 'reflected') g = ctx.createLinearGradient(2 * a.x - b.x, 2 * a.y - b.y, b.x, b.y);
    else g = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
    const N = 24;
    for (let i = 0; i <= N; i++) {
      const t = i / N, c = sampleGradient(st, o.type === 'reflected' ? Math.abs(t * 2 - 1) : t);
      g.addColorStop(t, `rgba(${c.r | 0},${c.g | 0},${c.b | 0},${c.a})`);
    }
    ctx.globalAlpha = o.opacity / 100;
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  }
  down(e) {
    const layer = this.pixelLayer();
    if (!layer) return;
    this.layer = layer; this.a = { x: e.x, y: e.y }; this.b = { x: e.x, y: e.y };
    layer.preview = this.app.acquirePreview();
    this.busy = true;
  }
  move(e) {
    if (!this.busy) return;
    let b = { x: e.x, y: e.y };
    if (e.shift) { const a = Math.round(Math.atan2(b.y - this.a.y, b.x - this.a.x) / (Math.PI / 4)) * (Math.PI / 4), L = Math.hypot(b.x - this.a.x, b.y - this.a.y); b = { x: this.a.x + Math.cos(a) * L, y: this.a.y + Math.sin(a) * L }; }
    this.b = b;
    previewWith(this.app, this.layer, (x) => maskedLayerDraw(this.doc, this.layer, x, (t) => this.fill(t, this.a, this.b)));
  }
  up() {
    if (!this.busy) return;
    this.busy = false;
    const layer = this.layer, p = layer.preview;
    layer.preview = null;
    if (Math.hypot(this.b.x - this.a.x, this.b.y - this.a.y) > 1) {
      this.doc.editPixels('Gradient', layer, (ctx) => { ctx.save(); ctx.globalCompositeOperation = 'copy'; ctx.drawImage(p, 0, 0); ctx.restore(); });
    }
    this.app.releasePreview(p);
    layer.version++; this.app.markDirty();
  }
  drawOverlay(ctx, view) {
    if (!this.busy) return;
    const a = view.docToScreen(this.a.x, this.a.y), b = view.docToScreen(this.b.x, this.b.y);
    ctx.save(); ctx.strokeStyle = '#54d9ff'; ctx.fillStyle = '#0d1320'; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    for (const p of [a, b]) { ctx.beginPath(); ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
    ctx.restore();
  }
  options() {
    const o = this.opts;
    return h('div', { class: 'opts' },
      segmented({ options: [{ value: 'linear', label: 'Linear' }, { value: 'radial', label: 'Radial' }, { value: 'reflected', label: 'Reflected' }, { value: 'angle', label: 'Angle' }], value: o.type, onChange: (v) => { o.type = v; } }),
      select({ options: [{ value: 'fgbg', label: 'Foreground → Background' }, { value: 'fgclear', label: 'Foreground → Transparent' }, { value: 'custom', label: 'Custom (Colors panel)' }], value: o.source, onChange: (v) => { o.source = v; } }),
      slider({ label: 'Opacity', min: 0, max: 100, value: o.opacity, unit: '%', compact: true, onInput: (v) => { o.opacity = v; } }));
  }
}

// ---------------- Shape ----------------
export class ShapeTool extends Tool {
  constructor(app) { super(app); this.id = 'shape'; this.opts = { shape: 'rect', mode: 'fill', width: 6, useBrush: false, sides: 6, radius: 0 }; }
  path(a, b, e) {
    const o = this.opts;
    let x0 = a.x, y0 = a.y, x1 = b.x, y1 = b.y;
    if (o.shape !== 'line' && e?.shift) { const s = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)); x1 = x0 + Math.sign(x1 - x0 || 1) * s; y1 = y0 + Math.sign(y1 - y0 || 1) * s; }
    if (o.shape === 'line' && e?.shift) { const ang = Math.round(Math.atan2(y1 - y0, x1 - x0) / (Math.PI / 12)) * (Math.PI / 12), L = Math.hypot(x1 - x0, y1 - y0); x1 = x0 + Math.cos(ang) * L; y1 = y0 + Math.sin(ang) * L; }
    if (o.shape !== 'line' && e?.alt) { x0 = a.x - (x1 - a.x); y0 = a.y - (y1 - a.y); }
    const pts = [];
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.abs(x1 - x0) / 2, ry = Math.abs(y1 - y0) / 2;
    if (o.shape === 'line') return { pts: [[x0, y0], [x1, y1]], closed: false };
    if (o.shape === 'rect') {
      const r = Math.min(o.radius, rx, ry), X = Math.min(x0, x1), Y = Math.min(y0, y1), W = rx * 2, H = ry * 2;
      if (r <= 0) return { pts: [[X, Y], [X + W, Y], [X + W, Y + H], [X, Y + H]], closed: true };
      const arc = (ccx, ccy, a0) => { for (let i = 0; i <= 8; i++) { const a = a0 + (i / 8) * Math.PI / 2; pts.push([ccx + Math.cos(a) * r, ccy + Math.sin(a) * r]); } };
      arc(X + W - r, Y + r, -Math.PI / 2); arc(X + W - r, Y + H - r, 0); arc(X + r, Y + H - r, Math.PI / 2); arc(X + r, Y + r, Math.PI);
      return { pts, closed: true };
    }
    if (o.shape === 'ellipse') { const N = 96; for (let i = 0; i < N; i++) { const t = (i / N) * Math.PI * 2; pts.push([cx + Math.cos(t) * rx, cy + Math.sin(t) * ry]); } return { pts, closed: true }; }
    const n = Math.max(3, o.sides | 0), star = o.shape === 'star';
    const count = star ? n * 2 : n;
    for (let i = 0; i < count; i++) { const t = -Math.PI / 2 + (i / count) * Math.PI * 2, k = star && i % 2 ? 0.45 : 1; pts.push([cx + Math.cos(t) * rx * k, cy + Math.sin(t) * ry * k]); }
    return { pts, closed: true };
  }
  draw(ctx, shape) {
    const app = this.app, o = this.opts, c = app.colors;
    const { pts, closed } = shape;
    const trace = () => { ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); if (closed) ctx.closePath(); };
    if ((o.mode === 'fill' || o.mode === 'both') && closed) { trace(); ctx.fillStyle = o.mode === 'both' ? c.bgHex : c.fgHex; ctx.fill(); }
    if (o.mode === 'stroke' || o.mode === 'both' || !closed) {
      const b = app.brushes.get('brush');
      if (o.useBrush && !DIRECT_ENGINES.has(b.engine)) {
        const s = new StrokeSession({ brush: { ...b, stabilization: 0 }, color: c.fgRGB, width: this.doc.width, height: this.doc.height, seed: 99 });
        const seq = closed ? [...pts, pts[0]] : pts;
        seq.forEach(([x, y], i) => s._pushSample({ x, y, p: 1, tx: 0, ty: 0, t: i * 10 }));
        s.ended = true; s.commitTo(ctx); s.dispose();
      } else { trace(); ctx.lineWidth = o.width; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.strokeStyle = c.fgHex; ctx.stroke(); }
    }
  }
  down(e) {
    const layer = this.pixelLayer();
    if (!layer) return;
    this.layer = layer; this.a = { x: e.x, y: e.y };
    layer.preview = this.app.acquirePreview();
    this.busy = true;
  }
  move(e) {
    if (!this.busy) return;
    this.cur = this.path(this.a, { x: e.x, y: e.y }, e);
    previewWith(this.app, this.layer, (x) => maskedLayerDraw(this.doc, this.layer, x, (t) => this.draw(t, this.cur)));
  }
  up() {
    if (!this.busy) return;
    this.busy = false;
    const layer = this.layer, p = layer.preview;
    layer.preview = null;
    if (this.cur) this.doc.editPixels('Shape', layer, (ctx) => { ctx.save(); ctx.globalCompositeOperation = 'copy'; ctx.drawImage(p, 0, 0); ctx.restore(); });
    this.cur = null;
    this.app.releasePreview(p);
    layer.version++; this.app.markDirty();
  }
  options() {
    const o = this.opts, app = this.app;
    const kids = [segmented({ options: [{ value: 'rect', icon: 'rect', title: 'Rectangle' }, { value: 'ellipse', icon: 'ellipse', title: 'Ellipse' }, { value: 'line', icon: 'line', title: 'Line' }, { value: 'polygon', icon: 'polygon', title: 'Polygon' }, { value: 'star', icon: 'star', title: 'Star' }], value: o.shape, onChange: (v) => { o.shape = v; app.ui.refreshOptions(); } }),
      segmented({ options: [{ value: 'fill', label: 'Fill' }, { value: 'stroke', label: 'Outline' }, { value: 'both', label: 'Both' }], value: o.mode, onChange: (v) => { o.mode = v; } }),
      slider({ label: 'Line width', min: 1, max: 200, value: o.width, unit: 'px', compact: true, onInput: (v) => { o.width = v; } }),
      toggle({ label: 'Outline with current brush', value: o.useBrush, onChange: (v) => { o.useBrush = v; } })];
    if (o.shape === 'polygon' || o.shape === 'star') kids.push(slider({ label: o.shape === 'star' ? 'Points' : 'Sides', min: 3, max: 24, value: o.sides, compact: true, onInput: (v) => { o.sides = v; } }));
    if (o.shape === 'rect') kids.push(slider({ label: 'Corner radius', min: 0, max: 400, value: o.radius, unit: 'px', compact: true, onInput: (v) => { o.radius = v; } }));
    kids.push(h('span', { class: 'opt-info' }, 'Shift: constrain · Alt: from center · Both = background fill + foreground outline'));
    return h('div', { class: 'opts' }, kids);
  }
}

// ---------------- Text ----------------
export const FONTS = ['Inter', 'Space Grotesk', 'JetBrains Mono', 'Segoe UI', 'Arial', 'Verdana', 'Trebuchet MS', 'Georgia', 'Times New Roman', 'Palatino Linotype', 'Courier New', 'Impact', 'Comic Sans MS'];

export function textMetrics(t, ctx) {
  ctx.save();
  ctx.font = `${t.italic ? 'italic ' : ''}${t.bold ? '700' : '400'} ${t.size}px "${t.font}", sans-serif`;
  try { ctx.letterSpacing = `${t.letter || 0}px`; } catch {}
  const lines = String(t.content).split('\n');
  const widths = lines.map((l) => ctx.measureText(l).width);
  ctx.restore();
  return { lines, widths, w: Math.max(1, ...widths), lh: t.size * t.lineHeight };
}
export function renderTextLayer(layer) {
  const t = layer.text, ctx = layer.ctx;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
  const m = textMetrics(t, ctx);
  ctx.save();
  ctx.translate(t.x, t.y); ctx.rotate(t.rot || 0); ctx.scale(t.sx || 1, t.sy || 1);
  ctx.font = `${t.italic ? 'italic ' : ''}${t.bold ? '700' : '400'} ${t.size}px "${t.font}", sans-serif`;
  try { ctx.letterSpacing = `${t.letter || 0}px`; } catch {}
  ctx.textBaseline = 'top'; ctx.textAlign = t.align; ctx.fillStyle = t.color;
  m.lines.forEach((ln, i) => ctx.fillText(ln, 0, i * m.lh));
  ctx.restore();
}

export class TextTool extends Tool {
  constructor(app) { super(app); this.id = 'text'; this.defaults = { font: 'Inter', size: 72, bold: false, italic: false, align: 'left', lineHeight: 1.2, letter: 0 }; }
  cursor() { return 'text'; }
  hitText(layer, e) {
    const t = layer.text, m = textMetrics(t, layer.ctx);
    const inv = new DOMMatrix().translate(t.x, t.y).rotate(((t.rot || 0) * 180) / Math.PI).scale(t.sx || 1, t.sy || 1).inverse();
    const q = inv.transformPoint(new DOMPoint(e.x, e.y));
    const x0 = t.align === 'center' ? -m.w / 2 : t.align === 'right' ? -m.w : 0;
    return q.x >= x0 - 8 && q.x <= x0 + m.w + 8 && q.y >= -8 && q.y <= m.lines.length * m.lh + 8;
  }
  down(e) {
    const app = this.app, doc = this.doc;
    const hit = [...doc.walk()].reverse().find((l) => l.type === 'text' && l.visible && this.hitText(l, e));
    if (hit) { doc.setActive(hit.id); this.editing = hit; app.ui.refreshOptions(); this.focusEditor(); return; }
    const layer = doc.addLayer('text', { text: { ...this.defaults, content: 'Text', color: app.colors.fgHex, x: e.x, y: e.y } }, { label: 'New text' });
    layer.name = 'Text';
    this.editing = layer;
    app.ui.refreshOptions();
    this.focusEditor(true);
  }
  focusEditor(selectAll) {
    requestAnimationFrame(() => { const ta = document.querySelector('.text-editor textarea'); if (ta) { ta.focus(); if (selectAll) ta.select(); } });
  }
  activate() { const l = this.doc.active; this.editing = l && l.type === 'text' ? l : null; }
  deactivate() { this.editing = null; }
  patch(p) {
    const l = this.editing, doc = this.doc;
    if (!l || l.type !== 'text') return;
    doc.structural('Edit text', () => { l.text = { ...l.text, ...p }; if (p.content != null) l.name = (p.content.split('\n')[0] || 'Text').slice(0, 32); }, { coalesce: 'text:' + l.id });
    for (const k of ['font', 'size', 'bold', 'italic', 'align', 'lineHeight', 'letter']) if (k in p) this.defaults[k] = p[k];
    doc.rerender(l);
    this.app.markDirty();
  }
  drawOverlay(ctx, view) {
    const l = this.editing;
    if (!l || l.type !== 'text' || !this.doc.find(l.id)) return;
    const t = l.text, m = textMetrics(t, l.ctx);
    const M = new DOMMatrix().translate(t.x, t.y).rotate(((t.rot || 0) * 180) / Math.PI).scale(t.sx || 1, t.sy || 1);
    const x0 = t.align === 'center' ? -m.w / 2 : t.align === 'right' ? -m.w : 0, H = m.lines.length * m.lh;
    ctx.save(); ctx.strokeStyle = 'rgba(84,217,255,0.7)'; ctx.setLineDash([4, 3]); ctx.beginPath();
    [[x0 - 4, -4], [x0 + m.w + 4, -4], [x0 + m.w + 4, H + 4], [x0 - 4, H + 4]].forEach(([x, y], i) => { const p = M.transformPoint(new DOMPoint(x, y)); const s = view.docToScreen(p.x, p.y); i ? ctx.lineTo(s.x, s.y) : ctx.moveTo(s.x, s.y); });
    ctx.closePath(); ctx.stroke(); ctx.restore();
  }
  options() {
    const l = this.editing && this.doc.find(this.editing.id) && this.editing.type === 'text' ? this.editing : null;
    const d = l ? l.text : this.defaults;
    const app = this.app;
    const font = select({ options: FONTS.map((f) => ({ value: f, label: f })), value: d.font, onChange: (v) => (l ? this.patch({ font: v }) : (this.defaults.font = v)) });
    const size = slider({ label: 'Size', min: 4, max: 800, value: d.size, unit: 'px', compact: true, curve: 2, onInput: (v) => (l ? this.patch({ size: v }) : (this.defaults.size = v)) });
    const lh = slider({ label: 'Line height', min: 0.6, max: 3, step: 0.05, value: d.lineHeight, compact: true, onInput: (v) => (l ? this.patch({ lineHeight: v }) : (this.defaults.lineHeight = v)) });
    const ls = slider({ label: 'Tracking', min: -20, max: 100, step: 0.5, value: d.letter || 0, unit: 'px', compact: true, onInput: (v) => (l ? this.patch({ letter: v }) : (this.defaults.letter = v)) });
    const style = segmented({ options: [{ value: 'left', label: 'Left' }, { value: 'center', label: 'Center' }, { value: 'right', label: 'Right' }], value: d.align, onChange: (v) => (l ? this.patch({ align: v }) : (this.defaults.align = v)) });
    const bold = toggle({ label: 'Bold', value: d.bold, onChange: (v) => (l ? this.patch({ bold: v }) : (this.defaults.bold = v)) });
    const ital = toggle({ label: 'Italic', value: d.italic, onChange: (v) => (l ? this.patch({ italic: v }) : (this.defaults.italic = v)) });
    const kids = [font, size, style, bold, ital, lh, ls];
    if (l) {
      kids.push(colorInput({ value: l.text.color, title: 'Text color', onInput: (v) => this.patch({ color: v }) }));
      const ta = h('textarea', { class: 'txt', rows: 1, spellcheck: false }, l.text.content);
      ta.addEventListener('input', () => this.patch({ content: ta.value }));
      ta.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') { ta.blur(); } });
      kids.push(h('div', { class: 'text-editor' }, ta));
      kids.push(button({ label: 'Rasterize', onClick: () => { app.doc.rasterize(l); this.editing = null; app.ui.refreshOptions(); } }));
      kids.push(button({ label: 'Done', kind: 'primary', iconName: 'apply', onClick: () => { this.editing = null; app.ui.refreshOptions(); app.requestRender(); } }));
    } else kids.push(h('span', { class: 'opt-info' }, 'Click the canvas to add text · click existing text to edit'));
    return h('div', { class: 'opts' }, kids);
  }
}

export { clamp };
void textInput;
