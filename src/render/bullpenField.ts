import * as THREE from 'three';
import { MOUND_RUBBER_Y, STRIKE_ZONE, Y_PLATE } from '../sim/physics';

/**
 * The ballpark around the bullpen, in the scene's frame (origin at the rear tip of home plate, +x the catcher's right,
 * +y up, -z toward the mound): a night game, dark enough for the zone, the ball and the arrows to stand out.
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
/** Backstop: 60 ft behind the plate. */
const BACKSTOP_R = 18.3;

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
    // mowed grass: stripes that run toward the plate, crossed faintly the other way
    float stripe = step(.5, fract(p.x/3.2 + .25));
    float cross = step(.5, fract(p.y/4.6));
    float n = noise(p*7.) * .5 + noise(p*31.) * .5;
    vec3 grass = vec3(.018, .062, .022) * (.84 + .2*stripe + .05*cross + .12*n);
    // dirt: around the plate and the mound, with a soft lip of grass
    float home = length(p - vec2(0., ${HOME_DIRT_Z.toFixed(4)}));
    float mound = length(p - vec2(0., uMound.x));
    float dirtMask = max(1. - smoothstep(${(HOME_DIRT_R - 0.05).toFixed(3)}, ${(HOME_DIRT_R + 0.05).toFixed(3)}, home),
                         1. - smoothstep(uMound.y - .05, uMound.y + .05, mound));
    vec3 dirt = vec3(.115, .056, .028) * (.82 + .3*noise(p*13.) + .1*noise(p*61.));
    vec3 c = mix(grass, dirt, dirtMask);
    // chalk: the batter's boxes, the catcher's box and the foul lines out of the boxes
    float w = .076;
    float chalk = 0.;
    chalk = max(chalk, rectLines(p, vec2(uBox.x, uBox.z), vec2(uBox.y, uBoxBack), w));
    chalk = max(chalk, rectLines(p, vec2(-uBox.y, uBox.z), vec2(-uBox.x, uBoxBack), w));
    chalk = max(chalk, seg(p, vec2(-.546, uBoxBack), vec2(-.546, uBoxBack + 2.44), w));
    chalk = max(chalk, seg(p, vec2(.546, uBoxBack), vec2(.546, uBoxBack + 2.44), w));
    chalk = max(chalk, seg(p, vec2(-.546, uBoxBack + 2.44), vec2(.546, uBoxBack + 2.44), w));
    // foul lines leave the outer front corner of each box at 45 degrees toward first and third
    chalk = max(chalk, seg(p, vec2(uBox.y, uBox.z), vec2(uBox.y + 60., uBox.z - 60.), w));
    chalk = max(chalk, seg(p, vec2(-uBox.y, uBox.z), vec2(-uBox.y - 60., uBox.z - 60.), w));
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
        // banks of lights high behind the plate and behind the mound: a broad pool on the infield
        float lit = .62 + .38 * max(dot(vN, normalize(vec3(-.25, 1., -.35))), 0.);
        float pool = exp(-pow(length(vW.xz - vec2(0., -8.)) / 26., 2.));
        c *= lit * (.5 + .75 * pool);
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

/** The padded wall behind the plate and the lower deck above it. */
function backstopMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      void main(){
        // padded panels with seams, a lighter cap and a dark kick plate
        float panel = fract(vUv.x * 38.);
        float seam = smoothstep(.0, .04, panel) * smoothstep(1., .96, panel);
        vec3 c = vec3(.012, .045, .028) * (.7 + .3*seam);
        c *= .75 + .35*smoothstep(.0, .9, vUv.y);
        c = mix(c, vec3(.05, .07, .06), smoothstep(.93, .96, vUv.y));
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
        vec2 cell = vec2(vUv.x * 900., vUv.y * 46.);
        float row = smoothstep(.0, .2, fract(cell.y)) * smoothstep(1., .75, fract(cell.y));
        float h = hash(floor(cell));
        vec3 shirt = mix(vec3(.05, .05, .06), vec3(.16, .1, .07) + .12*vec3(hash(floor(cell)+3.), hash(floor(cell)+7.), hash(floor(cell)+11.)), step(.35, h));
        vec3 c = mix(vec3(.006, .008, .012), shirt * .55, row);
        c *= .45 + .55*vUv.y;
        // the facade of the deck above, with its row of lights
        float facade = smoothstep(.9, .93, vUv.y);
        float bulbs = step(.8, fract(vUv.x * 160.)) * smoothstep(.955, .965, vUv.y) * smoothstep(.985, .975, vUv.y);
        c = mix(c, vec3(.03, .035, .05), facade);
        c += vec3(2.4, 2.2, 1.9) * bulbs;
        gl_FragColor = vec4(c, 1.);
      }`,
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
    geometries.push(g);
    if (!materials.includes(m)) materials.push(m);
    const mesh = new THREE.Mesh(g, m);
    group.add(mesh);
    return mesh;
  };

  // ground and mound share one surface
  const ground = groundMaterial();
  const plane = add(new THREE.PlaneGeometry(240, 240, 1, 1), ground);
  plane.rotation.x = -Math.PI / 2;
  plane.position.z = -10;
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

  // the backstop wall and the lower deck behind and around the plate
  const arc = (Math.PI * 2) / 3;
  const wall = add(new THREE.CylinderGeometry(BACKSTOP_R, BACKSTOP_R, 3.2, 96, 1, true, -arc / 2, arc), backstopMaterial());
  wall.position.set(0, 1.6, HOME_DIRT_Z);
  const deck = add(new THREE.CylinderGeometry(52, BACKSTOP_R + 0.4, 26, 96, 1, true, -arc * 0.75, arc * 1.5), standsMaterial());
  deck.position.set(0, 3.2 + 13, HOME_DIRT_Z);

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
