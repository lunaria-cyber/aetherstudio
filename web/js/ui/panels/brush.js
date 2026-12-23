// Brush Settings panel (grouped controls + live stroke preview) and the
// brush library popover.
import { h, fmtNum, makeCanvas, uid } from '../../core/util.js';
import { slider, toggle, select, segmented, group, iconButton, button } from '../widgets.js';
import { renderBrushPreview } from '../../engine/brushengine.js';
import { TIP_SHAPES, TEXTURES, BUILTIN_BRUSHES, BRUSH_CATEGORIES, registerCustomTip } from '../../engine/brushtips.js';
import { Files } from '../../core/host.js';
import { icon } from '../icons.js';

const TOOL_TABS = [{ value: 'brush', label: 'Brush' }, { value: 'eraser', label: 'Eraser' }, { value: 'blur', label: 'Blur' }, { value: 'smudge', label: 'Smudge' }];
const ENGINES = [{ value: 'normal', label: 'Standard' }, { value: 'watercolor', label: 'Watercolor (mixing)' }, { value: 'oil', label: 'Oil (mixing + smear)' }, { value: 'smudge', label: 'Smudge' }, { value: 'blur', label: 'Blur' }];

export function buildBrushSettings(app, { extras, ui }) {
  const root = h('div', { class: 'brush-settings' });
  let tool = ['brush', 'eraser', 'blur', 'smudge'].includes(app.toolId) ? app.toolId : 'brush';
  const tabs = segmented({ options: TOOL_TABS, value: tool, cls: 'full', onChange: (v) => { tool = v; rebuild(); } });
  const prev = makeCanvas(600, 110);
  prev.className = 'bs-preview';
  const nameBtn = h('button', { class: 'bs-current', title: 'Choose from library' });
  nameBtn.addEventListener('click', () => openBrushLibrary(app, ui, tool, nameBtn));
  const modified = h('span', { class: 'bs-mod' });
  const save = button({ iconName: 'star', label: 'Save as custom', title: 'Save these settings as a custom brush', onClick: async () => {
    const name = await ui.dialogs.prompt('Save custom brush', 'Name', app.brushes.get(tool).name);
    if (name) { app.brushes.saveCurrentAsCustom(tool, name); app.toast(`Saved “${name}” to Custom Brushes`, 'ok'); }
  } });
  const reset = button({ label: 'Revert', title: 'Revert to the saved preset', onClick: () => app.brushes.resetToPreset(tool) });
  const body = h('div', { class: 'bs-groups' });
  root.append(tabs, h('div', { class: 'bs-preview-wrap' }, prev, h('span', { class: 'bs-preview-tag' }, 'LIVE STROKE')), h('div', { class: 'bs-head' }, nameBtn, modified), h('div', { class: 'bs-actions' }, save, reset), body);
  extras.append(iconButton('importIcon', 'Import tip image as brush shape', () => importTip()));

  let raf = 0;
  const drawPreview = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const b = app.brushes.get(tool);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(200, Math.round(prev.clientWidth * dpr)) || 600;
      if (prev.width !== w) { prev.width = w; prev.height = Math.round(w * 0.2); }
      renderBrushPreview({ ...b, size: b.size * dpr }, prev, { color: tool === 'brush' ? app.colors.fgRGB : { r: 234, g: 244, b: 255, a: 1 } });
    });
  };
  const head = () => {
    const b = app.brushes.get(tool);
    nameBtn.innerHTML = `<span class="opt-k">${tool.toUpperCase()}</span><b>${b.name}</b><em>${fmtNum(b.size, 1)}</em>${icon('down')}`;
    const m = app.brushes.isModified(tool);
    modified.textContent = m ? 'MODIFIED' : b.sourceCustom ? 'CUSTOM' : 'PRESET';
    modified.classList.toggle('on', m);
    reset.disabled = !m;
  };
  const S = (b, key, label, o) => slider({ label, value: o.scale ? b[key] * o.scale : b[key], def: o.def, ...o, onInput: (v) => app.brushes.update(tool, { [key]: o.scale ? v / o.scale : v }) });

  const rebuild = () => {
    const b = app.brushes.get(tool);
    body.innerHTML = '';
    const isBlurSmudge = tool === 'blur' || tool === 'smudge';
    const strokeKids = [
      S(b, 'size', 'Size', { min: 0.5, max: 1000, step: 0.1, curve: 2.6, unit: 'px' }),
      isBlurSmudge || b.engine === 'oil' ? S(b, 'strength', 'Strength', { min: 0, max: 100, scale: 100, unit: '%' }) : null,
      !isBlurSmudge ? S(b, 'opacity', 'Opacity', { min: 0, max: 100, scale: 100, unit: '%' }) : null,
      S(b, 'density', 'Density (flow)', { min: 1, max: 100, scale: 100, unit: '%' }),
      S(b, 'spacing', 'Spacing', { min: 1, max: 300, scale: 100, unit: '%', curve: 1.8 }),
      S(b, 'stabilization', 'Stabilization', { min: 0, max: 100, scale: 100 }),
    ];
    if (tool === 'brush') strokeKids.splice(1, 0, select({ label: 'Engine', options: ENGINES.filter((e) => !['smudge', 'blur'].includes(e.value)), value: b.engine, onChange: (v) => { app.brushes.update(tool, { engine: v }); rebuild(); } }));
    body.append(group('Stroke', strokeKids, { tag: '01' }));
    body.append(group('Dynamics', [
      h('div', { class: 'sub' }, 'Pressure'),
      S(b, 'pressureSize', 'Pressure → size', { min: 0, max: 100, scale: 100, unit: '%' }),
      S(b, 'minSize', 'Minimum size', { min: 0, max: 100, scale: 100, unit: '%' }),
      S(b, 'pressureOpacity', 'Pressure → opacity', { min: 0, max: 100, scale: 100, unit: '%' }),
      S(b, 'pressureDensity', 'Pressure → density', { min: 0, max: 100, scale: 100, unit: '%' }),
      h('div', { class: 'sub' }, 'Tilt'),
      S(b, 'tiltSize', 'Tilt → size', { min: 0, max: 200, scale: 100, unit: '%' }),
      S(b, 'tiltAngle', 'Tilt → angle', { min: 0, max: 100, scale: 100, unit: '%' }),
      h('div', { class: 'sub' }, 'Rotation'),
      select({ label: 'Rotation', options: [{ value: 'fixed', label: 'Fixed angle' }, { value: 'direction', label: 'Follow stroke direction' }, { value: 'random', label: 'Random' }], value: b.rotationMode, onChange: (v) => app.brushes.update(tool, { rotationMode: v }) }),
      S(b, 'rotationJitter', 'Rotation jitter', { min: 0, max: 100, scale: 100, unit: '%' }),
      h('div', { class: 'sub' }, 'Velocity & scatter'),
      S(b, 'velocitySize', 'Velocity → size', { min: -100, max: 100, scale: 100, unit: '%' }),
      S(b, 'scatter', 'Scatter', { min: 0, max: 300, scale: 100, unit: '%' }),
      S(b, 'count', 'Dabs per step', { min: 1, max: 8 }),
    ], { open: false, tag: '02' }));
    const tipSel = select({ label: 'Brush tip', options: [...TIP_SHAPES.map((t) => ({ value: t.id, label: t.label })), ...(b.tip.startsWith('custom:') ? [{ value: b.tip, label: 'Custom (imported)' }] : [])], value: b.tip, onChange: (v) => app.brushes.update(tool, { tip: v }) });
    body.append(group('Shape', [
      tipSel,
      button({ iconName: 'importIcon', label: 'Import tip from image…', onClick: () => importTip() }),
      S(b, 'hardness', 'Hardness', { min: 0, max: 100, scale: 100, unit: '%' }),
      S(b, 'roundness', 'Roundness', { min: 5, max: 100, scale: 100, unit: '%' }),
      S(b, 'angle', 'Angle', { min: -180, max: 180, unit: '°' }),
      select({ label: 'Texture', options: TEXTURES.map((t) => ({ value: t.id, label: t.label })), value: b.texture, onChange: (v) => app.brushes.update(tool, { texture: v }) }),
      S(b, 'textureDepth', 'Texture depth', { min: 0, max: 100, scale: 100, unit: '%' }),
      S(b, 'textureScale', 'Texture scale', { min: 25, max: 400, scale: 100, unit: '%' }),
    ], { open: false, tag: '03' }));
    body.append(group('Taper', [
      S(b, 'taperStart', 'Beginning length', { min: 0, max: 400, unit: 'px', curve: 1.6 }),
      S(b, 'taperEnd', 'Ending length', { min: 0, max: 400, unit: 'px', curve: 1.6 }),
      S(b, 'taperMin', 'Taper tip width', { min: 0, max: 100, scale: 100, unit: '%' }),
      toggle({ label: 'Taper opacity too', value: b.taperOpacity, onChange: (v) => app.brushes.update(tool, { taperOpacity: v }) }),
      S(b, 'pressureGamma', 'Pressure response', { min: 0.3, max: 3, step: 0.05, title: '<1 softer, >1 firmer pressure curve' }),
    ], { open: false, tag: '04' }));
    body.append(group('Color', [
      S(b, 'colorBlend', 'Color blending', { min: 0, max: 100, scale: 100, unit: '%', title: 'Watercolor / oil engines pick up and mix canvas color' }),
      S(b, 'colorLoad', 'Paint load', { min: 0, max: 100, scale: 100, unit: '%' }),
      S(b, 'valJitter', 'Color variation', { min: 0, max: 100, scale: 100, unit: '%' }),
      S(b, 'hueJitter', 'Hue variation', { min: 0, max: 100, scale: 100, unit: '%' }),
      S(b, 'satJitter', 'Saturation variation', { min: 0, max: 100, scale: 100, unit: '%' }),
      toggle({ label: 'Vary per dab (off = per stroke)', value: b.jitterPerDab, onChange: (v) => app.brushes.update(tool, { jitterPerDab: v }) }),
    ], { open: false, tag: '05' }));
    head(); drawPreview();
  };
  // keep sliders in sync when values change elsewhere (shortcuts, history)
  app.brushes.on('change', (t, patch) => {
    if (t && t !== tool) return;
    if (!patch) rebuild(); // a different preset was selected
    else { head(); drawPreview(); syncSimple(); }
  });
  const syncSimple = () => {
    const b = app.brushes.get(tool);
    for (const el of body.querySelectorAll('.slider')) {
      const lab = el.querySelector('.sl-label').textContent;
      if (lab === 'Size') el.set(b.size); else if (lab === 'Opacity') el.set(b.opacity * 100); else if (lab === 'Strength') el.set(b.strength * 100);
      else if (lab === 'Stabilization') el.set(b.stabilization * 100); else if (lab === 'Density (flow)') el.set(b.density * 100);
    }
  };
  app.on('tool', (id) => { if (['brush', 'eraser', 'blur', 'smudge'].includes(id) && id !== tool) { tool = id; tabs.set(id); rebuild(); } });
  app.colors.on('change', () => { if (tool === 'brush') drawPreview(); });
  app.on('panel', (id) => { if (id === 'brushSettings') drawPreview(); });
  new ResizeObserver(() => drawPreview()).observe(prev);

  async function importTip() {
    const f = await Files.pickOpen('image');
    if (!f) return;
    const bmp = await createImageBitmap(f.blob);
    const id = uid('tip');
    registerCustomTip(id, bmp);
    app.brushes.update(tool, { tip: 'custom:' + id });
    rebuild();
    app.toast('Custom tip imported — save the brush to Custom to keep it', 'ok');
  }
  rebuild();
  return root;
}

