// Brush, Eraser, Blur and Smudge tools (all driven by the brush engine).
import { Tool } from './base.js';
import { StrokeSession, DIRECT_ENGINES, paintRecordedStroke } from '../engine/brushengine.js';
import { buildSymmetry } from '../managers/rulers.js';
import { slider } from '../ui/widgets.js';
import { h, fmtNum } from '../core/util.js';

// distance from (x,y) to the polyline of recorded samples (optionally symmetry-mapped)
function strokeHit(samples, f, x, y, r) {
  let prev = null;
  for (const s of samples) {
    const p = f ? f(s[0], s[1], 0) : s;
    if (!prev) { if ((p[0] - x) ** 2 + (p[1] - y) ** 2 < r * r) return true; prev = p; continue; }
    const dx = p[0] - prev[0], dy = p[1] - prev[1], L2 = dx * dx + dy * dy;
    const t = L2 ? Math.max(0, Math.min(1, ((x - prev[0]) * dx + (y - prev[1]) * dy) / L2)) : 0;
    const qx = prev[0] + dx * t, qy = prev[1] + dy * t;
    if ((qx - x) ** 2 + (qy - y) ** 2 < r * r) return true;
    prev = p;
  }
  return false;
}

export class PaintTool extends Tool {
  constructor(app, kind) {
    super(app);
    this.kind = kind;
    this.id = kind;
    this.session = null;
    this.lastEnd = null;
  }
  get brush() { return this.app.brushes.get(this.kind); }
  showsBrushCursor() { return true; }
  cursor() { return 'none'; }

  down(e) {
    const app = this.app, doc = this.doc, b = this.brush;
    const erase = this.kind === 'eraser';
    const layer = this.pixelLayer({ allowVector: true });
    if (!layer) return;
    if (layer.type === 'vector') {
      if (erase) return this._vectorEraseStart(layer, e);
      if (this.kind !== 'brush' || DIRECT_ENGINES.has(b.engine)) { app.toast('Vector layers take normal brush strokes only (no smudge / blur / paint mixing).', 'warn'); return; }
    }
    if (erase && layer.alphaLock) { app.toast('Alpha Lock is on — the eraser can’t change transparency on this layer', 'warn'); return; }
    const preview = app.acquirePreview();
    this.layer = layer;
    this.session = new StrokeSession({
      brush: b, color: app.colors.fgRGB, mode: erase ? 'erase' : 'paint',
      width: doc.width, height: doc.height, base: layer.canvas, preview,
      selection: doc.selection?.canvas || null, alphaLock: layer.alphaLock && !erase,
      symmetry: app.rulers.symmetryFns(), constrain: app.rulers.constrainFn(),
    });
    this.session.symmetrySpec = app.rulers.symmetrySpec();
    layer.preview = preview;
    this.busy = true;
    if (e.shift && this.lastEnd && this.lastEnd.layer === layer) {
      // Shift-click: straight line from the end of the previous stroke
      this.session.addPoint({ ...this.lastEnd.pt, t: e.t - 16 });
      this.session.addPoint(e);
      this.straight = true;
    } else {
      this.session.addPoint(e);
      this.straight = false;
    }
  }
  move(e) {
    if (this.vErase) return this._vectorEraseMove(e);
    if (!this.session || this.straight) return;
    for (const c of e.coalesced) this.session.addPoint(c);
  }
  frame() {
    if (this.vErase?.dirty) this._vectorEraseRender();
    if (!this.session) return;
    const r = this.session.render();
    if (r) { this.layer.version++; this.app.markDirty(); }
  }
  up(e) {
    if (this.vErase) return this._vectorEraseEnd();
    const s = this.session;
    if (!s) return;
    const app = this.app, doc = this.doc, layer = this.layer;
    const rect = s.end();
    const preview = layer.preview;
    if (rect) {
      if (layer.type === 'vector') {
        const rec = s.record();
        doc.structural('Vector stroke', () => {
          layer.strokes = [...layer.strokes, rec];
          const old = layer.canvas; layer.canvas = preview; layer.ctx = preview.getContext('2d');
          app.releasePreview(old);
          layer.version++;
        });
      } else {
        const before = layer.ctx.getImageData(rect.x, rect.y, rect.w, rect.h);
        const after = preview.getContext('2d').getImageData(rect.x, rect.y, rect.w, rect.h);
        const old = layer.canvas;
        layer.canvas = preview; layer.ctx = preview.getContext('2d');
        app.releasePreview(old);
        doc.pushPixelHistory(this.labelFor(), layer, rect, before, after);
      }
      if (this.kind === 'brush') app.colors.pushHistory();
      app.brushes.recordUse(this.kind);
    } else app.releasePreview(preview);
    layer.preview = null;
    doc.touch(layer);
    const last = s.samples[s.samples.length - 1];
    if (last) this.lastEnd = { layer, pt: { x: last.x, y: last.y, p: last.p, tx: 0, ty: 0 } };
    s.dispose();
    this.session = null; this.busy = false;
    app.markDirty();
  }
  cancel() {
    if (this.session) {
      this.app.releasePreview(this.layer.preview);
      this.layer.preview = null; this.layer.version++;
      this.session.dispose(); this.session = null; this.busy = false; this.app.markDirty();
    }
  }
  labelFor() { return { brush: 'Brush stroke', eraser: 'Erase', blur: 'Blur', smudge: 'Smudge' }[this.kind]; }

