// Layer blending modes. Each mode is computed per pixel in the compositing
// shader (see renderer.js) using the W3C compositing model, so modes
// genuinely change how layers combine.

export const BLEND_MODES = [
  { id: 'normal', label: 'Normal', short: 'NRM', group: 0 },
  { id: 'darken', label: 'Darken', short: 'DRK', group: 1 },
  { id: 'multiply', label: 'Multiply', short: 'MUL', group: 1 },
  { id: 'colorBurn', label: 'Color Burn', short: 'CBN', group: 1 },
  { id: 'linearBurn', label: 'Linear Burn', short: 'LBN', group: 1 },
  { id: 'darkerColor', label: 'Darker Color', short: 'DKC', group: 1 },
  { id: 'lighten', label: 'Lighten', short: 'LGT', group: 2 },
  { id: 'screen', label: 'Screen', short: 'SCR', group: 2 },
  { id: 'colorDodge', label: 'Color Dodge', short: 'CDG', group: 2 },
  { id: 'linearDodge', label: 'Linear Dodge', short: 'LDG', group: 2 },
  { id: 'add', label: 'Add', short: 'ADD', group: 2 },
  { id: 'lighterColor', label: 'Lighter Color', short: 'LTC', group: 2 },
  { id: 'overlay', label: 'Overlay', short: 'OVL', group: 3 },
  { id: 'softLight', label: 'Soft Light', short: 'SFT', group: 3 },
  { id: 'hardLight', label: 'Hard Light', short: 'HRD', group: 3 },
  { id: 'vividLight', label: 'Vivid Light', short: 'VVD', group: 3 },
  { id: 'linearLight', label: 'Linear Light', short: 'LNL', group: 3 },
  { id: 'pinLight', label: 'Pin Light', short: 'PIN', group: 3 },
  { id: 'hardMix', label: 'Hard Mix', short: 'HMX', group: 3 },
  { id: 'difference', label: 'Difference', short: 'DIF', group: 4 },
  { id: 'exclusion', label: 'Exclusion', short: 'EXC', group: 4 },
  { id: 'subtract', label: 'Subtract', short: 'SUB', group: 4 },
  { id: 'divide', label: 'Divide', short: 'DIV', group: 4 },
  { id: 'hue', label: 'Hue', short: 'HUE', group: 5 },
  { id: 'saturation', label: 'Saturation', short: 'SAT', group: 5 },
  { id: 'color', label: 'Color', short: 'CLR', group: 5 },
  { id: 'luminosity', label: 'Luminosity', short: 'LUM', group: 5 },
  { id: 'invert', label: 'Invert', short: 'INV', group: 6 },
];
export const BLEND_INDEX = Object.fromEntries(BLEND_MODES.map((m, i) => [m.id, i]));
export const blendLabel = (id) => BLEND_MODES[BLEND_INDEX[id] ?? 0].label;

export const BLEND_GLSL = /* glsl */ `
float lum(vec3 c){ return dot(c, vec3(0.3, 0.59, 0.11)); }
vec3 clipColor(vec3 c){
  float l = lum(c); float n = min(min(c.r,c.g),c.b); float x = max(max(c.r,c.g),c.b);
  if (n < 0.0) c = l + (c - l) * l / max(l - n, 1e-5);
  if (x > 1.0) c = l + (c - l) * (1.0 - l) / max(x - l, 1e-5);
  return c;
}
vec3 setLum(vec3 c, float l){ return clipColor(c + (l - lum(c))); }
float satOf(vec3 c){ return max(max(c.r,c.g),c.b) - min(min(c.r,c.g),c.b); }
vec3 setSat(vec3 c, float s){
  float mx = max(max(c.r,c.g),c.b), mn = min(min(c.r,c.g),c.b);
  return mx > mn ? (c - mn) * s / (mx - mn) : vec3(0.0);
}
float burn(float b, float s){ if (b >= 1.0) return 1.0; if (s <= 0.0) return 0.0; return 1.0 - min(1.0, (1.0 - b) / s); }
float dodge(float b, float s){ if (b <= 0.0) return 0.0; if (s >= 1.0) return 1.0; return min(1.0, b / (1.0 - s)); }
float softL(float b, float s){
  if (s <= 0.5) return b - (1.0 - 2.0*s) * b * (1.0 - b);
  float d = b <= 0.25 ? ((16.0*b - 12.0)*b + 4.0)*b : sqrt(b);
  return b + (2.0*s - 1.0) * (d - b);
}
float hardL(float b, float s){ return s <= 0.5 ? b * 2.0*s : b + (2.0*s - 1.0) - b*(2.0*s - 1.0); }
float vivid(float b, float s){ return s <= 0.5 ? burn(b, 2.0*s) : dodge(b, 2.0*(s - 0.5)); }
float pinL(float b, float s){ return s <= 0.5 ? min(b, 2.0*s) : max(b, 2.0*s - 1.0); }
float divd(float b, float s){ return s <= 0.0 ? (b > 0.0 ? 1.0 : 0.0) : min(1.0, b / s); }
#define PERCH(F) vec3(F(b.r,s.r), F(b.g,s.g), F(b.b,s.b))
vec3 blendFn(vec3 b, vec3 s, int m){
  if (m == 0) return s;
  if (m == 1) return min(b, s);
  if (m == 2) return b * s;
  if (m == 3) return PERCH(burn);
  if (m == 4) return max(b + s - 1.0, 0.0);
  if (m == 5) return lum(s) < lum(b) ? s : b;
  if (m == 6) return max(b, s);
  if (m == 7) return b + s - b*s;
  if (m == 8) return PERCH(dodge);
  if (m == 9 || m == 10) return min(b + s, 1.0);
  if (m == 11) return lum(s) > lum(b) ? s : b;
  if (m == 12) return vec3(hardL(s.r,b.r), hardL(s.g,b.g), hardL(s.b,b.b));
  if (m == 13) return PERCH(softL);
  if (m == 14) return PERCH(hardL);
  if (m == 15) return PERCH(vivid);
  if (m == 16) return clamp(b + 2.0*s - 1.0, 0.0, 1.0);
  if (m == 17) return PERCH(pinL);
  if (m == 18) return step(1.0, b + s);
  if (m == 19) return abs(b - s);
  if (m == 20) return b + s - 2.0*b*s;
  if (m == 21) return max(b - s, 0.0);
  if (m == 22) return PERCH(divd);
  if (m == 23) return setLum(setSat(s, satOf(b)), lum(b));
  if (m == 24) return setLum(setSat(b, satOf(s)), lum(b));
  if (m == 25) return setLum(s, lum(b));
  if (m == 26) return setLum(b, lum(s));
  if (m == 27) return 1.0 - b;
  return s;
}
`;
