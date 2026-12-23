// Layers panel (tree, live thumbnails, drag & drop, folders, clipping) and
// Layer Properties panel.
import { h, makeCanvas } from '../../core/util.js';
import { iconButton, slider, select, toggle, button, colorInput } from '../widgets.js';
import { BLEND_MODES, BLEND_INDEX } from '../../engine/blendmodes.js';
import { icon } from '../icons.js';

const thumbs = new Map(); // layer id -> {c, v}
function thumbFor(app, l) {
  let t = thumbs.get(l.id);
  if (!t) { t = { c: makeCanvas(44, 44), v: -1 }; thumbs.set(l.id, t); }
  const doc = app.doc;
  if (l.canvas && t.v !== l.version) {
    const x = t.c.getContext('2d'), s = Math.min(44 / doc.width, 44 / doc.height);
    const w = doc.width * s, hh = doc.height * s;
    x.clearRect(0, 0, 44, 44);
    x.imageSmoothingQuality = 'medium';
    x.drawImage(l.preview || l.canvas, (44 - w) / 2, (44 - hh) / 2, w, hh);
    t.v = l.version;
  }
  return t.c;
}

export function blendOptions() {
  const groups = [];
  for (const m of BLEND_MODES) { (groups[m.group] ||= []).push({ value: m.id, label: m.label }); }
  return groups.map((g, i) => ({ group: ['Normal', 'Darken', 'Lighten', 'Contrast', 'Inversion', 'Component', 'Special'][i], options: g }));
}

