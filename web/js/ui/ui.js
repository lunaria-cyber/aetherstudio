// UI shell: top navigation + menus, tool dock, options strip, sidebar panel
// manager (collapse / resize / reorder / persist), status bar, pixel rulers,
// toasts, modals.
import { h, $, $$, debounce, clamp, fmtNum } from '../core/util.js';
import { Storage, isNative } from '../core/host.js';
import { icon } from './icons.js';
import { TOOL_DEFS } from '../app.js';
import { Dialogs } from './dialogs.js';
import { buildBrushSettings, openBrushLibrary } from './panels/brush.js';
import { buildBrushHistory, buildCustomBrushes } from './panels/brushlists.js';
import { buildLayers, buildLayerProps } from './panels/layers.js';
import { buildColors } from './panels/color.js';
import { buildNavigator } from './panels/navigator.js';
import { buildFX } from './panels/fx.js';

export const PANELS = [
  { id: 'brushSettings', title: 'Brush Settings', icon: 'sliders', build: buildBrushSettings },
  { id: 'brushHistory', title: 'Brush History', icon: 'history', build: buildBrushHistory },
  { id: 'customBrushes', title: 'Custom Brushes', icon: 'star', build: buildCustomBrushes },
  { id: 'layers', title: 'Layers', icon: 'layers', build: buildLayers },
  { id: 'layerProps', title: 'Layer Properties', icon: 'sliders', build: buildLayerProps },
  { id: 'colors', title: 'Colors', icon: 'palette', build: buildColors },
  { id: 'navigator', title: 'Navigator', icon: 'navigator', build: buildNavigator },
  { id: 'fx', title: 'FX Effects', icon: 'fx', build: buildFX },
];
const DEFAULT_LAYOUT = {
  order: PANELS.map((p) => p.id),
  collapsed: { brushSettings: false, brushHistory: true, customBrushes: true, layers: false, layerProps: true, colors: false, navigator: true, fx: true },
  hidden: {}, heights: { layers: 260 }, sidebarW: 336,
};

export class UI {
  constructor(app) {
    this.app = app;
    this.layout = structuredClone(DEFAULT_LAYOUT);
    this.dialogs = new Dialogs(app, this);
    this._saveLayout = debounce(() => Storage.setJSON('layout.json', this.layout), 400);
  }
  async build(root) {
    const saved = await Storage.getJSON('layout.json', null);
    if (saved) {
      this.layout = { ...structuredClone(DEFAULT_LAYOUT), ...saved };
      for (const p of PANELS) if (!this.layout.order.includes(p.id)) this.layout.order.push(p.id);
      this.layout.order = this.layout.order.filter((id) => PANELS.some((p) => p.id === id));
    }
    this.root = root;
    this.buildTopbar();
    this.buildOptions();
    this.buildToolbar();
    this.buildSidebar();
    this.buildStatus();
    this.buildRulers();
    this.toasts = h('div', { class: 'toasts' });
    this.modalLayer = h('div', { class: 'modal-layer' });
    this.busyEl = h('div', { class: 'busy' }, h('div', { class: 'busy-ring' }), h('span', {}, 'Processing'));
    root.append(this.toasts, this.modalLayer, this.busyEl);
    this.applySidebarWidth();
    document.addEventListener('pointerdown', (e) => { if (this.openMenu && !e.target.closest('.menubar, .dropdown')) this.closeMenus(); if (this.popover && !e.target.closest('.popover') && !e.target.closest('.opt-brushname, .bs-current')) this.closePopover(); }, true);
  }

