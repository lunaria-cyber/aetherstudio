// Brush Engine.
// A StrokeSession turns raw pointer samples into dabs.
//  - "normal" engine: dabs accumulate (flow) into a stroke buffer which is
//    composited onto the layer at the stroke opacity (so a single stroke never
//    exceeds its opacity, like real markers), with canvas-anchored grain
//    texture, selection masking, alpha lock and erase support.
//  - direct engines (watercolor / oil / smudge / blur) sample and modify
//    the layer pixels dab by dab: colour pickup + mixing, smearing, blurring.
// Stabilization, spacing, pressure / tilt / velocity dynamics, start taper
// live and end taper by re-rendering the stroke once its length is known.
import { clamp, lerp, mulberry32, makeCanvas, emptyRect, growRect, clipRect, hsvToRgb, rgbToHsv } from '../core/util.js';
import { getTip, getTexture } from './brushtips.js';

const pools = new Map();
function borrow(w, h) {
  const k = `${w}x${h}`;
  const arr = pools.get(k);
  const c = arr && arr.length ? arr.pop() : makeCanvas(w, h);
  // pooled canvases must not leak drawing state (alpha / transform / mode) between strokes
  const x = c.getContext('2d');
  x.setTransform(1, 0, 0, 1, 0, 0); x.globalAlpha = 1; x.globalCompositeOperation = 'source-over'; x.filter = 'none';
  return c;
}
function giveBack(c) {
  if (!c) return;
  const k = `${c.width}x${c.height}`;
  if (!pools.has(k)) pools.set(k, []);
  const arr = pools.get(k);
  if (arr.length < 3) { c.getContext('2d').clearRect(0, 0, c.width, c.height); arr.push(c); }
}

const tintCache = new Map();
function tinted(tipCanvas, key, r, g, b) {
  const k = `${key}|${tipCanvas.width}|${r | 0},${g | 0},${b | 0}`;
  let c = tintCache.get(k);
  if (c) return c;
  c = makeCanvas(tipCanvas.width, tipCanvas.height);
  const x = c.getContext('2d');
  x.drawImage(tipCanvas, 0, 0);
  x.globalCompositeOperation = 'source-in';
  x.fillStyle = `rgb(${r | 0},${g | 0},${b | 0})`;
  x.fillRect(0, 0, c.width, c.height);
  tintCache.set(k, c);
  if (tintCache.size > 96) tintCache.delete(tintCache.keys().next().value);
  return c;
}

const patternCache = new Map();
function texturePatternCanvas(id, depth) {
  const k = `${id}|${Math.round(depth * 20)}`;
  if (patternCache.has(k)) return patternCache.get(k);
  const t = getTexture(id);
  if (!t) return null;
  const c = makeCanvas(t.width, t.height), x = c.getContext('2d');
  x.globalAlpha = 1 - depth; x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.globalAlpha = depth; x.drawImage(t, 0, 0);
  patternCache.set(k, c);
  return c;
}

const ease = (t) => { t = clamp(t); return t * t * (3 - 2 * t); };
export const DIRECT_ENGINES = new Set(['watercolor', 'oil', 'smudge', 'blur']);