  // ----- vector eraser: removes whole strokes it touches -----
  _vectorEraseStart(layer, e) {
    this.vErase = { layer, removed: new Set(), dirty: false };
    this.busy = true;
    this._vectorEraseMove({ ...e, coalesced: [e] });
  }
  _vectorEraseMove(e) {
    const v = this.vErase, R = this.brush.size / 2;
    for (const c of e.coalesced) {
      for (const st of v.layer.strokes) {
        if (v.removed.has(st)) continue;
        const rr = R + st.brush.size / 2;
        const fns = buildSymmetry(st.symmetry) || [null];
        if (fns.some((f) => strokeHit(st.samples, f, c.x, c.y, rr))) { v.removed.add(st); v.dirty = true; }
      }
    }
  }
  _vectorEraseRender() {
    const v = this.vErase;
    v.dirty = false;
    if (!v.layer.preview) v.layer.preview = this.app.acquirePreview();
    const p = v.layer.preview;
    p.getContext('2d').clearRect(0, 0, p.width, p.height);
    for (const st of v.layer.strokes) if (!v.removed.has(st)) paintRecordedStroke(st, p, buildSymmetry(st.symmetry));
    v.layer.version++;
    this.app.markDirty();
  }
  _vectorEraseEnd() {
    const v = this.vErase;
    this.vErase = null; this.busy = false;
    if (v.layer.preview) { this.app.releasePreview(v.layer.preview); v.layer.preview = null; }
    if (v.removed.size) {
      this.doc.structural('Erase vector strokes', () => { v.layer.strokes = v.layer.strokes.filter((s) => !v.removed.has(s)); });
      this.doc.rerender(v.layer);
    } else v.layer.version++;
    this.app.markDirty();
  }

  options() {
    const app = this.app, b = this.brush, t = this.kind;
    const size = slider({ label: 'Size', min: 0.5, max: 1000, step: 0.1, curve: 2.6, value: b.size, unit: 'px', compact: true, onInput: (v) => app.brushes.update(t, { size: v }) });
    const op = slider({ label: t === 'blur' || t === 'smudge' ? 'Strength' : 'Opacity', min: 0, max: 100, value: (t === 'blur' || t === 'smudge' ? b.strength : b.opacity) * 100, unit: '%', compact: true, onInput: (v) => app.brushes.update(t, t === 'blur' || t === 'smudge' ? { strength: v / 100 } : { opacity: v / 100 }) });
    const stab = slider({ label: 'Stabilizer', min: 0, max: 100, value: b.stabilization * 100, unit: '', compact: true, onInput: (v) => app.brushes.update(t, { stabilization: v / 100 }) });
    const name = h('button', { class: 'opt-brushname', title: 'Open brush library' }, h('span', { class: 'opt-k' }, t.toUpperCase()), h('b', {}, b.name), h('em', {}, fmtNum(b.size, 1)));
    name.addEventListener('click', () => app.ui.openBrushLibrary(t, name));
    const off = app.brushes.on('change', (tool) => {
      if (tool && tool !== t) return;
      const c = this.brush;
      size.set(c.size); op.set((t === 'blur' || t === 'smudge' ? c.strength : c.opacity) * 100); stab.set(c.stabilization * 100);
      name.querySelector('b').textContent = c.name; name.querySelector('em').textContent = fmtNum(c.size, 1);
    });
    const el = h('div', { class: 'opts' }, name, size, op, stab);
    el._cleanup = off;
    return el;
  }
}
