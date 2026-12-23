// Navigator: live overview, draggable view frame, zoom / rotation / flip.
import { h, clamp, fmtNum } from '../../core/util.js';
import { slider, button, toggle } from '../widgets.js';
import { ZOOM_MIN, ZOOM_MAX } from '../../engine/view.js';

export function buildNavigator(app, { panel }) {
  const cv = h('canvas', { class: 'nav-canvas' });
  const frameC = h('canvas', { class: 'nav-frame' });
  const box = h('div', { class: 'nav-box' }, cv, frameC);
  const lz = Math.log(ZOOM_MIN), hz = Math.log(ZOOM_MAX);
  const zoomS = slider({ label: 'Zoom', min: 0, max: 1000, step: 1, value: 500, compact: true, onInput: (t) => { const r = app.workspaceRect(); app.view.zoomAt(Math.exp(lz + (t / 1000) * (hz - lz)), r.x + r.w / 2, r.y + r.h / 2); } });
  const rotS = slider({ label: 'Rotation', min: -180, max: 180, value: 0, unit: '°', def: 0, compact: true, onInput: (v) => { const r = app.workspaceRect(); app.view.rotateAt((v * Math.PI) / 180, r.x + r.w / 2, r.y + r.h / 2); } });
  const flip = toggle({ label: 'Flip view', value: app.view.flip, onChange: () => app.run('view.flip') });
  const zoomLbl = h('span', { class: 'nav-zoom' });
  const root = h('div', { class: 'navigator' }, box,
    h('div', { class: 'nav-row' }, zoomLbl, button({ iconName: 'zoomOut', onClick: () => app.run('view.zoomOut') }), button({ iconName: 'zoomIn', onClick: () => app.run('view.zoomIn') }), button({ iconName: 'fit', label: 'Fit', onClick: () => app.run('view.fit') }), button({ label: '1:1', onClick: () => app.run('view.actual') })),
    zoomS, rotS, flip);
  let geo = null;
  const drawThumb = () => {
    if (panel.classList.contains('collapsed') || panel.classList.contains('hidden')) return;
    const W = box.clientWidth || 280, H = Math.round(W * 0.66);
    const dpr = window.devicePixelRatio || 1;
    const img = app.renderer.thumbnail(Math.round(W * dpr), Math.round(H * dpr));
    if (!img) return;
    cv.width = img.width; cv.height = img.height;
    cv.getContext('2d').putImageData(img, 0, 0);
    cv.style.width = `${img.width / dpr}px`; cv.style.height = `${img.height / dpr}px`;
    box.style.height = `${H}px`;
    drawFrame();
  };
  const drawFrame = () => {
    if (!cv.width) return;
    const dpr = window.devicePixelRatio || 1, W = box.clientWidth, H = box.clientHeight;
    frameC.width = W * dpr; frameC.height = H * dpr;
    const x = frameC.getContext('2d');
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cw = cv.width / dpr, ch = cv.height / dpr, ox = (W - cw) / 2, oy = (H - ch) / 2, s = cw / app.doc.width;
    geo = { ox, oy, s };
    const r = app.workspaceRect();
    const pts = [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]].map(([a, b]) => app.view.screenToDoc(a, b));
    x.strokeStyle = '#54d9ff'; x.lineWidth = 1.5; x.fillStyle = 'rgba(84,217,255,0.08)';
    x.beginPath(); pts.forEach((p, i) => (i ? x.lineTo(ox + p.x * s, oy + p.y * s) : x.moveTo(ox + p.x * s, oy + p.y * s))); x.closePath(); x.fill(); x.stroke();
    const v = app.view;
    zoomLbl.textContent = `${fmtNum(v.zoom * 100, 0)}%`;
    if (!zoomS.classList.contains('active')) zoomS.set(((Math.log(v.zoom) - lz) / (hz - lz)) * 1000);
    if (!rotS.classList.contains('active')) { let d = ((v.rot * 180) / Math.PI) % 360; if (d > 180) d -= 360; if (d < -180) d += 360; rotS.set(Math.round(d)); }
    flip.set(v.flip);
  };
  const panTo = (e) => {
    if (!geo) return;
    const b = box.getBoundingClientRect();
    const dx = (e.clientX - b.left - geo.ox) / geo.s, dy = (e.clientY - b.top - geo.oy) / geo.s;
    const r = app.workspaceRect(), cur = app.view.docToScreen(clamp(dx, 0, app.doc.width), clamp(dy, 0, app.doc.height));
    app.view.panBy(r.x + r.w / 2 - cur.x, r.y + r.h / 2 - cur.y);
  };
  frameC.addEventListener('pointerdown', (e) => { frameC.setPointerCapture(e.pointerId); panTo(e); });
  frameC.addEventListener('pointermove', (e) => { if (frameC.hasPointerCapture(e.pointerId)) panTo(e); });
  let t = 0;
  app.on('composited', () => { if (!t) t = setTimeout(() => { t = 0; drawThumb(); }, 300); });
  app.on('view', drawFrame); app.on('layout', drawFrame); app.on('focus', drawFrame);
  app.on('panel', (id) => { if (id === 'navigator') setTimeout(drawThumb, 50); });
  new ResizeObserver(() => drawThumb()).observe(box);
  return root;
}
