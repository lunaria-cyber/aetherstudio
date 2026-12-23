// Brush History (automatic, recent brushes with preview + numeric settings)
// and Custom Brushes (user presets: create / duplicate / edit / delete /
// reorder / import / export).
import { h, fmtNum, makeCanvas } from '../../core/util.js';
import { iconButton, button } from '../widgets.js';
import { renderBrushPreview } from '../../engine/brushengine.js';
import { Files } from '../../core/host.js';
import { BRUSH_DEFAULTS } from '../../engine/brushtips.js';

const TOOL_TAG = { brush: 'BR', eraser: 'ER', blur: 'BL', smudge: 'SM' };

function brushRow(app, b, { active, meta, onClick, actions = [], draggable } = {}) {
  const c = makeCanvas(260, 46);
  const row = h('div', { class: 'brow' + (active ? ' on' : ''), draggable: draggable ? 'true' : null },
    h('div', { class: 'brow-prev' }, c),
    h('div', { class: 'brow-info' },
      h('div', { class: 'brow-name' }, h('span', { class: 'brow-tool' }, TOOL_TAG[b.tool] || 'BR'), h('b', {}, b.name), meta ? h('i', { class: 'brow-flag' }, meta) : null),
      h('div', { class: 'brow-nums' },
        h('span', { class: 'brow-size' }, fmtNum(b.size, 1)),
        h('span', {}, `OP ${Math.round((b.tool === 'blur' || b.tool === 'smudge' ? b.strength : b.opacity) * 100)}%`),
        h('span', {}, `DN ${Math.round(b.density * 100)}%`),
        h('span', {}, `ST ${Math.round(b.stabilization * 100)}`))),
    h('div', { class: 'brow-actions' }, actions));
  row.addEventListener('click', (e) => { if (!e.target.closest('.brow-actions')) onClick?.(); });
  requestAnimationFrame(() => renderBrushPreview({ ...BRUSH_DEFAULTS, ...b }, c, { color: { r: 181, g: 244, b: 255, a: 1 } }));
  return row;
}

export function buildBrushHistory(app, { extras, ui }) {
  const list = h('div', { class: 'blist' });
  extras.append(iconButton('trash', 'Clear history', async () => {
    if ((await ui.dialogs.confirm('Clear brush history', 'Remove all entries from the brush history?', [{ id: 'y', label: 'Clear', kind: 'danger' }, { id: 'n', label: 'Cancel' }])) === 'y') app.brushes.clearHistory();
  }));
  const render = () => {
    list.innerHTML = '';
    const hist = app.brushes.history;
    if (!hist.length) { list.append(h('div', { class: 'empty' }, 'Brushes you use appear here automatically.')); return; }
    for (const e of hist) {
      const b = { ...BRUSH_DEFAULTS, ...e.settings, name: e.name, tool: e.tool };
      const cur = app.brushes.get(e.tool);
      const active = cur.sourceId === e.sourceId && Object.keys(e.settings).every((k) => e.settings[k] === cur[k]);
      list.append(brushRow(app, b, {
        active, meta: e.custom ? 'CUSTOM' : null,
        onClick: () => { app.brushes.selectHistory(e); app.setTool(e.tool); },
        actions: [iconButton('close', 'Remove from history', () => app.brushes.removeHistory(e.id))],
      }));
    }
  };
  app.brushes.on('history', render);
  app.brushes.on('change', (t, patch) => { if (!patch) render(); });
  render();
  return list;
}

export function buildCustomBrushes(app, { extras, ui }) {
  const wrap = h('div', { class: 'custom-brushes' });
  const list = h('div', { class: 'blist' });
  const save = button({ iconName: 'plus', label: 'Save current', title: 'Save the active brush settings as a new custom preset', onClick: async () => {
    const tool = app.paintKind();
    const name = await ui.dialogs.prompt('New custom brush', 'Name', app.brushes.get(tool).name);
    if (name) app.brushes.saveCurrentAsCustom(tool, name);
  } });
  const imp = button({ iconName: 'importIcon', label: 'Import', onClick: async () => {
    const f = await Files.pickOpen('brush');
    if (!f) return;
    try { const n = await app.brushes.importPresets(f.blob); app.toast(`Imported ${n} brush preset${n === 1 ? '' : 's'}`, 'ok'); } catch (e) { app.toast(e.message, 'error'); }
  } });
  const exp = button({ iconName: 'export', label: 'Export all', onClick: async () => {
    if (!app.brushes.custom.length) return app.toast('No custom brushes to export', 'warn');
    const t = await Files.pickSave('brush', 'aether-brushes.aetherbrush');
    if (t) { await Files.write(t, app.brushes.exportPresets()); app.toast('Brush presets exported', 'ok'); }
  } });
  wrap.append(h('div', { class: 'bl-actions' }, save, imp, exp), list);
  void extras;
  let dragId = null;
  const render = () => {
    list.innerHTML = '';
    const items = app.brushes.custom;
    if (!items.length) { list.append(h('div', { class: 'empty' }, 'Tune a brush, then “Save current” to keep it here.')); return; }
    items.forEach((p, i) => {
      const cur = app.brushes.get(p.tool);
      const row = brushRow(app, p, {
        active: cur.sourceCustom && cur.sourceId === p.id, draggable: true,
        onClick: () => { app.brushes.select(p, p.tool); app.setTool(p.tool); },
        actions: [
          iconButton('save', 'Overwrite with current settings', () => { const c = app.brushes.get(p.tool); if (c.tool !== p.tool) return; app.brushes.overwriteCustom(p.id, p.tool); app.toast(`Updated “${p.name}”`, 'ok'); }),
          iconButton('text', 'Rename', async () => { const n = await ui.dialogs.prompt('Rename brush', 'Name', p.name); if (n) app.brushes.renameCustom(p.id, n); }),
          iconButton('copy', 'Duplicate', () => app.brushes.duplicateCustom(p.id)),
          iconButton('up', 'Move up', () => app.brushes.moveCustom(p.id, i - 1)),
          iconButton('down', 'Move down', () => app.brushes.moveCustom(p.id, i + 1)),
          iconButton('export', 'Export this preset', async () => { const t = await Files.pickSave('brush', `${p.name}.aetherbrush`); if (t) await Files.write(t, app.brushes.exportPresets([p.id])); }),
          iconButton('trash', 'Delete', async () => { if ((await ui.dialogs.confirm('Delete brush', `Delete “${p.name}”?`, [{ id: 'y', label: 'Delete', kind: 'danger' }, { id: 'n', label: 'Cancel' }])) === 'y') app.brushes.deleteCustom(p.id); }),
        ],
      });
      row.addEventListener('dragstart', (e) => { dragId = p.id; e.dataTransfer.effectAllowed = 'move'; row.classList.add('dragging'); });
      row.addEventListener('dragend', () => { row.classList.remove('dragging'); dragId = null; });
      row.addEventListener('dragover', (e) => { e.preventDefault(); row.classList.add('drop'); });
      row.addEventListener('dragleave', () => row.classList.remove('drop'));
      row.addEventListener('drop', (e) => { e.preventDefault(); row.classList.remove('drop'); if (dragId && dragId !== p.id) app.brushes.moveCustom(dragId, i); });
      list.append(row);
    });
  };
  app.brushes.on('custom', render);
  app.brushes.on('change', (t, patch) => { if (!patch) render(); });
  render();
  return wrap;
}
