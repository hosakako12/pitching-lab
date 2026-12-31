import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { PARK } from '../sim/batting';
import { MOUND_RUBBER_Y, STRIKE_ZONE, Y_PLATE } from '../sim/physics';
import { DIGITS_GLSL } from './glslDigits';

/**
 * The ballpark around the bullpen, in the scene's frame (origin at the rear tip of home plate, +x the catcher's right,
 * +y up, -z toward the mound), at its real size: a night game seen from behind the plate out to center field, dark
 * enough for the zone, the ball and the arrows to stand out.
 *
 * Built like a Japanese pro park under the lights: a padded wall with its distances, a lower bowl, a concourse with its
 * ribbon board, an upper deck either side of a tall batter's eye, a line-score board and a video board, and six steel
 * light towers whose banks bloom. Everything that is not lit by the scene's lights is drawn by its own shader, so that
 * the field keeps its look whatever the lights on the players do.
 */

/** Three.js z of the front edge of the pitching rubber. */
export const RUBBER_Z = -MOUND_RUBBER_Y;
/** The mound: an 18 ft circle centred 18 in in front of the rubber, 10 in high, with a flat top around the rubber. */
export const MOUND = { centreZ: RUBBER_Z + 0.46, radius: 2.74, top: 0.254, flat: 0.75 } as const;

/** Height of the ground (m) at a point of the scene. */
export function moundHeight(x: number, z: number): number {
  const r = Math.hypot(x, z - MOUND.centreZ);
  if (r >= MOUND.radius) return 0;
  if (r <= MOUND.flat) return MOUND.top;
  const t = (r - MOUND.flat) / (MOUND.radius - MOUND.flat);
  return MOUND.top * (1 - t * t * (3 - 2 * t));
}

/** Radius of the dirt circle around home plate (26 ft across). */
const HOME_DIRT_R = 3.96;
const HOME_DIRT_Z = -Y_PLATE / 2;
/** Batter's boxes: 4 x 6 ft, 6 in off the plate, centred on its middle. */
const BOX = { inner: STRIKE_ZONE.halfWidth + 0.1524, outer: STRIKE_ZONE.halfWidth + 0.1524 + 1.219, front: HOME_DIRT_Z - 0.914, back: HOME_DIRT_Z + 0.914 };
/** Bases 90 ft apart, and the edge of the infield dirt: 95 ft from the middle of the mound. */
const BASE_M = 27.43;
const INFIELD_R = 28.96;
/** The outfield wall and the warning track in front of it, from the plate. */
const WALL_R = PARK.wallR;
const WALL_H = PARK.wallH;
const TRACK_M = 5;
/** Top of the lower bowl over the outfield: the stands the ball can land in. */
const STANDS_H = PARK.standsH;
/** The wall runs from foul pole to foul pole and a little past them (a cylinder's angle runs from +z). */
const ARC = Math.PI * 0.6;
const ARC_FROM = Math.PI - ARC / 2;
const WALL_LEN = WALL_R * ARC;

/** What rises behind the lower bowl: the concourse with its ribbon board, the upper deck and its rim. */
export const DECKS = {
  concourse: { r: PARK.standsR + PARK.standsDepth + 0.2, lo: STANDS_H, hi: STANDS_H + 1.6 },
  upper: { r0: PARK.standsR + PARK.standsDepth + 0.4, r1: PARK.standsR + PARK.standsDepth + 11, lo: STANDS_H + 1.6, hi: STANDS_H + 7.6 },
  rim: { hi: STANDS_H + 8.4 },
  /** half the angle (rad) left open behind the batter's eye */
  gap: 0.125,
} as const;

/** The batter's eye: a dark screen wide and tall enough to hide everything behind the pitcher from the plate. */
export const EYE = { w: 31, lo: WALL_H - 1, hi: 14.2, z: -WALL_R - 0.6 } as const;

/** The light towers: each bank of lamps (centre, m) and the ground under it; banks are `BANK.w` x `BANK.h`. */
const LAMP_R = 150;
const BANK_Y = 22;
export const BANK = { w: 6.2, h: 3.2 } as const;
export const LIGHT_TOWERS: ReadonlyArray<{ x: number; y: number; z: number }> = [-0.62, -0.36, -0.15, 0.15, 0.36, 0.62].map((a) => ({
  x: LAMP_R * Math.sin(a),
  y: BANK_Y,
  z: -LAMP_R * Math.cos(a),
}));
/** Where the banks are aimed: the infield, from high over the outfield. */
const AIM = new THREE.Vector3(0, 0, -22);

/** The two boards over the outfield, left (line score) and right (video): centre, width and height (m). */
export const BOARDS = [-0.49, 0.49].map((a) => ({ x: 151 * Math.sin(a), y: 22, z: -151 * Math.cos(a), w: 22, h: 10 }));

/** Colour of the night air around the lights. */
const HAZE = new THREE.Color(0.048, 0.054, 0.07);

/** Haze of the night air, the colour of the lights in it: far things sink into it. */
const HAZE_GLSL = /* glsl */ `
  uniform vec3 uHaze;
  vec3 stadiumHaze(vec3 c, vec3 w, float k){
    float d = length(w - cameraPosition);
    return mix(c, uHaze, (1. - exp(-d * d / 36000.)) * k);
  }
`;

const NOISE_GLSL = /* glsl */ `
  float hash(vec2 p){ vec3 q = fract(vec3(p.xyx)*.1031); q += dot(q, q.yzx+33.33); return fract((q.x+q.y)*q.z); }
  float noise(vec2 p){
    vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
    return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y);
  }
`;

const f = (v: number, d = 4) => v.toFixed(d);

