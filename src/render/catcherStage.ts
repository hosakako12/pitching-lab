import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { STRIKE_ZONE, Y_PLATE } from '../sim/physics';
import type { V3 } from '../sim/types';
import { mittRecoil } from './cameraRig';
import { statcastToScene, type FlightTrack } from './flightTrack';
import { createMittMaterial, Ribbon } from './shaders';

const s = THREE.MathUtils.smoothstep;
const TRAIL_N = 96;

/** Line segments with a constant width on screen (CSS px). */
export class Hairlines {
  readonly mesh: LineSegments2;
  readonly mat: LineMaterial;
  constructor(px: number, color: string, depthTest = true) {
    this.mat = new LineMaterial({ color, linewidth: px, transparent: true, depthWrite: false, depthTest });
    this.mesh = new LineSegments2(new LineSegmentsGeometry(), this.mat);
    this.mesh.frustumCulled = false;
  }
  /** flat list of segment end points */
  set(points: THREE.Vector3[]) {
    this.mesh.geometry.dispose();
    this.mesh.geometry = new LineSegmentsGeometry().setPositions(points.flatMap((p) => [p.x, p.y, p.z]));
  }
  alpha(a: number) {
    this.mat.opacity = a;
    this.mesh.visible = a > 0.004;
  }
  dispose() {
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}

export const loop = (p: THREE.Vector3[]) => p.flatMap((a, i) => [a, p[(i + 1) % p.length]]);

/** The glove: origin where the ball is caught, pocket open toward +z. */
export async function loadMitt(material: THREE.Material): Promise<THREE.Object3D> {
  const { scene } = await new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}assets/mitt.glb`);
  scene.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.material = material;
      o.castShadow = o.receiveShadow = true;
    }
  });
  return scene;
}

export interface StageFrame {
  t: number;
  /** seconds on screen since the catch, < 0 before it */
  catchAge: number;
  now: number;
  camera: THREE.PerspectiveCamera;
  viewHeight: number;
  /** where the catcher sets up (Statcast x, z at the plate) */
  target: [number, number];
}

/**
 * The far end of the studio: metre marks on the floor, home plate, the strike zone and the mitt, plus the lines
 * that explain the pitch. Lives directly in the scene (never mirrored): the plate is where the simulation puts it.
 */
export class CatcherStage {
  readonly group = new THREE.Group();
  /** Offset the caught ball shares with the mitt. */
  readonly give = new THREE.Vector3();
  readonly zoneCentre = new THREE.Vector3();
  readonly ready: Promise<void>;
  private readonly ticks = new Hairlines(1, '#aab4bf');
  private readonly plate = new Hairlines(1.4, '#eef1f4');
  private readonly zone = new Hairlines(1.4, '#ffffff');
  private readonly link = new Hairlines(1.6, '#ffffff', false);
  private readonly plateFill: THREE.Mesh<THREE.ShapeGeometry, THREE.MeshBasicMaterial>;
  private readonly pool: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly trail = new Ribbon(TRAIL_N, '#ff5a3c', 0);
  private readonly ghost = new Ribbon(TRAIL_N, '#c9d6e2', 0);
  private readonly caught: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  private readonly spinless: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  private readonly mitt = new THREE.Group();
  private readonly mittMaterial = createMittMaterial();
  private readonly spot = new THREE.SpotLight('#fff0df', 0, 7, 0.2, 1, 2);
  private track: FlightTrack | null = null;
  private p0: V3 = [0, 0, 0];
  private readonly v = new THREE.Vector3();
  private readonly aim = new THREE.Vector3();

  constructor() {
    const hw = STRIKE_ZONE.halfWidth;
    // plate outline in ground coordinates (pitcher's right, toward the pitcher)
    const pentagon: Array<[number, number]> = [[-hw, Y_PLATE], [hw, Y_PLATE], [hw, hw], [0, 0], [-hw, hw]];
    this.plateFill = new THREE.Mesh(
      new THREE.ShapeGeometry(new THREE.Shape(pentagon.map(([x, y]) => new THREE.Vector2(x, -y)))),
      new THREE.MeshBasicMaterial({ color: '#dfe4ea', transparent: true, depthWrite: false, side: THREE.DoubleSide }),
    );
    this.plateFill.rotation.x = -Math.PI / 2;
    this.pool = new THREE.Mesh(
      new THREE.PlaneGeometry(5, 9),
      new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        uniforms: { uA: { value: 0 } },
        vertexShader: 'varying vec2 q; void main(){ q = uv*2.-1.; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
        fragmentShader:
          'varying vec2 q; uniform float uA; void main(){ float r = dot(q,q); float f = max(0., 1.-r); gl_FragColor = vec4(vec3(.050,.053,.060)*f*f*uA, 1.); }',
      }),
    );
    this.pool.rotation.x = -Math.PI / 2;
    const ring = (inner: number, outer: number, color: string) => {
      const m = new THREE.Mesh(
        new THREE.RingGeometry(inner, outer, 64),
        new THREE.MeshBasicMaterial({ color, transparent: true, depthTest: false, depthWrite: false }),
      );
      m.renderOrder = 12;
      return m;
    };
    this.caught = ring(0.0555, 0.0595, '#ff5a3c');
    this.spinless = ring(0.0340, 0.0369, '#c9d6e2');
    this.link.mesh.renderOrder = 11;
    this.trail.mesh.material.uniforms.uFlat.value = 0.55;
    this.ghost.mesh.material.uniforms.uFlat.value = 0.55;
    this.group.add(
      this.pool, this.plateFill, this.ticks.mesh, this.plate.mesh, this.zone.mesh, this.link.mesh,
      this.trail.mesh, this.ghost.mesh, this.caught, this.spinless, this.mitt, this.spot, this.spot.target,
    );
    this.ready = loadMitt(this.mittMaterial).then((o) => {
      this.mitt.add(o);
    });
  }

  private at(x: number, y: number, z: number) {
    return statcastToScene([x, y, z], this.p0);
  }

  setTrack(track: FlightTrack) {
    this.track = track;
    this.p0 = track.p0;
    const { halfWidth: hw, zBottom: z0, zTop: z1 } = STRIKE_ZONE;
    this.zoneCentre.copy(this.at(0, Y_PLATE, (z0 + z1) / 2));
    this.zone.set(loop([this.at(-hw, Y_PLATE, z0), this.at(hw, Y_PLATE, z0), this.at(hw, Y_PLATE, z1), this.at(-hw, Y_PLATE, z1)]));
    this.plate.set(loop([
      this.at(-hw, Y_PLATE, 0), this.at(hw, Y_PLATE, 0), this.at(hw, hw, 0), this.at(0, 0, 0), this.at(-hw, hw, 0),
    ]));
    const ground = this.at(0, 0, 0);
    this.plateFill.position.copy(ground);
    this.pool.position.copy(this.at(0, 1.2, -0.004));
    const marks: THREE.Vector3[] = [];
    for (let y = 1; y < this.p0[1]; y++) {
      const w = y % 5 === 0 ? 0.42 : 0.13;
      marks.push(this.at(-w, y, 0), this.at(w, y, 0));
    }
    this.ticks.set(marks);
    this.caught.position.copy(track.arrival);
    this.spinless.position.copy(track.ghostArrival);
    // from rim to rim, so the line never crosses the ball
    const d = this.v.subVectors(track.arrival, track.ghostArrival);
    const len = d.length();
    d.normalize();
    const far = len > 0.11;
    this.link.set([
      track.ghostArrival.clone().addScaledVector(d, far ? 0.037 : 0),
      track.arrival.clone().addScaledVector(d, far ? -0.06 : 0),
    ]);
  }

  update(f: StageFrame) {
    const track = this.track;
    if (!track) return;
    const T = track.flightMs;
    const { t, camera } = f;
    const u = t / T;
    const near = s(u, 0.08, 0.6);

    this.zone.alpha(0.13 + 0.62 * near);
    this.ticks.alpha(0.05 + 0.20 * near);
    this.plate.alpha(0.10 + 0.42 * near);
    this.plateFill.material.opacity = 0.03 + 0.09 * near;
    this.pool.material.uniforms.uA.value = 0.15 + 0.85 * near;

    // --- the pitch and its spinless twin, drawn up to now
    const px = (2 * Math.tan((camera.fov * Math.PI) / 360)) / f.viewHeight;
    const run = Math.min(t, T);
    this.trail.mesh.visible = run > 0.4;
    if (this.trail.mesh.visible) {
      this.trail.mesh.material.uniforms.uPx.value = 1.15 * px;
      this.trail.mesh.material.uniforms.uA.value = 1.5 * s(t, 0.4, 3.2);
      this.trail.update((_, k, out) => track.shown(run * k, out));
    }
    const ghostA = s(u, 0.08, 0.34);
    this.ghost.mesh.visible = ghostA > 0.01;
    if (this.ghost.mesh.visible) {
      this.ghost.mesh.material.uniforms.uPx.value = 0.9 * px;
      this.ghost.mesh.material.uniforms.uA.value = 0.75 * ghostA;
      this.ghost.update((_, k, out) => track.shownGhost(run * k, out));
    }

    // --- arrival read-out
    const land = s(u, 0.93, 1);
    this.spinless.visible = this.caught.visible = land > 0.01;
    this.spinless.material.opacity = 0.75 * land;
    this.spinless.quaternion.copy(camera.quaternion);
    const pulse = f.catchAge >= 0 ? Math.exp(-f.catchAge * 7) : 0;
    this.caught.material.opacity = land * (0.8 + 0.2 * pulse);
    this.caught.scale.setScalar(1 + 0.35 * pulse + 0.6 * (1 - land));
    this.caught.quaternion.copy(camera.quaternion);
    this.link.alpha(0.8 * s(u, 0.96, 1));

    // --- the mitt: sets up on the target, reads the break, gives with the ball
    const read = s(u, 0.55, 0.97);
    this.v.copy(this.at(f.target[0], Y_PLATE, f.target[1]));
    this.aim.copy(this.v).lerp(track.arrival, read);
    const breath = (1 - s(u, 0.6, 0.9)) * 0.004;
    this.aim.y += breath * Math.sin(f.now * 1.9);
    this.aim.x += breath * 0.6 * Math.sin(f.now * 1.3 + 1);
    const back = mittRecoil(f.catchAge);
    this.give.set(0, -back * 0.18, -back);
    this.mitt.position.copy(this.aim).add(this.give);
    // near the dirt the pocket turns up, away from the body the mitt rolls with the reach
    const height = track.arrival.y + this.p0[2];
    const low = (1 - s(height, 0.04, 0.42)) * read;
    const reach = THREE.MathUtils.clamp(track.arrival.x - this.v.x, -0.8, 0.8) * read;
    this.mitt.rotation.set(-0.7 * low - back * 1.3, reach * 0.25, -reach * 0.5 - back * 0.9);
    const grab = f.catchAge >= 0 ? 1 - Math.exp(-f.catchAge * 30) : 0;
    this.mitt.scale.set(1 - 0.06 * grab, 1, 1 + 0.05 * grab);

    this.spot.intensity = 3 + 9 * near;
    this.spot.position.copy(this.aim);
    this.spot.position.x -= 0.9;
    this.spot.position.y += 1.5;
    this.spot.position.z += 1.5;
    this.spot.target.position.copy(this.aim);
  }

  dispose() {
    for (const h of [this.ticks, this.plate, this.zone, this.link]) h.dispose();
    for (const r of [this.trail, this.ghost]) r.dispose();
    for (const m of [this.plateFill, this.pool, this.caught, this.spinless]) {
      m.geometry.dispose();
      m.material.dispose();
    }
    this.mitt.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
    this.mittMaterial.dispose();
    this.spot.dispose();
  }
}
