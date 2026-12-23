// Selection (rectangle / ellipse / magic wand) and Lasso tools.
import { Tool } from './base.js';
import { segmented, slider, toggle, button } from '../ui/widgets.js';
import { makeCanvas, h } from '../core/util.js';
import { floodRegion, maskToCanvas } from '../engine/fill.js';

const MODES = [
  { value: 'replace', label: 'New', title: 'New selection' }, { value: 'add', label: 'Add', title: 'Add (Shift)' },
  { value: 'subtract', label: 'Sub', title: 'Subtract (Alt)' }, { value: 'intersect', label: 'Int', title: 'Intersect' },
];

export function combineSelection(app, shape, mode, feather = 0) {
  const doc = app.doc, W = doc.width, H = doc.height;
  let src = shape;
  if (feather > 0) {
    const f = makeCanvas(W, H), fx = f.getContext('2d');
    fx.filter = `blur(${feather}px)`; fx.drawImage(shape, 0, 0); fx.filter = 'none';
    src = f;
  }
  const prev = doc.selection?.canvas;
  if (mode === 'replace' || !prev) {
    if (mode === 'subtract' || mode === 'intersect') { if (!prev) return; }
    doc.setSelection(src);
    return;
  }
  const out = makeCanvas(W, H), x = out.getContext('2d');
  x.drawImage(prev, 0, 0);
  x.globalCompositeOperation = mode === 'add' ? 'source-over' : mode === 'subtract' ? 'destination-out' : 'destination-in';
  x.drawImage(src, 0, 0);
  doc.setSelection(out);
}

function selectionOptions(tool, extra = []) {
  const app = tool.app, o = tool.opts;
  const seg = segmented({ options: MODES, value: o.mode, onChange: (v) => { o.mode = v; } });
  const feather = slider({ label: 'Feather', min: 0, max: 100, value: o.feather, unit: 'px', compact: true, onInput: (v) => { o.feather = v; } });
  return h('div', { class: 'opts' }, seg, ...extra, feather,
    button({ label: 'All', title: 'Select all (Ctrl+A)', onClick: () => app.run('select.all') }),
    button({ label: 'None', title: 'Deselect (Ctrl+D)', onClick: () => app.run('select.none') }),
    button({ label: 'Invert', title: 'Invert (Ctrl+Shift+I)', onClick: () => app.run('select.invert') }));
}