const GROUND_GLSL = /* glsl */ `
  uniform vec2 uMound; // centre z, radius
  uniform vec3 uBox;   // inner x, outer x, front z
  uniform float uBoxBack;
  ${NOISE_GLSL}
  // a chalk line of width w along the segment a-b, anti-aliased on screen
  float seg(vec2 p, vec2 a, vec2 b, float w){
    vec2 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba)/dot(ba, ba), 0., 1.);
    float d = length(pa - ba*h);
    float aa = fwidth(d);
    return 1. - smoothstep(w*.5 - aa, w*.5 + aa, d);
  }
  float rectLines(vec2 p, vec2 lo, vec2 hi, float w){
    float c = seg(p, lo, vec2(hi.x, lo.y), w);
    c = max(c, seg(p, vec2(hi.x, lo.y), hi, w));
    c = max(c, seg(p, hi, vec2(lo.x, hi.y), w));
    return max(c, seg(p, vec2(lo.x, hi.y), lo, w));
  }
  float blot(vec2 p, vec2 c, vec2 r){ vec2 d = (p - c) / r; return exp(-dot(d, d)); }
  // the dirt of the field, its cut lines moved out by g (m): around the plate and the mound, the skin of the infield
  // outside its grass, and the warning track
  float dirtAt(vec2 p, float g, float lip){
    float home = length(p - vec2(0., ${f(HOME_DIRT_Z)}));
    float mound = length(p - vec2(0., uMound.x));
    float d = max(1. - smoothstep(${f(HOME_DIRT_R)} + g - lip, ${f(HOME_DIRT_R)} + g + lip, home),
                  1. - smoothstep(uMound.y + g - lip, uMound.y + g + lip, mound));
    // along the first-base and the third-base line, from the plate
    vec2 b = vec2(p.x - p.y, -p.x - p.y) * .70711;
    float lo = min(b.x, b.y), hi = max(b.x, b.y);
    float turf = smoothstep(.9 + g - lip, .9 + g + lip, lo) * (1. - smoothstep(${f(BASE_M - 0.9, 2)} - g - lip, ${f(BASE_M - 0.9, 2)} - g + lip, hi));
    float skin = smoothstep(-.9 - g - lip, -.9 - g + lip, lo) * (1. - smoothstep(${f(INFIELD_R, 2)} + g - lip, ${f(INFIELD_R, 2)} + g + lip, mound));
    d = max(d, skin * (1. - turf));
    return max(d, smoothstep(${f(WALL_R - TRACK_M, 1)} - g - lip, ${f(WALL_R - TRACK_M, 1)} - g + lip, length(p)));
  }
  // V: toward the eye. dirtOut: how much of it is dirt; laid: how the mowed grass leans toward the eye (-1..1)
  vec3 surface(vec2 p, vec3 V, out float dirtOut, out float laid){
    // metres of ground under one pixel: detail finer than that fades to its mean instead of shimmering far out
    float fp = max(length(dFdx(p)), length(dFdy(p)));
    float fine = 1. - smoothstep(.02, .12, fp);
    float mid = 1. - smoothstep(.1, .6, fp);
    float lip = max(.04, fp);
    float dirtMask = dirtAt(p, 0., lip);
    // the lip where the grass stands proud of the clay: its edge, and the shade it throws on the clay
    float wide = max(.06, fp * 1.5);
    float grassLip = clamp(dirtAt(p, .22, wide) - dirtMask, 0., 1.);
    float clayLip = clamp(dirtMask - dirtAt(p, -.16, wide), 0., 1.);

    // --- grass: wide stripes out of the plate across the outfield, a diamond cross-cut on the infield grass
    vec2 b = vec2(p.x - p.y, -p.x - p.y) * .70711;
    float infieldTurf = smoothstep(.9, 1.3, min(b.x, b.y)) * (1. - smoothstep(${f(BASE_M - 1.3, 2)}, ${f(BASE_M - 0.9, 2)}, max(b.x, b.y)));
    float e1 = clamp(fwidth(p.x)/3.2, .004, .25);
    float stripe = smoothstep(.5 - e1, .5 + e1, abs(fract(p.x/3.2 + .25) - .5) * 2.);
    float e2 = clamp(fwidth(p.y)/4.6, .004, .25);
    float crossS = smoothstep(.5 - e2, .5 + e2, abs(fract(p.y/4.6 + .25) - .5) * 2.);
    float e3 = clamp(max(fwidth(b.x), fwidth(b.y))/2.3, .004, .25);
    float ca = smoothstep(.5 - e3, .5 + e3, abs(fract(b.x/2.3 + .25) - .5) * 2.);
    float cb = smoothstep(.5 - e3, .5 + e3, abs(fract(b.y/2.3 + .25) - .5) * 2.);
    float pattern = mix(stripe * .8 + crossS * .2, .5 + (abs(ca - cb) - .5) * .5, infieldTurf);
    // mowed grass is light where its blades lean away from the eye: the stripes turn over when seen from the outfield
    float toward = clamp(V.z / max(length(V.xz), 1e-3), -1., 1.);
    laid = (pattern * 2. - 1.) * toward;
    float n = mix(.5, noise(p*7.), mid) * .5 + mix(.5, noise(p*31.), fine) * .5;
    float tuft = noise(p * .09 + 3.1);
    vec3 grass = vec3(.018, .062, .022) * (.95 + .13*laid + .12*n + .12*(tuft - .5));
    grass = mix(grass, grass * vec3(1.18, 1.03, .82), smoothstep(.55, .9, tuft) * .35);
    grass *= 1. - .2 * grassLip;

    // --- clay: fine and medium grain, grit, raked drag lines, the wet and worn places
    float home = length(p - vec2(0., ${f(HOME_DIRT_Z)}));
    float mound = length(p - vec2(0., uMound.x));
    float grit = mix(.5, hash(floor(p * 160.)), 1. - smoothstep(.003, .012, fp));
    vec3 dirt = vec3(.118, .057, .029) * (.8 + .28*mix(.5, noise(p*13.), mid) + .12*mix(.5, noise(p*61.), fine) + .08*grit);
    float ring = home < ${f(HOME_DIRT_R + 0.3)} ? home : mound;
    float rakeOn = (1. - smoothstep(.006, .022, fp)) * smoothstep(.3, .7, noise(p * 1.7 + 9.));
    dirt *= 1. + .07 * sin(ring * 118. + noise(p * 2.3) * 5.) * rakeOn;
    float wear = max(max(blot(p, vec2(-.18, ${f(RUBBER_Z + 1.55)}), vec2(.5, .75)), blot(p, vec2(.18, ${f(RUBBER_Z + 1.55)}), vec2(.5, .75))),
                     blot(p, vec2(0., ${f(RUBBER_Z + 0.22)}), vec2(.55, .22)));
    wear = max(wear, max(blot(p, vec2(uBox.x + .5, ${f(HOME_DIRT_Z + 0.05)}), vec2(.42, .62)), blot(p, vec2(-uBox.x - .5, ${f(HOME_DIRT_Z + 0.05)}), vec2(.42, .62))));
    wear = max(wear, blot(p, vec2(0., uBoxBack + .95), vec2(.55, .45)));
    dirt = mix(dirt, dirt * vec3(.68, .64, .62) * (.85 + .3 * noise(p * 23.)), wear * .8);
    // at the foot of the bags and of the plate
    float foot = max(max(blot(p, vec2(${f(BASE_M * Math.SQRT1_2, 3)}, ${f(-BASE_M * Math.SQRT1_2, 3)}), vec2(.42)), blot(p, vec2(${f(-BASE_M * Math.SQRT1_2, 3)}, ${f(-BASE_M * Math.SQRT1_2, 3)}), vec2(.42))),
                     max(blot(p, vec2(0., ${f(-BASE_M * Math.SQRT2, 3)}), vec2(.42)), blot(p, vec2(0., ${f(HOME_DIRT_Z)}), vec2(.5, .42))));
    dirt *= 1. - .25 * foot;
    dirt *= 1. - .38 * clayLip;

    vec3 c = mix(grass, dirt, dirtMask);
    // chalk: the batter's boxes, the catcher's box and the foul lines out of the boxes
    float w = .076;
    float chalk = 0.;
    chalk = max(chalk, rectLines(p, vec2(uBox.x, uBox.z), vec2(uBox.y, uBoxBack), w));
    chalk = max(chalk, rectLines(p, vec2(-uBox.y, uBox.z), vec2(-uBox.x, uBoxBack), w));
    chalk = max(chalk, seg(p, vec2(-.546, uBoxBack), vec2(-.546, uBoxBack + 2.44), w));
    chalk = max(chalk, seg(p, vec2(.546, uBoxBack), vec2(.546, uBoxBack + 2.44), w));
    chalk = max(chalk, seg(p, vec2(-.546, uBoxBack + 2.44), vec2(.546, uBoxBack + 2.44), w));
    // foul lines run along the sides of the plate's tip, from the front of each box out to the wall
    chalk = max(chalk, seg(p, vec2(-uBox.z, uBox.z), vec2(${f(WALL_R * Math.SQRT1_2, 2)}, ${f(-WALL_R * Math.SQRT1_2, 2)}), w));
    chalk = max(chalk, seg(p, vec2(uBox.z, uBox.z), vec2(${f(-WALL_R * Math.SQRT1_2, 2)}, ${f(-WALL_R * Math.SQRT1_2, 2)}), w));
    float worn = .55 + .45*noise(p*19.);
    // scuffed where the batter digs in
    worn *= 1. - .6 * wear;
    c = mix(c, vec3(.62, .62, .6), chalk * worn * dirtMask + chalk * (1. - dirtMask));
    dirtOut = dirtMask;
    return c;
  }
`;

function groundMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMound: { value: new THREE.Vector2(MOUND.centreZ, MOUND.radius) },
      uBox: { value: new THREE.Vector3(BOX.inner, BOX.outer, BOX.front) },
      uBoxBack: { value: BOX.back },
      uHaze: { value: HAZE.clone() },
    },
    vertexShader: /* glsl */ `
      varying vec3 vW; varying vec3 vN;
      void main(){
        vec4 w = modelMatrix * vec4(position, 1.);
        vW = w.xyz;
        vN = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vW; varying vec3 vN;
      ${GROUND_GLSL}
      ${HAZE_GLSL}
      void main(){
        vec3 V = normalize(cameraPosition - vW);
        float dirt, laid;
        vec3 c = surface(vW.xz, V, dirt, laid);
        // banks of lights high behind the plate and across the outfield: bright infield pool, crisp outfield readability
        float lit = .64 + .36 * max(dot(vN, normalize(vec3(-.25, 1., -.35))), 0.);
        float pool = exp(-pow(length(vW.xz - vec2(0., -8.)) / 26., 2.));
        float outfield = exp(-pow(length(vW.xz - vec2(0., -74.)) / 64., 2.));
        float light = lit * (.52 + .72 * pool + .22 * outfield);
        c *= light;
        // the sheen of the lights on the blades, seen low across the grass
        float fres = pow(1. - max(dot(vN, V), 0.), 5.);
        c += (1. - dirt) * vec3(.006, .013, .011) * fres * (1. + .6 * laid) * light;
        gl_FragColor = vec4(stadiumHaze(c, vW, .55), 1.);
      }`,
  });
}