export class StrokeSession {
  /**
   * opts: brush, color{r,g,b,a}, mode 'paint'|'erase', width, height,
   *       base (canvas, untouched original), preview (canvas shown live),
   *       selection (mask canvas|null), alphaLock, symmetry [fn], constrain fn, seed, offline
   */
  constructor(o) {
    this.b = { ...o.brush };
    this.mode = o.mode || 'paint';
    this.color = o.color;
    this.W = o.width; this.H = o.height;
    this.base = o.base; this.preview = o.preview;
    this.pctx = o.preview ? o.preview.getContext('2d') : null;
    this.sel = o.selection || null;
    this.alphaLock = !!o.alphaLock;
    this.symmetry = o.symmetry && o.symmetry.length ? o.symmetry : [null];
    this.constrain = o.constrain || null;
    this.seed = o.seed ?? ((Math.random() * 2 ** 31) | 0);
    this.direct = DIRECT_ENGINES.has(this.b.engine) && this.mode !== 'erase';
    this.samples = [];
    this.total = emptyRect(); this.dirty = emptyRect();
    this.finalLen = null;
    this.ended = false;
    if (!this.direct) {
      this.buf = borrow(this.W, this.H);
      this.bctx = this.buf.getContext('2d');
      this.bctx.setTransform(1, 0, 0, 1, 0, 0);
      this.bctx.clearRect(0, 0, this.W, this.H);
    }
    if (this.preview && this.base && this.preview !== this.base) {
      this.pctx.globalCompositeOperation = 'copy';
      this.pctx.drawImage(this.base, 0, 0);
      this.pctx.globalCompositeOperation = 'source-over';
    }
    const tp = this.b.texture !== 'none' ? texturePatternCanvas(this.b.texture, this.b.textureDepth) : null;
    this.texCanvas = tp;
    this.small = makeCanvas(8, 8); this.small2 = makeCanvas(8, 8);
    this.pickC = makeCanvas(4, 4);
    this.pickX = this.pickC.getContext('2d', { willReadFrequently: true });
    this._reset();
  }

  _reset() {
    this.rng = mulberry32(this.seed);
    this.since = 0; this.dist = 0; this.dabCount = 0;
    this.lastDir = null;
    this.vel = 0;
    this.carried = { r: this.color.r, g: this.color.g, b: this.color.b };
    this.smudge = [];
    this.strokeColor = this._jitterColor(this.color);
  }

  // ---------- input ----------
  addPoint(pt) {
    if (this.ended) return;
    let p = { x: pt.x, y: pt.y, p: pt.p ?? 1, tx: pt.tx || 0, ty: pt.ty || 0, t: pt.t ?? performance.now() };
    if (!this.firstRaw) this.firstRaw = p;
    if (this.constrain) { const c = this.constrain(p, this.firstRaw); p.x = c.x; p.y = c.y; }
    this.lastRaw = p;
    const s = clamp(this.b.stabilization ?? 0);
    if (!this.sm) this.sm = { ...p };
    else if (s > 0) {
      const k = 1 - Math.pow(s, 0.55) * 0.94;
      this.sm = { x: lerp(this.sm.x, p.x, k), y: lerp(this.sm.y, p.y, k), p: lerp(this.sm.p, p.p, Math.min(1, k * 1.5)), tx: p.tx, ty: p.ty, t: p.t };
    } else this.sm = { ...p };
    this._pushSample({ ...this.sm });
  }
  addSmoothedSamples(list) { for (const s of list) this._pushSample({ ...s }); }

  _pushSample(s) {
    const prev = this.samples[this.samples.length - 1];
    if (prev && Math.abs(prev.x - s.x) < 0.01 && Math.abs(prev.y - s.y) < 0.01 && this.samples.length > 1) return;
    this.samples.push(s);
    if (!prev) { this._dabAt(s, 0, this.lastDir ?? 0); return; }
    this._segment(prev, s);
  }

