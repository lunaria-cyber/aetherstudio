// Flood fill / magic wand region detection on raw RGBA pixels.
import { makeCanvas } from '../core/util.js';

// Returns Uint8Array mask (1 = in region) for the area connected to (sx,sy)
export function floodRegion(data, w, h, sx, sy, tolerance = 32, contiguous = true) {
  sx = Math.floor(sx); sy = Math.floor(sy);
  const mask = new Uint8Array(w * h);
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) return mask;
  const i0 = (sy * w + sx) * 4;
  const r0 = data[i0], g0 = data[i0 + 1], b0 = data[i0 + 2], a0 = data[i0 + 3];
  const tol = tolerance;
  const match = (p) => {
    const k = p * 4;
    const a = data[k + 3];
    if (a0 === 0 && a === 0) return true;
    // compare premultiplied-ish so transparent pixels of any colour match each other
    const dr = Math.abs(data[k] * a - r0 * a0) / 255, dg = Math.abs(data[k + 1] * a - g0 * a0) / 255, db = Math.abs(data[k + 2] * a - b0 * a0) / 255;
    return Math.max(dr, dg, db, Math.abs(a - a0)) <= tol;
  };
  if (!contiguous) {
    for (let p = 0; p < w * h; p++) if (match(p)) mask[p] = 1;
    return mask;
  }
  const stack = [sx, sy];
  while (stack.length) {
    const y = stack.pop(); let x = stack.pop();
    let p = y * w + x;
    while (x >= 0 && !mask[p] && match(p)) { x--; p--; }
    x++; p++;
    let up = false, down = false;
    while (x < w && !mask[p] && match(p)) {
      mask[p] = 1;
      if (y > 0) { const q = p - w; if (!mask[q] && match(q)) { if (!up) { stack.push(x, y - 1); up = true; } } else up = false; }
      if (y < h - 1) { const q = p + w; if (!mask[q] && match(q)) { if (!down) { stack.push(x, y + 1); down = true; } } else down = false; }
      x++; p++;
    }
  }
  return mask;
}

// Convert a region mask into a white alpha canvas, optionally expanded / antialiased.
export function maskToCanvas(mask, w, h, { expand = 0, antialias = true } = {}) {
  let c = makeCanvas(w, h);
  const x = c.getContext('2d');
  const img = x.createImageData(w, h), d = img.data;
  for (let p = 0; p < mask.length; p++) if (mask[p]) { const k = p * 4; d[k] = d[k + 1] = d[k + 2] = 255; d[k + 3] = 255; }
  x.putImageData(img, 0, 0);
  if (expand > 0) {
    const e = makeCanvas(w, h), ex = e.getContext('2d');
    const steps = Math.max(8, Math.ceil(expand * 4));
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      ex.drawImage(c, Math.cos(a) * expand, Math.sin(a) * expand);
    }
    ex.drawImage(c, 0, 0);
    c = e;
  }
  if (antialias) {
    const s = makeCanvas(w, h), sx = s.getContext('2d');
    sx.filter = 'blur(0.6px)'; sx.drawImage(c, 0, 0); sx.filter = 'none';
    sx.drawImage(c, 0, 0);
    c = s;
  }
  return c;
}
