/**
 * Seven-segment figures drawn in a fragment shader: the distances on the outfield wall, the line score, the metres along
 * the floor of the trajectory lab. Anti-aliased on screen, no texture.
 *
 * `digit7(p, n)`: one figure in a cell 0.6 wide and 1 tall (p in cell units, y up), coverage 0..1.
 * `number7(p, v, count)`: `count` figures of `v`, the first one at the origin, 0.8 apart.
 */
export const DIGITS_GLSL = /* glsl */ `
  float segBox(vec2 p, vec2 c, vec2 h){
    vec2 d = abs(p - c) - h;
    float s = length(max(d, 0.)) + min(max(d.x, d.y), 0.);
    float aa = max(fwidth(s), 1e-4);
    return 1. - smoothstep(-aa, aa, s);
  }
  float digit7(vec2 p, int n){
    if (p.x < -.05 || p.x > .65 || p.y < -.05 || p.y > 1.05) return 0.;
    int bits = n == 0 ? 63 : n == 1 ? 6 : n == 2 ? 91 : n == 3 ? 79 : n == 4 ? 102 : n == 5 ? 109 : n == 6 ? 125 : n == 7 ? 7 : n == 8 ? 127 : 111;
    float c = 0.;
    vec2 hz = vec2(.22, .055), vt = vec2(.055, .19);
    if ((bits & 1) != 0) c = max(c, segBox(p, vec2(.3, .945), hz));
    if ((bits & 2) != 0) c = max(c, segBox(p, vec2(.545, .725), vt));
    if ((bits & 4) != 0) c = max(c, segBox(p, vec2(.545, .275), vt));
    if ((bits & 8) != 0) c = max(c, segBox(p, vec2(.3, .055), hz));
    if ((bits & 16) != 0) c = max(c, segBox(p, vec2(.055, .275), vt));
    if ((bits & 32) != 0) c = max(c, segBox(p, vec2(.055, .725), vt));
    if ((bits & 64) != 0) c = max(c, segBox(p, vec2(.3, .5), hz));
    return c;
  }
  float number7(vec2 p, int v, int count){
    float c = 0.;
    int div = 1;
    for (int i = 1; i < 4; i++) if (i < count) div *= 10;
    for (int i = 0; i < 4; i++) {
      if (i >= count) break;
      c = max(c, digit7(p - vec2(float(i) * .8, 0.), (v / div) % 10));
      div = max(1, div / 10);
    }
    return c;
  }
`;