  // ---------- top bar & menus ----------
  buildTopbar() {
    const app = this.app;
    const nameEl = h('button', { class: 'proj-name', title: 'Rename project' });
    nameEl.addEventListener('click', () => {
      const inp = h('input', { class: 'proj-name-input', value: app.doc.name });
      nameEl.replaceWith(inp); inp.focus(); inp.select();
      const done = () => { const v = inp.value.trim(); if (v) { app.doc.name = v; app.doc.modified = true; app.markModified(); app.updateTitle(); } inp.replaceWith(nameEl); refresh(); };
      inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') done(); if (e.key === 'Escape') inp.replaceWith(nameEl); });
      inp.addEventListener('blur', done);
    });
    const dims = h('span', { class: 'proj-dims' });
    const refresh = () => { nameEl.textContent = app.doc.name; dims.textContent = `${app.doc.width}×${app.doc.height}`; };
    app.on('document', refresh); app.on('docsize', refresh);
    const menus = this.menuDefs();
    const bar = h('nav', { class: 'menubar' });
    for (const m of menus) {
      const b = h('button', { class: 'menu-btn' }, m.label);
      b.addEventListener('pointerdown', (e) => { e.preventDefault(); this.openMenu === m.label ? this.closeMenus() : this.showMenu(m, b); });
      b.addEventListener('pointerenter', () => { if (this.openMenu && this.openMenu !== m.label) this.showMenu(m, b); });
      bar.append(b);
    }
    const undo = h('button', { class: 'ibtn', title: 'Undo (Ctrl+Z)', html: icon('undo') });
    const redo = h('button', { class: 'ibtn', title: 'Redo (Ctrl+Shift+Z)', html: icon('redo') });
    undo.addEventListener('click', () => app.run('edit.undo')); redo.addEventListener('click', () => app.run('edit.redo'));
    const histInfo = () => { const d = app.doc; undo.disabled = !d.history.canUndo; redo.disabled = !d.history.canRedo; undo.title = d.history.canUndo ? `Undo ${d.history.peekUndo().label} (Ctrl+Z)` : 'Nothing to undo'; redo.title = d.history.canRedo ? `Redo ${d.history.peekRedo().label}` : 'Nothing to redo'; };
    app.on('history', histInfo); app.on('document', histInfo);
    const status = h('div', { class: 'save-status' }, h('i'), h('span'));
    const upd = () => {
      const s = app.saveState;
      status.dataset.state = s;
      status.querySelector('span').textContent = s === 'saving' ? 'Saving…' : s === 'saved' ? (app.doc.filePath ? 'Saved' : 'Not saved yet') : 'Unsaved changes';
      if (s === 'saved' && !app.doc.filePath) status.dataset.state = 'new';
    };
    app.on('savestate', upd); app.on('document', upd);
    app.on('autosaved', () => { status.title = `Autosaved ${new Date().toLocaleTimeString()}`; status.classList.add('pulse'); setTimeout(() => status.classList.remove('pulse'), 900); });
    const exportBtn = h('button', { class: 'btn primary export-btn', html: icon('export') + '<span>Export</span>', title: 'Export image (Ctrl+Alt+E)' });
    exportBtn.addEventListener('click', () => app.run('file.export'));
    const gear = h('button', { class: 'ibtn', title: 'Settings (Ctrl+,)', html: icon('settings') });
    gear.addEventListener('click', () => app.run('app.settings'));
    const focusBtn = h('button', { class: 'ibtn', title: 'Canvas Focus Mode (Tab)', html: icon('focus') });
    focusBtn.addEventListener('click', () => app.run('view.focus'));
    this.topbar = h('header', { class: 'topbar' },
      h('div', { class: 'brand' }, h('div', { class: 'logo', html: LOGO }), h('div', { class: 'brand-txt' }, h('b', {}, 'AETHER'), h('span', {}, 'STUDIO'))),
      h('div', { class: 'proj' }, nameEl, dims),
      bar,
      h('div', { class: 'top-spacer' }),
      h('div', { class: 'top-right' }, undo, redo, h('span', { class: 'vsep' }), status, focusBtn, gear, exportBtn));
    this.root.append(this.topbar);
    refresh(); histInfo(); upd();
  }
  menuDefs() {
    const app = this.app, s = () => app.settings;
    const c = (id, check) => ({ id, check });
    const sep = { sep: true };
    return [
      { label: 'File', items: [c('file.new'), c('file.open'), sep, c('file.save'), c('file.saveAs'), sep, c('file.import'), sep, c('file.export'), c('file.exportPng'), c('file.exportJpeg'), c('file.exportTransparent'), sep, c('file.recover'), ...(isNative ? [sep, c('file.quit')] : [])] },
      { label: 'Edit', items: [c('edit.undo'), c('edit.redo'), sep, c('edit.cut'), c('edit.copy'), c('edit.copyMerged'), c('edit.paste'), c('edit.clear'), c('edit.fill'), sep, c('select.all'), c('select.none'), c('select.invert'), c('select.fromLayer')] },
      { label: 'Canvas', items: [c('canvas.size'), c('canvas.imageSize'), sep, c('canvas.rotateCW'), c('canvas.rotateCCW'), c('canvas.rotate180'), c('canvas.flipH'), c('canvas.flipV'), sep, c('canvas.paper', () => app.doc.paper.visible)] },
      { label: 'Layer', items: [c('layer.new'), c('layer.newVector'), c('layer.newFolder'), c('layer.duplicate'), c('layer.delete'), sep, c('layer.mergeDown'), c('layer.mergeVisible'), c('layer.rasterize'), sep, c('layer.clip', () => app.doc.active?.clip), c('layer.alphaLock', () => app.doc.active?.alphaLock), sep, c('layer.flipH'), c('layer.flipV'), c('layer.up'), c('layer.down')] },
      { label: 'View', items: [c('view.zoomIn'), c('view.zoomOut'), c('view.fit'), c('view.actual'), sep, c('view.rotateLeft'), c('view.rotateRight'), c('view.resetRotation'), c('view.flip', () => app.view.flip), sep, c('view.grid', () => s().grid), c('view.rulers', () => s().rulers), c('view.guides', () => s().guides), c('view.clearGuides'), sep, c('view.focus', () => app.focusMode), c('view.fullscreen', () => app.fullscreen), c('view.hud', () => s().hud.enabled)] },
      { label: 'Window', items: [...PANELS.map((p) => ({ label: p.title, check: () => !this.layout.hidden[p.id], run: () => this.togglePanel(p.id) })), sep, c('window.reset')] },
      { label: 'Settings', items: [c('app.settings'), c('app.shortcuts'), sep, c('app.about')] },
    ];
  }
  showMenu(m, btn) {
    this.closeMenus(false);
    const app = this.app;
    const dd = h('div', { class: 'dropdown' });
    for (const it of m.items) {
      if (it.sep) { dd.append(h('div', { class: 'dd-sep' })); continue; }
      const cmd = it.id ? app.commands.get(it.id) : null;
      const label = it.label || cmd?.label;
      const keys = it.id ? app.keysFor(it.id) : [];
      const checked = it.check?.();
      const row = h('button', { class: 'dd-item' + (checked ? ' checked' : '') }, h('span', { class: 'dd-check', html: checked ? icon('check') : '' }), h('span', { class: 'dd-label' }, label), h('kbd', {}, keys[0] || ''));
      row.addEventListener('click', () => { this.closeMenus(); if (it.run) it.run(); else app.run(it.id); });
      dd.append(row);
    }
    const r = btn.getBoundingClientRect();
    dd.style.left = `${r.left}px`; dd.style.top = `${r.bottom + 4}px`;
    document.body.append(dd);
    requestAnimationFrame(() => dd.classList.add('open'));
    btn.classList.add('open');
    this.openMenu = m.label; this.menuEl = dd; this.menuBtn = btn;
  }
  closeMenus() {
    if (this.menuEl) { const el = this.menuEl; el.classList.remove('open'); setTimeout(() => el.remove(), 160); }
    this.menuBtn?.classList.remove('open');
    this.openMenu = null; this.menuEl = null;
  }
  closeTransient() {
    if (this.openMenu) { this.closeMenus(); return true; }
    if (this.popover) { this.closePopover(); return true; }
    return false;
  }

