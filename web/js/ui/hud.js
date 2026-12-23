// Minimal Focus Mode HUD: appears on interaction, fades when idle.
import { h, fmtNum } from '../core/util.js';

export class HUD {
  constructor(app, root) {
    this.app = app;
    this.el = h('div', { class: 'hud' });
    root.append(this.el);
    this.timer = 0;
  }
  ping(force = false) {
    const app = this.app, st = app.settings?.hud;
    if (!app.focusMode || !st?.enabled || !app.doc) { this.el.classList.remove('show'); return; }
    const b = app.brushes.get(app.paintKind());
    const parts = [];
    if (st.zoom) parts.push(h('span', { class: 'hud-i' }, h('em', {}, 'ZOOM'), `${fmtNum(app.view.zoom * 100, 0)}%`));
    if (st.brush) parts.push(h('span', { class: 'hud-i' }, h('em', {}, app.toolId.toUpperCase()), b.name));
    if (st.size) parts.push(h('span', { class: 'hud-i' }, h('em', {}, 'SIZE'), `${fmtNum(b.size, 1)}px`));
    if (st.color) parts.push(h('span', { class: 'hud-i' }, h('i', { class: 'hud-sw', style: { background: app.colors.fgHex, opacity: app.colors.fg.a } }), app.colors.fgHex.toUpperCase()));
    if (st.dims) parts.push(h('span', { class: 'hud-i' }, h('em', {}, 'CANVAS'), `${app.doc.width}×${app.doc.height}`));
    this.el.replaceChildren(...parts);
    if (!parts.length) return;
    this.el.classList.add('show');
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.el.classList.remove('show'), force ? 2600 : 1800);
  }
}
