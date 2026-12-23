// FX workspace session: configure an effect with a live, non-destructive
// preview, compare before / after, then Apply (to the layer or as a new
// layer) or Cancel.
import { Emitter } from '../core/events.js';
import { EFFECT_BY_ID, defaultParams } from '../engine/fx.js';
import { makeCanvas } from '../core/util.js';

export class FXSession extends Emitter {
  constructor(app) {
    super();
    this.app = app;
    this.active = false;
    this.split = 0; this.compare = false;
    this._raf = 0;
  }
  get fx() { return this.app.fxEngine; }
  start(id) {
    const app = this.app, doc = app.doc;
    if (this.active) this.cancel();
    const layer = doc.active;
    if (!layer || layer.type !== 'raster') { app.toast(layer && (layer.type === 'text' || layer.type === 'vector') ? 'Effects work on raster layers — rasterize this layer first' : 'Select a raster layer to apply effects', 'warn'); return false; }
    if (layer.locked) { app.toast('This layer is locked', 'warn'); return false; }
    app.cancelToolOps();
    this.effect = EFFECT_BY_ID[id];
    this.params = defaultParams(this.effect);
    this.layer = layer;
    const r = app.renderer;
    r.setDocSize(doc.width, doc.height);
    if (doc.selection) r.setSelectionMask(doc.selection.canvas);
    this.src = this.fx.acquire(doc.width, doc.height);
    r.copyTex(r.layerTex(layer), this.src);
    this.active = true; this.split = 0; this.compare = false;
    this.update(true);
    this.emit('change');
    return true;
  }
  setParam(id, v) { this.params[id] = v; this.update(); }
  reset() { this.params = defaultParams(this.effect); this.update(true); this.emit('change'); }
  setSplit(on) { this.split = on ? 0.5 : 0; this.update(true); }
  setCompare(on) { this.compare = on; this._show(); }
  update(now = false) {
    if (!this.active) return;
    if (!now) { if (!this._raf) this._raf = requestAnimationFrame(() => { this._raf = 0; this.update(true); }); return; }
    if (this.result) this.fx.release(this.result);
    this.result = this.fx.run(this.effect, this.params, this.src, { selection: !!this.app.doc.selection, split: this.split });
    this._show();
  }
  _show() {
    this.app.renderer.overrides.set(this.layer.id, this.compare ? this.src : this.result);
    this.app.markDirty();
  }
  apply(asNewLayer = false) {
    if (!this.active) return;
    if (this.split) { this.split = 0; this.update(true); }
    const app = this.app, doc = app.doc, layer = this.layer;
    const img = app.renderer.texToImageData(this.result);
    const name = this.effect.name;
    this._end();
    if (asNewLayer) {
      const parent = doc.parentOf(layer);
      doc.structural(`FX: ${name} (new layer)`, () => {
        const l = doc.cloneLayer(layer);
        l.name = `${layer.name} · ${name}`;
        l.ctx.clearRect(0, 0, doc.width, doc.height);
        l.ctx.putImageData(img, 0, 0);
        parent.children.splice(parent.children.indexOf(layer) + 1, 0, l);
        layer.visible = false; layer.version++;
        doc.activeId = l.id;
      });
    } else {
      doc.editPixels(`FX: ${name}`, layer, (ctx) => { ctx.clearRect(0, 0, doc.width, doc.height); ctx.putImageData(img, 0, 0); });
    }
    app.toast(`${name} applied`, 'ok');
  }
  cancel() { if (this.active) this._end(); }
  _end() {
    if (this._raf) cancelAnimationFrame(this._raf), (this._raf = 0);
    this.app.renderer.overrides.delete(this.layer.id);
    this.fx.releaseAll(); this.fx.trim();
    this.result = this.src = null;
    this.active = false;
    this.app.markDirty();
    this.emit('change');
  }
  // Click on canvas sets the first point parameter (center / light position).
  pointParam() { return this.active ? this.effect.params.find((p) => p.type === 'point') : null; }

  // Library thumbnails: run each effect on a small procedural sample.
  async thumbnails(onThumb) {
    const r = this.app.renderer, W = 112, H = 72;
    const c = makeCanvas(W, H), x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#172335'); g.addColorStop(1, '#0d1320');
    x.fillStyle = g; x.fillRect(0, 0, W, H);
    const rg = x.createRadialGradient(W * 0.42, H * 0.4, 2, W * 0.5, H * 0.5, 30);
    rg.addColorStop(0, '#b5f4ff'); rg.addColorStop(0.5, '#54d9ff'); rg.addColorStop(1, '#8b78ff');
    x.fillStyle = rg; x.beginPath(); x.arc(W / 2, H / 2, 24, 0, Math.PI * 2); x.fill();
    x.fillStyle = '#ff6fae'; x.fillRect(10, 46, 30, 14);
    x.strokeStyle = '#eaf4ff'; x.lineWidth = 2; x.beginPath(); x.moveTo(70, 12); x.lineTo(104, 60); x.stroke();
    const src = r.createTex(W, H);
    r.upload(src, c);
    const { EFFECTS } = await import('../engine/fx.js');
    for (const e of EFFECTS) {
      const out = this.fx.run(e, defaultParams(e), src);
      const img = r.texToImageData(out, 0, 0, W, H);
      this.fx.release(out);
      const t = makeCanvas(W, H); t.getContext('2d').putImageData(img, 0, 0);
      onThumb(e.id, t);
      await new Promise((res) => setTimeout(res, 0));
    }
    r.gl.deleteTexture(src);
    if (!this.active) this.fx.trim();
  }
}
