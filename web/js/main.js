// Boot sequence.
import { App } from './app.js';
import { UI } from './ui/ui.js';
import { HUD } from './ui/hud.js';
import { $ } from './core/util.js';

const steps = ['RENDER CORE', 'COMPOSITOR · 28 BLEND MODES', 'BRUSH ENGINE', 'FX PIPELINE', 'WORKSPACE'];

async function boot() {
  const bootEl = $('#boot'), stepEl = $('#boot-step'), bar = $('#boot-bar');
  const step = (i) => { stepEl.textContent = steps[i]; bar.style.transform = `scaleX(${(i + 1) / steps.length})`; };
  try {
    step(0);
    await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1500))]);
    await Promise.all(['Inter', 'Space Grotesk', 'JetBrains Mono'].map((f) => document.fonts.load(`16px "${f}"`).catch(() => {})));
    const app = new App();
    window.aether = app; // handy for debugging / automation
    const root = $('#app');
    const hud = new HUD(app, root);
    const ui = new UI(app);
    step(1);
    await app.init({ glCanvas: $('#gl'), overlay: $('#overlay'), ui, hud });
    step(2);
    await ui.build(root);
    step(3);
    app.layout();
    app.fit();
    ui.refreshOptions();
    app.emit('document'); app.emit('structure'); app.emit('history'); app.emit('savestate'); app.emit('view');
    step(4);
    await new Promise((r) => setTimeout(r, 250));
    bootEl.classList.add('done');
    document.body.classList.add('ready');
    setTimeout(() => bootEl.remove(), 900);
    app.checkRecovery();
    // native window close: offer to save unsaved work
    window.__aetherRequestClose = async () => {
      if (!app.doc.modified || (await app.confirmDiscard())) {
        try { const { Storage } = await import('./core/host.js'); const meta = await Storage.getJSON('autosave-meta.json', null); if (meta && !app.doc.modified) await Storage.setJSON('autosave-meta.json', { ...meta, dirty: false }); } catch {}
        window.hostQuit?.();
      }
    };
    window.hostReady?.();
  } catch (e) {
    console.error(e);
    stepEl.textContent = 'STARTUP FAILED';
    $('#boot-err').textContent = String(e && e.message ? e.message : e);
  }
}
// drag & drop: images import as layers, .aether files open (prevents WebView navigation)
window.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  const app = window.aether;
  if (!app) return;
  for (const f of e.dataTransfer.files) {
    if (/\.aether$/i.test(f.name)) { if (await app.confirmDiscard()) await app.openBlob(f, f.name); }
    else if (f.type.startsWith('image/')) await app.addImageLayer(f, f.name.replace(/\.[^.]+$/, ''));
    else if (/\.(aetherbrush|json)$/i.test(f.name)) { try { const n = await app.brushes.importPresets(f); app.toast(`Imported ${n} brush presets`, 'ok'); } catch (err) { app.toast(err.message, 'error'); } }
  }
});
// keep browser page-zoom out of the workstation (Ctrl+wheel / pinch zoom the canvas instead)
window.addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
// Buttons must not keep keyboard focus: otherwise Space (pan) or Enter would
// re-trigger the last clicked button (e.g. Focus Mode) by accident.
document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b && !b.closest('.modal')) b.blur();
}, true);
for (const type of ['keydown', 'keyup']) {
  window.addEventListener(type, (e) => {
    const el = document.activeElement;
    if ((e.code === 'Space' || e.key === 'Enter') && el && el.tagName === 'BUTTON' && !el.closest('.modal')) { e.preventDefault(); if (type === 'keydown' && e.code === 'Space') el.blur(); }
  }, true);
}
boot();
