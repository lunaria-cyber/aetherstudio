// Application controller: wires the engine systems, tools, commands,
// keyboard shortcuts, focus mode, file management and the render loop.
import { Emitter } from './core/events.js';
import { Storage, Files, Win, isNative } from './core/host.js';
import { makeCanvas, isTypingTarget, debounce, clamp, canvasToBlob } from './core/util.js';
import { Renderer } from './engine/renderer.js';
import { View } from './engine/view.js';
import { Document, Layer } from './engine/document.js';
import { FXEngine } from './engine/fx.js';
import { serializeProject, deserializeProject, exportImage } from './engine/project.js';
import { paintRecordedStroke } from './engine/brushengine.js';
import { BrushManager } from './managers/brushes.js';
import { ColorManager } from './managers/colors.js';
import { RulerManager, buildSymmetry } from './managers/rulers.js';
import { FXSession } from './managers/fxsession.js';
import { InputController } from './controllers/input.js';
import { PaintTool } from './tools/paint.js';
import { SelectTool, LassoTool } from './tools/select.js';
import { TransformTool } from './tools/transform.js';
import { EyedropperTool, FillTool, HandTool, RulerTool, GradientTool, ShapeTool, TextTool, renderTextLayer } from './tools/misc.js';

export const TOOL_DEFS = [
  { id: 'brush', label: 'Brush', icon: 'brush', key: 'B' },
  { id: 'eraser', label: 'Eraser', icon: 'eraser', key: 'E' },
  { id: 'eyedropper', label: 'Eyedropper', icon: 'eyedropper', key: 'I' },
  { id: 'fill', label: 'Bucket Fill', icon: 'fill', key: 'F' },
  { id: 'select', label: 'Selection', icon: 'select', key: 'M' },
  { id: 'lasso', label: 'Lasso', icon: 'lasso', key: 'L' },
  { id: 'transform', label: 'Transform', icon: 'transform', key: 'V' },
  { id: 'text', label: 'Text', icon: 'text', key: 'T' },
  { id: 'shape', label: 'Shape', icon: 'shape', key: 'U' },
  { id: 'blur', label: 'Blur', icon: 'blur', key: 'R' },
  { id: 'smudge', label: 'Smudge', icon: 'smudge', key: 'S' },
  { id: 'hand', label: 'Hand / Pan', icon: 'hand', key: 'H' },
  { id: 'ruler', label: 'Ruler', icon: 'ruler', key: 'K' },
  { id: 'gradient', label: 'Gradient', icon: 'gradient', key: 'G' },
];

export const DEFAULT_SETTINGS = {
  mousePressure: 1, pressureGamma: 1, palmRejection: true, snapRotation: true,
  ambient: true, reducedMotion: 'system', autosaveSec: 60,
  hud: { enabled: true, zoom: true, brush: true, size: true, color: true, dims: true },
  grid: false, rulers: false, guides: true, keymap: {},
};

export class App extends Emitter {
  constructor() {
    super();
    this.settings = structuredClone(DEFAULT_SETTINGS);
    this.brushes = new BrushManager();
    this.colors = new ColorManager();
    this.rulers = new RulerManager();
    this.view = new View();
    this.commands = new Map();
    this.focusMode = false;
    this.fullscreen = false;
    this.dirty = true;
    this._raf = 0;
    this.previewPool = [];
    this.clipboard = null;
    this.lastAutosave = 0;
    this.saveState = 'saved';
  }

