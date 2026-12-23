// Input Controller: real pointer / pen / touch input on the canvas.
// Converts events into document coordinates with pressure + tilt and
// high-frequency coalesced samples, and handles navigation gestures.
import { ZOOM_MIN, ZOOM_MAX } from '../engine/view.js';
import { clamp } from '../core/util.js';

const PAINTISH = new Set(['brush', 'eraser', 'blur', 'smudge', 'fill', 'gradient', 'shape']);

export class InputController {
  constructor(app, el) {
    this.app = app; this.el = el;
    this.pointers = new Map();
    this.mode = null; // 'tool' | 'pan' | 'gesture' | 'pick' | 'fxpoint'
    this.space = false; this.penSeen = false;
    this.hoverPos = null;
    el.addEventListener('pointerdown', (e) => this.down(e));
    el.addEventListener('pointermove', (e) => this.move(e));
    el.addEventListener('pointerup', (e) => this.up(e));
    el.addEventListener('pointercancel', (e) => this.up(e, true));
    el.addEventListener('pointerleave', () => { if (!this.mode) { this.hoverPos = null; app.requestRender(); } });
    el.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('dblclick', (e) => { if (app.toolId === 'hand') app.run('view.fit'); e.preventDefault(); });
    window.addEventListener('keydown', (e) => { if (e.code === 'Space' && !e.repeat && !app.isTyping(e)) { this.space = true; this.updateCursor(); } });
    window.addEventListener('keyup', (e) => { if (e.code === 'Space') { this.space = false; this.updateCursor(); } });
    window.addEventListener('blur', () => { this.space = false; });
  }
  get view() { return this.app.view; }

  sample(e) {
    const s = { x: e.clientX, y: e.clientY };
    const d = this.view.screenToDoc(s.x, s.y);
    let p = 1;
    if (e.pointerType === 'pen') { p = e.pressure > 0 ? e.pressure : (e.buttons ? 0.02 : 0); p = this.app.pressureCurve(p); }
    else if (e.pointerType === 'mouse') p = this.app.settings.mousePressure ?? 1;
    else if (e.pointerType === 'touch') p = e.pressure > 0 && e.pressure !== 0.5 && e.pressure !== 1 ? this.app.pressureCurve(e.pressure) : 1;
    return { x: d.x, y: d.y, sx: s.x, sy: s.y, p, tx: e.tiltX || 0, ty: e.tiltY || 0, t: e.timeStamp || performance.now() };
  }
  evt(e, coalesced) {
    const base = this.sample(e);
    return { ...base, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey, button: e.button, pointerType: e.pointerType, coalesced: coalesced || [base] };
  }

  down(e) {
    const app = this.app;
    app.hud.ping();
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    if (e.pointerType === 'pen') this.penSeen = true;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    // two fingers: navigation gesture (cancels a just-started stroke)
    const touches = [...this.pointers.values()].filter((p) => p.type === 'touch');
    if (e.pointerType === 'touch' && touches.length >= 2) {
      if (this.mode === 'tool') app.cancelToolOps();
      this.startGesture(); return;
    }
    if (e.pointerType === 'touch' && this.penSeen && app.settings.palmRejection) { this.mode = 'touchpan'; this.last = { x: e.clientX, y: e.clientY }; return; }
    if (this.mode) return;
    this.el.setPointerCapture(e.pointerId);
    this.activeId = e.pointerId;
    if (e.button === 1 || this.space || (e.button === 0 && app.toolId === 'hand' && !e.shiftKey)) {
      if (app.toolId !== 'hand' || e.button === 1 || this.space) { this.mode = 'pan'; this.last = { x: e.clientX, y: e.clientY }; this.updateCursor(); return; }
    }
    // pen barrel button (reported as right button) = eyedropper
    if (e.button === 2 && e.pointerType === 'pen') { this.mode = 'pick'; app.tools.eyedropper.down(this.evt(e)); return; }
    if (e.button === 2) return;
    // pen eraser end (Windows Ink reports button 5 / buttons bit 32) = temporary eraser
    if (e.pointerType === 'pen' && (e.button === 5 || (e.buttons & 32)) && app.toolId !== 'eraser') {
      this.restoreTool = app.toolId; app.setTool('eraser');
    }
    // FX workspace: clicking the canvas positions point parameters
    if (app.fxSession.active) {
      const pp = app.fxSession.pointParam();
      if (pp) { this.mode = 'fxpoint'; this.fxPoint(e, pp); }
      return;
    }
    // Alt = temporary eyedropper for painting tools
    if (e.altKey && PAINTISH.has(app.toolId)) { this.mode = 'pick'; app.tools.eyedropper.down(this.evt(e)); return; }
    this.mode = 'tool';
    app.tool.down(this.evt(e));
    app.requestRender();
  }
  move(e) {
    const app = this.app;
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    if (this.mode === 'gesture') { this.gestureMove(); return; }
    this.hoverPos = { x: e.clientX, y: e.clientY };
    if (this.mode === 'pan' || this.mode === 'touchpan') {
      if (this.mode === 'touchpan' && e.pointerType !== 'touch') return;
      this.view.panBy(e.clientX - this.last.x, e.clientY - this.last.y);
      this.last = { x: e.clientX, y: e.clientY };
      return;
    }
    if (e.pointerId !== this.activeId && this.mode) return;
    if (this.mode === 'fxpoint') { this.fxPoint(e, app.fxSession.pointParam()); return; }
    if (this.mode === 'pick') { app.tools.eyedropper.move(this.evt(e)); return; }
    if (this.mode === 'tool') {
      const list = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      const co = list.length ? list.map((c) => this.sample(c)) : null;
      app.tool.move(this.evt(e, co));
      app.requestRender();
      return;
    }
    app.tool.hover?.(this.evt(e));
    this.updateCursor();
    app.requestRender();
  }
  up(e, cancelled) {
    const app = this.app;
    this.pointers.delete(e.pointerId);
    if (this.mode === 'gesture') { if (this.pointers.size < 2) { this.mode = this.pointers.size ? 'gesture-end' : null; } return; }
    if (this.mode === 'gesture-end') { if (!this.pointers.size) this.mode = null; return; }
    if (this.mode === 'touchpan') { if (![...this.pointers.values()].some((p) => p.type === 'touch')) this.mode = null; return; }
    if (e.pointerId !== this.activeId) return;
    try { this.el.releasePointerCapture(e.pointerId); } catch {}
    const m = this.mode;
    this.mode = null; this.activeId = null;
    if (m === 'pick') app.tools.eyedropper.up(this.evt(e));
    else if (m === 'tool') { if (cancelled && app.tool.cancel) app.tool.cancel(); else app.tool.up(this.evt(e)); }
    if (this.restoreTool) { const t = this.restoreTool; this.restoreTool = null; app.setTool(t); }
    this.updateCursor();
    app.requestRender();
  }
  fxPoint(e, pp) {
    const s = this.app.fxSession, d = this.view.screenToDoc(e.clientX, e.clientY), doc = this.app.doc;
    s.setParam(pp.id, [clamp(d.x / doc.width), clamp(d.y / doc.height)]);
    s.emit('param', pp.id);
  }

