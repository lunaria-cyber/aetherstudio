// Project Manager: native .aether format (layers, folders, blend modes,
// clipping, alpha lock, text & vector data stay editable) + image export.
import { Document, Layer } from './document.js';
import { canvasToBlob, makeCanvas } from '../core/util.js';
import { customTipDataURL, registerCustomTip, hasCustomTip } from './brushtips.js';

const MAGIC = 'AETHR001';

async function layerPNG(layer) {
  if (layer._png && layer._png.v === layer.version) return layer._png.blob;
  const blob = await canvasToBlob(layer.canvas, 'image/png');
  layer._png = { v: layer.version, blob };
  return blob;
}

export async function serializeProject(doc, extra = {}) {
  const blobs = [];
  let offset = 0;
  const tips = new Set();
  const walk = async (l) => {
    const n = { id: l.id, type: l.type, name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend, clip: l.clip, alphaLock: l.alphaLock, locked: l.locked };
    if (l.type === 'folder') { n.expanded = l.expanded; n.children = []; for (const c of l.children) n.children.push(await walk(c)); return n; }
    if (l.type === 'text') n.text = l.text;
    if (l.type === 'vector') { n.strokes = l.strokes; l.strokes.forEach((s) => { if (s.brush.tip.startsWith('custom:')) tips.add(s.brush.tip.slice(7)); }); }
    if (l.type === 'raster' || l.type === 'vector') {
      const b = await layerPNG(l);
      n.png = { offset, length: b.size };
      offset += b.size; blobs.push(b);
    }
    return n;
  };
  const layers = [];
  for (const c of doc.root.children) layers.push(await walk(c));
  const json = {
    app: 'Aether Studio', version: 1, saved: new Date().toISOString(),
    width: doc.width, height: doc.height, dpi: doc.dpi, name: doc.name,
    paper: { color: doc.paper.color, visible: doc.paper.visible },
    activeId: doc.activeId, guides: doc.guides, layers,
    customTips: Object.fromEntries([...tips].filter(hasCustomTip).map((id) => [id, customTipDataURL(id)])),
    ...extra,
  };
  const jb = new TextEncoder().encode(JSON.stringify(json));
  const head = new Uint8Array(12);
  head.set(new TextEncoder().encode(MAGIC), 0);
  new DataView(head.buffer).setUint32(8, jb.length, true);
  return new Blob([head, jb, ...blobs], { type: 'application/octet-stream' });
}

export async function deserializeProject(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  const magic = new TextDecoder().decode(buf.subarray(0, 8));
  if (magic !== MAGIC) throw new Error('Not an Aether Studio project file');
  const jlen = new DataView(buf.buffer, buf.byteOffset).getUint32(8, true);
  const json = JSON.parse(new TextDecoder().decode(buf.subarray(12, 12 + jlen)));
  const dataStart = 12 + jlen;
  for (const [id, url] of Object.entries(json.customTips || {})) {
    const img = await createImageBitmap(await (await fetch(url)).blob());
    registerCustomTip(id, img);
  }
  const doc = new Document(json.width, json.height, { name: json.name, paper: json.paper.color, paperVisible: json.paper.visible, dpi: json.dpi });
  const build = async (n) => {
    const l = new Layer(n.type, json.width, json.height, n);
    if (n.type === 'folder') { for (const c of n.children) l.children.push(await build(c)); return l; }
    if (n.png) {
      const slice = new Blob([buf.subarray(dataStart + n.png.offset, dataStart + n.png.offset + n.png.length)], { type: 'image/png' });
      const bmp = await createImageBitmap(slice);
      l.ctx.drawImage(bmp, 0, 0);
      bmp.close?.();
    }
    return l;
  };
  for (const n of json.layers) doc.root.children.push(await build(n));
  doc.activeId = json.activeId || doc.root.children[doc.root.children.length - 1]?.id;
  doc.guides = json.guides || [];
  return { doc, json };
}

// Flattened export via the GPU compositor.
export async function exportImage(doc, renderer, { format = 'png', transparent = false, quality = 0.92, scale = 1 } = {}) {
  const tex = renderer.composite(doc, { paper: !transparent });
  const img = renderer.texToImageData(tex);
  renderer.release(tex);
  let c = makeCanvas(doc.width, doc.height);
  c.getContext('2d').putImageData(img, 0, 0);
  if (format === 'jpeg') {
    const j = makeCanvas(doc.width, doc.height), x = j.getContext('2d');
    x.fillStyle = doc.paper.visible ? doc.paper.color : '#ffffff'; x.fillRect(0, 0, j.width, j.height);
    x.drawImage(c, 0, 0); c = j;
  }
  if (scale !== 1) {
    const s = makeCanvas(Math.round(doc.width * scale), Math.round(doc.height * scale)), x = s.getContext('2d');
    x.imageSmoothingQuality = 'high'; x.drawImage(c, 0, 0, s.width, s.height); c = s;
  }
  return canvasToBlob(c, format === 'jpeg' ? 'image/jpeg' : 'image/png', quality);
}
