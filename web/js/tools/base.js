// Tool base class. Tools receive pointer events already converted into
// document coordinates by the Input Controller.
export class Tool {
  constructor(app) { this.app = app; this.busy = false; }
  get doc() { return this.app.doc; }
  activate() {}
  deactivate() {}
  down() {}
  move() {}
  up() {}
  hover() {}
  frame() {}
  key() { return false; }
  options() { return null; }
  cursor() { return 'crosshair'; }
  drawOverlay() {}
  showsBrushCursor() { return false; }
  // shared guard for tools that change pixels
  pixelLayer({ allowVector = false, allowText = false } = {}) {
    const doc = this.doc, l = doc.active, t = (m) => { this.app.toast(m, 'warn'); return null; };
    if (!l) return t('Select a layer first');
    if (l.type === 'folder') return t('Select a layer inside the folder — folders can’t be painted on');
    if (l.locked) return t('This layer is locked');
    if (!doc.isEffectivelyVisible(l)) return t('The active layer is hidden');
    if (l.type === 'text' && !allowText) return t('Text layers are edited with the Text tool. Rasterize the layer to paint on it.');
    if (l.type === 'vector' && !allowVector) return t('This tool needs a raster layer. Rasterize the vector layer first.');
    return l;
  }
}
