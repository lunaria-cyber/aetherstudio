// FX Engine: GPU image filters with live preview on the active layer.
// Every effect runs as one or more fragment-shader passes on the layer's
// texture (premultiplied RGBA). Results can be previewed (the compositor
// substitutes the layer texture), compared and then applied to pixels.
import { hexToRgb } from '../core/util.js';

const HEAD = `#version 300 es
precision highp float;
uniform sampler2D u_tex; uniform vec2 u_size; in vec2 v_uv; out vec4 o;
vec3 unp(vec4 c){ return c.a > 0.0 ? c.rgb / c.a : vec3(0.0); }
vec4 pre(vec3 c, float a){ return vec4(clamp(c, 0.0, 1.0) * a, a); }
float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 rgb2hsv(vec3 c){ vec4 K = vec4(0., -1./3., 2./3., -1.); vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r)); float d = q.x - min(q.w, q.y); float e = 1e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6. * d + e)), d / (q.x + e), q.x); }
vec3 hsv2rgb(vec3 c){ vec3 p = abs(fract(c.xxx + vec3(1., 2./3., 1./3.)) * 6. - 3.); return c.z * mix(vec3(1.), clamp(p - 1., 0., 1.), c.y); }
float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
vec4 T(vec2 uv){ return texture(u_tex, uv); }
`;

