// Rulers & symmetry: constrain strokes to a straight line or circle, or mirror
// every dab (vertical / horizontal / quad / radial / kaleidoscope).
import { Emitter } from '../core/events.js';

export const RULER_TYPES = [
  { id: 'none', label: 'Off' }, { id: 'straight', label: 'Straight' }, { id: 'circle', label: 'Circle' },
  { id: 'symmetry', label: 'Symmetry' },
];
export const SYMMETRY_MODES = [
  { id: 'vertical', label: 'Mirror ⇆' }, { id: 'horizontal', label: 'Mirror ⇅' }, { id: 'quad', label: 'Quad' },
  { id: 'radial', label: 'Radial' }, { id: 'kaleido', label: 'Kaleidoscope' },
];

export class RulerManager extends Emitter {
  constructor() {
    super();
    this.type = 'none';
    this.straight = null; this.circle = null;
    this.sym = { mode: 'vertical', cx: 0, cy: 0, angle: 0, count: 6 };
  }
  resetFor(doc) {
    const w = doc.width, h = doc.height;
    this.straight = { x1: w * 0.25, y1: h * 0.5, x2: w * 0.75, y2: h * 0.5 };
    this.circle = { cx: w / 2, cy: h / 2, r: Math.min(w, h) * 0.3 };
    this.sym = { ...this.sym, cx: w / 2, cy: h / 2, angle: 0 };
    this.emit('change');
  }
  setType(t) { this.type = t; this.emit('change'); }
  get active() { return this.type !== 'none'; }

  // stroke constraint function or null
  constrainFn() {
    if (this.type === 'straight') {
      const { x1, y1, x2, y2 } = this.straight;
      const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L;
      return (p, s) => { const t = (p.x - s.x) * ux + (p.y - s.y) * uy; return { x: s.x + ux * t, y: s.y + uy * t }; };
    }
    if (this.type === 'circle') {
      const { cx, cy } = this.circle;
      return (p, s) => {
        const r0 = Math.hypot(s.x - cx, s.y - cy) || 1;
        const a = Math.atan2(p.y - cy, p.x - cx);
        return { x: cx + Math.cos(a) * r0, y: cy + Math.sin(a) * r0 };
      };
    }
    return null;
  }
  symmetrySpec() { return this.type === 'symmetry' ? { ...this.sym } : null; }
  symmetryFns() { return buildSymmetry(this.symmetrySpec()); }

  // ----- handles (doc coords) -----
  handles() {
    if (this.type === 'straight') { const s = this.straight; return [{ id: 'p1', x: s.x1, y: s.y1 }, { id: 'p2', x: s.x2, y: s.y2 }, { id: 'mid', x: (s.x1 + s.x2) / 2, y: (s.y1 + s.y2) / 2 }]; }
    if (this.type === 'circle') { const c = this.circle; return [{ id: 'c', x: c.cx, y: c.cy }, { id: 'r', x: c.cx + c.r, y: c.cy }]; }
    if (this.type === 'symmetry') {
      const s = this.sym, a = (s.angle * Math.PI) / 180, L = 120;
      return [{ id: 'c', x: s.cx, y: s.cy }, { id: 'a', x: s.cx + Math.cos(a - Math.PI / 2) * L, y: s.cy + Math.sin(a - Math.PI / 2) * L, screenOffset: true }];
    }
    return [];
  }
  dragHandle(id, p, start, orig) {
    if (this.type === 'straight') {
      const s = this.straight;
      if (id === 'p1') { s.x1 = p.x; s.y1 = p.y; } else if (id === 'p2') { s.x2 = p.x; s.y2 = p.y; }
      else { const dx = p.x - start.x, dy = p.y - start.y; s.x1 = orig.x1 + dx; s.y1 = orig.y1 + dy; s.x2 = orig.x2 + dx; s.y2 = orig.y2 + dy; }
    } else if (this.type === 'circle') {
      const c = this.circle;
      if (id === 'c') { c.cx = p.x; c.cy = p.y; } else c.r = Math.max(4, Math.hypot(p.x - c.cx, p.y - c.cy));
    } else if (this.type === 'symmetry') {
      const s = this.sym;
      if (id === 'c') { s.cx = p.x; s.cy = p.y; } else s.angle = Math.round((Math.atan2(p.y - s.cy, p.x - s.cx) * 180) / Math.PI + 90);
    }
    this.emit('change');
  }
  snapshot() { return structuredClone({ straight: this.straight, circle: this.circle, sym: this.sym }); }