export function openBrushLibrary(app, ui, tool, anchor) {
  const el = h('div', { class: 'brush-lib' });
  const cur = app.brushes.get(tool);
  const add = (title, list) => {
    if (!list.length) return;
    el.append(h('div', { class: 'lib-cat' }, title));
    const grid = h('div', { class: 'lib-list' });
    for (const p of list) {
      const c = makeCanvas(220, 40);
      const row = h('button', { class: 'lib-item' + (cur.sourceId === p.id ? ' on' : '') }, c, h('span', { class: 'lib-name' }, p.name), h('em', {}, fmtNum(p.size, 1)));
      row.addEventListener('click', () => { app.brushes.select(p, tool); ui.closePopover(); if (app.toolId !== tool && ['brush', 'eraser', 'blur', 'smudge'].includes(tool)) app.setTool(tool); });
      grid.append(row);
      requestAnimationFrame(() => renderBrushPreview(p, c, { color: { r: 181, g: 244, b: 255, a: 1 } }));
    }
    el.append(grid);
  };
  el.append(h('div', { class: 'lib-head' }, h('b', {}, `${tool.toUpperCase()} LIBRARY`), h('span', {}, 'Built-in & custom presets')));
  if (tool === 'brush') {
    for (const cat of BRUSH_CATEGORIES.brush) add(cat.label, cat.ids.map((id) => BUILTIN_BRUSHES.find((b) => b.id === id)));
  } else add('Built-in', BUILTIN_BRUSHES.filter((b) => b.tool === tool));
  add('Custom', app.brushes.custom.filter((b) => b.tool === tool));
  ui.showPopover(el, anchor);
}
