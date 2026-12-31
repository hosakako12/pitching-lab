import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { MOUND_RUBBER_Y, STRIKE_ZONE, Y_DECISION, Y_PLATE } from '../sim/physics';
import { DIGITS_GLSL } from './glslDigits';

/**
 * The set of the trajectory lab: a dark glossy lane from the rubber to the plate with its metres marked, the rubber and
 * the plate on it, a glass over the strike zone with its nine cells, and the plane where the batter has to decide,
 * shown when two pitches are compared. Scene frame: plate's rear tip at the origin, -z toward the mound, +y up.
 */

/** The lane: wide enough for every pitch seen from the mound, a little past the plate and the rubber. */
export const LANE = { halfWidth: 1.7, near: 1.2, far: -MOUND_RUBBER_Y - 1.4 } as const;

const f = (v: number) => v.toFixed(4);

function laneMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec3 vW;
      void main(){
        vec4 w = modelMatrix * vec4(position, 1.);
        vW = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vW;
      ${DIGITS_GLSL}
      float line(float d, float w){ float a = fwidth(d); return 1. - smoothstep(w - a, w + a, abs(d)); }
      void main(){
        vec2 p = vec2(vW.x, -vW.z); // metres across, metres from the plate toward the mound
        vec3 V = normalize(cameraPosition - vW);
        // dark lacquer, a sheen where it is seen low, as if it gave back the studio light
        float fres = pow(1. - abs(V.y), 4.);
        vec3 c = vec3(.016, .017, .02) + vec3(.05, .055, .065) * fres;
        // fine grid every half metre, finer lines fading out far away
        float far = 1. - smoothstep(.02, .08, fwidth(p.y));
        float grid = max(line(fract(p.y * 2. + .5) - .5, .02), line(fract(p.x * 2. + .5) - .5, .02)) * far;
        c += vec3(.011, .012, .015) * grid;
        // a tick every metre across the middle, a long bright one with its figure every five
        float m = fract(p.y + .5) - .5;
        c += vec3(.12, .13, .15) * line(m, .012) * (1. - smoothstep(.16, .2, abs(p.x)));
        float five = fract(p.y / 5. + .5) - .5;
        float onFive = line(five * 5., .016) * (1. - smoothstep(.62, .66, abs(p.x))) * step(2., p.y) * step(p.y, 16.);
        c += vec3(.34, .36, .4) * onFive;
        int k = int(floor(p.y / 5. + .5)) * 5;
        float fig = 0.;
        if (k >= 5 && k <= 15) {
          // written to be read from the mound, the default camera: its right is -x, its up the way to the plate
          vec2 q = vec2(1.15 - p.x, float(k) + .14 - p.y) / .28;
          fig = number7(q, k, k >= 10 ? 2 : 1);
        }
        c = mix(c, vec3(.5, .52, .56), fig * .8);
        // the line from the rubber to the plate
        c += vec3(.05, .055, .06) * line(p.x, .006) * step(${f(Y_PLATE)}, p.y) * step(p.y, ${f(MOUND_RUBBER_Y)});
        // fades into the backdrop at its sides and ends
        float a = (1. - smoothstep(${f(LANE.halfWidth - 0.7)}, ${f(LANE.halfWidth)}, abs(p.x)))
          * smoothstep(${f(-LANE.near)}, ${f(-LANE.near + 0.8)}, p.y) * (1. - smoothstep(${f(-LANE.far - 1.)}, ${f(-LANE.far)}, p.y));
        gl_FragColor = vec4(c, a * .92);
      }`,
  });
}

/** The glass over the strike zone: a faint pane, its nine cells and a brighter edge. */
function glassMaterial(color: string, cells: boolean, alpha: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: { uColor: { value: new THREE.Color(color) }, uAlpha: { value: alpha } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: /* glsl */ `
      varying vec2 vUv; uniform vec3 uColor; uniform float uAlpha;
      float line(float d, float w){ float a = fwidth(d); return 1. - smoothstep(w - a, w + a, abs(d)); }
      void main(){
        vec2 e = min(vUv, 1. - vUv);
        float edge = 1. - smoothstep(.0, .035, min(e.x, e.y));
        float a = .05 + .4 * edge;
        ${cells ? 'vec2 g = fract(vUv * 3. + .5) - .5; a += .22 * max(line(g.x, .006), line(g.y, .006)) * step(.02, min(e.x, e.y));' : 'a *= smoothstep(.0, .25, vUv.y) * smoothstep(1., .7, vUv.y);'}
        gl_FragColor = vec4(uColor, a * uAlpha);
      }`,
  });
}

export interface FlightLab {
  group: THREE.Group;
  /** the plane at the decision point: shown when two pitches are compared */
  decision: THREE.Object3D;
  dispose: () => void;
}

export function createFlightLab(): FlightLab {
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const add = (g: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D = group) => {
    if (!geometries.includes(g)) geometries.push(g);
    if (!materials.includes(m)) materials.push(m);
    const o = new THREE.Mesh(g, m);
    parent.add(o);
    return o;
  };

  const lane = add(new THREE.PlaneGeometry(2 * LANE.halfWidth, LANE.near - LANE.far).rotateX(-Math.PI / 2), laneMaterial());
  lane.position.set(0, -0.002, (LANE.near + LANE.far) / 2);
  lane.renderOrder = -50;

  // the rubber and the plate, lit by the studio
  const white = new THREE.MeshStandardMaterial({ color: '#e9e9e6', roughness: 0.5, metalness: 0 });
  const black = new THREE.MeshStandardMaterial({ color: '#0b0b0d', roughness: 0.7, metalness: 0 });
  const rubber = add(new RoundedBoxGeometry(0.61, 0.04, 0.15, 2, 0.01), white);
  rubber.position.set(0, 0.02, -MOUND_RUBBER_Y - 0.075);
  const hw = STRIKE_ZONE.halfWidth;
  const pentagon = (e: number) => new THREE.Shape([
    new THREE.Vector2(-hw - e, Y_PLATE + e), new THREE.Vector2(hw + e, Y_PLATE + e), new THREE.Vector2(hw + e, hw - 0.414 * e),
    new THREE.Vector2(0, -1.414 * e), new THREE.Vector2(-hw - e, hw - 0.414 * e),
  ]);
  const rim = add(new THREE.ExtrudeGeometry(pentagon(0.01), { depth: 0.006, bevelEnabled: true, bevelThickness: 0.003, bevelSize: 0.004, bevelSegments: 1 }), black);
  rim.rotation.x = -Math.PI / 2;
  const plate = add(new THREE.ExtrudeGeometry(pentagon(0), { depth: 0.01, bevelEnabled: true, bevelThickness: 0.002, bevelSize: 0.003, bevelSegments: 1 }), white);
  plate.rotation.x = -Math.PI / 2;
  plate.position.y = 0.002;

  // the glass over the zone
  const { zBottom: z0, zTop: z1 } = STRIKE_ZONE;
  const glass = add(new THREE.PlaneGeometry(2 * hw, z1 - z0), glassMaterial('#c8d6ff', true, 1));
  glass.position.set(0, (z0 + z1) / 2, -Y_PLATE);
  glass.renderOrder = 2;

  // where the batter has to make up his mind: a gold frame across the flight
  const decision = new THREE.Group();
  const frame = add(new THREE.PlaneGeometry(1.5, 2.3), glassMaterial('#d8c48c', false, 0.75), decision);
  frame.position.set(0, 1.2, 0);
  frame.renderOrder = 2;
  decision.position.z = -Y_DECISION;
  decision.visible = false;
  group.add(decision);

  return {
    group,
    decision,
    dispose: () => {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
    },
  };
}