/** A radial disc of the mound, raised to its height everywhere. */
function moundGeometry(): THREE.BufferGeometry {
  const rings = 18;
  const segs = 64;
  const pos: number[] = [];
  const idx: number[] = [];
  pos.push(0, moundHeight(0, MOUND.centreZ), MOUND.centreZ);
  for (let r = 1; r <= rings; r++) {
    const rad = (MOUND.radius * r) / rings;
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const x = Math.sin(a) * rad;
      const z = MOUND.centreZ + Math.cos(a) * rad;
      pos.push(x, moundHeight(x, z), z);
    }
  }
  for (let s = 0; s < segs; s++) idx.push(0, 1 + s, 1 + ((s + 1) % segs));
  for (let r = 1; r < rings; r++) {
    const a0 = 1 + (r - 1) * segs;
    const b0 = 1 + r * segs;
    for (let s = 0; s < segs; s++) {
      const s1 = (s + 1) % segs;
      idx.push(a0 + s, b0 + s, b0 + s1, a0 + s, b0 + s1, a0 + s1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const WORLD_VERT = /* glsl */ `
  varying vec2 vUv; varying vec3 vW;
  void main(){
    vUv = uv;
    vec4 w = modelMatrix * vec4(position, 1.);
    vW = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }`;

const hazed = (fragmentShader: string, extra: Record<string, THREE.IUniform> = {}, opts: THREE.ShaderMaterialParameters = {}) =>
  new THREE.ShaderMaterial({
    uniforms: { uHaze: { value: HAZE.clone() }, ...extra },
    vertexShader: WORLD_VERT,
    fragmentShader,
    ...opts,
  });

/** The padded outfield wall: pads with bevelled seams, its distances in metres, the yellow home-run rail on top. */
function wallMaterial(): THREE.ShaderMaterial {
  // a foul pole stands 45° off centre: its place along the wall from either end
  const pole = WALL_R * (Math.PI * 0.75 - ARC_FROM);
  return hazed(/* glsl */ `
    varying vec2 vUv; varying vec3 vW;
    ${NOISE_GLSL}
    ${DIGITS_GLSL}
    ${HAZE_GLSL}
    void main(){
      // metres along the wall from the left-field end: the wall's own u runs from right field, as seen from the plate
      float s = (1. - vUv.x) * ${f(WALL_LEN, 3)};
      float y = vUv.y * ${f(WALL_H, 3)};
      float fs = fwidth(s);
      // pads 1.52 m wide in two rows under the rail: each one a cushion, rounded off toward its seams
      float u = fract(s / 1.52);
      float aa = fs / 1.52;
      float seam = smoothstep(0., .018 + aa, u) * smoothstep(1., .982 - aa, u);
      float row = y < 1.85 ? y / 1.85 : (y - 1.85) / ${f(WALL_H - 0.22 - 1.85, 3)};
      float cushion = pow(sin(u * 3.14159), .55) * pow(sin(clamp(row, 0., 1.) * 3.14159), .4);
      float hseam = 1. - .65 * (1. - smoothstep(.0, .025 + fwidth(y), abs(y - 1.85)));
      vec3 c = vec3(.012, .04, .029) * (.6 + .3 * cushion) * mix(.32, 1., seam) * hseam;
      // the bevel of each seam catches the banks from above
      c += vec3(.008, .02, .016) * exp(-u * 55.) * smoothstep(.0, .5, row);
      // the vinyl over the foam: a fine grain, gone to its mean far away
      c *= .92 + .16 * mix(.5, noise(vec2(s, y) * 14.), 1. - smoothstep(.01, .06, fs));
      // distances (m): 100 down both lines, 122 to centre, kept dim behind the pitcher
      float dh = 1.05;
      float mark = number7((vec2(s - ${f(WALL_LEN / 2, 3)}, y - 1.15)) / dh + vec2(1.1, 0.), 122, 3) * .2;
      mark = max(mark, number7((vec2(s - ${f(pole + 4.5, 3)}, y - 1.15)) / dh + vec2(1.1, 0.), 100, 3) * .62);
      mark = max(mark, number7((vec2(s - ${f(WALL_LEN - pole - 4.5, 3)}, y - 1.15)) / dh + vec2(1.1, 0.), 100, 3) * .62);
      c = mix(c, vec3(.5, .49, .43), mark);
      // dark kick plate at the foot, the yellow rail on top with a sheen along its rounded edge
      c *= mix(.5, 1., smoothstep(.0, .16, y));
      float rail = smoothstep(${f(WALL_H - 0.22, 3)}, ${f(WALL_H - 0.2, 3)}, y);
      vec3 yellow = vec3(.44, .33, .05) * (.85 + .3 * smoothstep(${f(WALL_H - 0.2, 3)}, ${f(WALL_H - 0.04, 3)}, y));
      yellow += vec3(.3, .25, .1) * exp(-pow((y - ${f(WALL_H - 0.06, 3)}) / .025, 2.));
      c = mix(c, yellow, rail);
      gl_FragColor = vec4(stadiumHaze(c, vW, .6), 1.);
    }`, {}, { side: THREE.DoubleSide });
}

/**
 * A bowl of seats and its crowd, in world terms so that both decks share it: rows of seats, cheering sections in the
 * home colours down the right and the visitors' down the left, aisles, and the night air over the far rows.
 */
function standsMaterial(lo: number, hi: number, rows: number, tier: number): THREE.ShaderMaterial {
  return hazed(/* glsl */ `
    varying vec2 vUv; varying vec3 vW;
    uniform float uLo, uHi, uRows, uTier;
    ${NOISE_GLSL}
    ${HAZE_GLSL}
    void main(){
      float ang = atan(vW.x, -vW.z);
      float s = ang * 130.;
      float t = clamp((vW.y - uLo) / (uHi - uLo), 0., 1.);
      vec2 cell = vec2(s / .55, t * uRows);
      vec2 id = floor(cell);
      // a seat a few pixels wide is a seat; smaller, it is the colour of the crowd
      float seatOn = 1. - smoothstep(.35, .9, fwidth(cell.x));
      float rowOn = 1. - smoothstep(.25, .7, fwidth(cell.y));
      float row = mix(.62, smoothstep(.0, .2, fract(cell.y)) * smoothstep(1., .75, fract(cell.y)), rowOn);
      float h = hash(id + uTier * 17.);
      float home = smoothstep(.18, .42, ang), away = smoothstep(.18, .42, -ang);
      float group = noise(vec2(s / 9., t * 2. + uTier * 5.));
      vec3 shirt = mix(vec3(.11, .1, .09), vec3(.2, .16, .12), hash(id + 3.)) + .1 * vec3(hash(id + 5.), hash(id + 7.), hash(id + 11.));
      shirt = mix(shirt, vec3(.44, .04, .06) * (.7 + .6 * hash(id + 13.)), home * step(.22, hash(id + 17.)));
      shirt = mix(shirt, vec3(.05, .09, .3) * (.7 + .6 * hash(id + 19.)), away * step(.28, hash(id + 23.)));
      shirt = mix(shirt, vec3(.52, .52, .5), step(.94, hash(id + 29.)));
      float taken = step(.3 - .25 * group, h);
      vec3 person = mix(vec3(.02, .03, .055), shirt, taken);
      vec3 mean = mix(vec3(.12, .1, .1), mix(vec3(.3, .05, .07), vec3(.06, .09, .24), away), max(home, away) * .7);
      person = mix(mean * .9, person, seatOn);
      vec3 c = mix(vec3(.004, .006, .01), person * .24, row);
      // aisles of steps every 24 m
      float da = abs(fract(s / 24. + .5) - .5) * 24.;
      c = mix(c, vec3(.016, .018, .022) * (.8 + .4 * step(.5, fract(cell.y * 2.))), 1. - smoothstep(.45, .75, da));
      // the front rows are in the light of the banks, the back ones in the dark
      c *= .75 + .45 * (1. - t);
      c = mix(c, vec3(.028, .032, .04), smoothstep(.955, .975, t));
      gl_FragColor = vec4(stadiumHaze(c, vW, .7 + .25 * uTier), 1.);
    }`, { uLo: { value: lo }, uHi: { value: hi }, uRows: { value: rows }, uTier: { value: tier } }, { side: THREE.DoubleSide });
}

/** The front of the concourse between the decks: a ribbon board, and the warm light of the walkway under it. */
function fasciaMaterial(): THREE.ShaderMaterial {
  const { lo, hi } = DECKS.concourse;
  return hazed(/* glsl */ `
    varying vec2 vUv; varying vec3 vW;
    ${NOISE_GLSL}
    ${HAZE_GLSL}
    void main(){
      float ang = atan(vW.x, -vW.z);
      float s = ang * 134.;
      float t = (vW.y - ${f(lo, 2)}) / ${f(hi - lo, 2)};
      vec3 c = vec3(.011, .012, .015) * (.8 + .3 * noise(vec2(s, t) * 3.));
      // the ribbon: blocks in the two teams' colours, lines of light text on them, made of LED pixels
      float rib = smoothstep(.3, .33, t) * (1. - smoothstep(.73, .76, t));
      float block = fract(s / 22.);
      vec3 led = block < .5 ? vec3(.5, .05, .08) : vec3(.05, .12, .46);
      led *= .75 + .25 * smoothstep(.36, .7, t);
      vec2 g = vec2(s * 3.2, (t - .33) * 16.);
      float text = step(.5, hash(floor(g))) * step(.4, t) * step(t, .66) * step(.08, fract(block * 2.)) * step(fract(block * 2.), .62);
      led = mix(led, vec3(.78, .76, .68), text * .85);
      float pix = mix(.85, .7 + .3 * smoothstep(.5, .2, length(fract(vec2(s * 10., t * 26.)) - .5)), 1. - smoothstep(.1, .3, fwidth(s * 10.)));
      c = mix(c, led * .52 * pix, rib * smoothstep(${f(DECKS.gap, 3)}, ${f(DECKS.gap + 0.08, 3)}, abs(ang)));
      // warm light of the concourse spilling under the board, the rail of the upper deck over it
      c += vec3(.14, .08, .035) * exp(-pow((t - .12) / .09, 2.)) * .55;
      c = mix(c, vec3(.03, .033, .04), smoothstep(.92, .95, t));
      gl_FragColor = vec4(stadiumHaze(c, vW, .75), 1.);
    }`, {}, { side: THREE.DoubleSide });
}

/** The batter's eye: dark evergreen louvres, as dark as the night behind it, so that nothing is brighter than the ball. */
function eyeMaterial(): THREE.ShaderMaterial {
  const h = EYE.hi - EYE.lo;
  return hazed(/* glsl */ `
    varying vec2 vUv; varying vec3 vW;
    ${NOISE_GLSL}
    ${HAZE_GLSL}
    void main(){
      float s = vUv.x * ${f(EYE.w, 2)};
      float y = vUv.y * ${f(h, 2)};
      float fy = fwidth(y);
      // horizontal slats in panels 3.1 m wide; their relief fades out when it gets finer than a pixel
      float slat = fract(y / .24);
      float relief = 1. - smoothstep(.02, .08, fy);
      float lou = mix(.88, .74 + .26 * smoothstep(.0, .3, slat) * smoothstep(1., .62, slat), relief);
      float panel = fract(s / 3.1);
      float pa = fwidth(s) / 3.1;
      float pseam = smoothstep(0., .01 + pa, panel) * smoothstep(1., .99 - pa, panel);
      vec3 c = vec3(.0042, .0105, .009) * lou * mix(.6, 1., pseam);
      c *= .9 + .18 * noise(vec2(s * .7, y * .45));
      gl_FragColor = vec4(stadiumHaze(c, vW, .22), 1.);
    }`);
}

/** The boards over the outfield: the line score in left-centre, the video board in right-centre. */
function boardMaterial(): THREE.ShaderMaterial {
  return hazed(/* glsl */ `
    varying vec2 vUv; varying vec3 vW;
    ${NOISE_GLSL}
    ${DIGITS_GLSL}
    ${HAZE_GLSL}
    float box(vec2 p, vec2 lo, vec2 hi){
      vec2 a = fwidth(p);
      vec2 s = smoothstep(lo - a, lo + a, p) * (1. - smoothstep(hi - a, hi + a, p));
      return s.x * s.y;
    }
    void main(){
      vec2 p = vUv * vec2(22., 10.);
      vec3 c = vec3(.006, .007, .011);
      vec3 amber = vec3(1., .62, .16);
      if (vW.x < 0.) {
        // the line score: innings 1 to 9 over two rows of the teams, then the runs, hits and errors
        for (int i = 0; i < 9; i++) {
          float x0 = 5.2 + float(i) * 1.32;
          c = mix(c, amber * .75, number7((p - vec2(x0 + .3, 7.75)) / .95, i + 1, 1));
          for (int r = 0; r < 2; r++) {
            float y0 = r == 0 ? 4.9 : 2.1;
            c = mix(c, vec3(.03, .035, .05), box(p, vec2(x0 + .12, y0), vec2(x0 + 1.12, y0 + 1.6)));
            c = mix(c, amber * .32, box(p, vec2(x0 + .4, y0 + .72), vec2(x0 + .84, y0 + .88)));
          }
        }
        for (int k = 0; k < 3; k++) {
          float x0 = 17.3 + float(k) * 1.45;
          for (int r = 0; r < 2; r++) {
            float y0 = r == 0 ? 4.9 : 2.1;
            c = mix(c, vec3(.05, .05, .07), box(p, vec2(x0, y0), vec2(x0 + 1.2, y0 + 1.6)));
          }
          c = mix(c, vec3(.75), box(p, vec2(x0 + .2, 7.9), vec2(x0 + 1., 8.6)) * .6);
        }
        // the teams: their colours and the bars of their names
        c = mix(c, vec3(.05, .09, .32), box(p, vec2(.6, 4.9), vec2(4.7, 6.5)));
        c = mix(c, vec3(.42, .04, .07), box(p, vec2(.6, 2.1), vec2(4.7, 3.7)));
        c = mix(c, vec3(.85, .84, .8), (box(p, vec2(1., 5.45), vec2(4.2, 5.95)) + box(p, vec2(1., 2.65), vec2(4.2, 3.15))) * .85);
      } else {
        // the video board: a deep blue picture with a ball in it, and the ribbon of the club under it
        vec2 q = p - vec2(11., 5.6);
        c = mix(vec3(.03, .05, .16), vec3(.12, .03, .14), vUv.x) * (.75 + .5 * exp(-dot(q, q) / 30.));
        float ball = 1. - smoothstep(2.45, 2.55, length(q));
        float seam = (1. - smoothstep(.06, .14, abs(length(q - vec2(-3.4, 0.)) - 2.6))) + (1. - smoothstep(.06, .14, abs(length(q - vec2(3.4, 0.)) - 2.6)));
        c = mix(c, mix(vec3(.82, .8, .76), vec3(.7, .08, .08), clamp(seam, 0., 1.)), ball);
        c = mix(c, vec3(.5, .05, .08), box(p, vec2(.4, .5), vec2(21.6, 2.3)));
        vec2 g = vec2(p.x * 2.2, (p.y - .8) * 4.);
        c = mix(c, vec3(.85), step(.5, hash(floor(g))) * box(p, vec2(5., .85), vec2(17., 1.95)) * .8);
      }
      // LED pixels, the steel frame around them
      float pix = mix(.82, .65 + .35 * smoothstep(.5, .15, length(fract(p * 7.) - .5)), 1. - smoothstep(.15, .4, fwidth(p.x * 7.)));
      c *= pix;
      float frame = 1. - box(p, vec2(.25), vec2(21.75, 9.75));
      c = mix(c, vec3(.02, .022, .028), frame);
      gl_FragColor = vec4(stadiumHaze(c, vW, .55), 1.);
    }`);
}

/** A bank of floodlights: rows of bulbs in their reflectors, far brighter than white, so that they bloom. */
function lampMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      ${NOISE_GLSL}
      void main(){
        vec2 grid = vUv * vec2(8., 4.);
        vec2 id = floor(grid);
        vec2 q = fract(grid) - .5;
        float r = length(q);
        float k = .88 + .2 * hash(id);
        float bulb = 1. - smoothstep(.12, .3, r);
        float reflector = smoothstep(.22, .34, r) * (1. - smoothstep(.38, .46, r));
        vec3 c = vec3(.018, .02, .026);
        c += vec3(.12, .13, .15) * reflector;
        c += mix(vec3(2.9, 2.8, 2.5), vec3(2.6, 2.75, 3.), hash(id + 7.)) * bulb * k;
        // the steel frame of the bank
        vec2 e = min(vUv, 1. - vUv) * vec2(${f(BANK.w, 2)}, ${f(BANK.h, 2)});
        c = mix(vec3(.03, .033, .04), c, smoothstep(.1, .16, min(e.x, e.y)));
        gl_FragColor = vec4(c, 1.);
      }`,
  });
}

/** The haze that hangs around a bank of floodlights. */
function hazeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: 'varying vec2 q; void main(){ q = uv*2.-1.; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader:
      'varying vec2 q; void main(){ float f = max(0., 1. - dot(q, q)); gl_FragColor = vec4(vec3(.075, .082, .1)*f*f*f, 1.); }',
  });
}

/** The light of a bank in the haze: a faint cone out of it, strongest at the lamps, soft at its sides. */
function shaftMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      varying float vAlong; varying vec3 vN; varying vec3 vV;
      void main(){
        vAlong = uv.y;
        vec4 mv = modelViewMatrix * vec4(position, 1.);
        vN = normalize(normalMatrix * normal);
        vV = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying float vAlong; varying vec3 vN; varying vec3 vV;
      void main(){
        float facing = pow(abs(dot(normalize(vN), normalize(vV))), 2.);
        float a = pow(vAlong, 3.) * (1. - smoothstep(.97, 1., vAlong));
        gl_FragColor = vec4(vec3(.02, .022, .027) * a * facing, 1.);
      }`,
  });
}

