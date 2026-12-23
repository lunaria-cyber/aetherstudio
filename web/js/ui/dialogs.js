// Modal dialogs.
import { h, clamp } from '../core/util.js';
import { slider, toggle, select, segmented, button, colorInput } from './widgets.js';
import { icon } from './icons.js';
import { App } from '../app.js';
import { isNative } from '../core/host.js';

const PRESETS = [
  { label: 'HD 1920 × 1080', w: 1920, h: 1080 }, { label: '4K UHD 3840 × 2160', w: 3840, h: 2160 },
  { label: 'Square 2048', w: 2048, h: 2048 }, { label: 'Square 1080 (social)', w: 1080, h: 1080 },
  { label: 'Portrait 1080 × 1920', w: 1080, h: 1920 }, { label: 'A4 @300dpi', w: 2480, h: 3508 },
  { label: 'A5 @300dpi', w: 1748, h: 2480 }, { label: 'Comic page B4 @350dpi', w: 3541, h: 5016 },
  { label: 'Icon 512', w: 512, h: 512 }, { label: 'Pixel art 128', w: 128, h: 128 },
];

export class Dialogs {
  constructor(app, ui) { this.app = app; this.ui = ui; }

  open({ title, body, actions = [{ id: 'ok', label: 'OK', kind: 'primary' }], width = 460, tag }) {
    const layer = this.ui.modalLayer;
    return new Promise((resolve) => {
      const close = (id) => {
        m.classList.remove('in');
        document.removeEventListener('keydown', key, true);
        setTimeout(() => { m.remove(); if (!layer.children.length) layer.classList.remove('open'); }, 200);
        resolve(id);
      };
      const key = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(null); }
        if (e.key === 'Enter' && !e.target.closest('textarea') && !e.target.closest('.kb-rec')) { const p = actions.find((a) => a.kind === 'primary'); if (p) { e.preventDefault(); e.stopPropagation(); close(p.id); } }
      };
      const acts = h('div', { class: 'modal-actions' }, actions.map((a) => { const b = button({ label: a.label, kind: a.kind || '' }); b.addEventListener('click', () => close(a.id)); return b; }));
      const m = h('div', { class: 'modal', style: { width: `${width}px` } },
        h('div', { class: 'modal-head' }, h('span', { class: 'modal-tag' }, tag || 'SYS'), h('h2', {}, title), h('button', { class: 'ibtn', html: icon('close'), onClick: () => close(null) })),
        h('div', { class: 'modal-body' }, body), acts);
      layer.append(m);
      layer.classList.add('open');
      requestAnimationFrame(() => m.classList.add('in'));
      document.addEventListener('keydown', key, true);
      setTimeout(() => m.querySelector('input:not([type=range]):not([type=color]), select')?.focus(), 60);
    });
  }
  async confirm(title, text, actions) { return this.open({ title, body: h('p', { class: 'modal-text' }, text), actions, tag: 'CONFIRM' }); }
  async prompt(title, label, value = '') {
    const inp = h('input', { class: 'txt', value });
    inp.addEventListener('keydown', (e) => e.stopPropagation());
    const r = await this.open({ title, body: h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), inp), actions: [{ id: 'cancel', label: 'Cancel' }, { id: 'ok', label: 'OK', kind: 'primary' }], width: 380, tag: 'INPUT' });
    return r === 'ok' ? inp.value.trim() : null;
  }

  num(label, value, min, max, unit = 'px') {
    const i = h('input', { class: 'txt num', type: 'number', value, min, max });
    i.addEventListener('keydown', (e) => e.stopPropagation());
    return { el: h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), h('div', { class: 'num-wrap' }, i, h('em', {}, unit))), get: () => clamp(Math.round(+i.value || 0), min, max), input: i };
  }

  async newCanvas() {
    const app = this.app;
    if (!(await app.confirmDiscard())) return;
    const max = Math.min(app.renderer.maxTex, 8192);
    const W = this.num('Width', 1920, 1, max), H = this.num('Height', 1080, 1, max), D = this.num('Resolution', 300, 36, 1200, 'dpi');
    const name = h('input', { class: 'txt', value: 'Untitled' });
    name.addEventListener('keydown', (e) => e.stopPropagation());
    let paper = '#ffffff', paperOn = true;
    const presets = h('div', { class: 'preset-grid' }, PRESETS.map((p) => {
      const ar = p.w / p.h, b = h('button', { class: 'preset' }, h('i', { style: { width: `${Math.min(36, 36 * ar)}px`, height: `${Math.min(36, 36 / ar)}px` } }), h('span', {}, p.label));
      b.addEventListener('click', () => { W.input.value = p.w; H.input.value = p.h; presets.querySelectorAll('.preset').forEach((x) => x.classList.toggle('on', x === b)); });
      return b;
    }));
    const swap = button({ iconName: 'swap', title: 'Swap width/height', onClick: () => { const t = W.input.value; W.input.value = H.input.value; H.input.value = t; } });
    const bg = segmented({ options: [{ value: 'white', label: 'White paper' }, { value: 'color', label: 'Color' }, { value: 'none', label: 'Transparent' }], value: 'white', onChange: (v) => { paperOn = v !== 'none'; if (v === 'white') paper = '#ffffff'; } });
    const col = colorInput({ value: '#ffffff', onInput: (v) => { paper = v; bg.set('color'); paperOn = true; } });
    const body = h('div', { class: 'newcanvas' },
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Name'), name),
      h('div', { class: 'field-label' }, 'Presets'), presets,
      h('div', { class: 'row3' }, W.el, swap, H.el, D.el),
      h('div', { class: 'field-label' }, 'Background'), h('div', { class: 'row' }, bg, col));
    const r = await this.open({ title: 'New canvas', body, width: 560, tag: 'NEW', actions: [{ id: 'cancel', label: 'Cancel' }, { id: 'ok', label: 'Create', kind: 'primary' }] });
    if (r !== 'ok') return;
    app.newDocument(W.get(), H.get(), { name: name.value.trim() || 'Untitled', paper, paperVisible: paperOn, dpi: D.get() });
  }

  anchorGrid(onPick) {
    let cur = [0.5, 0.5];
    const g = h('div', { class: 'anchor' });
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
      const b = h('button', { class: 'anc' + (i === 1 && j === 1 ? ' on' : '') });
      b.addEventListener('click', () => { cur = [i / 2, j / 2]; g.querySelectorAll('.anc').forEach((x) => x.classList.toggle('on', x === b)); onPick?.(cur); });
      g.append(b);
    }
    g.get = () => cur;
    return g;
  }
  async canvasSize() {
    const app = this.app, d = app.doc, max = Math.min(app.renderer.maxTex, 8192);
    const W = this.num('Width', d.width, 1, max), H = this.num('Height', d.height, 1, max);
    const anchor = this.anchorGrid();
    const body = h('div', { class: 'row-split' }, h('div', {}, W.el, H.el, h('p', { class: 'hint' }, `Current: ${d.width} × ${d.height}px. Layers are cropped or extended; nothing is resampled.`)), h('div', {}, h('div', { class: 'field-label' }, 'Anchor'), anchor));
    if ((await this.open({ title: 'Canvas size', body, tag: 'CANVAS', actions: [{ id: 'c', label: 'Cancel' }, { id: 'ok', label: 'Resize canvas', kind: 'primary' }] })) !== 'ok') return;
    const [ax, ay] = anchor.get();
    app.resizeCanvas(W.get(), H.get(), ax, ay);
  }
  async imageSize() {
    const app = this.app, d = app.doc, max = Math.min(app.renderer.maxTex, 8192);
    const W = this.num('Width', d.width, 1, max), H = this.num('Height', d.height, 1, max);
    let lock = true;
    W.input.addEventListener('input', () => { if (lock) H.input.value = Math.round((+W.input.value * d.height) / d.width); });
    H.input.addEventListener('input', () => { if (lock) W.input.value = Math.round((+H.input.value * d.width) / d.height); });
    let smooth = true;
    const body = h('div', {}, h('div', { class: 'row' }, W.el, H.el),
      toggle({ label: 'Keep proportions', value: true, onChange: (v) => { lock = v; } }),
      select({ label: 'Resampling', options: [{ value: 'smooth', label: 'Smooth (bicubic-like)' }, { value: 'nearest', label: 'Nearest neighbour (pixel art)' }], value: 'smooth', onChange: (v) => { smooth = v === 'smooth'; } }));
    if ((await this.open({ title: 'Image size', body, tag: 'RESAMPLE', actions: [{ id: 'c', label: 'Cancel' }, { id: 'ok', label: 'Resample', kind: 'primary' }] })) !== 'ok') return;
    app.resampleImage(W.get(), H.get(), smooth);
  }
  async exportDialog() {
    const app = this.app, d = app.doc;
    let fmt = 'png', transparent = !d.paper.visible, q = 92, scale = 100;
    const qs = slider({ label: 'JPEG quality', min: 10, max: 100, value: q, unit: '%', onInput: (v) => { q = v; } });
    const ts = toggle({ label: 'Transparent background (hide paper)', value: transparent, onChange: (v) => { transparent = v; } });
    const sc = slider({ label: 'Scale', min: 10, max: 400, value: 100, unit: '%', onInput: (v) => { scale = v; info(); } });
    const infoEl = h('p', { class: 'hint' });
    const info = () => { infoEl.textContent = `Output: ${Math.round((d.width * scale) / 100)} × ${Math.round((d.height * scale) / 100)} px · flattened through the GPU compositor (all blend modes applied).`; };
    const f = segmented({ options: [{ value: 'png', label: 'PNG' }, { value: 'jpeg', label: 'JPEG' }], value: fmt, onChange: (v) => { fmt = v; qs.style.display = v === 'jpeg' ? '' : 'none'; ts.style.display = v === 'png' ? '' : 'none'; } });
    qs.style.display = 'none';
    info();
    const body = h('div', { class: 'export' }, f, ts, qs, sc, infoEl);
    if ((await this.open({ title: 'Export image', body, tag: 'EXPORT', actions: [{ id: 'c', label: 'Cancel' }, { id: 'ok', label: 'Export…', kind: 'primary' }] })) !== 'ok') return;
    app.exportAs(fmt, fmt === 'png' && transparent, { quality: q / 100, scale: scale / 100 });
  }

  async settings(tab = 'general') {
    const app = this.app, st = app.settings;
    const pages = {
      general: () => h('div', { class: 'set-page' },
        h('div', { class: 'set-title' }, 'Interface'),
        toggle({ label: 'Ambient sci-fi effects (grid drift, particles, scan sweep)', value: st.ambient, onChange: (v) => app.setSetting('ambient', v) }),
        select({ label: 'Reduced motion', options: [{ value: 'system', label: 'Follow system setting' }, { value: 'on', label: 'Always reduce motion' }, { value: 'off', label: 'Full animations' }], value: st.reducedMotion, onChange: (v) => app.setSetting('reducedMotion', v) }),
        h('div', { class: 'set-title' }, 'Files'),
        slider({ label: 'Autosave interval', min: 15, max: 600, step: 5, value: st.autosaveSec, unit: 's', onChange: (v) => app.setSetting('autosaveSec', v) }),
        h('p', { class: 'hint' }, isNative ? 'Autosaves are stored in %APPDATA%\\AetherStudio and offered for recovery after a crash or forced close.' : 'Autosaves are stored in this browser.')),
      input: () => h('div', { class: 'set-page' },
        h('div', { class: 'set-title' }, 'Pen & touch'),
        slider({ label: 'Pressure curve (1 = linear, <1 softer, >1 firmer)', min: 0.3, max: 3, step: 0.05, value: st.pressureGamma, onChange: (v) => app.setSetting('pressureGamma', v) }),
        slider({ label: 'Mouse pressure', min: 5, max: 100, value: (st.mousePressure ?? 1) * 100, unit: '%', onChange: (v) => app.setSetting('mousePressure', v / 100) }),
        toggle({ label: 'Palm rejection: once a pen is used, touch only pans/zooms', value: st.palmRejection, onChange: (v) => app.setSetting('palmRejection', v) }),
        toggle({ label: 'Touchpad two-finger scroll pans (pinch zooms); mouse wheel zooms', value: st.touchpadPan !== false, onChange: (v) => app.setSetting('touchpadPan', v) }),
        toggle({ label: 'Snap view rotation to 90° when close', value: st.snapRotation, onChange: (v) => app.setSetting('snapRotation', v) }),
        h('p', { class: 'hint' }, 'Graphics tablets work through Windows Ink pointer events (pressure, tilt, high-rate coalesced samples) in both workstation and Focus Mode.')),
      focus: () => h('div', { class: 'set-page' },
        h('div', { class: 'set-title' }, 'Canvas Focus Mode HUD'),
        toggle({ label: 'Show minimal HUD in Focus Mode', value: st.hud.enabled, onChange: (v) => app.setSetting('hud.enabled', v) }),
        ...['zoom', 'brush', 'size', 'color', 'dims'].map((k) => toggle({ label: { zoom: 'Zoom percentage', brush: 'Active brush', size: 'Brush size', color: 'Current color', dims: 'Canvas dimensions' }[k], value: st.hud[k], onChange: (v) => app.setSetting('hud.' + k, v) })),
        h('p', { class: 'hint' }, 'The HUD fades out automatically when you are not interacting. Focus Mode toggles with the key bound to “Canvas Focus Mode” (Tab by default); Esc also exits.')),
      shortcuts: () => this.shortcutsPage(),
    };
    const content = h('div', { class: 'set-content' });
    const nav = segmented({ options: [{ value: 'general', label: 'General' }, { value: 'input', label: 'Pen & input' }, { value: 'focus', label: 'Focus & HUD' }, { value: 'shortcuts', label: 'Shortcuts' }], value: tab, onChange: (v) => { content.innerHTML = ''; content.append(pages[v]()); } });
    content.append(pages[tab]());
    await this.open({ title: 'Settings', body: h('div', { class: 'settings' }, nav, content), width: 640, tag: 'CONFIG', actions: [{ id: 'ok', label: 'Done', kind: 'primary' }] });
  }
  shortcutsPage() {
    const app = this.app;
    const filter = h('input', { class: 'txt', placeholder: 'Filter commands…' });
    filter.addEventListener('keydown', (e) => e.stopPropagation());
    const list = h('div', { class: 'kb-list' });
    const render = () => {
      list.innerHTML = '';
      const q = filter.value.toLowerCase();
      let lastCat = '';
      for (const c of app.commands.values()) {
        if (q && !c.label.toLowerCase().includes(q) && !c.cat.toLowerCase().includes(q)) continue;
        if (c.cat !== lastCat) { list.append(h('div', { class: 'kb-cat' }, c.cat)); lastCat = c.cat; }
        const keys = app.keysFor(c.id);
        const rec = h('button', { class: 'kb-rec', title: 'Click, then press a key combination (Backspace clears, Esc cancels)' }, keys.join('  /  ') || '—');
        rec.addEventListener('click', () => {
          rec.classList.add('rec'); rec.textContent = 'Press keys…';
          const onk = (e) => {
            e.preventDefault(); e.stopPropagation();
            if (e.key === 'Escape') return done();
            const combo = e.key === 'Backspace' && !e.ctrlKey && !e.altKey ? '' : App.comboOf(e);
            if (combo === null) return;
            // remove the combo from other commands to avoid conflicts
            if (combo) for (const other of app.commands.values()) { if (other.id !== c.id && app.keysFor(other.id).includes(combo)) app.settings.keymap[other.id] = app.keysFor(other.id).filter((k) => k !== combo); }
            app.settings.keymap[c.id] = combo ? [combo] : [];
            app.saveSettings();
            done();
          };
          const done = () => { window.removeEventListener('keydown', onk, true); render(); };
          window.addEventListener('keydown', onk, true);
        });
        const reset = app.settings.keymap[c.id] ? button({ label: 'Reset', onClick: () => { delete app.settings.keymap[c.id]; app.saveSettings(); render(); } }) : null;
        list.append(h('div', { class: 'kb-row' }, h('span', {}, c.label), rec, reset));
      }
    };
    filter.addEventListener('input', render);
    render();
    return h('div', { class: 'set-page' }, h('div', { class: 'row' }, filter, button({ label: 'Reset all', onClick: () => { app.settings.keymap = {}; app.saveSettings(); render(); } })), list);
  }

  async about() {
    const ok = (t) => h('li', { class: 'ok' }, t), part = (t) => h('li', { class: 'part' }, t);
    const body = h('div', { class: 'about' },
      h('p', { class: 'modal-text' }, 'Aether Studio — a GPU-composited digital illustration workstation. Native Windows host (Go + WebView2), no Electron / Tauri.'),
      h('div', { class: 'set-title' }, 'Implemented'),
      h('ul', { class: 'status-list' },
        ok('Brush engine: 20+ distinct presets, pressure / tilt / velocity dynamics, stabilizer, spacing, taper (retroactive end taper), canvas-anchored textures, imported tip images'),
        ok('Paint engines: watercolor & oil color pickup/mixing, smudge, blur'),
        ok('Brush History (automatic) and Custom presets with import / export'),
        ok('Layers: raster, vector (editable strokes), text, folders, clipping, alpha lock, merge, 28 GPU blend modes'),
        ok('FX: 33 GPU effects with live preview, before/after, apply to layer or as new layer, selection-aware'),
        ok('Selection (rect / ellipse / wand / lasso), transform, text, shapes, gradients, bucket fill, rulers & symmetry'),
        ok('Undo / redo, .aether projects (layers stay editable), PNG / JPEG / transparent export, autosave + recovery'),
        ok('Canvas Focus Mode (Tab), fullscreen, configurable HUD, customizable shortcuts, resizable / reorderable panels')),
      h('div', { class: 'set-title' }, 'Known limitations'),
      h('ul', { class: 'status-list' },
        part('Vector layers store brush strokes as editable data; the eraser removes whole strokes (no point-level path editing).'),
        part('Selections cannot be moved without their pixels (use Transform to move selected content).'),
        part('ibisPaint .ipv files and ABR brush files cannot be imported — brush import uses the .aetherbrush format and tip images.'),
        part('Maximum canvas size is limited by the GPU texture size (up to 8192 px per side).')));
    await this.open({ title: 'About Aether Studio', body, width: 620, tag: 'v1.0', actions: [{ id: 'ok', label: 'Close', kind: 'primary' }] });
  }
}