  startGesture() {
    const [a, b] = [...this.pointers.values()];
    this.mode = 'gesture';
    this.g = { a, b, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, dist: Math.hypot(b.x - a.x, b.y - a.y), ang: Math.atan2(b.y - a.y, b.x - a.x), zoom: this.view.zoom, rot: this.view.rot };
  }
  gestureMove() {
    const pts = [...this.pointers.values()];
    if (pts.length < 2) return;
    const [a, b] = pts, v = this.view, g = this.g;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const dist = Math.hypot(b.x - a.x, b.y - a.y), ang = Math.atan2(b.y - a.y, b.x - a.x);
    v.panBy(mid.x - g.mid.x, mid.y - g.mid.y);
    v.zoomAt(clamp(g.zoom * (dist / Math.max(1, g.dist)), ZOOM_MIN, ZOOM_MAX), mid.x, mid.y);
    let r = g.rot + (ang - g.ang);
    if (this.app.settings.snapRotation && Math.abs(((r % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2)) < 0.06) r = Math.round(r / (Math.PI / 2)) * (Math.PI / 2);
    v.rotateAt(r, mid.x, mid.y);
    g.mid = mid;
  }
  wheel(e) {
    e.preventDefault();
    const app = this.app, v = this.view;
    app.hud.ping();
    if (e.shiftKey && !e.ctrlKey) { v.rotateAt(v.rot + Math.sign(e.deltaY || e.deltaX) * (Math.PI / 36), e.clientX, e.clientY); return; }
    if (e.altKey) { app.run(e.deltaY < 0 ? 'brush.bigger' : 'brush.smaller'); return; }
    const dy = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
    if (e.ctrlKey) { v.zoomAt(v.zoom * Math.exp(-dy * 0.01), e.clientX, e.clientY); return; } // pinch / Ctrl+wheel
    // A mouse wheel moves in whole notches (wheelDelta multiples of 120) without a
    // horizontal component; anything else is a touchpad two-finger scroll -> pan.
    const notch = e.deltaMode === 1 || (e.deltaX === 0 && e.wheelDeltaY && Math.abs(e.wheelDeltaY) % 120 === 0);
    if (!notch && this.app.settings.touchpadPan !== false) { v.panBy(-e.deltaX, -dy); return; }
    v.zoomAt(v.zoom * Math.exp(-dy * 0.0018), e.clientX, e.clientY);
  }
  updateCursor() {
    const app = this.app;
    let c = app.tool.cursor?.() || 'crosshair';
    if (this.space || this.mode === 'pan') c = this.mode === 'pan' ? 'grabbing' : 'grab';
    else if (app.fxSession.active) c = app.fxSession.pointParam() ? 'crosshair' : 'default';
    if (this.el.style.cursor !== c) this.el.style.cursor = c;
  }
}