export function buildLayers(app, { extras }) {
  const list = h('div', { class: 'layer-list' });
  const bar = h('div', { class: 'layer-bar' },
    iconButton('plus', 'New layer (Ctrl+Shift+N)', () => app.run('layer.new')),
    iconButton('vector', 'New vector layer', () => app.run('layer.newVector')),
    iconButton('folderPlus', 'New folder (Ctrl+G)', () => app.run('layer.newFolder')),
    iconButton('image', 'Import image as layer', () => app.run('file.import')),
    iconButton('copy', 'Duplicate (Ctrl+J)', () => app.run('layer.duplicate')),
    iconButton('merge', 'Merge down / merge folder (Ctrl+E)', () => app.run('layer.mergeDown')),
    iconButton('mergeVis', 'Merge visible (Ctrl+Shift+E)', () => app.run('layer.mergeVisible')),
    iconButton('up', 'Move up', () => app.run('layer.up')),
    iconButton('down', 'Move down', () => app.run('layer.down')),
    iconButton('trash', 'Delete layer', () => app.run('layer.delete')));
  const count = h('span', { class: 'panel-count' });
  extras.append(count);
  const root = h('div', { class: 'layers' }, list, bar);
  let drag = null;

  const render = () => {
    const doc = app.doc;
    list.innerHTML = '';
    const rows = [];
    const walk = (children, depth, parentHidden) => {
      for (let i = children.length - 1; i >= 0; i--) {
        const l = children[i];
        rows.push({ l, depth, parentHidden, clipped: l.clip && i > 0 });
        if (l.type === 'folder' && l.expanded) walk(l.children, depth + 1, parentHidden || !l.visible);
      }
    };
    walk(doc.root.children, 0, false);
    for (const { l, depth, parentHidden, clipped } of rows) list.append(row(l, depth, parentHidden, clipped));
    list.append(paperRow());
    count.textContent = `${doc.countLayers()}`;
  };
  const row = (l, depth, parentHidden, clipped) => {
    const doc = app.doc;
    const eye = h('button', { class: 'lr-eye' + (l.visible ? '' : ' off'), title: 'Toggle visibility', html: icon(l.visible ? 'eye' : 'eyeOff') });
    eye.addEventListener('click', (e) => { e.stopPropagation(); doc.setProp(l, 'visible', !l.visible, false); });
    const thumb = l.type === 'folder' ? h('div', { class: 'lr-thumb folder', html: icon('folder') }) : h('div', { class: 'lr-thumb' }, thumbFor(app, l));
    const name = h('span', { class: 'lr-name' }, l.name);
    name.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      const inp = h('input', { class: 'lr-rename', value: l.name });
      name.replaceWith(inp); inp.focus(); inp.select();
      const done = () => { if (inp.value.trim()) doc.setProp(l, 'name', inp.value.trim(), false); else render(); };
      inp.addEventListener('keydown', (ev) => { ev.stopPropagation(); if (ev.key === 'Enter') inp.blur(); if (ev.key === 'Escape') { inp.value = ''; inp.blur(); } });
      inp.addEventListener('blur', done);
    });
    const typeTag = { raster: '', vector: 'VEC', text: 'TXT', folder: '' }[l.type];
    const sub = h('span', { class: 'lr-sub' }, `${BLEND_MODES[BLEND_INDEX[l.blend]].short} · ${Math.round(l.opacity * 100)}%`, typeTag ? h('em', {}, typeTag) : null);
    const flags = h('span', { class: 'lr-flags' });
    if (l.alphaLock) flags.append(h('i', { title: 'Alpha Lock', html: icon('alphaLock') }));
    if (l.locked) flags.append(h('i', { title: 'Locked', html: icon('lock') }));
    const caret = l.type === 'folder' ? h('button', { class: 'lr-caret' + (l.expanded ? ' open' : ''), html: icon('chevron') }) : null;
    caret?.addEventListener('click', (e) => { e.stopPropagation(); l.expanded = !l.expanded; render(); });
    const el = h('div', { class: 'lrow' + (l.id === doc.activeId ? ' active' : '') + (parentHidden ? ' dim' : '') + (clipped ? ' clipped' : '') + (l.type === 'folder' ? ' is-folder' : ''), draggable: 'true', style: { '--depth': depth } },
      eye, clipped ? h('span', { class: 'lr-clip', html: icon('clip') }) : null, caret, thumb, h('div', { class: 'lr-text' }, name, sub), flags);
    el.addEventListener('click', () => doc.setActive(l.id));
    el.addEventListener('dragstart', (e) => { drag = l; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', l.id); el.classList.add('dragging'); });
    el.addEventListener('dragend', () => { drag = null; el.classList.remove('dragging'); list.querySelectorAll('.drop-above,.drop-below,.drop-into').forEach((x) => x.classList.remove('drop-above', 'drop-below', 'drop-into')); });
    el.addEventListener('dragover', (e) => {
      if (!drag || drag === l) return;
      e.preventDefault();
      const r = el.getBoundingClientRect(), y = (e.clientY - r.top) / r.height;
      el.classList.remove('drop-above', 'drop-below', 'drop-into');
      el.classList.add(l.type === 'folder' && y > 0.3 && y < 0.7 ? 'drop-into' : y < 0.5 ? 'drop-above' : 'drop-below');
    });
    el.addEventListener('dragleave', () => el.classList.remove('drop-above', 'drop-below', 'drop-into'));
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      if (!drag || drag === l) return;
      const mode = el.classList.contains('drop-into') ? 'into' : el.classList.contains('drop-above') ? 'above' : 'below';
      el.classList.remove('drop-above', 'drop-below', 'drop-into');
      if (mode === 'into') { doc.moveLayer(drag, l, l.children.length); l.expanded = true; }
      else {
        const parent = doc.parentOf(l), idx = parent.children.indexOf(l);
        doc.moveLayer(drag, parent, mode === 'above' ? idx + 1 : idx);
      }
    });
    return el;
  };
  const paperRow = () => {
    const doc = app.doc;
    const eye = h('button', { class: 'lr-eye' + (doc.paper.visible ? '' : ' off'), html: icon(doc.paper.visible ? 'eye' : 'eyeOff'), title: 'Toggle paper (transparent background when hidden)' });
    eye.addEventListener('click', () => doc.setPaper({ visible: !doc.paper.visible }));
    const sw = colorInput({ value: doc.paper.color, title: 'Paper color', onInput: (v) => doc.setPaper({ color: v }) });
    return h('div', { class: 'lrow paper' }, eye, h('div', { class: 'lr-thumb', style: { background: doc.paper.visible ? doc.paper.color : '' } }), h('div', { class: 'lr-text' }, h('span', { class: 'lr-name' }, 'Paper'), h('span', { class: 'lr-sub' }, doc.paper.visible ? doc.paper.color.toUpperCase() : 'TRANSPARENT')), sw);
  };
  // live thumbnails
  let tt = 0;
  app.on('composited', () => {
    if (tt) return;
    tt = setTimeout(() => {
      tt = 0;
      for (const l of app.doc.walk()) if (l.canvas) thumbFor(app, l);
    }, 250);
  });
  app.on('structure', render); app.on('active', render); app.on('document', () => { thumbs.clear(); render(); }); app.on('docsize', () => { thumbs.clear(); render(); });
  render();
  return root;
}