/** Night sky: deep blue at the zenith, the glow of the lights over the park low down. */
function skyMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: /* glsl */ `
      varying vec3 vD;
      ${NOISE_GLSL}
      void main(){
        float h = clamp(vD.y, -0.2, 1.);
        vec3 c = mix(vec3(.05, .07, .12), vec3(.004, .006, .016), smoothstep(.0, .45, h));
        c += vec3(.05, .045, .035) * exp(-abs(h) * 18.);
        // the dome of light over the park, strongest over the outfield, and thin cloud lit from under
        c += vec3(.03, .03, .036) * exp(-max(h, 0.) * 7.) * smoothstep(-.2, .8, -vD.z);
        vec2 sp = vD.xz / max(h + .15, .05);
        c *= .92 + .16 * noise(sp * 1.3 + 4.) * (1. - smoothstep(.1, .6, h));
        gl_FragColor = vec4(c, 1.);
      }`,
  });
}

/** Canvas of a base: off-white duck, its weave, and the stitched seam round its edge. A texture of numbers, no page needed. */
function bagTexture(): THREE.DataTexture {
  const n = 64;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = (y * n + x) * 4;
      const weave = ((x + y) & 1 ? 6 : -4) + ((x * 7 + y * 13) % 5) - 2;
      const edge = Math.min(x, y, n - 1 - x, n - 1 - y);
      const stitch = edge === 4 && ((x + y) >> 1) % 2 === 0 ? -70 : edge === 3 || edge === 5 ? -14 : 0;
      const grime = edge < 3 ? -26 : 0;
      const v = Math.max(0, Math.min(255, 232 + weave + stitch + grime));
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = Math.max(0, v - 8);
      data[i + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

/** A thin steel member from a to b. */
function strut(a: THREE.Vector3, b: THREE.Vector3, r: number): THREE.BufferGeometry {
  const len = a.distanceTo(b);
  const g = new THREE.CylinderGeometry(r, r, len, 6, 1, true);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  return g.applyMatrix4(new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1)));
}