  drawOverlay(ctx, view, active) {
    if (this.type === 'none') return;
    const S = (x, y) => view.docToScreen(x, y);
    ctx.save();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = 'rgba(139,120,255,0.85)';
    ctx.setLineDash([6, 5]);
    if (this.type === 'straight') {
      const s = this.straight, a = S(s.x1, s.y1), b = S(s.x2, s.y2);
      const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1, k = 4000 / L;
      ctx.beginPath(); ctx.moveTo(a.x - dx * k, a.y - dy * k); ctx.lineTo(b.x + dx * k, b.y + dy * k); ctx.stroke();
    } else if (this.type === 'circle') {
      const c = this.circle, p = S(c.cx, c.cy);
      ctx.beginPath(); ctx.arc(p.x, p.y, c.r * view.zoom, 0, Math.PI * 2); ctx.stroke();
    } else {
      const s = this.sym, c = S(s.cx, s.cy);
      const axes = [];
      const th = (s.angle * Math.PI) / 180 + view.rot;
      if (s.mode === 'vertical') axes.push(th + Math.PI / 2);
      else if (s.mode === 'horizontal') axes.push(th);
      else if (s.mode === 'quad') axes.push(th, th + Math.PI / 2);
      else { const n = Math.max(2, s.count | 0); for (let k = 0; k < n; k++) axes.push(th - Math.PI / 2 + (k * 2 * Math.PI) / n); }
      const radial = s.mode === 'radial' || s.mode === 'kaleido';
      for (const a of axes) {
        ctx.beginPath();
        ctx.moveTo(c.x - (radial ? 0 : Math.cos(a) * 4000), c.y - (radial ? 0 : Math.sin(a) * 4000));
        ctx.lineTo(c.x + Math.cos(a) * 4000, c.y + Math.sin(a) * 4000);
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);
    if (active) {
      for (const hnd of this.handles()) {
        const p = S(hnd.x, hnd.y);
        ctx.fillStyle = '#0d1320'; ctx.strokeStyle = '#8b78ff'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(p.x, p.y, 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
    }
    ctx.restore();
  }
}

// Build dab transform functions for a symmetry spec (also used to replay vector strokes)
export function buildSymmetry(spec) {
    if (!spec) return null;
    const { mode, cx, cy, angle, count } = spec;
    const th = (angle * Math.PI) / 180;
    const rot = (a) => (x, y, ang) => {
      const c = Math.cos(a), s = Math.sin(a), dx = x - cx, dy = y - cy;
      return [cx + dx * c - dy * s, cy + dx * s + dy * c, ang + a];
    };
    // reflection across an axis through (cx,cy) at angle phi
    const refl = (phi) => (x, y, ang) => {
      const c = Math.cos(2 * phi), s = Math.sin(2 * phi), dx = x - cx, dy = y - cy;
      return [cx + dx * c + dy * s, cy + dx * s - dy * c, 2 * phi - ang];
    };
    const vAxis = th + Math.PI / 2; // vertical mirror line
    if (mode === 'vertical') return [null, refl(vAxis)];
    if (mode === 'horizontal') return [null, refl(th)];
    if (mode === 'quad') return [null, refl(vAxis), refl(th), rot(Math.PI)];
    const n = Math.max(2, Math.min(32, count | 0));
    const list = [null];
    for (let k = 1; k < n; k++) list.push(rot((k * 2 * Math.PI) / n));
    if (mode === 'kaleido') for (let k = 0; k < n; k++) list.push(refl(th + (k * Math.PI) / n));
    return list;
}
