// Rendering Engine (WebGL2).
// - keeps one GPU texture per layer (uploaded only when the layer changed)
// - composites the layer tree with genuine per-pixel blend modes, clipping
//   groups, folders and the paper background into an offscreen target
// - draws the composite into the viewport with zoom / pan / rotation / flip,
//   transparency checkerboard, pixel grid and selection outline
// - exposes a small pass API that the FX engine builds on.

import { BLEND_GLSL, BLEND_INDEX } from './blendmodes.js';

const VS_QUAD = `#version 300 es
in vec2 a_pos; out vec2 v_uv;
void main(){ v_uv = a_pos; gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0); }`;

const FS_BLEND = `#version 300 es
precision highp float;
uniform sampler2D u_dst; uniform sampler2D u_src;
uniform float u_opacity; uniform int u_mode; uniform int u_clip;
in vec2 v_uv; out vec4 o;
${BLEND_GLSL}
void main(){
  vec4 d = texture(u_dst, v_uv); vec4 s = texture(u_src, v_uv);
  float as = s.a * u_opacity; float ab = d.a;
  vec3 Cs = s.a > 0.0 ? s.rgb / s.a : vec3(0.0);
  vec3 Cb = ab > 0.0 ? d.rgb / ab : vec3(0.0);
  if (u_mode == 10) { // Add: true additive light, adds even over transparency
    if (u_clip == 1) { o = vec4(min(d.rgb + s.rgb * u_opacity * ab, vec3(ab)), ab); return; }
    float a = min(1.0, ab + as);
    o = vec4(min(d.rgb + s.rgb * u_opacity, vec3(a)), a); return;
  }
  vec3 B = clamp(blendFn(Cb, Cs, u_mode), 0.0, 1.0);
  if (u_clip == 1) { o = vec4(ab * mix(Cb, B, as), ab); return; }
  vec3 c = as * (1.0 - ab) * Cs + as * ab * B + (1.0 - as) * d.rgb;
  o = vec4(c, as + ab * (1.0 - as));
}`;

const FS_COPY = `#version 300 es
precision highp float;
uniform sampler2D u_tex; uniform float u_opacity; in vec2 v_uv; out vec4 o;
void main(){ o = texture(u_tex, v_uv) * u_opacity; }`;

const FS_FILL = `#version 300 es
precision highp float; uniform vec4 u_color; out vec4 o; void main(){ o = u_color; }`;

const VS_VIEW = `#version 300 es
in vec2 a_pos; uniform mat3 u_m; uniform vec2 u_doc; uniform vec2 u_vp; uniform float u_pad;
out vec2 v_doc;
void main(){
  vec2 p = mix(vec2(-u_pad), u_doc + u_pad, a_pos);
  v_doc = p;
  vec3 s = u_m * vec3(p, 1.0);
  gl_Position = vec4(s.x / u_vp.x * 2.0 - 1.0, 1.0 - s.y / u_vp.y * 2.0, 0.0, 1.0);
}`;