/** A box placed by a matrix, with a local offset. */
function boxAt(w: number, h: number, d: number, m: THREE.Matrix4, x = 0, y = 0, z = 0): THREE.BufferGeometry {
  return new THREE.BoxGeometry(w, h, d).translate(x, y, z).applyMatrix4(m);
}

/** The pose of a bank of lamps: at its place, facing the infield. */
function bankPose(p: { x: number; y: number; z: number }): THREE.Matrix4 {
  const o = new THREE.Object3D();
  o.position.set(p.x, p.y, p.z);
  o.lookAt(AIM);
  o.updateMatrix();
  return o.matrix.clone();
}

/** Every steel member of the park in one shape: the towers, the frame of the batter's eye and the legs of the boards. */
function steelGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const v = new THREE.Vector3();
  for (const t of LIGHT_TOWERS) {
    const m = bankPose(t);
    // the head frame behind the bank, the catwalk under it and its rail
    parts.push(boxAt(BANK.w + 0.5, BANK.h + 0.5, 0.35, m, 0, 0, -0.25));
    parts.push(boxAt(BANK.w + 0.8, 0.12, 1.1, m, 0, -BANK.h / 2 - 0.4, 0.45));
    parts.push(boxAt(BANK.w + 0.8, 0.07, 0.07, m, 0, -BANK.h / 2 + 0.6, 0.95));
    // the column: straight down from behind the frame to the ground, tapering up
    const back = new THREE.Vector3(t.x, 0, t.z).normalize();
    const foot = new THREE.Vector3(t.x, 0, t.z).addScaledVector(back, 1.1);
    const top = foot.clone().setY(t.y - BANK.h / 2 + 0.1);
    const column = new THREE.CylinderGeometry(0.34, 0.62, top.y, 10, 1, false);
    parts.push(column.translate(foot.x, top.y / 2, foot.z));
    // two braces from the column out to the lower corners of the frame
    for (const sx of [-1, 1]) {
      v.set((sx * (BANK.w + 0.4)) / 2, -BANK.h / 2 - 0.2, -0.3).applyMatrix4(m);
      parts.push(strut(new THREE.Vector3(foot.x, top.y - 5.5, foot.z), v.clone(), 0.12));
    }
  }
  // the coping of the batter's eye: a cap along its top and a post up each side
  const eyeH = EYE.hi - EYE.lo;
  parts.push(new THREE.BoxGeometry(EYE.w + 0.8, 0.5, 0.9).translate(0, EYE.hi + 0.2, EYE.z));
  for (const sx of [-1, 1]) parts.push(new THREE.BoxGeometry(0.45, eyeH, 0.8).translate((sx * (EYE.w + 0.35)) / 2, EYE.lo + eyeH / 2, EYE.z));
  // the boards: a box behind the face, and two legs to the ground
  for (const b of BOARDS) {
    const o = new THREE.Object3D();
    o.position.set(b.x, b.y, b.z);
    o.lookAt(0, b.y, 0);
    o.updateMatrix();
    parts.push(boxAt(b.w + 0.6, b.h + 0.6, 0.8, o.matrix, 0, 0, -0.45));
    for (const sx of [-1, 1]) {
      v.set(sx * b.w * 0.3, 0, -0.6).applyMatrix4(o.matrix);
      parts.push(new THREE.BoxGeometry(0.7, v.y, 0.7).translate(v.x, v.y / 2, v.z));
    }
  }
  // every part with the same attributes, so that they merge
  const flat = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  const merged = mergeGeometries(flat);
  for (const g of new Set([...parts, ...flat])) g.dispose();
  return merged;
}