const S = {
  brightness: `uniform float u_amount; void main(){ vec4 c=T(v_uv); o = pre(unp(c) + u_amount/100.0, c.a); }`,
  contrast: `uniform float u_amount; void main(){ vec4 c=T(v_uv); float f = tan((clamp(u_amount/100.0,-0.99,0.99)+1.0)*0.785398); o = pre((unp(c)-0.5)*f+0.5, c.a); }`,
  hue: `uniform float u_shift; void main(){ vec4 c=T(v_uv); vec3 h=rgb2hsv(unp(c)); h.x=fract(h.x+u_shift/360.0); o=pre(hsv2rgb(h), c.a); }`,
  saturation: `uniform float u_amount; uniform float u_vibrance; void main(){ vec4 c=T(v_uv); vec3 u=unp(c); float l=luma(u);
    float s = 1.0 + u_amount/100.0; float sat = max(max(u.r,u.g),u.b)-min(min(u.r,u.g),u.b);
    s += (u_vibrance/100.0) * (1.0 - sat); o = pre(mix(vec3(l), u, s), c.a); }`,
  temperature: `uniform float u_temp; uniform float u_tint; void main(){ vec4 c=T(v_uv); vec3 u=unp(c);
    float t=u_temp/100.0, g=u_tint/100.0; u.r += t*0.12; u.b -= t*0.12; u.g += g*0.1; u.r -= g*0.03; u.b -= g*0.03; o=pre(u, c.a); }`,
  colorBalance: `uniform vec3 u_sh; uniform vec3 u_mid; uniform vec3 u_hi; uniform int u_lum; void main(){ vec4 c=T(v_uv); vec3 u=unp(c); float l=luma(u);
    float ws = 1.0 - smoothstep(0.0, 0.55, l), wh = smoothstep(0.45, 1.0, l), wm = 1.0 - abs(l - 0.5) * 2.0;
    vec3 r = u + (u_sh*ws + u_mid*wm + u_hi*wh) / 100.0 * 0.4;
    if (u_lum == 1) r = r + (l - luma(r));
    o = pre(r, c.a); }`,
  curves: `uniform sampler2D u_lut; void main(){ vec4 c=T(v_uv); vec3 u=clamp(unp(c),0.0,1.0);
    float m = 255.0/256.0, b = 0.5/256.0;
    u = vec3(texture(u_lut, vec2(u.r*m+b, 0.5)).a, texture(u_lut, vec2(u.g*m+b,0.5)).a, texture(u_lut, vec2(u.b*m+b,0.5)).a);
    u = vec3(texture(u_lut, vec2(u.r*m+b,0.5)).r, texture(u_lut, vec2(u.g*m+b,0.5)).g, texture(u_lut, vec2(u.b*m+b,0.5)).b);
    o = pre(u, c.a); }`,
  levels: `uniform float u_inB; uniform float u_inW; uniform float u_gamma; uniform float u_outB; uniform float u_outW; void main(){
    vec4 c=T(v_uv); vec3 u=unp(c); float ib=u_inB/255.0, iw=max(u_inW/255.0, ib+0.004);
    u = clamp((u - ib)/(iw - ib), 0.0, 1.0); u = pow(u, vec3(1.0/u_gamma)); u = mix(vec3(u_outB/255.0), vec3(u_outW/255.0), u); o = pre(u, c.a); }`,
  gradientMap: `uniform sampler2D u_lut; uniform float u_mix; void main(){ vec4 c=T(v_uv); vec3 u=unp(c);
    vec4 g = texture(u_lut, vec2(clamp(luma(u),0.0,1.0)*255.0/256.0+0.5/256.0, 0.5)); o = pre(mix(u, g.rgb, u_mix/100.0), c.a); }`,
  blur1d: `uniform vec2 u_dir; uniform float u_sigma; void main(){
    if (u_sigma < 0.3) { o = T(v_uv); return; }
    float R = u_sigma * 3.0; float st = max(1.0, R / 24.0); vec4 acc = vec4(0.0); float ws = 0.0;
    for (int i = -24; i <= 24; i++) { float x = float(i) * st; if (abs(x) > R + 0.5) continue;
      float w = exp(-x*x / (2.0*u_sigma*u_sigma)); acc += T(v_uv + u_dir * x / u_size) * w; ws += w; }
    o = acc / ws; }`,
  motion: `uniform float u_angle; uniform float u_dist; uniform int u_oneSided; void main(){
    vec2 d = vec2(cos(radians(u_angle)), sin(radians(u_angle))) * u_dist / u_size; vec4 acc=vec4(0.0); float ws=0.0;
    for (int i = 0; i <= 48; i++) { float t = float(i)/48.0; float w;
      vec2 off;
      if (u_oneSided == 1) { off = -d * t; w = 1.0 - t*0.85; } else { off = d * (t - 0.5); w = 1.0; }
      acc += T(v_uv + off) * w; ws += w; }
    o = acc/ws; }`,
  zoomBlur: `uniform vec2 u_center; uniform float u_amount; void main(){ vec4 acc=vec4(0.0); float ws=0.0; vec2 d = v_uv - u_center;
    for (int i=0;i<=40;i++){ float t=float(i)/40.0; float s = 1.0 - t * u_amount/100.0 * 0.5; acc += T(u_center + d*s); ws += 1.0; } o = acc/ws; }`,
  spinBlur: `uniform vec2 u_center; uniform float u_angle; void main(){ vec4 acc=vec4(0.0); vec2 asp = vec2(u_size.x/u_size.y, 1.0);
    vec2 d = (v_uv - u_center) * asp;
    for (int i=0;i<=40;i++){ float a = radians(u_angle) * (float(i)/40.0 - 0.5); mat2 r = mat2(cos(a), sin(a), -sin(a), cos(a));
      acc += T(u_center + (r*d)/asp); } o = acc/41.0; }`,
  addBlend: `uniform sampler2D u_b; uniform float u_amount; uniform int u_screen; void main(){ vec4 a=T(v_uv); vec4 b=texture(u_b,v_uv)*u_amount;
    vec4 r = u_screen==1 ? a + b - a*b : a + b; r.a = clamp(max(a.a, r.a), 0.0, 1.0); r.rgb = min(r.rgb, vec3(r.a)); o = r; }`,
  brightPass: `uniform float u_threshold; void main(){ vec4 c=T(v_uv); vec3 u=unp(c); float l=luma(u);
    float k = smoothstep(u_threshold/100.0, u_threshold/100.0 + 0.15, l); o = vec4(u*k*c.a, c.a*k); }`,
  alphaColor: `uniform vec3 u_color; uniform float u_spread; void main(){ float a=T(v_uv).a; a = clamp(a * (1.0 + u_spread/10.0), 0.0, 1.0); o = vec4(u_color*a, a); }`,
  shift: `uniform vec2 u_off; void main(){ o = T(v_uv - u_off / u_size); }`,
  under: `uniform sampler2D u_b; uniform float u_opacity; void main(){ vec4 a=T(v_uv); vec4 b=texture(u_b, v_uv)*u_opacity; o = a + b*(1.0-a.a); }`,
  innerGlow: `uniform sampler2D u_b; uniform vec3 u_color; uniform float u_opacity; void main(){ vec4 a=T(v_uv); float inv = 1.0 - texture(u_b, v_uv).a;
    float g = clamp(inv * 1.6, 0.0, 1.0) * u_opacity * a.a; vec3 u = unp(a); o = pre(mix(u, u + u_color, g), a.a); }`,
  light: `uniform vec2 u_center; uniform float u_radius; uniform vec3 u_color; uniform float u_intensity; uniform int u_onlyArt; void main(){
    vec4 c=T(v_uv); vec2 asp = vec2(u_size.x/u_size.y, 1.0); float d = length((v_uv - u_center)*asp);
    float l = pow(clamp(1.0 - d / (u_radius/100.0), 0.0, 1.0), 2.0) * u_intensity/100.0;
    if (u_onlyArt == 1) { vec3 u=unp(c); o = pre(u + u_color*l, c.a); }
    else { vec4 L = vec4(u_color*l, l); o = c + L*(1.0 - c.a) + vec4(u_color*l*c.a, 0.0); o.rgb = min(o.rgb, vec3(o.a)); } }`,
  watercolor: `uniform sampler2D u_b; uniform float u_edge; uniform float u_grain; uniform float u_levels; void main(){
    vec4 c = texture(u_b, v_uv); vec4 orig=T(v_uv); vec3 u = unp(c);
    float e = length(unp(orig) - u) + abs(orig.a - c.a);
    u = floor(u * u_levels + 0.5) / u_levels * 0.5 + u * 0.5;
    u *= 1.0 - clamp(e * u_edge/30.0, 0.0, 0.6);
    float n = hash(floor(v_uv * u_size / 2.0)) - 0.5; u += n * u_grain/250.0;
    o = pre(u, c.a); }`,
  noise: `uniform float u_amount; uniform int u_mono; uniform float u_seed; void main(){ vec4 c=T(v_uv); vec3 u=unp(c); vec2 p = v_uv*u_size + u_seed;
    vec3 n = u_mono==1 ? vec3(hash(p)) : vec3(hash(p), hash(p+17.1), hash(p+31.7)); o = pre(u + (n-0.5)*u_amount/100.0, c.a); }`,
  glitch: `uniform float u_amount; uniform float u_slices; uniform float u_split; uniform float u_seed; void main(){
    float row = floor(v_uv.y * u_slices); float r = hash(vec2(row, u_seed)); float on = step(1.0 - u_amount/100.0, r);
    float off = (hash(vec2(row*1.7, u_seed+3.0)) - 0.5) * 0.2 * on;
    vec2 uv = v_uv + vec2(off, 0.0); float sp = u_split / u_size.x;
    vec4 a = T(uv + vec2(sp,0.0)), b = T(uv), cc = T(uv - vec2(sp,0.0));
    float al = max(max(a.a,b.a),cc.a); o = vec4(a.r, b.g, cc.b, 0.0); o.a = al; o.rgb = min(o.rgb, vec3(al)); }`,
  chromatic: `uniform float u_amount; uniform vec2 u_center; void main(){ vec2 d = (v_uv - u_center) * u_amount / 1000.0;
    vec4 r = T(v_uv + d), g = T(v_uv), b = T(v_uv - d); float a = max(max(r.a,g.a),b.a); o = vec4(r.r, g.g, b.b, a); o.rgb=min(o.rgb, vec3(a)); }`,
  emboss: `uniform float u_angle; uniform float u_strength; uniform float u_mix; void main(){ vec2 d = vec2(cos(radians(u_angle)), sin(radians(u_angle))) / u_size * max(1.0, u_strength/50.0);
    vec4 c=T(v_uv); float a = luma(unp(T(v_uv - d)))*T(v_uv-d).a, b = luma(unp(T(v_uv + d)))*T(v_uv+d).a;
    float e = 0.5 + (b - a) * u_strength / 25.0; vec3 g = vec3(clamp(e,0.0,1.0)); vec3 u=unp(c);
    o = pre(mix(u, g, u_mix/100.0), c.a); }`,
  bevel: `uniform sampler2D u_b; uniform float u_angle; uniform float u_depth; uniform float u_hi; uniform float u_sh; void main(){
    vec4 c=T(v_uv); vec2 px = 1.0/u_size; float l = texture(u_b, v_uv - vec2(px.x,0)).a, r = texture(u_b, v_uv + vec2(px.x,0)).a;
    float t = texture(u_b, v_uv - vec2(0,px.y)).a, bt = texture(u_b, v_uv + vec2(0,px.y)).a;
    vec3 n = normalize(vec3((l - r) * u_depth, (t - bt) * u_depth, 1.0));
    vec3 L = normalize(vec3(cos(radians(u_angle)), sin(radians(u_angle)), 0.7));
    float d = dot(n, L) - 0.7 / length(vec3(cos(radians(u_angle)), sin(radians(u_angle)), 0.7));
    vec3 u = unp(c); u += max(d,0.0)*u_hi/40.0; u -= max(-d,0.0)*u_sh/40.0; o = pre(u, c.a); }`,
  chrome: `uniform sampler2D u_b; uniform float u_detail; uniform float u_smooth; uniform vec3 u_tint; void main(){
    vec4 c=T(v_uv); vec3 u=unp(texture(u_b,v_uv)); float l = luma(u);
    float m = 0.5 + 0.5 * cos(l * 3.14159 * u_detail);
    vec3 col = mix(vec3(m), vec3(m) * u_tint * 1.4, 0.35); o = pre(col, c.a); }`,
  ripple: `uniform vec2 u_center; uniform float u_wave; uniform float u_amp; uniform float u_phase; void main(){
    vec2 asp = vec2(u_size.x/u_size.y, 1.0); vec2 d = (v_uv - u_center)*asp; float r = length(d);
    float k = sin(r * u_size.y / max(u_wave,1.0) * 6.2831 - radians(u_phase)) * u_amp / u_size.y;
    vec2 dir = r > 0.0 ? d / r : vec2(0.0); o = T(v_uv + dir * k / asp); }`,
  wave: `uniform float u_ax; uniform float u_ay; uniform float u_lx; uniform float u_ly; uniform float u_phase; void main(){
    vec2 p = v_uv * u_size; float ph = radians(u_phase);
    vec2 off = vec2(sin(p.y / max(u_ly,1.0) * 6.2831 + ph) * u_ax, sin(p.x / max(u_lx,1.0) * 6.2831 + ph) * u_ay);
    o = T(v_uv + off / u_size); }`,
  twirl: `uniform vec2 u_center; uniform float u_radius; uniform float u_angle; void main(){ vec2 asp = vec2(u_size.x/u_size.y, 1.0);
    vec2 d=(v_uv-u_center)*asp; float r=length(d); float R=u_radius/100.0; float k = clamp(1.0 - r/R, 0.0, 1.0);
    float a = radians(u_angle) * k*k; mat2 m = mat2(cos(a), sin(a), -sin(a), cos(a)); o = T(u_center + (m*d)/asp); }`,
  fisheye: `uniform vec2 u_center; uniform float u_strength; void main(){ vec2 asp = vec2(u_size.x/u_size.y, 1.0);
    vec2 d=(v_uv-u_center)*asp; float r=length(d); float k = u_strength/100.0;
    float nr = r * (1.0 + k * r * r * 2.0) / (1.0 + k*0.5); o = r>0.0 ? T(u_center + d/r*nr/asp) : T(v_uv); }`,
  sphere: `uniform vec2 u_center; uniform float u_radius; uniform float u_strength; void main(){ vec2 asp = vec2(u_size.x/u_size.y, 1.0);
    vec2 d=(v_uv-u_center)*asp; float r=length(d); float R=u_radius/100.0;
    if (r >= R || r == 0.0) { o = T(v_uv); return; }
    float x = r / R; float s = u_strength/100.0;
    float nx = s >= 0.0 ? mix(x, (1.0 - sqrt(1.0 - x*x)) , s) : mix(x, sqrt(x), -s);
    o = T(u_center + d / r * nx * R / asp); }`,
  pixelate: `uniform float u_cell; void main(){ vec2 c = max(u_cell,1.0)/u_size; vec2 uv = (floor(v_uv / c) + 0.5) * c; o = T(uv); }`,
  selmix: `uniform sampler2D u_fx; uniform sampler2D u_sel; uniform int u_hasSel; uniform float u_split; void main(){
    vec4 a=T(v_uv); vec4 b=texture(u_fx, v_uv); float m = u_hasSel==1 ? texture(u_sel, v_uv).a : 1.0;
    if (u_split > 0.0 && v_uv.x < u_split) m = 0.0;
    o = mix(a, b, m); }`,
};