const FS_VIEW = `#version 300 es
precision highp float;
uniform sampler2D u_tex; uniform sampler2D u_sel;
uniform vec2 u_doc; uniform float u_zoom; uniform float u_dpr; uniform float u_time;
uniform int u_grid; uniform int u_hasSel; uniform float u_pad; uniform int u_nearest;
uniform vec3 u_shadow; uniform vec3 u_check1; uniform vec3 u_check2;
in vec2 v_doc; out vec4 o;
float selAt(vec2 d){ return texture(u_sel, d / u_doc).a; }
void main(){
  vec2 d = v_doc;
  bool inside = d.x >= 0.0 && d.y >= 0.0 && d.x <= u_doc.x && d.y <= u_doc.y;
  if (!inside) {
    // soft drop shadow + thin frame around the artwork
    vec2 q = max(max(-d, d - u_doc), 0.0);
    float dd = length(q) * u_zoom;
    float frame = smoothstep(1.5, 0.0, dd);
    float sh = exp(-dd * 0.09) * 0.55;
    o = vec4(mix(vec3(0.0), u_shadow, frame) * (sh + frame), max(sh, frame * 0.9));
    return;
  }
  vec2 cs = gl_FragCoord.xy / (10.0 * u_dpr);
  float chk = mod(floor(cs.x) + floor(cs.y), 2.0);
  vec3 base = mix(u_check1, u_check2, chk);
  vec2 uv = d / u_doc;
  vec4 c = u_nearest == 1 ? texelFetch(u_tex, ivec2(min(floor(d), u_doc - 1.0)), 0) : texture(u_tex, uv);
  vec3 col = c.rgb + base * (1.0 - c.a);
  if (u_grid == 1) {
    vec2 f = fract(d); vec2 w = vec2(1.0 / u_zoom);
    float g = (f.x < w.x || f.y < w.y) ? 1.0 : 0.0;
    col = mix(col, vec3(0.5), g * 0.22);
  }
  if (u_hasSel == 1) {
    float px = 1.0 / u_zoom;
    float s0 = step(0.5, selAt(d));
    float e = abs(s0 - step(0.5, selAt(d + vec2(px, 0.0)))) + abs(s0 - step(0.5, selAt(d + vec2(0.0, px))))
            + abs(s0 - step(0.5, selAt(d - vec2(px, 0.0)))) + abs(s0 - step(0.5, selAt(d - vec2(0.0, px))));
    if (e > 0.0) {
      float dash = step(0.5, fract((gl_FragCoord.x + gl_FragCoord.y) / (8.0 * u_dpr) - u_time));
      col = mix(vec3(0.02, 0.05, 0.08), vec3(0.33, 0.85, 1.0), dash);
    } else if (s0 < 0.5) {
      col *= 0.82;
    }
  }
  o = vec4(col, 1.0);
}`;

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    // Note: no `desynchronized` (low-latency overlay) and default power preference:
    // on hybrid-GPU laptops those cause visible flicker in WebView2/Chromium.
    // preserveDrawingBuffer keeps the last frame if the compositor presents early.
    const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true, depth: false, stencil: false, powerPreference: 'default' });
    if (!gl) throw new Error('WebGL2 is not available on this system.');
    this.gl = gl;
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.programs = new Map();
    this.pool = [];
    this.docW = 0; this.docH = 0;
    this.overrides = new Map();
    this.time = 0;
    this.dpr = 1; this.cssW = canvas.clientWidth || 1; this.cssH = canvas.clientHeight || 1;
    this._init();
  }

  _init() {
    const gl = this.gl;
    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    this.fbo = gl.createFramebuffer();
    this.emptyTex = this.createTex(1, 1);
    this.selTex = this.createTex(1, 1);
    this.displayTex = null;
    this.progBlend = this.program('blend', VS_QUAD, FS_BLEND);
    this.progCopy = this.program('copy', VS_QUAD, FS_COPY);
    this.progFill = this.program('fill', VS_QUAD, FS_FILL);
    this.progView = this.program('view', VS_VIEW, FS_VIEW);
  }

  // ---------- program / pass utilities ----------
  program(name, vs, fs) {
    if (this.programs.has(name)) return this.programs.get(name);
    const gl = this.gl;
    const mk = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`${name}: ${gl.getShaderInfoLog(s)}`);
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, 'a_pos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`${name}: ${gl.getProgramInfoLog(p)}`);
    const prog = { p, u: new Map(), name };
    this.programs.set(name, prog);
    return prog;
  }
  fxProgram(name, fs) { return this.program('fx:' + name, VS_QUAD, fs); }

  _loc(prog, n) {
    if (!prog.u.has(n)) prog.u.set(n, this.gl.getUniformLocation(prog.p, n));
    return prog.u.get(n);
  }
  _setUniforms(prog, uniforms, textures) {
    const gl = this.gl;
    let unit = 0;
    for (const [n, tex] of Object.entries(textures || {})) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex || this.emptyTex);
      gl.uniform1i(this._loc(prog, n), unit++);
    }
    for (const [n, v] of Object.entries(uniforms || {})) {
      const l = this._loc(prog, n);
      if (l == null || v == null) continue;
      if (typeof v === 'number') gl.uniform1f(l, v);
      else if (typeof v === 'boolean') gl.uniform1i(l, v ? 1 : 0);
      else if (v && v.int !== undefined) gl.uniform1i(l, v.int);
      else if (v.length === 2) gl.uniform2fv(l, v);
      else if (v.length === 3) gl.uniform3fv(l, v);
      else if (v.length === 4) gl.uniform4fv(l, v);
      else if (v.length === 9) gl.uniformMatrix3fv(l, false, v);
    }
  }
  // Render a full-target pass into `target` texture (or null for the screen).
  pass(prog, textures, uniforms, target, w = this.docW, h = this.docH) {
    const gl = this.gl;
    gl.useProgram(prog.p);
    this._setUniforms(prog, uniforms, textures);
    if (target) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
    } else gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  createTex(w, h, mip = false) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    t._w = w; t._h = h;
    return t;
  }
  upload(tex, source) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    tex._w = source.width; tex._h = source.height;
  }
  uploadPixels(tex, w, h, data) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    tex._w = w; tex._h = h;
  }
  clearTex(tex, rgba = [0, 0, 0, 0]) {
    this.pass(this.progFill, {}, { u_color: rgba }, tex, tex._w, tex._h);
  }
  copyTex(src, dst, opacity = 1) { this.pass(this.progCopy, { u_tex: src }, { u_opacity: opacity }, dst, dst._w, dst._h); }

  // ---------- doc-size texture pool ----------
  setDocSize(w, h) {
    if (w === this.docW && h === this.docH) return;
    const gl = this.gl;
    for (const t of this.pool) gl.deleteTexture(t.tex);
    this.pool = [];
    if (this.displayTex) gl.deleteTexture(this.displayTex);
    this.docW = w; this.docH = h;
    this.displayTex = this.createTex(w, h, true);
    if (this.belowCache) { gl.deleteTexture(this.belowCache.tex); this.belowCache = null; }
  }
  acquire() {
    let e = this.pool.find((p) => !p.used);
    if (!e) { e = { tex: this.createTex(this.docW, this.docH), used: false }; this.pool.push(e); }
    e.used = true;
    return e.tex;
  }
  release(tex) { const e = this.pool.find((p) => p.tex === tex); if (e) e.used = false; }
  isPooled(tex) { return this.pool.some((p) => p.tex === tex); }

  // ---------- layers ----------
  layerTex(layer) {
    if (this.overrides.has(layer.id)) return this.overrides.get(layer.id);
    if (!layer._tex || layer._tex._ctx !== this) {
      layer._tex = this.createTex(this.docW, this.docH); layer._tex._ctx = this; layer._gpuVersion = -1;
    }
    if (layer._gpuVersion !== layer.version) {
      this.upload(layer._tex, layer.preview || layer.canvas);
      layer._gpuVersion = layer.version;
    }
    return layer._tex;
  }
  freeLayer(layer) {
    if (layer._tex) { this.gl.deleteTexture(layer._tex); layer._tex = null; }
  }
  invalidateAll(root) {
    const walk = (l) => { l._tex = null; l._gpuVersion = -1; (l.children || []).forEach(walk); };
    walk(root);
  }

  // Composite a list of sibling layers (bottom -> top). Returns a pooled tex.
  compositeGroup(children, bg, startTex = null) {
    let acc = this.acquire();
    if (startTex) this.copyTex(startTex, acc);
    else this.clearTex(acc, bg || [0, 0, 0, 0]);
    let i = 0;
    while (i < children.length) {
      const base = children[i++];
      const clips = [];
      while (i < children.length && children[i].clip) clips.push(children[i++]);
      if (!base.visible) continue;
      let src = this.sourceTex(base);
      let owned = this.isPooled(src);
      for (const c of clips) {
        if (!c.visible || c.opacity <= 0) continue;
        const cs = this.sourceTex(c);
        const out = this.acquire();
        this.pass(this.progBlend, { u_dst: src, u_src: cs }, { u_opacity: c.opacity, u_mode: { int: BLEND_INDEX[c.blend] ?? 0 }, u_clip: { int: 1 } }, out);
        if (this.isPooled(cs)) this.release(cs);
        if (owned) this.release(src);
        src = out; owned = true;
      }
      const out = this.acquire();
      this.pass(this.progBlend, { u_dst: acc, u_src: src }, { u_opacity: base.opacity, u_mode: { int: BLEND_INDEX[base.blend] ?? 0 }, u_clip: { int: 0 } }, out);
      this.release(acc);
      if (owned) this.release(src);
      acc = out;
    }
    return acc;
  }
  sourceTex(layer) {
    if (layer.type === 'folder') return this.compositeGroup(layer.children, null);
    return this.layerTex(layer);
  }

  // Full document composite -> pooled texture (caller must release).
  composite(doc, { paper = true } = {}) {
    this.setDocSize(doc.width, doc.height);
    const bg = paper && doc.paper.visible ? [...doc.paper.rgb.map((v) => v / 255), 1] : null;
    return this.compositeGroup(doc.root.children, bg);
  }

  // Signature of a layer subtree: changes whenever pixels or compositing props change.
  _sig(l) {
    const o = this.overrides.has(l.id) ? '*' + Math.random() : '';
    return `${l.id}:${l.version}:${l.visible ? 1 : 0}:${l.opacity}:${l.blend}:${l.clip ? 1 : 0}${o}` + (l.children ? `[${l.children.map((c) => this._sig(c)).join(',')}]` : '');
  }
  // Display composite with a cache of everything below the layer being edited,
  // so a live stroke only re-blends the active layer and the layers above it.
  updateDisplay(doc, active) {
    this.setDocSize(doc.width, doc.height);
    const kids = doc.root.children;
    const bg = doc.paper.visible ? [...doc.paper.rgb.map((v) => v / 255), 1] : [0, 0, 0, 0];
    let top = active;
    while (top && !kids.includes(top)) top = doc.parentOf(top);
    let start = top ? kids.indexOf(top) : -1;
    while (start > 0 && kids[start].clip) start--;
    let t;
    if (start > 0) {
      const key = bg.join(',') + '|' + kids.slice(0, start).map((l) => this._sig(l)).join('|');
      if (!this.belowCache || this.belowCache.key !== key || this.belowCache.tex._w !== doc.width || this.belowCache.tex._h !== doc.height) {
        if (!this.belowCache || this.belowCache.tex._w !== doc.width || this.belowCache.tex._h !== doc.height) {
          if (this.belowCache) this.gl.deleteTexture(this.belowCache.tex);
          this.belowCache = { tex: this.createTex(doc.width, doc.height), key: '' };
        }
        const b = this.compositeGroup(kids.slice(0, start), bg);
        this.copyTex(b, this.belowCache.tex);
        this.release(b);
        this.belowCache.key = key;
      }
      t = this.compositeGroup(kids.slice(start), null, this.belowCache.tex);
    } else t = this.compositeGroup(kids, bg);
    this.copyTex(t, this.displayTex);
    this.release(t);
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.displayTex);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  setSelectionMask(canvas) {
    if (canvas) this.upload(this.selTex, canvas);
    this.hasSel = !!canvas;
  }

  // ---------- viewport ----------
  resize(cssW, cssH, dpr) {
    const w = Math.max(1, Math.round(cssW * dpr)), h = Math.max(1, Math.round(cssH * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this.dpr = dpr; this.cssW = cssW; this.cssH = cssH;
  }
  renderView(view, doc, opts = {}) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const m = view.docToScreenMatrix(this.dpr);
    const prog = this.progView;
    gl.useProgram(prog.p);
    const nearest = view.zoom >= 2;
    gl.bindTexture(gl.TEXTURE_2D, this.displayTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, view.zoom < 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    this._setUniforms(prog, {
      u_m: m, u_doc: [doc.width, doc.height], u_vp: [this.canvas.width, this.canvas.height],
      u_zoom: view.zoom * this.dpr, u_dpr: this.dpr, u_time: this.time,
      u_grid: { int: opts.grid && view.zoom >= 8 ? 1 : 0 }, u_hasSel: { int: this.hasSel ? 1 : 0 },
      u_pad: 40 / view.zoom, u_nearest: { int: nearest ? 1 : 0 },
      u_shadow: [0.15, 0.32, 0.42], u_check1: [0.86, 0.88, 0.91], u_check2: [0.74, 0.77, 0.81],
    }, { u_tex: this.displayTex, u_sel: this.selTex });
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disable(gl.BLEND);
  }

  // ---------- readback ----------
  readTex(tex, x = 0, y = 0, w = tex._w, h = tex._h) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const out = new Uint8Array(w * h * 4);
    gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return out;
  }
  // Premultiplied GPU pixels -> straight-alpha ImageData
  texToImageData(tex, x = 0, y = 0, w = tex._w, h = tex._h) {
    const px = this.readTex(tex, x, y, w, h);
    const img = new ImageData(w, h);
    const d = img.data;
    for (let i = 0; i < px.length; i += 4) {
      const a = px[i + 3];
      if (a === 0) continue;
      if (a === 255) { d[i] = px[i]; d[i + 1] = px[i + 1]; d[i + 2] = px[i + 2]; d[i + 3] = 255; continue; }
      const k = 255 / a;
      d[i] = Math.min(255, px[i] * k + 0.5); d[i + 1] = Math.min(255, px[i + 1] * k + 0.5); d[i + 2] = Math.min(255, px[i + 2] * k + 0.5); d[i + 3] = a;
    }
    return img;
  }
  // Small downsampled copy of the current display composite (navigator).
  thumbnail(maxW, maxH) {
    if (!this.displayTex) return null;
    const s = Math.min(maxW / this.docW, maxH / this.docH);
    const w = Math.max(1, Math.round(this.docW * s)), h = Math.max(1, Math.round(this.docH * s));
    if (!this.thumbTex || this.thumbTex._w !== w || this.thumbTex._h !== h) {
      if (this.thumbTex) this.gl.deleteTexture(this.thumbTex);
      this.thumbTex = this.createTex(w, h);
    }
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.displayTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    this.copyTex(this.displayTex, this.thumbTex);
    return this.texToImageData(this.thumbTex);
  }
  samplePixel(x, y) {
    x = Math.floor(x); y = Math.floor(y);
    if (x < 0 || y < 0 || x >= this.docW || y >= this.docH) return null;
    const p = this.readTex(this.displayTex, x, y, 1, 1);
    const a = p[3] / 255;
    return a ? { r: p[0] / a, g: p[1] / a, b: p[2] / a, a } : { r: 0, g: 0, b: 0, a: 0 };
  }
}
