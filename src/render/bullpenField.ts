import * as THREE from 'three';
import { PARK } from '../sim/batting';
import { MOUND_RUBBER_Y, STRIKE_ZONE, Y_PLATE } from '../sim/physics';

/**
 * The ballpark around the bullpen, in the scene's frame (origin at the rear tip of home plate, +x the catcher's right,
 * +y up, -z toward the mound), at its real size: a night game seen from behind the plate out to center field, dark
 * enough for the zone, the ball and the arrows to stand out.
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
/** Top of the stands over the outfield: low enough for a strip of night sky above them. */
const STANDS_H = PARK.standsH;

const GROUND_GLSL = /* glsl */ `
  uniform vec2 uMound; // centre z, radius
  uniform vec3 uBox;   // inner x, outer x, front z
  uniform float uBoxBack;
  float hash(vec2 p){ vec3 q = fract(vec3(p.xyx)*.1031); q += dot(q, q.yzx+33.33); return fract((q.x+q.y)*q.z); }
  float noise(vec2 p){
    vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
    return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y);
  }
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
  vec3 surface(vec2 p){
    // metres of ground under one pixel: detail finer than that fades to its mean instead of shimmering far out
    float fp = max(length(dFdx(p)), length(dFdy(p)));
    float fine = 1. - smoothstep(.02, .12, fp);
    float mid = 1. - smoothstep(.1, .6, fp);
    // mowed grass: stripes that run out from the plate, crossed faintly the other way
    float edge = clamp(fwidth(p.x)/3.2, .004, .25);
    float saw = abs(fract(p.x/3.2 + .25) - .5) * 2.;
    float stripe = smoothstep(.5 - edge, .5 + edge, saw);
    float cross = mix(.5, step(.5, fract(p.y/4.6)), 1. - smoothstep(.3, 1.4, fp));
    float n = mix(.5, noise(p*7.), mid) * .5 + mix(.5, noise(p*31.), fine) * .5;
    vec3 grass = vec3(.018, .062, .022) * (.84 + .2*stripe + .05*cross + .12*n);
    // dirt: around the plate and the mound, the skin of the infield outside its grass, and the warning track
    float home = length(p - vec2(0., ${HOME_DIRT_Z.toFixed(4)}));
    float mound = length(p - vec2(0., uMound.x));
    float dirtMask = max(1. - smoothstep(${(HOME_DIRT_R - 0.05).toFixed(3)}, ${(HOME_DIRT_R + 0.05).toFixed(3)}, home),
                         1. - smoothstep(uMound.y - .05, uMound.y + .05, mound));
    // along the first-base and the third-base line, from the plate
    vec2 b = vec2(p.x - p.y, -p.x - p.y) * .70711;
    float lip = max(.05, fp);
    float lo = min(b.x, b.y), hi = max(b.x, b.y);
    float turf = smoothstep(.9 - lip, .9 + lip, lo) * (1. - smoothstep(${(BASE_M - 0.9).toFixed(2)} - lip, ${(BASE_M - 0.9).toFixed(2)} + lip, hi));
    float skin = smoothstep(-.9 - lip, -.9 + lip, lo) * (1. - smoothstep(${INFIELD_R.toFixed(2)} - lip, ${INFIELD_R.toFixed(2)} + lip, mound));
    dirtMask = max(dirtMask, skin * (1. - turf));
    dirtMask = max(dirtMask, smoothstep(${(WALL_R - TRACK_M).toFixed(1)} - lip, ${(WALL_R - TRACK_M).toFixed(1)} + lip, length(p)));
    vec3 dirt = vec3(.115, .056, .028) * (.82 + .3*mix(.5, noise(p*13.), mid) + .1*mix(.5, noise(p*61.), fine));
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
    chalk = max(chalk, seg(p, vec2(-uBox.z, uBox.z), vec2(${(WALL_R * Math.SQRT1_2).toFixed(2)}, ${(-WALL_R * Math.SQRT1_2).toFixed(2)}), w));
    chalk = max(chalk, seg(p, vec2(uBox.z, uBox.z), vec2(${(-WALL_R * Math.SQRT1_2).toFixed(2)}, ${(-WALL_R * Math.SQRT1_2).toFixed(2)}), w));
    float worn = .55 + .45*noise(p*19.);
    c = mix(c, vec3(.62, .62, .6), chalk * worn * dirtMask + chalk * (1. - dirtMask));
    return c;
  }
`;

function groundMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMound: { value: new THREE.Vector2(MOUND.centreZ, MOUND.radius) },
      uBox: { value: new THREE.Vector3(BOX.inner, BOX.outer, BOX.front) },
      uBoxBack: { value: BOX.back },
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
      void main(){
        vec3 c = surface(vW.xz);
        // banks of lights high behind the plate and across the outfield: bright infield pool, crisp outfield readability
        float lit = .64 + .36 * max(dot(vN, normalize(vec3(-.25, 1., -.35))), 0.);
        float pool = exp(-pow(length(vW.xz - vec2(0., -8.)) / 26., 2.));
        float outfield = exp(-pow(length(vW.xz - vec2(0., -74.)) / 64., 2.));
        c *= lit * (.52 + .72 * pool + .22 * outfield);
        gl_FragColor = vec4(c, 1.);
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

/** The padded outfield wall. */
function wallMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      void main(){
        // padded panels with seams, crisp yellow home-run line on top and a dark kick plate
        float panel = fract(vUv.x * 60.);
        float seam = smoothstep(.0, .06, panel) * smoothstep(1., .94, panel);
        vec3 c = vec3(.009, .034, .024) * (.72 + .28*seam);
        c *= .78 + .32*smoothstep(.0, .9, vUv.y);
        c = mix(c, vec3(.42, .32, .05), smoothstep(.92, .955, vUv.y));
        c *= mix(.6, 1., smoothstep(.0, .07, vUv.y));
        gl_FragColor = vec4(c, 1.);
      }`,
  });
}

function standsMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      float hash(vec2 p){ vec3 q = fract(vec3(p.xyx)*.1031); q += dot(q, q.yzx+33.33); return fract((q.x+q.y)*q.z); }
      void main(){
        // rows of seats and a crowd: specks of shirts in the dark
        vec2 cell = vec2(vUv.x * 420., vUv.y * 9.);
        float row = smoothstep(.0, .2, fract(cell.y)) * smoothstep(1., .75, fract(cell.y));
        float h = hash(floor(cell));
        vec3 shirt = mix(vec3(.05, .05, .06), vec3(.16, .1, .07) + .12*vec3(hash(floor(cell)+3.), hash(floor(cell)+7.), hash(floor(cell)+11.)), step(.35, h));
        // kept dim: the ball and the pitcher are seen against them
        vec3 c = mix(vec3(.006, .008, .012), shirt * .26, row);
        c = mix(c, vec3(.016, .02, .03), smoothstep(.93, .95, vUv.y));
        gl_FragColor = vec4(c, 1.);
      }`,
  });
}

