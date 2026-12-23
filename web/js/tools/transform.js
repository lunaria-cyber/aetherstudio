// Transform tool: move / scale / rotate / flip the active layer or the
// selected pixels. Text and vector layers stay editable (their data is
// transformed instead of the pixels).
import { Tool } from './base.js';
import { button } from '../ui/widgets.js';
import { makeCanvas, h } from '../core/util.js';
import { maskBounds } from '../engine/document.js';

const HANDLES = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];

export class TransformTool extends Tool {
  constructor(app) { super(app); this.id = 'transform'; this.t = null; }
  cursor() { return this.hoverCursor || 'move'; }
  activate() { const l = this.doc.active; if (l && l.type !== 'folder' && !l.locked && l.canvas) this.begin(true); }
  deactivate() { if (this.t) this.commit(); }

  begin(quiet = false) {
    if (this.t) return true;
    const app = this.app, doc = this.doc;
    const layer = quiet ? doc.active : this.pixelLayer({ allowVector: true, allowText: true });
    if (!layer) return false;
    let float, base = null, bounds;
    const sel = doc.selection && layer.type === 'raster' ? doc.selection : null;
    if (layer.type === 'raster') {
      if (sel) {
        float = makeCanvas(doc.width, doc.height);
        const fx = float.getContext('2d');
        fx.drawImage(layer.canvas, 0, 0); fx.globalCompositeOperation = 'destination-in'; fx.drawImage(sel.canvas, 0, 0);
        base = makeCanvas(doc.width, doc.height);
        const bx = base.getContext('2d');
        bx.drawImage(layer.canvas, 0, 0); bx.globalCompositeOperation = 'destination-out'; bx.drawImage(sel.canvas, 0, 0);
        bounds = maskBounds(float) || sel.bounds;
      } else {
        float = layer.canvas;
        bounds = maskBounds(layer.canvas);
      }
    } else {
      float = layer.canvas;
      bounds = maskBounds(layer.canvas);
    }
    if (!bounds) { if (!quiet) app.toast('Nothing to transform on this layer', 'warn'); return false; }
    const box = { x: bounds.x0, y: bounds.y0, w: bounds.x1 - bounds.x0, h: bounds.y1 - bounds.y0 };
    this.t = { layer, float, base, sel, box, cx: box.x + box.w / 2, cy: box.y + box.h / 2, tx: 0, ty: 0, rot: 0, sx: 1, sy: 1 };
    layer.preview = app.acquirePreview();
    this.render();
    app.ui.refreshOptions();
    return true;
  }
  matrix(t = this.t) {
    return new DOMMatrix().translate(t.cx + t.tx, t.cy + t.ty).rotate((t.rot * 180) / Math.PI).scale(t.sx, t.sy).translate(-t.cx, -t.cy);
  }
  render() {
    const t = this.t, p = t.layer.preview, x = p.getContext('2d');
    x.save();
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, p.width, p.height);
    if (t.base) x.drawImage(t.base, 0, 0);
    x.setTransform(this.matrix());
    x.imageSmoothingQuality = 'high';
    x.drawImage(t.float, 0, 0);
    x.restore();
    t.layer.version++;
    this.app.markDirty();
  }
  corners() {
    const t = this.t, m = this.matrix(), b = t.box;
    return HANDLES.map(([hx, hy]) => m.transformPoint(new DOMPoint(b.x + (hx + 1) * b.w / 2, b.y + (hy + 1) * b.h / 2)));
  }
  hit(e) {
    const v = this.app.view, cs = this.corners().map((p) => v.docToScreen(p.x, p.y));
    for (let i = 0; i < cs.length; i++) if (Math.hypot(cs[i].x - e.sx, cs[i].y - e.sy) < 9) return { type: 'scale', i };
    const top = cs[1], c = v.docToScreen(this.t.cx + this.t.tx, this.t.cy + this.t.ty);
    const dir = { x: top.x - c.x, y: top.y - c.y }, L = Math.hypot(dir.x, dir.y) || 1;
    const rh = { x: top.x + (dir.x / L) * 26, y: top.y + (dir.y / L) * 26 };
    if (Math.hypot(rh.x - e.sx, rh.y - e.sy) < 10) return { type: 'rotate' };
    // inside test in local box space
    const inv = this.matrix().inverse(), q = inv.transformPoint(new DOMPoint(e.x, e.y)), b = this.t.box;
    if (q.x >= b.x && q.x <= b.x + b.w && q.y >= b.y && q.y <= b.y + b.h) return { type: 'move' };
    return { type: 'rotate' };
  }
  hover(e) {
    if (!this.t) { this.hoverCursor = 'move'; return; }
    const hh = this.hit(e);
    this.hoverCursor = hh.type === 'move' ? 'move' : hh.type === 'rotate' ? 'alias' : 'nwse-resize';
  }
  down(e) {
    if (!this.t && !this.begin()) return;
    const hit = this.hit(e);
    this.drag = { hit, start: { x: e.x, y: e.y }, orig: { ...this.t } };
    this.busy = true;
  }
  move(e) {
    const d = this.drag, t = this.t;
    if (!d) return;
    const o = d.orig;
    if (d.hit.type === 'move') { t.tx = o.tx + e.x - d.start.x; t.ty = o.ty + e.y - d.start.y; }
    else if (d.hit.type === 'rotate') {
      const c = { x: o.cx + o.tx, y: o.cy + o.ty };
      let a = o.rot + Math.atan2(e.y - c.y, e.x - c.x) - Math.atan2(d.start.y - c.y, d.start.x - c.x);
      if (e.shift) a = Math.round(a / (Math.PI / 12)) * (Math.PI / 12);
      t.rot = a;
    } else {
      const [hx, hy] = HANDLES[d.hit.i], b = o.box;
      const R = new DOMMatrix().rotate((o.rot * 180) / Math.PI);
      const A = { x: -hx * b.w / 2, y: -hy * b.h / 2 };
      const SA = R.transformPoint(new DOMPoint(A.x * o.sx, A.y * o.sy));
      const Wa = { x: o.cx + o.tx + SA.x, y: o.cy + o.ty + SA.y };
      const q = R.inverse().transformPoint(new DOMPoint(e.x - Wa.x, e.y - Wa.y));
      let sx = hx ? (q.x * hx) / b.w : o.sx, sy = hy ? (q.y * hy) / b.h : o.sy;
      if (hx && Math.abs(sx) < 0.005) sx = 0.005 * Math.sign(sx || 1);
      if (hy && Math.abs(sy) < 0.005) sy = 0.005 * Math.sign(sy || 1);
      if (e.shift && hx && hy) { const s = Math.max(Math.abs(sx / o.sx), Math.abs(sy / o.sy)); sx = Math.sign(sx) * Math.abs(o.sx) * s; sy = Math.sign(sy) * Math.abs(o.sy) * s; }
      t.sx = sx; t.sy = sy;
      const SA2 = R.transformPoint(new DOMPoint(A.x * sx, A.y * sy));
      t.tx = Wa.x - SA2.x - o.cx; t.ty = Wa.y - SA2.y - o.cy;
    }
    this.render();
  }
  up() { this.drag = null; this.busy = false; }
  flip(axis) { if (!this.t && !this.begin()) return; if (axis === 'h') this.t.sx *= -1; else this.t.sy *= -1; this.render(); }
  rotate90() { if (!this.t && !this.begin()) return; this.t.rot += Math.PI / 2; this.render(); }
  reset() { if (!this.t) return; Object.assign(this.t, { tx: 0, ty: 0, rot: 0, sx: 1, sy: 1 }); this.render(); }

  commit() {
    const t = this.t;
    if (!t) return;
    this.t = null;
    const app = this.app, doc = this.doc, layer = t.layer, m = this.matrix(t);
    const identity = !t.tx && !t.ty && !t.rot && t.sx === 1 && t.sy === 1;
    const preview = layer.preview;
    layer.preview = null;
    if (!identity) {
      if (layer.type === 'raster') {
        doc.editPixels('Transform', layer, (ctx) => { ctx.save(); ctx.globalCompositeOperation = 'copy'; ctx.drawImage(preview, 0, 0); ctx.restore(); });
        if (t.sel) {
          const ns = makeCanvas(doc.width, doc.height), nx = ns.getContext('2d');
          nx.setTransform(m); nx.drawImage(t.sel.canvas, 0, 0);
          doc.setSelection(ns, 'Transform selection');
        }
      } else if (layer.type === 'text') {
        doc.structural('Transform text', () => {
          const p = m.transformPoint(new DOMPoint(layer.text.x, layer.text.y));
          layer.text = { ...layer.text, x: p.x, y: p.y, rot: (layer.text.rot || 0) + t.rot, sx: (layer.text.sx || 1) * t.sx, sy: (layer.text.sy || 1) * t.sy };
        });
        doc.rerender(layer);
      } else if (layer.type === 'vector') {
        const scale = Math.sqrt(Math.abs(t.sx * t.sy));
        doc.structural('Transform vector', () => {
          layer.strokes = layer.strokes.map((s) => ({
            ...s,
            brush: { ...s.brush, size: s.brush.size * scale, angle: (s.brush.angle || 0) + (t.rot * 180) / Math.PI },
            samples: s.samples.map((a) => { const p = m.transformPoint(new DOMPoint(a[0], a[1])); return [p.x, p.y, a[2], a[3], a[4], a[5]]; }),
            symmetry: s.symmetry ? (() => { const c = m.transformPoint(new DOMPoint(s.symmetry.cx, s.symmetry.cy)); return { ...s.symmetry, cx: c.x, cy: c.y, angle: s.symmetry.angle + (t.rot * 180) / Math.PI }; })() : null,
          }));
        });
        doc.rerender(layer);
      }
    }
    app.releasePreview(preview);
    layer.version++;
    app.markDirty();
    app.ui.refreshOptions();
  }
  cancel() {
    const t = this.t;
    if (!t) return;
    this.t = null;
    this.app.releasePreview(t.layer.preview);
    t.layer.preview = null; t.layer.version++;
    this.app.markDirty();
    this.app.ui.refreshOptions();
  }
  key(e) {
    if (!this.t) return false;
    if (e.key === 'Enter') { this.commit(); return true; }
    if (e.key === 'Escape') { this.cancel(); return true; }
    const step = e.shiftKey ? 10 : 1;
    const arrows = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (arrows[e.key]) { this.t.tx += arrows[e.key][0]; this.t.ty += arrows[e.key][1]; this.render(); return true; }
    return false;
  }
  drawOverlay(ctx, view) {
    if (!this.t) return;
    const cs = this.corners().map((p) => view.docToScreen(p.x, p.y));
    ctx.save();
    ctx.strokeStyle = '#54d9ff'; ctx.lineWidth = 1;
    ctx.beginPath(); [0, 2, 4, 6].forEach((i, k) => (k ? ctx.lineTo(cs[i].x, cs[i].y) : ctx.moveTo(cs[i].x, cs[i].y))); ctx.closePath(); ctx.stroke();
    const c = view.docToScreen(this.t.cx + this.t.tx, this.t.cy + this.t.ty), top = cs[1];
    const dir = { x: top.x - c.x, y: top.y - c.y }, L = Math.hypot(dir.x, dir.y) || 1;
    const rh = { x: top.x + (dir.x / L) * 26, y: top.y + (dir.y / L) * 26 };
    ctx.beginPath(); ctx.moveTo(top.x, top.y); ctx.lineTo(rh.x, rh.y); ctx.stroke();
    ctx.fillStyle = '#0d1320';
    ctx.beginPath(); ctx.arc(rh.x, rh.y, 5.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    for (const p of cs) { ctx.fillRect(p.x - 4, p.y - 4, 8, 8); ctx.strokeRect(p.x - 4, p.y - 4, 8, 8); }
    ctx.beginPath(); ctx.moveTo(c.x - 5, c.y); ctx.lineTo(c.x + 5, c.y); ctx.moveTo(c.x, c.y - 5); ctx.lineTo(c.x, c.y + 5); ctx.stroke();
    ctx.restore();
  }
  options() {
    const t = this.t;
    const info = h('span', { class: 'opt-info' }, t ? `${Math.round(t.box.w * Math.abs(t.sx))} × ${Math.round(t.box.h * Math.abs(t.sy))} px · ${Math.round((t.rot * 180) / Math.PI)}°` : 'Drag on the canvas to transform the active layer or selection');
    return h('div', { class: 'opts' },
      button({ iconName: 'flipH', title: 'Flip horizontal', onClick: () => this.flip('h') }),
      button({ iconName: 'flipV', title: 'Flip vertical', onClick: () => this.flip('v') }),
      button({ iconName: 'rotate', title: 'Rotate 90°', onClick: () => this.rotate90() }),
      button({ label: 'Reset', onClick: () => this.reset() }),
      info,
      h('span', { class: 'spacer' }),
      button({ label: 'Cancel', title: 'Esc', onClick: () => this.cancel() }),
      button({ label: 'Apply', iconName: 'apply', kind: 'primary', title: 'Enter', onClick: () => this.commit() }));
  }
}