  async init({ glCanvas, overlay, ui, hud }) {
    this.glCanvas = glCanvas; this.overlay = overlay; this.octx = overlay.getContext('2d');
    this.renderer = new Renderer(glCanvas);
    this.fxEngine = new FXEngine(this.renderer);
    this.fxSession = new FXSession(this);
    this.ui = ui; this.hud = hud;
    const s = await Storage.getJSON('settings.json', null);
    if (s) this.settings = { ...this.settings, ...s, hud: { ...this.settings.hud, ...(s.hud || {}) }, keymap: s.keymap || {} };
    await Promise.all([this.brushes.load(), this.colors.load()]);
    this.tools = {
      brush: new PaintTool(this, 'brush'), eraser: new PaintTool(this, 'eraser'), blur: new PaintTool(this, 'blur'), smudge: new PaintTool(this, 'smudge'),
      eyedropper: new EyedropperTool(this), fill: new FillTool(this), select: new SelectTool(this), lasso: new LassoTool(this),
      transform: new TransformTool(this), text: new TextTool(this), shape: new ShapeTool(this), hand: new HandTool(this),
      ruler: new RulerTool(this), gradient: new GradientTool(this),
    };
    this.toolId = 'brush';
    this.registerCommands();
    this.input = new InputController(this, glCanvas);
    this.view.on('change', () => { this.requestRender(); this.emit('view'); });
    this.rulers.on('change', () => this.requestRender());
    this.brushes.on('change', () => { this.requestRender(); this.hud.ping(); });
    this.colors.on('change', () => this.hud.ping());
    window.addEventListener('resize', () => this.layout());
    window.addEventListener('keydown', (e) => this.onKey(e), true);
    window.addEventListener('paste', (e) => this.onPaste(e));
    glCanvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.toast('Graphics context lost — restoring…', 'warn'); });
    glCanvas.addEventListener('webglcontextrestored', () => { this.renderer = new Renderer(glCanvas); this.fxEngine = new FXEngine(this.renderer); this.doc.gpu = this.renderer; this.renderer.invalidateAll(this.doc.root); this.renderer.setSelectionMask(this.doc.selection?.canvas || null); this.layout(); this.markDirty(); this.toast('Graphics restored', 'ok'); });
    this.newDocument(1920, 1080, { name: 'Untitled', silent: true });
    setInterval(() => this.autosaveTick(), 5000);
    this.applyAmbient();
  }

  // ---------- settings ----------
  saveSettings = debounce(() => Storage.setJSON('settings.json', this.settings), 400);
  setSetting(path, v) {
    const keys = path.split('.'); let o = this.settings;
    while (keys.length > 1) o = o[keys.shift()];
    o[keys[0]] = v;
    this.saveSettings();
    this.emit('settings', path);
    if (path === 'ambient' || path === 'reducedMotion') this.applyAmbient();
    this.requestRender();
  }
  pressureCurve(p) { return Math.pow(clamp(p), this.settings.pressureGamma || 1); }
  applyAmbient() {
    const sys = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const rm = this.settings.reducedMotion === 'on' || (this.settings.reducedMotion === 'system' && sys);
    document.body.classList.toggle('reduced-motion', rm);
    document.body.classList.toggle('no-ambient', !this.settings.ambient || rm);
  }

  // ---------- document lifecycle ----------
  setDocument(doc, { fit = true } = {}) {
    if (this.fxSession?.active) this.fxSession.cancel();
    if (this.tool?.cancel) this.tool.cancel();
    if (this.tools?.transform?.t) this.tools.transform.cancel();
    const old = this.doc;
    if (old) { for (const l of old.walk()) this.renderer.freeLayer(l); old.removeAllListeners?.(); }
    this.doc = doc;
    doc.gpu = this.renderer;
    doc.layerRenderers.text = (l) => renderTextLayer(l);
    doc.layerRenderers.vector = (l) => { l.ctx.setTransform(1, 0, 0, 1, 0, 0); l.ctx.clearRect(0, 0, doc.width, doc.height); for (const s of l.strokes) paintRecordedStroke(s, l.canvas, buildSymmetry(s.symmetry)); };
    for (const l of doc.walk()) if (l.type === 'text' || l.type === 'vector') doc.layerRenderers[l.type](l);
    this.previewPool = [];
    this.renderer.setDocSize(doc.width, doc.height);
    this.view.setDoc(doc.width, doc.height);
    this.rulers.resetFor(doc);
    doc.on('pixels', () => this.markDirty());
    doc.on('structure', () => { this.markDirty(); this.emit('structure'); this.markModified(); });
    doc.on('active', () => { const tt = this.tools.transform; if (tt.t && tt.t.layer !== doc.active) tt.commit(); this.emit('active'); if (this.toolId === 'text') this.ui.refreshOptions(); });
    doc.on('selection', () => { this.renderer.setSelectionMask(doc.selection?.canvas || null); this.markDirty(); this.emit('selection'); });
    doc.on('resize', () => { this.renderer.invalidateAll(doc.root); this.renderer.setDocSize(doc.width, doc.height); this.view.setDoc(doc.width, doc.height); this.previewPool = []; this.fit(); this.emit('docsize'); });
    doc.history.on('change', () => { this.emit('history'); this.markModified(); this.markDirty(); });
    this.renderer.setSelectionMask(null);
    if (fit) this.fit();
    this.emit('document');
    this.emit('structure');
    this.updateTitle();
    this.markDirty();
  }
  newDocument(w, h, { name = 'Untitled', paper = '#ffffff', paperVisible = true, dpi = 300, silent } = {}) {
    const max = Math.min(this.renderer.maxTex, 8192);
    if (w > max || h > max) { this.toast(`Maximum canvas size on this GPU is ${max}px`, 'warn'); w = Math.min(w, max); h = Math.min(h, max); }
    const doc = new Document(w | 0, h | 0, { name, paper, paperVisible, dpi });
    const l = new Layer('raster', doc.width, doc.height, { name: 'Layer 1' });
    doc.root.children.push(l);
    doc.activeId = l.id;
    doc.modified = false;
    this.setDocument(doc);
    this.saveState = 'saved';
    this.emit('savestate');
    if (!silent) this.toast(`New canvas ${w} × ${h}`, 'ok');
  }
  markModified() { if (this.doc?.modified && this.saveState !== 'unsaved') { this.saveState = 'unsaved'; this.emit('savestate'); this.updateTitle(); } }
  updateTitle() { Win.setTitle(`${this.doc?.modified ? '● ' : ''}${this.doc?.name || 'Untitled'} — Aether Studio`); }

  // ---------- previews ----------
  acquirePreview() {
    const d = this.doc;
    const c = this.previewPool.pop() || makeCanvas(d.width, d.height);
    return c;
  }
  releasePreview(c) { if (c && c.width === this.doc.width && c.height === this.doc.height && this.previewPool.length < 2) this.previewPool.push(c); }

  // ---------- tools ----------
  get tool() { return this.tools[this.toolId]; }
  setTool(id) {
    if (!this.tools[id] || id === this.toolId) return;
    if (this.input?.mode === 'tool') return;
    this.tool.deactivate?.();
    this.toolId = id;
    this.tool.activate?.();
    this.emit('tool', id);
    this.ui.refreshOptions();
    this.input.updateCursor();
    this.hud.ping();
    this.requestRender();
  }
  cancelToolOps() {
    if (this.tool.busy && this.tool.cancel) this.tool.cancel();
    if (this.tools.transform.t) this.tools.transform.commit();
  }

  // ---------- rendering ----------
  markDirty() { this.dirty = true; this.requestRender(); }
  requestRender() { if (!this._raf) this._raf = requestAnimationFrame(() => this.frame()); }
  frame() {
    this._raf = 0;
    if (!this.doc || !this.dpr) return;
    this.tool?.frame?.();
    const r = this.renderer;
    if (this.dirty) { this.dirty = false; r.updateDisplay(this.doc, this.doc.active); this.emit('composited'); }
    r.time = (performance.now() / 1000) * 0.9 % 1000;
    r.renderView(this.view, this.doc, { grid: this.settings.grid });
    this.drawOverlay();
    if (this.doc.selection) {
      // marching ants: low-rate view-only refresh (no recomposite)
      clearTimeout(this._ants);
      this._ants = setTimeout(() => this.requestRender(), 80);
    }
  }
  layout() {
    const dpr = window.devicePixelRatio || 1, W = window.innerWidth, H = window.innerHeight;
    this.renderer.resize(W, H, dpr);
    const o = this.overlay;
    if (o.width !== Math.round(W * dpr) || o.height !== Math.round(H * dpr)) { o.width = Math.round(W * dpr); o.height = Math.round(H * dpr); }
    this.dpr = dpr;
    // resizing a canvas clears it: redraw synchronously so no blank frame is shown
    if (this._raf) { cancelAnimationFrame(this._raf); this._raf = 0; }
    if (this.doc) this.frame();
    this.emit('layout');
  }
  workspaceRect() {
    if (this.focusMode) return { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };
    return this.ui.workspaceRect();
  }
  fit() { this.view.fit(this.workspaceRect()); }

  drawOverlay() {
    const ctx = this.octx, dpr = this.dpr || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const v = this.view;
    // guides
    if (this.settings.guides && this.doc.guides.length) {
      ctx.save(); ctx.strokeStyle = 'rgba(84,217,255,0.55)'; ctx.lineWidth = 1;
      for (const g of this.doc.guides) {
        const a = g.axis === 'x' ? v.docToScreen(g.pos, -1e5) : v.docToScreen(-1e5, g.pos);
        const b = g.axis === 'x' ? v.docToScreen(g.pos, 1e5) : v.docToScreen(1e5, g.pos);
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
      ctx.restore();
    }
    this.rulers.drawOverlay(ctx, v, this.toolId === 'ruler');
    this.tool?.drawOverlay?.(ctx, v);
    if (this.input.mode === 'pick') this.tools.eyedropper.drawOverlay(ctx, v);
    // FX split line / point marker
    const fs = this.fxSession;
    if (fs.active) {
      if (fs.split) { const a = v.docToScreen(this.doc.width * fs.split, 0), b = v.docToScreen(this.doc.width * fs.split, this.doc.height); ctx.save(); ctx.strokeStyle = '#54d9ff'; ctx.setLineDash([6, 4]); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); ctx.restore(); }
      const pp = fs.pointParam();
      if (pp) { const pt = fs.params[pp.id], p = v.docToScreen(pt[0] * this.doc.width, pt[1] * this.doc.height); ctx.save(); ctx.strokeStyle = '#54d9ff'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(p.x, p.y, 9, 0, Math.PI * 2); ctx.moveTo(p.x - 14, p.y); ctx.lineTo(p.x + 14, p.y); ctx.moveTo(p.x, p.y - 14); ctx.lineTo(p.x, p.y + 14); ctx.stroke(); ctx.restore(); }
    }
    // brush cursor
    const hp = this.input.hoverPos;
    if (hp && this.tool.showsBrushCursor() && !this.input.space && this.input.mode !== 'pan' && !this.fxSession.active) {
      const b = this.tool.brush, r = Math.max(1, (b.size * v.zoom) / 2);
      ctx.save();
      ctx.translate(hp.x, hp.y);
      ctx.rotate(v.rot + (b.rotationMode === 'fixed' ? (b.angle * Math.PI) / 180 : 0));
      ctx.scale(1, b.roundness);
      ctx.lineWidth = 1 / Math.sqrt(b.roundness);
      ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.beginPath(); ctx.arc(0, 0, r + 0.75, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
      if (r < 6) { ctx.save(); ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.beginPath(); ctx.moveTo(hp.x - 7, hp.y); ctx.lineTo(hp.x - 3, hp.y); ctx.moveTo(hp.x + 3, hp.y); ctx.lineTo(hp.x + 7, hp.y); ctx.moveTo(hp.x, hp.y - 7); ctx.lineTo(hp.x, hp.y - 3); ctx.moveTo(hp.x, hp.y + 3); ctx.lineTo(hp.x, hp.y + 7); ctx.stroke(); ctx.restore(); }
    }
  }

  compositeImageData(paper = false) {
    const t = this.renderer.composite(this.doc, { paper });
    const img = this.renderer.texToImageData(t);
    this.renderer.release(t);
    return img;
  }

  // ---------- focus mode / fullscreen ----------
  setFocusMode(on) {
    if (on === this.focusMode) return;
    this.focusMode = on;
    document.body.classList.toggle('focus-mode', on);
    this.emit('focus', on);
    this.hud.ping(true);
    this.requestRender();
  }
  async setFullscreen(on) {
    this.fullscreen = !!(await Win.setFullscreen(on));
    document.body.classList.toggle('fullscreen', this.fullscreen);
    this.emit('fullscreen', this.fullscreen);
    setTimeout(() => this.layout(), 60);
  }

  // ---------- commands & keyboard ----------
  cmd(id, label, run, { key, keys, cat = 'General', enabled } = {}) {
    this.commands.set(id, { id, label, run, defaultKeys: keys || (key ? [key] : []), cat, enabled });
  }
  keysFor(id) { const o = this.settings.keymap[id]; return o != null ? o : this.commands.get(id)?.defaultKeys || []; }
  run(id, ...args) {
    const c = this.commands.get(id);
    if (!c) return;
    if (c.enabled && !c.enabled()) return;
    try { c.run(...args); } catch (e) { console.error(e); this.toast(`${c.label} failed: ${e.message}`, 'error'); }
  }
  isTyping(e) { return isTypingTarget(e.target) || isTypingTarget(document.activeElement); }
  static comboOf(e) {
    const parts = [];
    if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    let k = e.key;
    if (k === ' ') k = 'Space';
    if (k.length === 1) k = k.toUpperCase();
    if (e.shiftKey && /^[!@#$%^&*()_+{}|:"<>?~]$/.test(k)) { const map = { '{': '[', '}': ']', '<': ',', '>': '.', '?': '/', '+': '=', '_': '-', ')': '0', '!': '1' }; k = map[k] || k; }
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(k)) return null;
    parts.push(k);
    return parts.join('+');
  }
  onKey(e) {
    if (e.defaultPrevented) return;
    const typing = this.isTyping(e);
    if (typing) return; // never steal keys (including Tab) from text fields
    if (document.querySelector('.modal-layer.open') && e.key !== 'Escape') return;
    if (this.tool.key?.(e)) { e.preventDefault(); return; }
    const combo = App.comboOf(e);
    if (!combo) return;
    if (e.key === 'Escape') {
      if (this.ui.closeTransient()) { e.preventDefault(); return; }
      if (this.fxSession.active) { this.fxSession.cancel(); e.preventDefault(); return; }
      if (this.focusMode) { this.setFocusMode(false); e.preventDefault(); return; }
    }
    for (const [id] of this.commands) {
      if (this.keysFor(id).includes(combo)) {
        if (combo === 'Ctrl+V') return; // handled by the native paste event (system clipboard images)
        e.preventDefault(); e.stopPropagation();
        if (e.repeat && !['brush.bigger', 'brush.smaller', 'view.zoomIn', 'view.zoomOut', 'edit.undo', 'edit.redo'].includes(id)) return;
        this.run(id);
        return;
      }
    }
    // swallow browser accelerators that would disrupt the workstation
    if (['Ctrl+P', 'Ctrl+F', 'Ctrl+G', 'Ctrl+H', 'Ctrl+U', 'F5', 'Ctrl+R', 'F3', 'F7', 'Ctrl+Shift+R'].includes(combo) || e.key === 'Tab') e.preventDefault();
  }

  registerCommands() {
    const C = (...a) => this.cmd(...a);
    const doc = () => this.doc, act = () => this.doc.active;
    // file
    C('file.new', 'New canvas…', () => this.ui.dialogs.newCanvas(), { key: 'Ctrl+N', cat: 'File' });
    C('file.open', 'Open…', () => this.openFile(), { key: 'Ctrl+O', cat: 'File' });
    C('file.save', 'Save', () => this.save(false), { key: 'Ctrl+S', cat: 'File' });
    C('file.saveAs', 'Save As…', () => this.save(true), { key: 'Ctrl+Shift+S', cat: 'File' });
    C('file.export', 'Export…', () => this.ui.dialogs.exportDialog(), { key: 'Ctrl+Alt+E', cat: 'File' });
    C('file.exportPng', 'Export PNG', () => this.exportAs('png'), { cat: 'File' });
    C('file.exportJpeg', 'Export JPEG', () => this.exportAs('jpeg'), { cat: 'File' });
    C('file.exportTransparent', 'Export transparent PNG', () => this.exportAs('png', true), { cat: 'File' });
    C('file.import', 'Import image as layer…', () => this.importImage(), { key: 'Ctrl+Shift+O', cat: 'File' });
    C('file.recover', 'Recover autosave…', () => this.checkRecovery(true), { cat: 'File' });
    if (isNative) C('file.quit', 'Exit', () => (window.__aetherRequestClose ? window.__aetherRequestClose() : window.hostQuit?.()), { cat: 'File' });
    // edit
    C('edit.undo', 'Undo', () => { this.cancelToolOps(); if (!doc().history.undo()) this.toast('Nothing to undo'); }, { key: 'Ctrl+Z', cat: 'Edit' });
    C('edit.redo', 'Redo', () => { this.cancelToolOps(); if (!doc().history.redo()) this.toast('Nothing to redo'); }, { keys: ['Ctrl+Shift+Z', 'Ctrl+Y'], cat: 'Edit' });
    C('edit.cut', 'Cut', () => { if (this.copy()) doc().clearLayer(); }, { key: 'Ctrl+X', cat: 'Edit' });
    C('edit.copy', 'Copy', () => this.copy(), { key: 'Ctrl+C', cat: 'Edit' });
    C('edit.copyMerged', 'Copy merged', () => this.copy(true), { key: 'Ctrl+Shift+C', cat: 'Edit' });
    C('edit.paste', 'Paste as new layer', () => this.paste(), { key: 'Ctrl+V', cat: 'Edit' });
    C('edit.clear', 'Clear', () => doc().clearLayer(), { keys: ['Delete', 'Backspace'], cat: 'Edit' });
    C('edit.fill', 'Fill with foreground', () => doc().fillLayer(this.colors.fgHex), { key: 'Alt+Backspace', cat: 'Edit' });
    C('select.all', 'Select all', () => doc().selectAll(), { key: 'Ctrl+A', cat: 'Select' });
    C('select.none', 'Deselect', () => doc().deselect(), { key: 'Ctrl+D', cat: 'Select' });
    C('select.invert', 'Invert selection', () => doc().invertSelection(), { key: 'Ctrl+Shift+I', cat: 'Select' });
    C('select.fromLayer', 'Select layer opacity', () => { const l = act(); if (!l?.canvas) return; const c = makeCanvas(doc().width, doc().height); c.getContext('2d').drawImage(l.canvas, 0, 0); doc().setSelection(c, 'Select layer'); }, { cat: 'Select' });
    // layers
    C('layer.new', 'New layer', () => doc().addLayer('raster'), { key: 'Ctrl+Shift+N', cat: 'Layer' });
    C('layer.newVector', 'New vector layer', () => doc().addLayer('vector'), { cat: 'Layer' });
    C('layer.newFolder', 'New folder', () => doc().addLayer('folder'), { key: 'Ctrl+G', cat: 'Layer' });
    C('layer.duplicate', 'Duplicate layer', () => doc().duplicateLayer(), { key: 'Ctrl+J', cat: 'Layer' });
    C('layer.delete', 'Delete layer', () => doc().removeLayer(), { cat: 'Layer' });
    C('layer.mergeDown', 'Merge down', () => { const l = act(); if (l?.type === 'folder') doc().mergeFolder(l); else if (!doc().mergeDown()) this.toast('Nothing to merge into below this layer', 'warn'); }, { key: 'Ctrl+E', cat: 'Layer' });
    C('layer.mergeVisible', 'Merge visible', () => { if (!doc().mergeVisible()) this.toast('Need at least two visible layers', 'warn'); }, { key: 'Ctrl+Shift+E', cat: 'Layer' });
    C('layer.clip', 'Toggle clipping', () => { const l = act(); if (l) doc().setProp(l, 'clip', !l.clip, false); }, { key: 'Ctrl+Alt+G', cat: 'Layer' });
    C('layer.alphaLock', 'Toggle alpha lock', () => { const l = act(); if (l && l.type !== 'folder') doc().setProp(l, 'alphaLock', !l.alphaLock, false); }, { key: '/', cat: 'Layer' });
    C('layer.visibility', 'Toggle visibility', () => { const l = act(); if (l) doc().setProp(l, 'visible', !l.visible, false); }, { cat: 'Layer' });
    C('layer.up', 'Move layer up', () => { const l = act(); if (l) doc().moveUpDown(l, 1); }, { key: 'Ctrl+]', cat: 'Layer' });
    C('layer.down', 'Move layer down', () => { const l = act(); if (l) doc().moveUpDown(l, -1); }, { key: 'Ctrl+[', cat: 'Layer' });
    C('layer.rasterize', 'Rasterize layer', () => doc().rasterize(act()), { cat: 'Layer' });
    C('layer.flipH', 'Flip layer horizontally', () => this.flipLayer('h'), { cat: 'Layer' });
    C('layer.flipV', 'Flip layer vertically', () => this.flipLayer('v'), { cat: 'Layer' });
    // canvas
    C('canvas.size', 'Canvas size…', () => this.ui.dialogs.canvasSize(), { key: 'Ctrl+Alt+C', cat: 'Canvas' });
    C('canvas.imageSize', 'Image size…', () => this.ui.dialogs.imageSize(), { key: 'Ctrl+Alt+I', cat: 'Canvas' });
    C('canvas.rotateCW', 'Rotate canvas 90° CW', () => this.rotateCanvas(1), { cat: 'Canvas' });
    C('canvas.rotateCCW', 'Rotate canvas 90° CCW', () => this.rotateCanvas(-1), { cat: 'Canvas' });
    C('canvas.rotate180', 'Rotate canvas 180°', () => this.rotateCanvas(2), { cat: 'Canvas' });
    C('canvas.flipH', 'Flip canvas horizontally', () => this.flipCanvas('h'), { cat: 'Canvas' });
    C('canvas.flipV', 'Flip canvas vertically', () => this.flipCanvas('v'), { cat: 'Canvas' });
    C('canvas.paper', 'Toggle paper', () => doc().setPaper({ visible: !doc().paper.visible }), { cat: 'Canvas' });
    // view
    const center = () => { const r = this.workspaceRect(); return [r.x + r.w / 2, r.y + r.h / 2]; };
    C('view.zoomIn', 'Zoom in', () => this.view.zoomAt(this.view.zoom * 1.25, ...center()), { keys: ['Ctrl+=', 'Ctrl++'], cat: 'View' });
    C('view.zoomOut', 'Zoom out', () => this.view.zoomAt(this.view.zoom / 1.25, ...center()), { key: 'Ctrl+-', cat: 'View' });
    C('view.fit', 'Fit to screen', () => this.fit(), { key: 'Ctrl+0', cat: 'View' });
    C('view.actual', 'Actual pixels (100%)', () => this.view.zoomAt(1, ...center()), { key: 'Ctrl+1', cat: 'View' });
    C('view.rotateLeft', 'Rotate view left', () => this.view.rotateAt(this.view.rot - Math.PI / 12, ...center()), { key: ',', cat: 'View' });
    C('view.rotateRight', 'Rotate view right', () => this.view.rotateAt(this.view.rot + Math.PI / 12, ...center()), { key: '.', cat: 'View' });
    C('view.resetRotation', 'Reset rotation', () => this.view.rotateAt(0, ...center()), { key: 'Ctrl+Alt+0', cat: 'View' });
    C('view.flip', 'Flip view horizontally', () => this.view.setFlip(!this.view.flip, ...center()), { key: 'Shift+H', cat: 'View' });
    C('view.grid', 'Pixel grid', () => this.setSetting('grid', !this.settings.grid), { key: "Ctrl+'", cat: 'View' });
    C('view.rulers', 'Rulers', () => this.setSetting('rulers', !this.settings.rulers), { key: 'Ctrl+R', cat: 'View' });
    C('view.guides', 'Show guides', () => this.setSetting('guides', !this.settings.guides), { key: 'Ctrl+;', cat: 'View' });
    C('view.clearGuides', 'Clear guides', () => { doc().guides = []; this.requestRender(); }, { cat: 'View' });
    C('view.focus', 'Canvas Focus Mode', () => this.setFocusMode(!this.focusMode), { key: 'Tab', cat: 'View' });
    C('view.fullscreen', 'Fullscreen', () => this.setFullscreen(!this.fullscreen), { key: 'F11', cat: 'View' });
    C('view.hud', 'Focus HUD', () => this.setSetting('hud.enabled', !this.settings.hud.enabled), { cat: 'View' });
    // brush & color
    C('brush.bigger', 'Increase brush size', () => this.nudgeSize(1), { key: ']', cat: 'Brush' });
    C('brush.smaller', 'Decrease brush size', () => this.nudgeSize(-1), { key: '[', cat: 'Brush' });
    C('brush.opacityUp', 'Increase opacity', () => this.nudgeOpacity(0.1), { key: 'Shift+]', cat: 'Brush' });
    C('brush.opacityDown', 'Decrease opacity', () => this.nudgeOpacity(-0.1), { key: 'Shift+[', cat: 'Brush' });
    C('color.swap', 'Swap colors', () => this.colors.swap(), { key: 'X', cat: 'Color' });
    C('color.reset', 'Default colors', () => this.colors.reset(), { key: 'D', cat: 'Color' });
    // tools
    for (const t of TOOL_DEFS) C('tool.' + t.id, t.label, () => this.setTool(t.id), { key: t.key, cat: 'Tools' });
    // app
    C('app.settings', 'Settings…', () => this.ui.dialogs.settings(), { key: 'Ctrl+,', cat: 'App' });
    C('app.shortcuts', 'Keyboard shortcuts…', () => this.ui.dialogs.settings('shortcuts'), { key: 'Ctrl+/', cat: 'App' });
    C('app.about', 'About & feature status', () => this.ui.dialogs.about(), { cat: 'App' });
    C('window.reset', 'Reset panel layout', () => this.ui.resetLayout(), { cat: 'Window' });
  }

  paintKind() { return ['brush', 'eraser', 'blur', 'smudge'].includes(this.toolId) ? this.toolId : 'brush'; }
  nudgeSize(dir) {
    const k = this.paintKind(), s = this.brushes.get(k).size;
    const step = s < 10 ? 1 : s < 50 ? 2 : s < 200 ? 10 : 25;
    this.brushes.update(k, { size: clamp(+(s + dir * step).toFixed(1), 0.5, 1000) });
  }
  nudgeOpacity(d) {
    const k = this.paintKind(), b = this.brushes.get(k);
    if (k === 'blur' || k === 'smudge') this.brushes.update(k, { strength: clamp(b.strength + d) });
    else this.brushes.update(k, { opacity: clamp(+(b.opacity + d).toFixed(2)) });
  }

  // ---------- clipboard ----------
  copy(merged = false) {
    const d = this.doc, l = d.active;
    let src;
    if (merged) { const img = this.compositeImageData(false); src = makeCanvas(d.width, d.height); src.getContext('2d').putImageData(img, 0, 0); }
    else { if (!l?.canvas) { this.toast('Select a layer to copy', 'warn'); return false; } src = l.canvas; }
    const c = makeCanvas(d.width, d.height), x = c.getContext('2d');
    x.drawImage(src, 0, 0);
    if (d.selection) { x.globalCompositeOperation = 'destination-in'; x.drawImage(d.selection.canvas, 0, 0); }
    this.clipboard = c;
    canvasToBlob(c).then((b) => navigator.clipboard?.write?.([new ClipboardItem({ 'image/png': b })])).catch(() => {});
    this.toast(merged ? 'Copied merged image' : 'Copied', 'ok');
    return true;
  }
  async paste() {
    try {
      const items = await navigator.clipboard.read();
      for (const it of items) { const t = it.types.find((x) => x.startsWith('image/')); if (t) { await this.addImageLayer(await it.getType(t), 'Pasted'); return; } }
    } catch {}
    this.pasteInternal();
  }
  pasteInternal() {
    if (!this.clipboard) { this.toast('Clipboard is empty', 'warn'); return; }
    const d = this.doc, c = this.clipboard;
    d.addLayer('raster', { name: 'Pasted' }, { label: 'Paste' });
    const l = d.active;
    l.ctx.drawImage(c, 0, 0, c.width, c.height, 0, 0, c.width, c.height);
    d.touch(l);
  }
  async onPaste(e) {
    if (this.isTyping(e)) return;
    const f = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
    e.preventDefault();
    if (f) await this.addImageLayer(f.getAsFile(), 'Pasted');
    else this.pasteInternal();
  }
  async addImageLayer(blob, name = 'Image') {
    const bmp = await createImageBitmap(blob);
    const d = this.doc;
    const s = Math.min(1, d.width / bmp.width, d.height / bmp.height);
    const w = bmp.width * s, hh = bmp.height * s;
    d.structural('Import image', () => {
      const l = new Layer('raster', d.width, d.height, { name: d._uniqueName(name) });
      l.ctx.imageSmoothingQuality = 'high';
      l.ctx.drawImage(bmp, (d.width - w) / 2, (d.height - hh) / 2, w, hh);
      d._insertAbove(l, d.active);
      d.activeId = l.id;
    });
    if (s < 1) this.toast(`Image scaled to ${Math.round(s * 100)}% to fit the canvas`);
  }
  async importImage() {
    const f = await Files.pickOpen('image');
    if (f) await this.addImageLayer(f.blob, f.name.replace(/\.[^.]+$/, ''));
  }

  // ---------- canvas operations ----------
  flipLayer(axis) {
    const d = this.doc, l = d.active;
    if (!l || l.type !== 'raster') { this.toast('Select a raster layer', 'warn'); return; }
    d.editPixels('Flip layer', l, (ctx) => {
      const c = makeCanvas(d.width, d.height); c.getContext('2d').drawImage(l.canvas, 0, 0);
      ctx.save(); ctx.clearRect(0, 0, d.width, d.height);
      if (axis === 'h') { ctx.translate(d.width, 0); ctx.scale(-1, 1); } else { ctx.translate(0, d.height); ctx.scale(1, -1); }
      ctx.drawImage(c, 0, 0); ctx.restore();
    });
  }
  transformData(l, M) {
    if (l.type === 'text') { const p = M.transformPoint(new DOMPoint(l.text.x, l.text.y)); const ang = Math.atan2(M.b, M.a); l.text = { ...l.text, x: p.x, y: p.y, rot: (l.text.rot || 0) + ang, sx: (l.text.sx || 1) * Math.hypot(M.a, M.b), sy: (l.text.sy || 1) * Math.hypot(M.c, M.d) * Math.sign(M.a * M.d - M.b * M.c) }; }
    if (l.type === 'vector') {
      const sc = Math.sqrt(Math.abs(M.a * M.d - M.b * M.c));
      l.strokes = l.strokes.map((s) => ({ ...s, brush: { ...s.brush, size: s.brush.size * sc }, samples: s.samples.map((a) => { const p = M.transformPoint(new DOMPoint(a[0], a[1])); return [p.x, p.y, a[2], a[3], a[4], a[5]]; }), symmetry: s.symmetry ? (() => { const c = M.transformPoint(new DOMPoint(s.symmetry.cx, s.symmetry.cy)); return { ...s.symmetry, cx: c.x, cy: c.y }; })() : null }));
    }
  }
  reshapeWith(label, W2, H2, M, smooth = true) {
    this.cancelToolOps();
    this.doc.reshape(label, W2, H2, (l, ctx, old) => { ctx.imageSmoothingEnabled = smooth; ctx.imageSmoothingQuality = 'high'; ctx.setTransform(M); ctx.drawImage(old, 0, 0); ctx.setTransform(1, 0, 0, 1, 0, 0); }, (l) => this.transformData(l, M));
  }
  rotateCanvas(q) {
    const d = this.doc, W = d.width, H = d.height;
    if (q === 2) return this.reshapeWith('Rotate canvas 180°', W, H, new DOMMatrix([-1, 0, 0, -1, W, H]));
    const M = q > 0 ? new DOMMatrix([0, 1, -1, 0, H, 0]) : new DOMMatrix([0, -1, 1, 0, 0, W]);
    this.reshapeWith(`Rotate canvas 90° ${q > 0 ? 'CW' : 'CCW'}`, H, W, M);
  }
  flipCanvas(axis) {
    const d = this.doc, W = d.width, H = d.height;
    this.reshapeWith('Flip canvas', W, H, axis === 'h' ? new DOMMatrix([-1, 0, 0, 1, W, 0]) : new DOMMatrix([1, 0, 0, -1, 0, H]));
  }
  resizeCanvas(W2, H2, ax = 0.5, ay = 0.5) {
    const d = this.doc;
    const dx = Math.round((W2 - d.width) * ax), dy = Math.round((H2 - d.height) * ay);
    this.reshapeWith('Canvas size', W2, H2, new DOMMatrix([1, 0, 0, 1, dx, dy]));
  }
  resampleImage(W2, H2, smooth = true) {
    const d = this.doc;
    this.reshapeWith('Image size', W2, H2, new DOMMatrix([W2 / d.width, 0, 0, H2 / d.height, 0, 0]), smooth);
  }

  // ---------- files ----------
  async save(as = false) {
    this.cancelToolOps();
    const d = this.doc;
    let target = !as && d.filePath ? (typeof d.filePath === 'string' ? { path: d.filePath, name: d.name } : d.filePath) : null;
    if (!target) {
      target = await Files.pickSave('project', `${d.name || 'Untitled'}.aether`);
      if (!target) return false;
    }
    this.saveState = 'saving'; this.emit('savestate');
    try {
      const blob = await serializeProject(d, { view: this.view.snapshot() });
      await Files.write(target, blob);
      if (!target.download) d.filePath = target.path || target;
      d.name = target.name.replace(/\.aether$/i, '');
      d.modified = false;
      this.saveState = 'saved'; this.lastSaved = Date.now();
      this.emit('savestate'); this.emit('document'); this.updateTitle();
      await Storage.setJSON('autosave-meta.json', { dirty: false, time: Date.now(), name: d.name });
      this.toast(target.download ? `Downloaded ${target.name}` : `Saved ${target.name}`, 'ok');
      return true;
    } catch (e) {
      this.saveState = 'unsaved'; this.emit('savestate');
      this.toast('Save failed: ' + e.message, 'error');
      return false;
    }
  }
  async confirmDiscard() {
    if (!this.doc.modified) return true;
    const r = await this.ui.dialogs.confirm('Unsaved changes', `“${this.doc.name}” has unsaved changes.`, [{ id: 'save', label: 'Save', kind: 'primary' }, { id: 'discard', label: 'Discard' }, { id: 'cancel', label: 'Cancel' }]);
    if (r === 'save') return this.save();
    return r === 'discard';
  }
  async openFile() {
    if (!(await this.confirmDiscard())) return;
    const f = await Files.pickOpen('openable');
    if (!f) return;
    await this.openBlob(f.blob, f.name, f.path);
  }
  async openBlob(blob, name, path) {
    try {
      this.ui.busy(true, 'Loading project');
      if (/\.aether$/i.test(name)) {
        const { doc, json } = await deserializeProject(blob);
        doc.filePath = path || null;
        doc.name = name.replace(/\.aether$/i, '');
        this.setDocument(doc);
        if (json.view) { /* keep fit for different screen sizes */ }
      } else {
        const bmp = await createImageBitmap(blob);
        const doc = new Document(bmp.width, bmp.height, { name: name.replace(/\.[^.]+$/, '') });
        const l = new Layer('raster', bmp.width, bmp.height, { name: 'Background' });
        l.ctx.drawImage(bmp, 0, 0);
        doc.root.children.push(l); doc.activeId = l.id;
        this.setDocument(doc);
      }
      this.doc.modified = false; this.saveState = 'saved'; this.emit('savestate'); this.updateTitle();
      this.toast(`Opened ${name}`, 'ok');
    } catch (e) { this.toast('Could not open file: ' + e.message, 'error'); }
    finally { this.ui.busy(false); }
  }
  async exportAs(format, transparent = false, opts = {}) {
    this.cancelToolOps();
    const d = this.doc, ext = format === 'jpeg' ? 'jpg' : 'png';
    const target = await Files.pickSave(format === 'jpeg' ? 'jpeg' : 'png', `${d.name || 'Untitled'}${transparent ? '-transparent' : ''}.${ext}`);
    if (!target) return;
    try {
      const blob = await exportImage(d, this.renderer, { format, transparent, ...opts });
      await Files.write(target, blob);
      this.toast(`Exported ${target.name} (${(blob.size / 1024 / 1024).toFixed(2)} MB)`, 'ok');
    } catch (e) { this.toast('Export failed: ' + e.message, 'error'); }
  }

  // ---------- autosave & recovery ----------
  async autosaveTick() {
    const d = this.doc;
    if (!d || !d.modified || this._autosaving) return;
    if (Date.now() - this.lastAutosave < (this.settings.autosaveSec || 60) * 1000) return;
    if (this.input.mode) return;
    this._autosaving = true;
    try {
      const blob = await serializeProject(d);
      await Storage.set('autosave.aether', blob);
      await Storage.setJSON('autosave-meta.json', { dirty: true, time: Date.now(), name: d.name, w: d.width, h: d.height, layers: d.countLayers() });
      this.lastAutosave = Date.now();
      this.emit('autosaved');
    } catch (e) { console.warn('autosave failed', e); }
    this._autosaving = false;
  }
  async checkRecovery(manual = false) {
    const meta = await Storage.getJSON('autosave-meta.json', null);
    if (!meta || (!meta.dirty && !manual)) { if (manual) this.toast('No autosave found'); return; }
    const data = await Storage.getBlob('autosave.aether');
    if (!data) { if (manual) this.toast('No autosave found'); return; }
    const when = new Date(meta.time).toLocaleString();
    const r = await this.ui.dialogs.confirm('Project recovery', `An autosaved version of “${meta.name}” from ${when} is available (${meta.w}×${meta.h}, ${meta.layers} layers). Recover it?`, [{ id: 'yes', label: 'Recover', kind: 'primary' }, { id: 'no', label: manual ? 'Cancel' : 'Discard' }]);
    if (r === 'yes') { await this.openBlob(data.blob, meta.name + '.aether'); this.doc.modified = true; this.markModified(); }
    else if (!manual) await Storage.setJSON('autosave-meta.json', { ...meta, dirty: false });
  }

  toast(msg, kind) { this.ui?.toast(msg, kind); }
}