  // ---------- options strip ----------
  buildOptions() {
    this.optionsEl = h('div', { class: 'optionsbar' });
    this.root.append(this.optionsEl);
    this.app.on('tool', () => this.refreshOptions());
  }
  refreshOptions() {
    const el = this.optionsEl;
    if (this._optCleanup) { this._optCleanup(); this._optCleanup = null; }
    el.innerHTML = '';
    const t = this.app.tool, def = TOOL_DEFS.find((d) => d.id === this.app.toolId);
    el.append(h('div', { class: 'opt-tool', html: icon(def.icon) + `<span>${def.label}</span>` }));
    const o = t.options?.();
    if (o) { el.append(o); this._optCleanup = o._cleanup; }
    el.classList.remove('swap'); void el.offsetWidth; el.classList.add('swap');
  }

  // ---------- tool dock ----------
  buildToolbar() {
    const app = this.app;
    const dock = h('nav', { class: 'toolbar' });
    this.toolBtns = {};
    TOOL_DEFS.forEach((t, i) => {
      const b = h('button', { class: 'tool-btn', html: icon(t.icon) + `<span class="tip">${t.label}<kbd>${t.key}</kbd></span>` });
      b.addEventListener('click', () => app.setTool(t.id));
      this.toolBtns[t.id] = b;
      dock.append(b);
      if (i === 3 || i === 8 || i === 10) dock.append(h('div', { class: 'tool-sep' }));
    });
    const fg = h('button', { class: 'chip fg', title: 'Foreground color' });
    const bg = h('button', { class: 'chip bg', title: 'Background color' });
    const swap = h('button', { class: 'chip-swap', title: 'Swap (X)', html: icon('swap') });
    fg.addEventListener('click', () => this.revealPanel('colors'));
    bg.addEventListener('click', () => app.colors.swap());
    swap.addEventListener('click', () => app.colors.swap());
    const upd = () => { fg.style.background = app.colors.fgHex; bg.style.background = app.colors.bgHex; };
    app.colors.on('change', upd); upd();
    dock.append(h('div', { class: 'tool-flex' }), h('div', { class: 'chips' }, bg, fg, swap));
    const sel = () => { for (const [id, b] of Object.entries(this.toolBtns)) b.classList.toggle('active', id === app.toolId); };
    app.on('tool', sel); sel();
    this.root.append(dock);
  }