const pt = (id, label, x = 0.5, y = 0.5) => ({ id, label, type: 'point', default: [x, y] });
const rg = (id, label, min, max, def, step = 1, unit = '') => ({ id, label, type: 'range', min, max, default: def, step, unit });
const col = (id, label, def) => ({ id, label, type: 'color', default: def });
const bool = (id, label, def = false) => ({ id, label, type: 'bool', default: def });

export const FX_CATEGORIES = ['Color', 'Blur', 'Lighting', 'Artistic', 'Distortion'];

export const EFFECTS = [
  // ---------- Color ----------
  { id: 'brightness', name: 'Brightness', cat: 'Color', params: [rg('amount', 'Brightness', -100, 100, 15)], run: (f, s, p) => f.simple('brightness', s, p) },
  { id: 'contrast', name: 'Contrast', cat: 'Color', params: [rg('amount', 'Contrast', -100, 100, 25)], run: (f, s, p) => f.simple('contrast', s, p) },
  { id: 'hue', name: 'Hue', cat: 'Color', params: [rg('shift', 'Hue shift', -180, 180, 40, 1, '°')], run: (f, s, p) => f.simple('hue', s, p) },
  { id: 'saturation', name: 'Saturation', cat: 'Color', params: [rg('amount', 'Saturation', -100, 100, 30), rg('vibrance', 'Vibrance', -100, 100, 0)], run: (f, s, p) => f.simple('saturation', s, p) },
  { id: 'temperature', name: 'Temperature', cat: 'Color', params: [rg('temp', 'Temperature', -100, 100, 30), rg('tint', 'Tint', -100, 100, 0)], run: (f, s, p) => f.simple('temperature', s, p) },
  {
    id: 'colorBalance', name: 'Color Balance', cat: 'Color',
    params: [rg('shR', 'Shadows · Cyan/Red', -100, 100, 0), rg('shG', 'Shadows · Magenta/Green', -100, 100, 0), rg('shB', 'Shadows · Yellow/Blue', -100, 100, 25),
      rg('mdR', 'Midtones · Cyan/Red', -100, 100, 10), rg('mdG', 'Midtones · Magenta/Green', -100, 100, 0), rg('mdB', 'Midtones · Yellow/Blue', -100, 100, 0),
      rg('hiR', 'Highlights · Cyan/Red', -100, 100, 20), rg('hiG', 'Highlights · Magenta/Green', -100, 100, 0), rg('hiB', 'Highlights · Yellow/Blue', -100, 100, -15), bool('lum', 'Preserve luminosity', true)],
    run: (f, s, p) => f.pass('colorBalance', s, { u_sh: [p.shR, p.shG, p.shB], u_mid: [p.mdR, p.mdG, p.mdB], u_hi: [p.hiR, p.hiG, p.hiB], u_lum: { int: p.lum ? 1 : 0 } }),
  },
  { id: 'curves', name: 'Tone Curve', cat: 'Color', params: [{ id: 'curve', label: 'Curve', type: 'curve', default: { rgb: [[0, 0], [0.25, 0.2], [0.75, 0.82], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] } }], run: (f, s, p) => f.pass('curves', s, {}, { u_lut: f.curveLUT(p.curve) }) },
  { id: 'levels', name: 'Levels', cat: 'Color', params: [rg('inB', 'Input black', 0, 254, 12), rg('inW', 'Input white', 1, 255, 240), rg('gamma', 'Gamma', 0.1, 3, 1, 0.01), rg('outB', 'Output black', 0, 255, 0), rg('outW', 'Output white', 0, 255, 255)], run: (f, s, p) => f.simple('levels', s, p) },
  { id: 'gradientMap', name: 'Gradient Map', cat: 'Color', params: [{ id: 'gradient', label: 'Gradient', type: 'gradient', default: [{ pos: 0, color: '#0d1320' }, { pos: 0.45, color: '#8b78ff' }, { pos: 0.8, color: '#54d9ff' }, { pos: 1, color: '#f3fbff' }] }, rg('mix', 'Amount', 0, 100, 100)], run: (f, s, p) => f.pass('gradientMap', s, { u_mix: p.mix }, { u_lut: f.gradientLUT(p.gradient) }) },
  // ---------- Blur ----------
  { id: 'gaussian', name: 'Gaussian Blur', cat: 'Blur', params: [rg('radius', 'Radius', 0, 150, 8, 0.5, 'px')], run: (f, s, p) => f.blur(s, p.radius) },
  { id: 'motion', name: 'Motion Blur', cat: 'Blur', params: [rg('angle', 'Angle', -180, 180, 0, 1, '°'), rg('dist', 'Distance', 0, 400, 40, 1, 'px')], run: (f, s, p) => f.pass('motion', s, { u_angle: p.angle, u_dist: p.dist, u_oneSided: { int: 0 } }) },
  { id: 'zoomBlur', name: 'Zoom Blur', cat: 'Blur', params: [pt('center', 'Center'), rg('amount', 'Strength', 0, 100, 30)], run: (f, s, p) => f.pass('zoomBlur', s, { u_center: p.center, u_amount: p.amount }) },
  { id: 'spinBlur', name: 'Spin Blur', cat: 'Blur', params: [pt('center', 'Center'), rg('angle', 'Angle', 0, 90, 12, 0.5, '°')], run: (f, s, p) => f.pass('spinBlur', s, { u_center: p.center, u_angle: p.angle }) },
  { id: 'directional', name: 'Directional Blur', cat: 'Blur', params: [rg('angle', 'Direction', -180, 180, 0, 1, '°'), rg('dist', 'Length', 0, 400, 60, 1, 'px')], run: (f, s, p) => f.pass('motion', s, { u_angle: p.angle, u_dist: p.dist, u_oneSided: { int: 1 } }) },
  // ---------- Lighting ----------
  { id: 'glow', name: 'Glow', cat: 'Lighting', params: [rg('radius', 'Radius', 1, 120, 18, 0.5, 'px'), rg('amount', 'Intensity', 0, 300, 90, 1, '%')], run: (f, s, p) => { const b = f.blur(s, p.radius); const o = f.pass('addBlend', s, { u_amount: p.amount / 100, u_screen: { int: 1 } }, { u_b: b }); f.release(b); return o; } },
  { id: 'bloom', name: 'Bloom', cat: 'Lighting', params: [rg('threshold', 'Threshold', 0, 100, 55, 1, '%'), rg('radius', 'Radius', 1, 150, 30, 0.5, 'px'), rg('amount', 'Intensity', 0, 300, 140, 1, '%')], run: (f, s, p) => { const bp = f.pass('brightPass', s, { u_threshold: p.threshold }); const b = f.blur(bp, p.radius); f.release(bp); const o = f.pass('addBlend', s, { u_amount: p.amount / 100, u_screen: { int: 0 } }, { u_b: b }); f.release(b); return o; } },
  { id: 'outerGlow', name: 'Outer Glow', cat: 'Lighting', params: [col('color', 'Color', '#54d9ff'), rg('radius', 'Size', 1, 120, 16, 0.5, 'px'), rg('spread', 'Spread', 0, 100, 20), rg('opacity', 'Opacity', 0, 100, 85, 1, '%')], run: (f, s, p) => { const a = f.pass('alphaColor', s, { u_color: f.rgb(p.color), u_spread: p.spread }); const b = f.blur(a, p.radius); f.release(a); const o = f.pass('under', s, { u_opacity: p.opacity / 100 }, { u_b: b }); f.release(b); return o; } },
  { id: 'innerGlow', name: 'Inner Glow', cat: 'Lighting', params: [col('color', 'Color', '#b5f4ff'), rg('radius', 'Size', 1, 80, 10, 0.5, 'px'), rg('opacity', 'Opacity', 0, 100, 75, 1, '%')], run: (f, s, p) => { const a = f.pass('alphaColor', s, { u_color: [1, 1, 1], u_spread: 0 }); const b = f.blur(a, p.radius); f.release(a); const o = f.pass('innerGlow', s, { u_color: f.rgb(p.color), u_opacity: p.opacity / 100 }, { u_b: b }); f.release(b); return o; } },
  { id: 'dropShadow', name: 'Drop Shadow', cat: 'Lighting', params: [col('color', 'Color', '#000000'), rg('dx', 'Offset X', -200, 200, 12, 1, 'px'), rg('dy', 'Offset Y', -200, 200, 14, 1, 'px'), rg('radius', 'Blur', 0, 100, 10, 0.5, 'px'), rg('opacity', 'Opacity', 0, 100, 60, 1, '%')], run: (f, s, p) => { const a = f.pass('alphaColor', s, { u_color: f.rgb(p.color), u_spread: 0 }); const sh = f.pass('shift', a, { u_off: [p.dx, p.dy] }); f.release(a); const b = f.blur(sh, p.radius); f.release(sh); const o = f.pass('under', s, { u_opacity: p.opacity / 100 }, { u_b: b }); f.release(b); return o; } },
  { id: 'light', name: 'Light Effect', cat: 'Lighting', params: [pt('center', 'Light position', 0.3, 0.3), rg('radius', 'Radius', 1, 150, 60, 1, '%'), col('color', 'Color', '#ffd9a0'), rg('intensity', 'Intensity', 0, 200, 70, 1, '%'), bool('onlyArt', 'Only on artwork', true)], run: (f, s, p) => f.pass('light', s, { u_center: p.center, u_radius: p.radius, u_color: f.rgb(p.color), u_intensity: p.intensity, u_onlyArt: { int: p.onlyArt ? 1 : 0 } }) },
  // ---------- Artistic ----------
  { id: 'watercolorFx', name: 'Watercolor', cat: 'Artistic', params: [rg('radius', 'Softness', 0, 30, 4, 0.5, 'px'), rg('edge', 'Edge darkening', 0, 100, 45), rg('grain', 'Granulation', 0, 100, 35), rg('levels', 'Color pooling', 2, 24, 8)], run: (f, s, p) => { const b = f.blur(s, p.radius); const o = f.pass('watercolor', s, { u_edge: p.edge, u_grain: p.grain, u_levels: p.levels }, { u_b: b }); f.release(b); return o; } },
  { id: 'noise', name: 'Noise', cat: 'Artistic', params: [rg('amount', 'Amount', 0, 100, 18), bool('mono', 'Monochrome', true), rg('seed', 'Seed', 0, 100, 1)], run: (f, s, p) => f.pass('noise', s, { u_amount: p.amount, u_mono: { int: p.mono ? 1 : 0 }, u_seed: p.seed * 13.7 }) },
  { id: 'glitch', name: 'Glitch', cat: 'Artistic', params: [rg('amount', 'Slice amount', 0, 100, 30), rg('slices', 'Slices', 4, 200, 48), rg('split', 'RGB split', 0, 60, 8, 1, 'px'), rg('seed', 'Seed', 0, 100, 7)], run: (f, s, p) => f.pass('glitch', s, { u_amount: p.amount, u_slices: p.slices, u_split: p.split, u_seed: p.seed }) },
  { id: 'chromatic', name: 'Chromatic Aberration', cat: 'Artistic', params: [rg('amount', 'Amount', 0, 100, 18), pt('center', 'Center')], run: (f, s, p) => f.pass('chromatic', s, { u_amount: p.amount, u_center: p.center }) },
  { id: 'emboss', name: 'Emboss', cat: 'Artistic', params: [rg('angle', 'Light angle', -180, 180, -45, 1, '°'), rg('strength', 'Strength', 1, 200, 60), rg('mix', 'Gray amount', 0, 100, 100, 1, '%')], run: (f, s, p) => f.pass('emboss', s, { u_angle: p.angle, u_strength: p.strength, u_mix: p.mix }) },
  { id: 'bevel', name: 'Bevel', cat: 'Artistic', params: [rg('size', 'Size', 1, 60, 8, 0.5, 'px'), rg('depth', 'Depth', 1, 100, 30), rg('angle', 'Light angle', -180, 180, -135, 1, '°'), rg('hi', 'Highlight', 0, 100, 60), rg('sh', 'Shadow', 0, 100, 55)], run: (f, s, p) => { const a = f.pass('alphaColor', s, { u_color: [1, 1, 1], u_spread: 0 }); const b = f.blur(a, p.size); f.release(a); const o = f.pass('bevel', s, { u_angle: p.angle, u_depth: p.depth, u_hi: p.hi, u_sh: p.sh }, { u_b: b }); f.release(b); return o; } },
  { id: 'chrome', name: 'Chrome', cat: 'Artistic', params: [rg('detail', 'Detail', 1, 8, 3, 0.1), rg('smooth', 'Smoothness', 0, 20, 2, 0.5, 'px'), col('tint', 'Tint', '#b5f4ff')], run: (f, s, p) => { const b = f.blur(s, p.smooth); const o = f.pass('chrome', s, { u_detail: p.detail, u_tint: f.rgb(p.tint) }, { u_b: b }); f.release(b); return o; } },
  // ---------- Distortion ----------
  { id: 'ripple', name: 'Ripple', cat: 'Distortion', params: [pt('center', 'Center'), rg('wave', 'Wavelength', 4, 300, 40, 1, 'px'), rg('amp', 'Amplitude', 0, 80, 8, 0.5, 'px'), rg('phase', 'Phase', 0, 360, 0, 1, '°')], run: (f, s, p) => f.pass('ripple', s, { u_center: p.center, u_wave: p.wave, u_amp: p.amp, u_phase: p.phase }) },
  { id: 'wave', name: 'Wave', cat: 'Distortion', params: [rg('ax', 'Amplitude X', 0, 100, 12, 0.5, 'px'), rg('ay', 'Amplitude Y', 0, 100, 0, 0.5, 'px'), rg('lx', 'Wavelength X', 4, 600, 120, 1, 'px'), rg('ly', 'Wavelength Y', 4, 600, 120, 1, 'px'), rg('phase', 'Phase', 0, 360, 0, 1, '°')], run: (f, s, p) => f.pass('wave', s, { u_ax: p.ax, u_ay: p.ay, u_lx: p.lx, u_ly: p.ly, u_phase: p.phase }) },
  { id: 'twirl', name: 'Twirl', cat: 'Distortion', params: [pt('center', 'Center'), rg('radius', 'Radius', 1, 100, 40, 1, '%'), rg('angle', 'Angle', -720, 720, 180, 1, '°')], run: (f, s, p) => f.pass('twirl', s, { u_center: p.center, u_radius: p.radius, u_angle: p.angle }) },
  { id: 'fisheye', name: 'Fisheye', cat: 'Distortion', params: [pt('center', 'Center'), rg('strength', 'Strength', -100, 100, 45)], run: (f, s, p) => f.pass('fisheye', s, { u_center: p.center, u_strength: p.strength }) },
  { id: 'sphere', name: 'Sphere', cat: 'Distortion', params: [pt('center', 'Center'), rg('radius', 'Radius', 1, 100, 35, 1, '%'), rg('strength', 'Bulge / pinch', -100, 100, 70)], run: (f, s, p) => f.pass('sphere', s, { u_center: p.center, u_radius: p.radius, u_strength: p.strength }) },
  { id: 'pixelate', name: 'Pixelation', cat: 'Distortion', params: [rg('cell', 'Cell size', 1, 128, 12, 1, 'px')], run: (f, s, p) => f.pass('pixelate', s, { u_cell: p.cell }) },
];
export const EFFECT_BY_ID = Object.fromEntries(EFFECTS.map((e) => [e.id, e]));
export function defaultParams(effect) {
  return Object.fromEntries(effect.params.map((p) => [p.id, structuredClone(p.default)]));
}