/** A bank of floodlights: rows of bulbs brighter than white, so that they bloom. */
function lampMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      void main(){
        vec2 q = fract(vUv * vec2(6., 3.)) - .5;
        float bulb = 1. - smoothstep(.2, .46, length(q));
        gl_FragColor = vec4(vec3(.02, .022, .028) + vec3(2.6, 2.5, 2.25) * bulb, 1.);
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

/** Night sky: deep blue at the zenith, the haze of the lights at the horizon. */
function skyMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: /* glsl */ `
      varying vec3 vD;
      void main(){
        float h = clamp(vD.y, -0.2, 1.);
        vec3 c = mix(vec3(.05, .07, .12), vec3(.004, .006, .016), smoothstep(.0, .45, h));
        c += vec3(.05, .045, .035) * exp(-abs(h) * 18.);
        gl_FragColor = vec4(c, 1.);
      }`,
  });
}

export interface BullpenField {
  group: THREE.Group;
  dispose: () => void;
}

export function createBullpenField(): BullpenField {
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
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

  // the rubber, and home plate
  const white = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.78, 0.78, 0.76) });
  const rubber = add(new THREE.BoxGeometry(0.61, 0.03, 0.15), white);
  rubber.position.set(0, MOUND.top + 0.008, RUBBER_Z - 0.075);
  const hw = STRIKE_ZONE.halfWidth;
  const shape = new THREE.Shape([
    new THREE.Vector2(-hw, Y_PLATE), new THREE.Vector2(hw, Y_PLATE), new THREE.Vector2(hw, hw),
    new THREE.Vector2(0, 0), new THREE.Vector2(-hw, hw),
  ]);
  const plate = add(new THREE.ShapeGeometry(shape), white);
  // the shape is drawn in (x, Statcast y): lay it flat with Statcast y running to -z, face up
  plate.rotation.x = -Math.PI / 2;
  plate.position.y = 0.006;

  // the bases, as far as the pitcher leaves them in view
  const d = BASE_M * Math.SQRT1_2;
  for (const [x, z] of [[d, -d], [0, -2 * d], [-d, -d]]) {
    const base = add(new THREE.BoxGeometry(0.38, 0.08, 0.38), white);
    base.position.set(x, 0.04, z);
    base.rotation.y = Math.PI / 4;
  }

  // the outfield wall and the stands over it, from foul pole to foul pole (a cylinder's angle runs from +z)
  const arc = Math.PI * 0.6;
  const from = Math.PI - arc / 2;
  const wall = add(new THREE.CylinderGeometry(WALL_R, WALL_R, WALL_H, 96, 1, true, from, arc), wallMaterial());
  wall.position.y = WALL_H / 2;
  const deckH = STANDS_H - WALL_H;
  const deck = add(new THREE.CylinderGeometry(PARK.standsR + PARK.standsDepth, PARK.standsR, deckH, 96, 1, true, from, arc), standsMaterial());
  deck.position.y = WALL_H + deckH / 2;
  // the batter's eye: nothing but dark behind the pitcher and the ball
  const eye = add(new THREE.PlaneGeometry(26, STANDS_H + 1.5), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.004, 0.011, 0.01) }));
  eye.position.set(0, WALL_H + (STANDS_H + 1.5) / 2 - 1, -WALL_R - 0.6);

  // foul poles at the left- and right-field corners so deep home runs read clearly
  const poleMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.88, 0.72, 0.14) });
  const poleH = 16;
  const poleGeo = new THREE.CylinderGeometry(0.14, 0.14, poleH, 10);
  const corner = WALL_R * Math.SQRT1_2;
  for (const sx of [-1, 1]) {
    const pole = add(poleGeo, poleMat);
    pole.position.set(sx * corner, poleH / 2, -corner);
  }

  // floodlights over the stands on both sides
  const lamps = lampMaterial();
  const haze = hazeMaterial();
  for (const x of [-46, -20, 20, 46]) {
    const z = -Math.sqrt((WALL_R + 16) ** 2 - x * x);
    const bank = add(new THREE.PlaneGeometry(4.6, 2.3), lamps);
    bank.position.set(x, 14, z);
    const glow = add(new THREE.PlaneGeometry(34, 26), haze);
    glow.position.set(x, 14, z + 0.5);
    glow.renderOrder = -8;
  }

  const sky = add(new THREE.SphereGeometry(260, 32, 16), skyMaterial());
  sky.renderOrder = -20;

  return {
    group,
    dispose: () => {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
    },
  };
}