/** One shape made of planes placed by matrices. */
function planes(w: number, h: number, poses: readonly THREE.Matrix4[]): THREE.BufferGeometry {
  const parts = poses.map((m) => new THREE.PlaneGeometry(w, h).applyMatrix4(m));
  const merged = mergeGeometries(parts);
  for (const g of parts) g.dispose();
  return merged;
}

/** An open band of a cylinder between two angles either side of centre field, leaving the gap behind the eye. */
function sideArcs(make: (from: number, length: number) => THREE.BufferGeometry): THREE.BufferGeometry {
  const len = Math.PI - DECKS.gap - ARC_FROM;
  const parts = [make(ARC_FROM, len), make(Math.PI + DECKS.gap, len)];
  const merged = mergeGeometries(parts);
  for (const g of parts) g.dispose();
  return merged;
}

export interface BullpenField {
  group: THREE.Group;
  dispose: () => void;
}

export function createBullpenField(): BullpenField {
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];
  const add = <G extends THREE.BufferGeometry, M extends THREE.Material>(g: G, m: M) => {
    if (!geometries.includes(g)) geometries.push(g);
    if (!materials.includes(m)) materials.push(m);
    const mesh = new THREE.Mesh(g, m);
    group.add(mesh);
    return mesh;
  };

  // ground and mound share one surface
  const ground = groundMaterial();
  const plane = add(new THREE.PlaneGeometry(260, 150, 1, 1), ground);
  plane.rotation.x = -Math.PI / 2;
  plane.position.z = -60;
  plane.renderOrder = -10;
  const mound = add(moundGeometry(), ground);
  mound.position.y = 0.002;
  mound.renderOrder = -9;

  // the rubber and home plate: white rubber in a black bevelled rim; canvas bags on the bases. Lit by the scene's lights.
  const white = new THREE.MeshStandardMaterial({ color: new THREE.Color(0.9, 0.9, 0.88), roughness: 0.62, metalness: 0 });
  const black = new THREE.MeshStandardMaterial({ color: new THREE.Color(0.018, 0.018, 0.02), roughness: 0.78, metalness: 0 });
  const rubber = add(new RoundedBoxGeometry(0.61, 0.05, 0.15, 2, 0.012), white);
  rubber.position.set(0, MOUND.top + 0.012, RUBBER_Z - 0.075);
  const hw = STRIKE_ZONE.halfWidth;
  const pentagon = (e: number) => new THREE.Shape([
    new THREE.Vector2(-hw - e, Y_PLATE + e), new THREE.Vector2(hw + e, Y_PLATE + e), new THREE.Vector2(hw + e, hw - 0.414 * e),
    new THREE.Vector2(0, -1.414 * e), new THREE.Vector2(-hw - e, hw - 0.414 * e),
  ]);
  // the shape is drawn in (x, Statcast y): lay it flat with Statcast y running to -z, its depth up
  const rim = add(new THREE.ExtrudeGeometry(pentagon(0.008), {
    depth: 0.003, bevelEnabled: true, bevelThickness: 0.003, bevelSize: 0.005, bevelSegments: 2,
  }), black);
  rim.rotation.x = -Math.PI / 2;
  rim.position.y = 0.0;
  const plate = add(new THREE.ExtrudeGeometry(pentagon(0), {
    depth: 0.006, bevelEnabled: true, bevelThickness: 0.002, bevelSize: 0.003, bevelSegments: 2,
  }), white);
  plate.rotation.x = -Math.PI / 2;
  plate.position.y = 0.001;

  // the bases, as far as the pitcher leaves them in view
  const canvas = bagTexture();
  textures.push(canvas);
  const bagMat = new THREE.MeshStandardMaterial({ map: canvas, roughness: 0.86, metalness: 0 });
  const bagGeo = new RoundedBoxGeometry(0.38, 0.08, 0.38, 3, 0.022);
  const d = BASE_M * Math.SQRT1_2;
  for (const [x, z] of [[d, -d], [0, -2 * d], [-d, -d]]) {
    const base = add(bagGeo, bagMat);
    base.position.set(x, 0.038, z);
    base.rotation.y = Math.PI / 4;
  }

  // the outfield wall and the lower bowl over it, from foul pole to foul pole
  const wall = add(new THREE.CylinderGeometry(WALL_R, WALL_R, WALL_H, 128, 1, true, ARC_FROM, ARC), wallMaterial());
  wall.position.y = WALL_H / 2;
  const deckH = STANDS_H - WALL_H;
  const deck = add(new THREE.CylinderGeometry(PARK.standsR + PARK.standsDepth, PARK.standsR, deckH, 96, 1, true, ARC_FROM, ARC),
    standsMaterial(WALL_H, STANDS_H, 9, 0));
  deck.position.y = WALL_H + deckH / 2;
  // the concourse with its ribbon board, the upper deck and the dark rim over it: either side of centre field
  const { concourse: cc, upper: up } = DECKS;
  const band = add(sideArcs((a, l) => new THREE.CylinderGeometry(cc.r, cc.r, cc.hi - cc.lo, 48, 1, true, a, l).translate(0, (cc.lo + cc.hi) / 2, 0)), fasciaMaterial());
  band.renderOrder = -6;
  add(sideArcs((a, l) => new THREE.CylinderGeometry(up.r1, up.r0, up.hi - up.lo, 48, 1, true, a, l).translate(0, (up.lo + up.hi) / 2, 0)),
    standsMaterial(up.lo, up.hi, 12, 1));
  const rimMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.013, 0.015, 0.02), side: THREE.DoubleSide });
  add(sideArcs((a, l) => new THREE.CylinderGeometry(up.r1 + 0.1, up.r1 + 0.1, DECKS.rim.hi - up.hi, 48, 1, true, a, l).translate(0, (up.hi + DECKS.rim.hi) / 2, 0)), rimMat);

  // the batter's eye: nothing but dark behind the pitcher and the ball
  const eye = add(new THREE.PlaneGeometry(EYE.w, EYE.hi - EYE.lo), eyeMaterial());
  eye.position.set(0, (EYE.lo + EYE.hi) / 2, EYE.z);

  // the boards over the outfield, turned to the plate
  const boards = add(planes(1, 1, BOARDS.map((b) => {
    const o = new THREE.Object3D();
    o.position.set(b.x, b.y, b.z);
    o.lookAt(0, b.y, 0);
    o.scale.set(b.w, b.h, 1);
    o.updateMatrix();
    return o.matrix.clone();
  })), boardMaterial());
  boards.renderOrder = -6;

  // foul poles at the left- and right-field corners so deep home runs read clearly
  const poleMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.88, 0.72, 0.14) });
  const poleH = 18;
  const poleGeo = new THREE.CylinderGeometry(0.14, 0.14, poleH, 10);
  const corner = WALL_R * Math.SQRT1_2;
  for (const sx of [-1, 1]) {
    const pole = add(poleGeo, poleMat);
    pole.position.set(sx * corner, poleH / 2, -corner);
  }

  // the light towers: steel up from behind the stands to each bank, the banks, their haze and the light they throw
  const steel = new THREE.MeshStandardMaterial({ color: new THREE.Color(0.075, 0.082, 0.095), roughness: 0.52, metalness: 0.6 });
  add(steelGeometry(), steel);
  const poses = LIGHT_TOWERS.map(bankPose);
  add(planes(BANK.w, BANK.h, poses), lampMaterial());
  const glow = add(planes(40, 30, LIGHT_TOWERS.map((t) => new THREE.Matrix4().makeTranslation(t.x, t.y, t.z + 0.8))), hazeMaterial());
  glow.renderOrder = -8;
  const shafts = LIGHT_TOWERS.map((t) => {
    const from = new THREE.Vector3(t.x, t.y - 0.6, t.z);
    // aimed down at the outfield grass on its own side, never across the line from the plate to the batter's eye
    const to = new THREE.Vector3(t.x * 0.84, 0, t.z * 0.55);
    const len = from.distanceTo(to);
    const g = new THREE.CylinderGeometry(3.4, 15, len, 24, 1, true);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), from.clone().sub(to).normalize());
    return g.applyMatrix4(new THREE.Matrix4().compose(from.clone().add(to).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1)));
  });
  const shaftGeo = mergeGeometries(shafts);
  for (const g of shafts) g.dispose();
  const shaft = add(shaftGeo, shaftMaterial());
  shaft.renderOrder = -7;

  const sky = add(new THREE.SphereGeometry(260, 32, 16), skyMaterial());
  sky.renderOrder = -20;

  return {
    group,
    dispose: () => {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      for (const t of textures) t.dispose();
    },
  };
}