  _segment(a, b) {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len <= 0) return;
    const dt = Math.max(1, (b.t || 0) - (a.t || 0));
    this.vel = lerp(this.vel, Math.min(3, len / dt) / 3, 0.25);
    const dir = Math.atan2(b.y - a.y, b.x - a.x);
    this.lastDir = dir;
    let s = 0;
    for (let guard = 0; guard < 20000; guard++) {
      const t0 = s / len;
      const pres = lerp(a.p, b.p, t0);
      const est = this._dabSize(pres, a.tx, a.ty, this.dist + s);
      const step = Math.max(0.35, est * Math.max(0.01, this.b.spacing));
      const need = step - this.since;
      if (need > len - s) { this.since += len - s; break; }
      s += need; this.since = 0;
      const t = s / len;
      this._dabAt({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), p: lerp(a.p, b.p, t), tx: lerp(a.tx, b.tx, t), ty: lerp(a.ty, b.ty, t) }, this.dist + s, dir);
    }
    this.dist += len;
  }

  // ---------- dynamics ----------
  _taper(d) {
    const b = this.b;
    let tf = 1;
    if (b.taperStart > 0) tf = Math.min(tf, ease(d / b.taperStart));
    if (this.finalLen != null && b.taperEnd > 0) tf = Math.min(tf, ease((this.finalLen - d) / b.taperEnd));
    return lerp(b.taperMin, 1, tf);
  }
  _dabSize(p, tx, ty, d) {
    const b = this.b;
    const pc = Math.pow(clamp(p), b.pressureGamma || 1);
    let size = b.size * lerp(1, lerp(b.minSize, 1, pc), b.pressureSize);
    size *= this._taper(d);
    if (b.tiltSize) size *= 1 + b.tiltSize * Math.min(1, Math.hypot(tx, ty) / 60);
    if (b.velocitySize) size *= clamp(1 - b.velocitySize * (this.vel - 0.35) * 1.6, 0.15, 2.5);
    return Math.max(0.3, size);
  }
  _jitterColor(c) {
    const b = this.b;
    if (!b.hueJitter && !b.satJitter && !b.valJitter) return c;
    const hsv = rgbToHsv(c.r, c.g, c.b), r = this.rng;
    const h = hsv.h + (r() - 0.5) * 2 * b.hueJitter * 180;
    const s = clamp(hsv.s + (r() - 0.5) * 2 * b.satJitter);
    const v = clamp(hsv.v + (r() - 0.5) * 2 * b.valJitter);
    const o = hsvToRgb(h, s, v);
    const q = (x) => Math.round(x / 8) * 8;
    return { r: q(o.r), g: q(o.g), b: q(o.b), a: c.a };
  }

  _dabAt(pt, d, dir) {
    const b = this.b, r = this.rng;
    const pc = Math.pow(clamp(pt.p), b.pressureGamma || 1);
    let size = this._dabSize(pt.p, pt.tx, pt.ty, d);
    let flow = clamp(b.density * lerp(1, pc, b.pressureDensity));
    let alpha = lerp(1, pc, b.pressureOpacity);
    if (b.taperOpacity) alpha *= this._taper(d);
    if (size < 1) { alpha *= size; size = 1; }
    let ang = (b.angle || 0) * Math.PI / 180;
    if (b.rotationMode === 'direction') ang += dir;
    else if (b.rotationMode === 'random') ang += r() * Math.PI * 2;
    if (b.rotationJitter) ang += (r() - 0.5) * b.rotationJitter * Math.PI * 2;
    if (b.tiltAngle && (pt.tx || pt.ty)) ang = lerp(ang, Math.atan2(pt.ty, pt.tx), b.tiltAngle);
    const count = Math.max(1, b.count | 0);
    for (let c = 0; c < count; c++) {
      let x = pt.x, y = pt.y;
      if (b.scatter) { const a = r() * Math.PI * 2, rr = Math.sqrt(r()) * b.scatter * size; x += Math.cos(a) * rr; y += Math.sin(a) * rr; }
      const color = b.jitterPerDab ? this._jitterColor(this.color) : this.strokeColor;
      this.dabCount++;
      for (let k = 0; k < this.symmetry.length; k++) {
        const T = this.symmetry[k];
        let X = x, Y = y, A = ang;
        if (T) { const o = T(x, y, ang); X = o[0]; Y = o[1]; A = o[2]; }
        if (this.direct) this._directDab(k, X, Y, A, size, flow, alpha, pt.p);
        else this._normalDab(X, Y, A, size, flow, alpha, color);
      }
    }
  }

  // ---------- normal engine ----------
  _normalDab(x, y, ang, size, flow, alpha, color) {
    const b = this.b;
    const set = getTip(b.tip, b.hardness);
    const src = size > 48 ? set.big : set.small;
    const img = this.mode === 'erase' ? src : tinted(src, set.key, color.r, color.g, color.b);
    // opacity dynamics are normalised by spacing so that light pressure caps the
    // stroke darkness instead of only slowing its build-up
    let a = flow;
    if (alpha < 1) a *= 1 - Math.pow(1 - clamp(alpha), Math.min(1, Math.max(0.02, b.spacing) * 1.6));
    if (a <= 0.001) return;
    const c = Math.cos(ang), s = Math.sin(ang), rd = b.roundness;
    const x2 = this.bctx;
    x2.globalAlpha = a;
    x2.setTransform(c * size, s * size, -s * size * rd, c * size * rd, x, y);
    x2.drawImage(img, -0.5, -0.5, 1, 1);
    x2.setTransform(1, 0, 0, 1, 0, 0);
    const pad = size * 0.75 + 2;
    growRect(this.dirty, x, y, pad); growRect(this.total, x, y, pad);
  }

  // processed (texture + selection) stroke buffer into `dst` for rect r
  _processed(r) {
    if (!this.texCanvas && !this.sel) return this.buf;
    if (!this.tmp) this.tmp = borrow(this.W, this.H);
    const t = this.tmp.getContext('2d');
    t.save();
    t.globalAlpha = 1; t.globalCompositeOperation = 'source-over';
    t.clearRect(r.x, r.y, r.w, r.h);
    t.drawImage(this.buf, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    t.globalCompositeOperation = 'destination-in';
    if (this.texCanvas) {
      const pat = t.createPattern(this.texCanvas, 'repeat');
      const sc = this.b.textureScale || 1;
      if (sc !== 1) pat.setTransform(new DOMMatrix().scale(sc));
      t.fillStyle = pat; t.fillRect(r.x, r.y, r.w, r.h);
    }
    if (this.sel) t.drawImage(this.sel, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    t.restore();
    return this.tmp;
  }
  _compositeOnto(ctx, r, src) {
    ctx.save();
    ctx.globalAlpha = clamp(this.b.opacity * (this.mode === 'erase' ? 1 : this.color.a ?? 1));
    ctx.globalCompositeOperation = this.mode === 'erase' ? 'destination-out' : this.alphaLock ? 'source-atop' : 'source-over';
    ctx.drawImage(src, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    ctx.restore();
  }

  // ---------- direct engines ----------
  _scratch(S, which = 0) {
    const c = which ? this.small2 : this.small;
    if (c.width < S || c.height < S) { c.width = Math.max(S, c.width); c.height = Math.max(S, c.height); }
    const x = c.getContext('2d');
    x.setTransform(1, 0, 0, 1, 0, 0); x.globalAlpha = 1; x.globalCompositeOperation = 'source-over'; x.filter = 'none';
    x.clearRect(0, 0, S, S);
    return c;
  }
  // stamp tip mask (white) into scratch, apply selection; returns scratch
  _mask(S, x0, y0, X, Y, ang, size, which = 0) {
    const b = this.b, set = getTip(b.tip, b.hardness);
    const c = this._scratch(S, which), x = c.getContext('2d');
    const co = Math.cos(ang), si = Math.sin(ang), rd = b.roundness;
    x.setTransform(co * size, si * size, -si * size * rd, co * size * rd, X - x0, Y - y0);
    x.drawImage(size > 48 ? set.big : set.small, -0.5, -0.5, 1, 1);
    x.setTransform(1, 0, 0, 1, 0, 0);
    if (this.texCanvas && (b.engine === 'watercolor' || b.engine === 'oil')) {
      x.globalCompositeOperation = 'destination-in';
      const pat = x.createPattern(this.texCanvas, 'repeat');
      pat.setTransform(new DOMMatrix().translate(-x0, -y0).scale(b.textureScale || 1));
      x.fillStyle = pat; x.fillRect(0, 0, S, S);
    }
    if (this.sel) { x.globalCompositeOperation = 'destination-in'; x.drawImage(this.sel, x0, y0, S, S, 0, 0, S, S); }
    x.globalCompositeOperation = 'source-over';
    return c;
  }
  _pick(X, Y, size) {
    const R = Math.max(2, size * 0.35);
    const x = this.pickX;
    x.clearRect(0, 0, 4, 4);
    x.drawImage(this.preview, X - R, Y - R, R * 2, R * 2, 0, 0, 4, 4);
    const d = x.getImageData(0, 0, 4, 4).data;
    let r = 0, g = 0, b = 0, a = 0;
    for (let i = 0; i < d.length; i += 4) { const w = d[i + 3]; r += d[i] * w; g += d[i + 1] * w; b += d[i + 2] * w; a += w; }
    if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
    return { r: r / a, g: g / a, b: b / a, a: a / (16 * 255) };
  }
  // preview = preview*(1-m*k) + src*m*k  (premultiplied exact lerp)
  _lerpInto(src, mask, x0, y0, S, k) {
    const p = this.pctx;
    p.save();
    p.globalAlpha = clamp(k);
    if (this.alphaLock) {
      p.globalCompositeOperation = 'source-atop'; p.drawImage(src, 0, 0, S, S, x0, y0, S, S);
    } else {
      p.globalCompositeOperation = 'destination-out'; p.drawImage(mask, 0, 0, S, S, x0, y0, S, S);
      p.globalCompositeOperation = 'lighter'; p.drawImage(src, 0, 0, S, S, x0, y0, S, S);
    }
    p.restore();
  }

  _directDab(k, X, Y, ang, size, flow, alpha, pressure) {
    const b = this.b, eng = b.engine;
    const S = Math.ceil(size) + 4;
    const x0 = Math.round(X - S / 2), y0 = Math.round(Y - S / 2);
    const pad = S / 2 + 2;
    growRect(this.dirty, X, Y, pad); growRect(this.total, X, Y, pad);

    if (eng === 'smudge' || eng === 'oil') {
      const strength = clamp((eng === 'oil' ? b.strength : b.strength) * lerp(1, clamp(pressure), b.pressureDensity || 0));
      let st = this.smudge[k];
      if (!st || st.S !== S) {
        const c = makeCanvas(S, S), cx = c.getContext('2d');
        if (st) cx.drawImage(st.c, 0, 0, st.S, st.S, 0, 0, S, S);
        else cx.drawImage(this.preview, x0, y0, S, S, 0, 0, S, S);
        const fresh = !st;
        st = this.smudge[k] = { c, S };
        if (fresh && eng === 'smudge') return;
      }
      if (strength > 0.001) {
        const mask = this._mask(S, x0, y0, X, Y, ang, size, 0);
        const src = this._scratch(S, 1), sx = src.getContext('2d');
        sx.drawImage(st.c, 0, 0);
        sx.globalCompositeOperation = 'destination-in'; sx.drawImage(mask, 0, 0);
        this._lerpInto(src, mask, x0, y0, S, strength * (eng === 'oil' ? 0.8 : 1));
      }
      // pick up paint from the canvas into the smudge buffer
      const cx = st.c.getContext('2d'), keep = eng === 'oil' ? 0.55 : strength;
      cx.save();
      cx.globalCompositeOperation = 'destination-out'; cx.globalAlpha = 1 - keep; cx.fillRect(0, 0, S, S);
      cx.globalCompositeOperation = 'lighter'; cx.drawImage(this.preview, x0, y0, S, S, 0, 0, S, S);
      cx.restore();
      if (eng === 'smudge') return;
    }

    if (eng === 'blur') {
      const strength = clamp(b.strength);
      const R = Math.max(0.8, size * 0.11 * (0.4 + strength));
      const m = Math.ceil(R * 2.5);
      const big = this._scratch(S + m * 2, 1), bx = big.getContext('2d');
      bx.filter = `blur(${R.toFixed(2)}px)`;
      bx.drawImage(this.preview, x0 - m, y0 - m, S + m * 2, S + m * 2, 0, 0, S + m * 2, S + m * 2);
      bx.filter = 'none';
      const mask = this._mask(S, x0, y0, X, Y, ang, size, 0);
      // blurred & masked into a fresh canvas
      const out = makeCanvas(S, S), ox = out.getContext('2d');
      ox.drawImage(big, m, m, S, S, 0, 0, S, S);
      ox.globalCompositeOperation = 'destination-in'; ox.drawImage(mask, 0, 0);
      this._lerpInto(out, mask, x0, y0, S, strength * alpha);
      return;
    }

    // watercolor & oil paint deposit: colour pickup and mixing
    if (this.dabCount % 3 === 1 || !this._picked) this._picked = this._pick(X, Y, size);
    const pk = this._picked, blend = b.colorBlend * pk.a;
    const src = this.color;
    this.carried = {
      r: lerp(this.carried.r, pk.r, blend), g: lerp(this.carried.g, pk.g, blend), b: lerp(this.carried.b, pk.b, blend),
    };
    const refill = 0.06 + 0.3 * b.colorLoad;
    this.carried = { r: lerp(this.carried.r, src.r, refill), g: lerp(this.carried.g, src.g, refill), b: lerp(this.carried.b, src.b, refill) };
    const mask = this._mask(S, x0, y0, X, Y, ang, size, 0);
    const mx = mask.getContext('2d');
    mx.globalCompositeOperation = 'source-in';
    mx.fillStyle = `rgb(${this.carried.r | 0},${this.carried.g | 0},${this.carried.b | 0})`;
    mx.fillRect(0, 0, S, S);
    mx.globalCompositeOperation = 'source-over';
    const p = this.pctx;
    p.save();
    p.globalAlpha = clamp(flow * alpha * (eng === 'watercolor' ? 0.55 + 0.45 * b.colorLoad : 1) * (this.color.a ?? 1) * b.opacity);
    p.globalCompositeOperation = this.alphaLock ? 'source-atop' : 'source-over';
    p.drawImage(mask, 0, 0, S, S, x0, y0, S, S);
    p.restore();
  }

  // ---------- output ----------
  // Update the preview canvas for whatever changed since last call.
  render() {
    const r = clipRect(this.dirty, this.W, this.H);
    this.dirty = emptyRect();
    if (!r) return null;
    if (!this.direct && this.preview) {
      const p = this.pctx;
      // restore the untouched layer pixels in the dirty rect, then lay the stroke on top
      // (note: 'copy' compositing would clear the whole canvas outside the rect)
      p.clearRect(r.x, r.y, r.w, r.h);
      p.drawImage(this.base, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
      this._compositeOnto(p, r, this._processed(r));
    }
    return r;
  }

  end() {
    if (this.ended) return clipRect(this.total, this.W, this.H);
    if (this.lastRaw && this.sm && (this.b.stabilization > 0)) {
      // pull the stabilized line through to the final pointer position
      const last = this.samples[this.samples.length - 1];
      if (last && Math.hypot(last.x - this.lastRaw.x, last.y - this.lastRaw.y) > 0.5) this._pushSample({ ...this.lastRaw, p: last.p });
    }
    this.ended = true;
    if (!this.direct && this.b.taperEnd > 0 && this.samples.length > 1) {
      // re-render the whole stroke now that its length is known
      this.finalLen = this.dist;
      this.bctx.clearRect(0, 0, this.W, this.H);
      const samples = this.samples;
      this.samples = []; this.total = emptyRect(); this.dirty = emptyRect();
      this._reset(); this.dist = 0;
      for (const s of samples) this._pushSample(s);
      this.dirty = { ...this.total };
      if (this.preview) {
        const r = clipRect(this.total, this.W, this.H);
        if (r) { const p = this.pctx; p.save(); p.globalCompositeOperation = 'copy'; p.drawImage(this.base, 0, 0); p.restore(); }
      }
    }
    this.render();
    return clipRect(this.total, this.W, this.H);
  }

  // Composite the finished normal-engine stroke onto any context.
  commitTo(ctx) {
    const r = clipRect(this.total, this.W, this.H);
    if (r && !this.direct) this._compositeOnto(ctx, r, this._processed(r));
    return r;
  }
  dispose() { giveBack(this.buf); giveBack(this.tmp); this.buf = this.tmp = null; }

  // Serializable record (used by vector layers)
  record() {
    return { samples: this.samples.map((s) => [+s.x.toFixed(2), +s.y.toFixed(2), +s.p.toFixed(3), s.tx | 0, s.ty | 0, s.t | 0]), brush: this.b, color: this.color, mode: this.mode, seed: this.seed, symmetry: this.symmetrySpec || null };
  }
}

// Render a recorded stroke onto a canvas (vector layers / previews).
export function paintRecordedStroke(rec, canvas, symmetryFns) {
  const s = new StrokeSession({ brush: { ...rec.brush, stabilization: 0 }, color: rec.color, mode: rec.mode, width: canvas.width, height: canvas.height, seed: rec.seed, symmetry: symmetryFns, offline: true });
  for (const a of rec.samples) s._pushSample({ x: a[0], y: a[1], p: a[2], tx: a[3], ty: a[4], t: a[5] });
  s.end();
  const r = s.commitTo(canvas.getContext('2d'));
  s.dispose();
  return r;
}

// Draw a sample S-curve stroke with the brush (Brush Settings live preview, thumbnails).
export function renderBrushPreview(brush, canvas, { color = { r: 234, g: 244, b: 255, a: 1 }, bg = null, mode } = {}) {
  const W = canvas.width, H = canvas.height, ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, W, H);
  const direct = DIRECT_ENGINES.has(brush.engine);
  if (direct || bg) {
    // colourful underpainting so smudge / blur / mixing engines have something to act on
    const g = ctx.createLinearGradient(0, 0, W, 0);
    g.addColorStop(0, '#54d9ff'); g.addColorStop(0.5, '#8b78ff'); g.addColorStop(1, '#ff6fae');
    for (let i = 0; i < 6; i++) { ctx.fillStyle = i % 2 ? g : '#172335'; ctx.fillRect(0, (i * H) / 6, W, H / 6 + 1); }
  }
  const size = Math.min(brush.size, H * 0.32, 60);
  const b = { ...brush, size: Math.max(size, 2), stabilization: 0, taperStart: brush.taperStart ? Math.min(brush.taperStart, W * 0.2) : 0, taperEnd: brush.taperEnd ? Math.min(brush.taperEnd, W * 0.25) : 0 };
  if (b.engine === 'blur') b.size = Math.max(b.size, H * 0.4);
  const preview = canvas;
  const s = new StrokeSession({ brush: b, color, mode: mode || (brush.tool === 'eraser' ? 'erase' : 'paint'), width: W, height: H, base: canvas, preview, seed: 1234 });
  const N = 60, m = Math.max(10, b.size * 0.6);
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    s._pushSample({ x: m + t * (W - m * 2), y: H / 2 + Math.sin(t * Math.PI * 2) * (H / 2 - m) * 0.55, p: Math.sin(t * Math.PI) * 0.85 + 0.15, tx: 0, ty: 0, t: i * 8 });
  }
  if (direct) { s.end(); }
  else {
    s.ended = true; // skip pointer catch-up
    if (b.taperEnd > 0) { s.ended = false; s.lastRaw = null; }
    const r = s.end();
    if (s.mode === 'erase') {
      ctx.fillStyle = '#2b3d52'; ctx.fillRect(0, 0, W, H);
    }
    // for normal engines preview==base: composite manually
    s.commitTo(ctx);
    void r;
  }
  s.dispose();
}