// Monotone cubic interpolation for curve points [[x,y],...]
export function evalCurve(points, x) {
  const p = [...points].sort((a, b) => a[0] - b[0]);
  if (x <= p[0][0]) return p[0][1];
  if (x >= p[p.length - 1][0]) return p[p.length - 1][1];
  const n = p.length, d = [], m = [];
  for (let i = 0; i < n - 1; i++) d.push((p[i + 1][1] - p[i][1]) / Math.max(1e-6, p[i + 1][0] - p[i][0]));
  m.push(d[0]);
  for (let i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
  m.push(d[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  let i = 0; while (x > p[i + 1][0]) i++;
  const h = p[i + 1][0] - p[i][0], t = (x - p[i][0]) / h;
  const h00 = 2 * t ** 3 - 3 * t ** 2 + 1, h10 = t ** 3 - 2 * t ** 2 + t, h01 = -2 * t ** 3 + 3 * t ** 2, h11 = t ** 3 - t ** 2;
  return Math.min(1, Math.max(0, h00 * p[i][1] + h10 * h * m[i] + h01 * p[i + 1][1] + h11 * h * m[i + 1]));
}
export function sampleGradient(stops, t) {
  const s = [...stops].sort((a, b) => a.pos - b.pos);
  if (t <= s[0].pos) return { ...hexToRgb(s[0].color), a: s[0].alpha ?? 1 };
  for (let i = 0; i < s.length - 1; i++) {
    if (t <= s[i + 1].pos) {
      const k = (t - s[i].pos) / Math.max(1e-6, s[i + 1].pos - s[i].pos);
      const a = hexToRgb(s[i].color), b = hexToRgb(s[i + 1].color);
      return { r: a.r + (b.r - a.r) * k, g: a.g + (b.g - a.g) * k, b: a.b + (b.b - a.b) * k, a: (s[i].alpha ?? 1) + ((s[i + 1].alpha ?? 1) - (s[i].alpha ?? 1)) * k };
    }
  }
  const l = s[s.length - 1];
  return { ...hexToRgb(l.color), a: l.alpha ?? 1 };
}

export class FXEngine {
  constructor(renderer) {
    this.r = renderer;
    this.pool = [];
    this.lut = renderer.createTex(256, 1);
    this.w = 0; this.h = 0;
  }
  prog(name) { return this.r.fxProgram(name, HEAD + S[name]); }
  acquire(w = this.w, h = this.h) {
    let e = this.pool.find((p) => !p.used && p.tex._w === w && p.tex._h === h);
    if (!e) { e = { tex: this.r.createTex(w, h), used: false }; this.pool.push(e); }
    e.used = true; return e.tex;
  }
  release(t) { const e = this.pool.find((p) => p.tex === t); if (e) e.used = false; }
  releaseAll() { this.pool.forEach((p) => { p.used = false; }); }
  trim() { for (const p of this.pool) if (!p.used) this.r.gl.deleteTexture(p.tex); this.pool = this.pool.filter((p) => p.used); }
  rgb(hex) { const c = hexToRgb(hex) || { r: 0, g: 0, b: 0 }; return [c.r / 255, c.g / 255, c.b / 255]; }

  pass(name, src, uniforms = {}, textures = {}) {
    const out = this.acquire(src._w, src._h);
    this.r.pass(this.prog(name), { u_tex: src, ...textures }, { u_size: [src._w, src._h], ...uniforms }, out, src._w, src._h);
    return out;
  }
  simple(name, src, params) {
    const u = {};
    for (const [k, v] of Object.entries(params)) u['u_' + k] = typeof v === 'boolean' ? { int: v ? 1 : 0 } : v;
    return this.pass(name, src, u);
  }
  blur(src, sigma) {
    const a = this.pass('blur1d', src, { u_dir: [1, 0], u_sigma: sigma / 2 });
    const b = this.pass('blur1d', a, { u_dir: [0, 1], u_sigma: sigma / 2 });
    this.release(a);
    return b;
  }
  curveLUT(curve) {
    const d = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      const x = i / 255;
      d[i * 4] = evalCurve(curve.r, x) * 255; d[i * 4 + 1] = evalCurve(curve.g, x) * 255; d[i * 4 + 2] = evalCurve(curve.b, x) * 255;
      d[i * 4 + 3] = evalCurve(curve.rgb, x) * 255;
    }
    this.r.uploadPixels(this.lut, 256, 1, d);
    return this.lut;
  }
  gradientLUT(stops) {
    const d = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) { const c = sampleGradient(stops, i / 255); d[i * 4] = c.r; d[i * 4 + 1] = c.g; d[i * 4 + 2] = c.b; d[i * 4 + 3] = 255; }
    this.r.uploadPixels(this.lut, 256, 1, d);
    return this.lut;
  }
  // Run an effect on `src`, mix by selection, return result texture (owned by pool).
  run(effect, params, src, { selection = false, split = 0 } = {}) {
    this.w = src._w; this.h = src._h;
    const fx = effect.run(this, src, params);
    if (!selection && !split) return fx;
    const out = this.pass('selmix', src, { u_hasSel: { int: selection ? 1 : 0 }, u_split: split }, { u_fx: fx, u_sel: this.r.selTex });
    this.release(fx);
    return out;
  }
}