export class SelectTool extends Tool {
  constructor(app) {
    super(app);
    this.id = 'select';
    this.opts = { shape: 'rect', mode: 'replace', feather: 0, tolerance: 24, contiguous: true, ref: 'layer' };
  }
  _mode(e) { return e.shift ? 'add' : e.alt ? 'subtract' : this.opts.mode; }
  down(e) {
    if (this.opts.shape === 'wand') return this.wand(e);
    this.drag = { x0: e.x, y0: e.y, x1: e.x, y1: e.y, mode: this._mode(e) };
    this.busy = true;
  }
  move(e) {
    if (!this.drag) return;
    let { x0, y0 } = this.drag, x1 = e.x, y1 = e.y;
    if (e.ctrl) { const s = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)); x1 = x0 + Math.sign(x1 - x0 || 1) * s; y1 = y0 + Math.sign(y1 - y0 || 1) * s; }
    Object.assign(this.drag, { x1, y1 });
    this.app.requestRender();
  }
  up() {
    const d = this.drag;
    this.drag = null; this.busy = false;
    if (!d) return;
    const doc = this.doc;
    const x = Math.min(d.x0, d.x1), y = Math.min(d.y0, d.y1), w = Math.abs(d.x1 - d.x0), hh = Math.abs(d.y1 - d.y0);
    if (w < 1 || hh < 1) { if (d.mode === 'replace') doc.deselect(); this.app.requestRender(); return; }
    const c = makeCanvas(doc.width, doc.height), cx = c.getContext('2d');
    cx.fillStyle = '#fff';
    if (this.opts.shape === 'ellipse') { cx.beginPath(); cx.ellipse(x + w / 2, y + hh / 2, w / 2, hh / 2, 0, 0, Math.PI * 2); cx.fill(); }
    else cx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(hh));
    combineSelection(this.app, c, d.mode, this.opts.feather);
  }
  wand(e) {
    const app = this.app, doc = this.doc, l = doc.active;
    let data;
    if (this.opts.ref === 'canvas' || !l || !l.canvas) data = app.compositeImageData(false);
    else data = l.ctx.getImageData(0, 0, doc.width, doc.height);
    const mask = floodRegion(data.data, doc.width, doc.height, e.x, e.y, this.opts.tolerance, this.opts.contiguous);
    const c = maskToCanvas(mask, doc.width, doc.height, { antialias: true });
    combineSelection(app, c, this._mode(e), this.opts.feather);
  }
  drawOverlay(ctx, view) {
    const d = this.drag;
    if (!d) return;
    ctx.save();
    ctx.strokeStyle = '#54d9ff'; ctx.lineWidth = 1; ctx.setLineDash([5, 4]);
    ctx.beginPath();
    if (this.opts.shape === 'ellipse') {
      const N = 64, cx = (d.x0 + d.x1) / 2, cy = (d.y0 + d.y1) / 2, rx = Math.abs(d.x1 - d.x0) / 2, ry = Math.abs(d.y1 - d.y0) / 2;
      for (let i = 0; i <= N; i++) { const a = (i / N) * Math.PI * 2, p = view.docToScreen(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry); i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); }
    } else {
      [[d.x0, d.y0], [d.x1, d.y0], [d.x1, d.y1], [d.x0, d.y1]].forEach(([x, y], i) => { const p = view.docToScreen(x, y); i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); });
      ctx.closePath();
    }
    ctx.stroke();
    ctx.restore();
  }
  options() {
    const o = this.opts;
    const shape = segmented({ options: [{ value: 'rect', icon: 'rect', title: 'Rectangle' }, { value: 'ellipse', icon: 'ellipse', title: 'Ellipse' }, { value: 'wand', icon: 'wand', title: 'Magic wand' }], value: o.shape, onChange: (v) => { o.shape = v; this.app.ui.refreshOptions(); } });
    const extra = [shape];
    if (o.shape === 'wand') {
      extra.push(slider({ label: 'Tolerance', min: 0, max: 255, value: o.tolerance, compact: true, onInput: (v) => { o.tolerance = v; } }));
      extra.push(segmented({ options: [{ value: 'layer', label: 'Layer' }, { value: 'canvas', label: 'Canvas' }], value: o.ref, onChange: (v) => { o.ref = v; } }));
      extra.push(toggle({ label: 'Contiguous', value: o.contiguous, onChange: (v) => { o.contiguous = v; } }));
    }
    return selectionOptions(this, extra);
  }
}

export class LassoTool extends Tool {
  constructor(app) {
    super(app);
    this.id = 'lasso';
    this.opts = { mode: 'replace', feather: 0 };
  }
  down(e) { this.pts = [[e.x, e.y]]; this.mode = e.shift ? 'add' : e.alt ? 'subtract' : this.opts.mode; this.busy = true; }
  move(e) { if (!this.pts) return; for (const c of e.coalesced) this.pts.push([c.x, c.y]); this.app.requestRender(); }
  up() {
    const pts = this.pts;
    this.pts = null; this.busy = false;
    if (!pts || pts.length < 3) { if (this.mode === 'replace') this.doc.deselect(); return; }
    const doc = this.doc, c = makeCanvas(doc.width, doc.height), cx = c.getContext('2d');
    cx.fillStyle = '#fff'; cx.beginPath();
    pts.forEach(([x, y], i) => (i ? cx.lineTo(x, y) : cx.moveTo(x, y)));
    cx.closePath(); cx.fill();
    combineSelection(this.app, c, this.mode, this.opts.feather);
  }
  drawOverlay(ctx, view) {
    if (!this.pts) return;
    ctx.save(); ctx.strokeStyle = '#54d9ff'; ctx.lineWidth = 1.2; ctx.setLineDash([5, 4]);
    ctx.beginPath();
    this.pts.forEach(([x, y], i) => { const p = view.docToScreen(x, y); i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); });
    ctx.stroke(); ctx.restore();
  }
  options() { return selectionOptions(this); }
}
