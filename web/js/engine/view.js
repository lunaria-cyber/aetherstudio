// Canvas Controller: viewport transform between document pixels and screen
// (CSS) pixels. Pan / zoom / rotation / flip; independent of UI layout so
// Focus Mode can expand the workspace without touching the view.
import { Emitter } from '../core/events.js';
import { clamp } from '../core/util.js';

export const ZOOM_MIN = 0.02, ZOOM_MAX = 64;

export class View extends Emitter {
  constructor() {
    super();
    this.zoom = 1; this.rot = 0; this.flip = false;
    this.cx = 0; this.cy = 0; // screen position of the document centre
    this.docW = 1; this.docH = 1;
  }
  setDoc(w, h) { this.docW = w; this.docH = h; }

  docToScreen(x, y) {
    let dx = (x - this.docW / 2) * this.zoom, dy = (y - this.docH / 2) * this.zoom;
    if (this.flip) dx = -dx;
    const c = Math.cos(this.rot), s = Math.sin(this.rot);
    return { x: this.cx + dx * c - dy * s, y: this.cy + dx * s + dy * c };
  }
  screenToDoc(sx, sy) {
    const dx = sx - this.cx, dy = sy - this.cy;
    const c = Math.cos(-this.rot), s = Math.sin(-this.rot);
    let x = (dx * c - dy * s) / this.zoom, y = (dx * s + dy * c) / this.zoom;
    if (this.flip) x = -x;
    return { x: x + this.docW / 2, y: y + this.docH / 2 };
  }
  // Column-major mat3 mapping doc px -> device px.
  docToScreenMatrix(dpr) {
    const z = this.zoom * dpr, c = Math.cos(this.rot), s = Math.sin(this.rot), f = this.flip ? -1 : 1;
    const a = c * z * f, b = s * z * f, cc = -s * z, d = c * z;
    const ox = this.cx * dpr - (a * this.docW / 2 + cc * this.docH / 2);
    const oy = this.cy * dpr - (b * this.docW / 2 + d * this.docH / 2);
    return new Float32Array([a, b, 0, cc, d, 0, ox, oy, 1]);
  }
  changed() { this.emit('change'); }

  panBy(dx, dy) { this.cx += dx; this.cy += dy; this.changed(); }
  zoomAt(newZoom, sx, sy) {
    newZoom = clamp(newZoom, ZOOM_MIN, ZOOM_MAX);
    const p = this.screenToDoc(sx, sy);
    this.zoom = newZoom;
    const q = this.docToScreen(p.x, p.y);
    this.cx += sx - q.x; this.cy += sy - q.y;
    this.changed();
  }
  rotateAt(rad, sx, sy) {
    const p = this.screenToDoc(sx, sy);
    this.rot = rad;
    const q = this.docToScreen(p.x, p.y);
    this.cx += sx - q.x; this.cy += sy - q.y;
    this.changed();
  }
  setFlip(f, sx, sy) {
    const p = this.screenToDoc(sx, sy);
    this.flip = f;
    const q = this.docToScreen(p.x, p.y);
    this.cx += sx - q.x; this.cy += sy - q.y;
    this.changed();
  }
  fit(rect, margin = 48) {
    const z = Math.min((rect.w - margin * 2) / this.docW, (rect.h - margin * 2) / this.docH);
    this.zoom = clamp(z, ZOOM_MIN, ZOOM_MAX);
    this.rot = 0;
    this.cx = rect.x + rect.w / 2; this.cy = rect.y + rect.h / 2;
    this.changed();
  }
  actualSize(rect) {
    this.zoomAt(1, rect.x + rect.w / 2, rect.y + rect.h / 2);
  }
  snapshot() { return { zoom: this.zoom, rot: this.rot, flip: this.flip, cx: this.cx, cy: this.cy }; }
  restore(s) { Object.assign(this, s); this.changed(); }
}
