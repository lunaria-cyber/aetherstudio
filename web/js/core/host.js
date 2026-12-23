// Host / Storage manager.
// In the native Windows build, file dialogs and disk IO go through the Go
// host (WebView2 bindings + token-protected local API). In a plain browser
// it falls back to file pickers, downloads and localStorage.

const boot = window.__AETHER_HOST || null;
export const isNative = !!(boot && boot.native && typeof window.hostDialog === 'function');

// native dialogs resolve asynchronously from the host's main loop
const pendingDialogs = new Map();
let dialogSeq = 0;
window.__aetherDialogDone = (id, path) => { const r = pendingDialogs.get(id); pendingDialogs.delete(id); r?.(path || ''); };
function nativeDialog(kind, title, defaultName, filter, ext) {
  return new Promise((resolve) => {
    const id = ++dialogSeq;
    pendingDialogs.set(id, resolve);
    window.hostDialog(id, kind, title, defaultName, filter, ext);
  });
}
const hasApi = !!(boot && boot.token);

function api(path, opts = {}) {
  return fetch(path, { ...opts, headers: { ...(opts.headers || {}), 'X-Aether-Token': boot.token } });
}

export const Storage = {
  async get(name) {
    if (hasApi) {
      try {
        const r = await api(`/api/data?name=${encodeURIComponent(name)}`);
        if (r.status !== 200) return null;
        return await r.text();
      } catch { return null; }
    }
    try { return localStorage.getItem('aether:' + name); } catch { return null; }
  },
  async getBlob(name) {
    if (hasApi) {
      const r = await api(`/api/data?name=${encodeURIComponent(name)}`);
      if (r.status !== 200) return null;
      return { blob: await r.blob(), modified: +r.headers.get('X-Modified') || 0 };
    }
    const s = await this.get(name);
    if (!s) return null;
    const bin = Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    return { blob: new Blob([bin]), modified: 0 };
  },
  async set(name, data) {
    if (hasApi) {
      const r = await api(`/api/data?name=${encodeURIComponent(name)}`, { method: 'PUT', body: data });
      if (!r.ok) throw new Error(await r.text());
      return;
    }
    if (data instanceof Blob) {
      const buf = new Uint8Array(await data.arrayBuffer());
      let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      data = btoa(s);
    }
    try { localStorage.setItem('aether:' + name, data); } catch (e) { console.warn('storage full', e); }
  },
  async remove(name) {
    if (hasApi) { await api(`/api/data?name=${encodeURIComponent(name)}`, { method: 'DELETE' }); return; }
    try { localStorage.removeItem('aether:' + name); } catch {}
  },
  async getJSON(name, fallback) {
    const s = await this.get(name);
    if (!s) return fallback;
    try { return JSON.parse(s); } catch { return fallback; }
  },
  setJSON(name, v) { return this.set(name, JSON.stringify(v)); },
};

const FILTERS = {
  project: { label: 'Aether Project', exts: ['aether'] },
  png: { label: 'PNG Image', exts: ['png'] },
  jpeg: { label: 'JPEG Image', exts: ['jpg', 'jpeg'] },
  image: { label: 'Images', exts: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] },
  openable: { label: 'Aether projects and images', exts: ['aether', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] },
  brush: { label: 'Aether Brush Presets', exts: ['aetherbrush', 'json'] },
};
const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', aether: 'application/octet-stream', aetherbrush: 'application/json', json: 'application/json' };

function winFilter(kind) {
  const f = FILTERS[kind];
  return `${f.label}|${f.exts.map((e) => '*.' + e).join(';')}|All files|*.*`;
}

export const Files = {
  // Returns {path,name} or null. In browser mode returns a handle wrapper.
  async pickSave(kind, defaultName) {
    const f = FILTERS[kind];
    if (isNative) {
      const p = await nativeDialog('save', 'Save', defaultName, winFilter(kind), f.exts[0]);
      return p ? { path: p, name: p.split(/[\\/]/).pop() } : null;
    }
    if (window.showSaveFilePicker) {
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: defaultName, types: [{ description: f.label, accept: { [mime[f.exts[0]]]: f.exts.map((e) => '.' + e) } }] });
        return { handle, name: handle.name };
      } catch (e) { if (e.name === 'AbortError') return null; }
    }
    return { download: true, name: defaultName };
  },
  async write(target, blob) {
    if (target.path) {
      const r = await api(`/api/file?path=${encodeURIComponent(target.path)}`, { method: 'PUT', body: blob });
      if (!r.ok) throw new Error(await r.text());
      return;
    }
    if (target.handle) {
      const w = await target.handle.createWritable();
      await w.write(blob); await w.close(); return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = target.name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  },
  // Returns {name, blob, path?} or null
  async pickOpen(kind) {
    if (isNative) {
      const p = await nativeDialog('open', 'Open', '', winFilter(kind), '');
      if (!p) return null;
      const r = await api(`/api/file?path=${encodeURIComponent(p)}`);
      if (!r.ok) throw new Error('Could not read file');
      return { path: p, name: p.split(/[\\/]/).pop(), blob: await r.blob() };
    }
    return new Promise((res) => {
      const inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = FILTERS[kind].exts.map((e) => '.' + e).join(',');
      inp.onchange = () => { const f = inp.files[0]; res(f ? { name: f.name, blob: f } : null); };
      inp.addEventListener('cancel', () => res(null));
      inp.click();
    });
  },
};

export const Win = {
  async setTitle(t) { document.title = t; if (isNative) try { await window.hostSetTitle(t); } catch {} },
  async setFullscreen(on) {
    if (isNative) return window.hostSetFullscreen(on);
    try {
      if (on && !document.fullscreenElement) await document.documentElement.requestFullscreen();
      else if (!on && document.fullscreenElement) await document.exitFullscreen();
    } catch {}
    return !!document.fullscreenElement;
  },
};