  // ---------- sidebar ----------
  buildSidebar() {
    const sb = h('aside', { class: 'sidebar' });
    const grip = h('div', { class: 'sidebar-grip', title: 'Drag to resize' });
    const scroller = h('div', { class: 'sidebar-scroll' });
    sb.append(grip, scroller);
    this.sidebar = sb; this.scroller = scroller;
    this.panelEls = {};
    for (const p of PANELS) this.panelEls[p.id] = this.makePanel(p);
    this.orderPanels();
    grip.addEventListener('pointerdown', (e) => {
      grip.setPointerCapture(e.pointerId);
      const x0 = e.clientX, w0 = this.layout.sidebarW;
      const mv = (ev) => { this.layout.sidebarW = clamp(w0 - (ev.clientX - x0), 260, 560); this.applySidebarWidth(); };
      const up = () => { grip.removeEventListener('pointermove', mv); grip.removeEventListener('pointerup', up); this._saveLayout(); this.app.emit('layout'); };
      grip.addEventListener('pointermove', mv); grip.addEventListener('pointerup', up);
    });
    this.root.append(sb);
  }
  makePanel(p, i) {
    const app = this.app;
    const body = h('div', { class: 'panel-body' });
    const inner = h('div', { class: 'panel-inner' });
    body.append(inner);
    const extras = h('div', { class: 'panel-extras' });
    const gripEl = h('span', { class: 'panel-grip', title: 'Drag to reorder', html: icon('grip') });
    const head = h('header', { class: 'panel-head' }, gripEl, h('span', { class: 'panel-ico', html: icon(p.icon) }), h('h3', {}, p.title), h('span', { class: 'panel-idx' }), extras, h('span', { class: 'panel-chev', html: icon('chevron') }));
    const rz = h('div', { class: 'panel-resize', title: 'Drag to resize · double-click to auto-size' });
    const el = h('section', { class: 'panel', 'data-id': p.id }, head, body, rz);
    const content = p.build(app, { extras, panel: el, ui: this });
    inner.append(content);
    head.addEventListener('click', (e) => { if (e.target.closest('.panel-extras, .panel-grip')) return; this.layout.collapsed[p.id] = !this.layout.collapsed[p.id]; this.applyPanelState(p.id); this._saveLayout(); });
    // resize body height
    rz.addEventListener('pointerdown', (e) => {
      rz.setPointerCapture(e.pointerId);
      const y0 = e.clientY, h0 = inner.getBoundingClientRect().height;
      const mv = (ev) => { this.layout.heights[p.id] = clamp(h0 + ev.clientY - y0, 60, 1400); this.applyPanelState(p.id); };
      const up = () => { rz.removeEventListener('pointermove', mv); rz.removeEventListener('pointerup', up); this._saveLayout(); };
      rz.addEventListener('pointermove', mv); rz.addEventListener('pointerup', up);
    });
    rz.addEventListener('dblclick', () => { delete this.layout.heights[p.id]; this.applyPanelState(p.id); this._saveLayout(); });
    // drag to reorder
    gripEl.addEventListener('pointerdown', (e) => this.startReorder(e, p.id));
    return el;
  }
  applyPanelState(id) {
    const el = this.panelEls[id];
    el.classList.toggle('collapsed', !!this.layout.collapsed[id]);
    el.classList.toggle('hidden', !!this.layout.hidden[id]);
    const ht = this.layout.heights[id];
    const inner = el.querySelector('.panel-inner');
    inner.style.height = ht ? `${ht}px` : '';
    inner.classList.toggle('fixed', !!ht);
    this.app.emit('panel', id);
  }
  orderPanels() {
    this.layout.order.forEach((id, i) => {
      const el = this.panelEls[id];
      el.querySelector('.panel-idx').textContent = String(i + 1).padStart(2, '0');
      this.scroller.append(el);
      this.applyPanelState(id);
    });
  }
  startReorder(e, id) {
    e.preventDefault(); e.stopPropagation();
    const el = this.panelEls[id];
    el.classList.add('dragging');
    const marker = h('div', { class: 'drop-marker' });
    const mv = (ev) => {
      const others = this.layout.order.filter((x) => x !== id && !this.layout.hidden[x]).map((x) => this.panelEls[x]);
      let before = null;
      for (const o of others) { const r = o.getBoundingClientRect(); if (ev.clientY < r.top + r.height / 2) { before = o; break; } }
      if (before) this.scroller.insertBefore(marker, before); else this.scroller.append(marker);
    };
    const up = () => {
      window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up);
      el.classList.remove('dragging');
      if (marker.parentNode) {
        marker.replaceWith(el);
        this.layout.order = $$('.panel', this.scroller).map((p) => p.dataset.id);
        this.orderPanels(); this._saveLayout();
      }
    };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  }
  togglePanel(id) { this.layout.hidden[id] = !this.layout.hidden[id]; if (!this.layout.hidden[id]) this.layout.collapsed[id] = false; this.applyPanelState(id); this._saveLayout(); }
  revealPanel(id) {
    if (this.app.focusMode) this.app.setFocusMode(false);
    this.layout.hidden[id] = false; this.layout.collapsed[id] = false; this.applyPanelState(id); this._saveLayout();
    this.panelEls[id].scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    this.panelEls[id].classList.add('flash'); setTimeout(() => this.panelEls[id].classList.remove('flash'), 900);
  }
  resetLayout() {
    this.layout = structuredClone(DEFAULT_LAYOUT);
    this.orderPanels(); this.applySidebarWidth(); this._saveLayout();
    this.toast('Panel layout reset');
  }
  applySidebarWidth() {
    document.documentElement.style.setProperty('--sidebar-w', `${this.layout.sidebarW}px`);
    this.app.emit('layout');
  }
  workspaceRect() {
    // computed from layout constants so it is correct even while panels animate
    const css = getComputedStyle(document.documentElement);
    const v = (n) => parseFloat(css.getPropertyValue(n)) || 0;
    const ruler = this.app.settings.rulers ? 20 : 0;
    const top = v('--top-h') + v('--opt-h') + ruler, left = v('--tool-w') + ruler;
    const right = window.innerWidth - (this.sidebar ? this.layout.sidebarW : 0), bottom = window.innerHeight - v('--status-h');
    return { x: left, y: top, w: Math.max(100, right - left), h: Math.max(100, bottom - top) };
  }

  // ---------- status bar ----------
  buildStatus() {
    const app = this.app;
    const f = (cls) => h('span', { class: 'st ' + cls });
    const zoom = f('st-zoom'), rot = f('st-rot'), dims = f('st-dims'), pos = f('st-pos'), layer = f('st-layer'), hist = f('st-hist'), gpu = f('st-gpu');
    this.statusEl = h('footer', { class: 'statusbar' }, zoom, rot, dims, pos, h('span', { class: 'st-flex' }), layer, hist, gpu);
    const upd = () => {
      zoom.textContent = `ZOOM ${fmtNum(app.view.zoom * 100, app.view.zoom < 0.1 ? 1 : 0)}%`;
      rot.textContent = `ROT ${Math.round(((app.view.rot * 180) / Math.PI) % 360)}°${app.view.flip ? ' ⇋' : ''}`;
      dims.textContent = `${app.doc.width} × ${app.doc.height} PX · ${app.doc.dpi} DPI`;
    };
    app.on('view', upd); app.on('document', upd); app.on('docsize', upd);
    app.glCanvas.addEventListener('pointermove', (e) => { const d = app.view.screenToDoc(e.clientX, e.clientY); pos.textContent = `X ${Math.floor(d.x)} · Y ${Math.floor(d.y)}`; });
    const lu = () => { const l = app.doc.active; layer.textContent = l ? `${l.type.toUpperCase()} · ${l.name}` : '—'; };
    app.on('structure', lu); app.on('active', lu);
    app.on('history', () => { hist.textContent = `HISTORY ${app.doc.history.undoStack.length}`; });
    const r = app.renderer;
    gpu.textContent = `WEBGL2 · ${r.maxTex}PX`;
    gpu.title = 'GPU compositor active';
    this.root.append(this.statusEl);
    setTimeout(upd);
  }

  // ---------- pixel rulers & guides ----------
  buildRulers() {
    const app = this.app;
    const top = h('canvas', { class: 'ruler ruler-top' }), left = h('canvas', { class: 'ruler ruler-left' });
    const corner = h('div', { class: 'ruler-corner' });
    this.root.append(top, left, corner);
    const draw = () => {
      const on = app.settings.rulers && !app.focusMode;
      document.body.classList.toggle('rulers-on', on);
      if (!on) return;
      const dpr = window.devicePixelRatio || 1, v = app.view;
      for (const [c, axis] of [[top, 'x'], [left, 'y']]) {
        const r = c.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
        const x = c.getContext('2d');
        x.setTransform(dpr, 0, 0, dpr, 0, 0);
        x.fillStyle = '#0d1320'; x.fillRect(0, 0, r.width, r.height);
        x.strokeStyle = '#26384b'; x.fillStyle = '#8b9caf'; x.font = '9px "JetBrains Mono"';
        const zoom = v.zoom, steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000];
        const step = steps.find((s) => s * zoom >= 60) || 5000;
        const len = axis === 'x' ? r.width : r.height;
        // map ruler pixel to doc coordinate ignoring rotation (rulers follow the unrotated axes)
        const o = v.docToScreen(0, 0), u = v.docToScreen(1, 0), w = v.docToScreen(0, 1);
        const per = axis === 'x' ? (u.x - o.x) : (w.y - o.y);
        const origin = axis === 'x' ? o.x - r.left : o.y - r.top;
        if (Math.abs(per) < 1e-6) continue;
        const d0 = (0 - origin) / per, d1 = (len - origin) / per;
        const from = Math.floor(Math.min(d0, d1) / step) * step, to = Math.max(d0, d1);
        x.beginPath();
        for (let d = from; d <= to; d += step / 5) {
          const p = origin + d * per, major = Math.abs(d / step - Math.round(d / step)) < 1e-6;
          const tl = major ? 9 : 4;
          if (axis === 'x') { x.moveTo(p + 0.5, r.height); x.lineTo(p + 0.5, r.height - tl); if (major) x.fillText(String(Math.round(d)), p + 3, 9); }
          else { x.moveTo(r.width, p + 0.5); x.lineTo(r.width - tl, p + 0.5); if (major) { x.save(); x.translate(9, p + 3); x.rotate(-Math.PI / 2); x.fillText(String(Math.round(d)), 0, 0); x.restore(); } }
        }
        x.stroke();
        const hp = app.input.hoverPos;
        if (hp) { x.strokeStyle = '#54d9ff'; x.beginPath(); if (axis === 'x') { x.moveTo(hp.x - r.left + 0.5, 0); x.lineTo(hp.x - r.left + 0.5, r.height); } else { x.moveTo(0, hp.y - r.top + 0.5); x.lineTo(r.width, hp.y - r.top + 0.5); } x.stroke(); }
      }
    };
    let pending = false;
    const sched = () => { if (!pending) { pending = true; requestAnimationFrame(() => { pending = false; draw(); }); } };
    app.on('view', sched); app.on('layout', sched); app.on('settings', sched); app.on('focus', sched);
    app.glCanvas.addEventListener('pointermove', sched);
    // drag from rulers to create guides; drag a guide back onto a ruler to delete it
    const startGuide = (axis) => (e) => {
      const g = { axis, pos: 0 };
      app.doc.guides.push(g);
      const mv = (ev) => { const d = app.view.screenToDoc(ev.clientX, ev.clientY); g.pos = Math.round(axis === 'x' ? d.x : d.y); app.requestRender(); };
      const up = (ev) => {
        window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up);
        const r = (axis === 'x' ? left : top).getBoundingClientRect();
        if ((axis === 'x' && ev.clientX < r.right) || (axis === 'y' && ev.clientY < r.bottom)) app.doc.guides.splice(app.doc.guides.indexOf(g), 1);
        app.requestRender();
      };
      mv(e);
      window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
    };
    top.addEventListener('pointerdown', startGuide('y'));
    left.addEventListener('pointerdown', startGuide('x'));
    corner.addEventListener('dblclick', () => app.run('view.clearGuides'));
  }

  // ---------- brush library popover ----------
  openBrushLibrary(tool, anchor) { openBrushLibrary(this.app, this, tool, anchor); }
  showPopover(el, anchor) {
    this.closePopover();
    el.classList.add('popover');
    document.body.append(el);
    const r = anchor.getBoundingClientRect(), pw = el.offsetWidth, ph = el.offsetHeight;
    let x = r.left, y = r.bottom + 6;
    if (x + pw > window.innerWidth - 8) x = window.innerWidth - pw - 8;
    if (y + ph > window.innerHeight - 8) y = Math.max(8, r.top - ph - 6);
    el.style.left = `${x}px`; el.style.top = `${y}px`;
    requestAnimationFrame(() => el.classList.add('open'));
    this.popover = el;
  }
  closePopover() { if (this.popover) { const p = this.popover; p.classList.remove('open'); setTimeout(() => p.remove(), 160); this.popover = null; } }

  // ---------- feedback ----------
  toast(msg, kind = 'info') {
    const t = h('div', { class: `toast ${kind}` }, h('i'), h('span', {}, msg));
    this.toasts.append(t);
    requestAnimationFrame(() => t.classList.add('in'));
    setTimeout(() => { t.classList.remove('in'); setTimeout(() => t.remove(), 300); }, kind === 'error' ? 6000 : 2600);
    while (this.toasts.children.length > 4) this.toasts.firstChild.remove();
  }
  busy(on, label = 'Processing') {
    this.busyEl.querySelector('span').textContent = label;
    this.busyEl.classList.toggle('on', on);
  }
}

export const LOGO = `<svg viewBox="0 0 32 32" fill="none"><defs><linearGradient id="lg" x1="4" y1="4" x2="28" y2="28"><stop stop-color="#B5F4FF"/><stop offset=".55" stop-color="#54D9FF"/><stop offset="1" stop-color="#8B78FF"/></linearGradient></defs><path d="M16 2.8l11.4 6.6v13.2L16 29.2 4.6 22.6V9.4z" stroke="url(#lg)" stroke-width="1.4"/><path d="M16 8.5l6.5 13H9.5z" stroke="url(#lg)" stroke-width="1.4" stroke-linejoin="round"/><path d="M16 15v6.5" stroke="#54D9FF" stroke-width="1.4" stroke-linecap="round"/><circle cx="16" cy="13.2" r="1.3" fill="#B5F4FF"/></svg>`;