export function buildLayerProps(app) {
  const root = h('div', { class: 'layer-props' });
  let builtFor = null, controls = {};
  const build = () => {
    const doc = app.doc, l = doc.active;
    root.innerHTML = '';
    controls = {};
    builtFor = l ? `${l.id}:${l.type}` : null;
    if (!l) { root.append(h('div', { class: 'empty' }, 'No layer selected')); return; }
    const name = h('input', { class: 'txt', value: l.name });
    name.addEventListener('change', () => doc.setProp(l, 'name', name.value.trim() || l.name, false));
    name.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') name.blur(); });
    controls.name = name;
    controls.blend = select({ label: 'Blend mode', options: blendOptions(), value: l.blend, onChange: (v) => doc.setProp(l, 'blend', v, false) });
    controls.opacity = slider({ label: 'Opacity', min: 0, max: 100, value: Math.round(l.opacity * 100), unit: '%', def: 100, onInput: (v) => doc.setProp(l, 'opacity', v / 100) });
    controls.visible = toggle({ label: 'Visible', value: l.visible, onChange: (v) => doc.setProp(l, 'visible', v, false) });
    controls.clip = toggle({ label: 'Clipping', value: l.clip, title: 'Clip to the layer below', onChange: (v) => doc.setProp(l, 'clip', v, false) });
    controls.alphaLock = l.type !== 'folder' ? toggle({ label: 'Alpha Lock', value: l.alphaLock, title: 'Protect transparent pixels', onChange: (v) => doc.setProp(l, 'alphaLock', v, false) }) : null;
    controls.locked = toggle({ label: 'Lock', value: l.locked, onChange: (v) => doc.setProp(l, 'locked', v, false) });
    // blend-mode quick picker: step through modes with buttons
    const stepper = h('div', { class: 'blend-step' },
      iconButton('up', 'Previous blend mode', () => { const i = BLEND_INDEX[l.blend]; doc.setProp(l, 'blend', BLEND_MODES[(i + BLEND_MODES.length - 1) % BLEND_MODES.length].id, false); }),
      iconButton('down', 'Next blend mode', () => { const i = BLEND_INDEX[l.blend]; doc.setProp(l, 'blend', BLEND_MODES[(i + 1) % BLEND_MODES.length].id, false); }));
    const typeLabel = { raster: 'Raster layer', vector: 'Vector layer · editable strokes', text: 'Text layer · editable', folder: `Folder · ${l.children?.length || 0} items` }[l.type];
    const actions = h('div', { class: 'lp-actions' });
    if (l.type === 'raster') actions.append(
      button({ label: 'Fill FG', onClick: () => app.run('edit.fill') }),
      button({ label: 'Clear', onClick: () => app.run('edit.clear') }),
      button({ iconName: 'flipH', title: 'Flip horizontally', onClick: () => app.run('layer.flipH') }),
      button({ iconName: 'flipV', title: 'Flip vertically', onClick: () => app.run('layer.flipV') }),
      button({ label: 'Select pixels', onClick: () => app.run('select.fromLayer') }));
    if (l.type === 'vector') actions.append(button({ label: 'Clear strokes', onClick: () => app.run('edit.clear') }), h('span', { class: 'hint' }, `${l.strokes.length} strokes · eraser removes whole strokes`));
    if (l.type === 'text' || l.type === 'vector') actions.append(button({ label: 'Rasterize', onClick: () => app.run('layer.rasterize') }));
    if (l.type === 'text') actions.append(button({ label: 'Edit text', onClick: () => { app.setTool('text'); app.tools.text.editing = l; app.ui.refreshOptions(); } }));
    if (l.type === 'folder') actions.append(button({ label: 'Merge folder', onClick: () => doc.mergeFolder(l) }));
    root.append(
      h('div', { class: 'lp-head' }, h('span', { class: 'lp-type' }, typeLabel)),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Name'), name),
      h('div', { class: 'lp-blend' }, controls.blend, stepper),
      controls.opacity,
      h('div', { class: 'lp-toggles' }, controls.visible, controls.clip, controls.alphaLock, controls.locked),
      actions);
  };
  const sync = () => {
    const l = app.doc.active;
    const key = l ? `${l.id}:${l.type}` : null;
    if (key !== builtFor) return build();
    if (document.activeElement !== controls.name) controls.name.value = l.name;
    controls.blend.set(l.blend);
    if (!controls.opacity.classList.contains('active')) controls.opacity.set(Math.round(l.opacity * 100));
    controls.visible.set(l.visible); controls.clip.set(l.clip); controls.alphaLock?.set(l.alphaLock); controls.locked.set(l.locked);
  };
  app.on('structure', sync); app.on('active', sync); app.on('document', build);
  build();
  return root;
}
