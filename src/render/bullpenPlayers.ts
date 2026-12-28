import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { solveTwoBone } from './pitcherRig';

/**
 * The catcher and the batter (scripts/make_catcher.py, scripts/make_batter.py). Both are modelled in place in Blender
 * (-y behind the plate, -x the third-base side) and exported y-up, so in the scene they already stand on y = 0 with the
 * plate's rear tip at the origin: the catcher crouched behind the plate facing the mound, a right-handed batter in the
 * box on the third-base side (screen right from behind the mound). A left-hander's batter is the same model mirrored.
 */

/** Blender -> three.js (y-up export): (x, y, z) -> (x, z, -y). */
const fromBlender = (x: number, y: number, z: number) => new THREE.Vector3(x, z, -y);
/** The catcher's glove arm as modelled: shoulder, elbow and wrist (3.5 cm into the mitt's cuff). */
const SHOULDER = fromBlender(-0.18, -1.16, 0.82);
const ELBOW = fromBlender(-0.261, -0.97, 0.556);
const WRIST = (() => {
  const w = fromBlender(-0.06, -0.8, 0.56);
  return w.add(w.clone().sub(ELBOW).normalize().multiplyScalar(0.035));
})();
/** How far the catcher sets up in front of where he was modelled (m, toward the mound) and shifts with the target. */
const SET_UP_Z = -0.3;
const SHIFT = 0.45;

async function load(name: string): Promise<THREE.Group> {
  const { scene } = await new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}assets/${name}`);
  // contact_shadow discs bake ground AO as white-rim vertex colours meant for multiplicative blending
  scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || !o.name.startsWith('contact_shadow')) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.dispose();
    o.material = new THREE.MeshBasicMaterial({
      vertexColors: true,
      blending: THREE.MultiplyBlending,
      transparent: true,
      premultipliedAlpha: true,
      depthWrite: false,
    });
    o.renderOrder = 1;
  });
  return scene;
}

function disposeTree(root: THREE.Object3D) {
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    o.geometry.dispose();
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      for (const v of Object.values(m)) if (v instanceof THREE.Texture) v.dispose();
      m.dispose();
    }
  });
}

const tShoulder = new THREE.Vector3();
const tTarget = new THREE.Vector3();
const tPole = new THREE.Vector3();
const tElbow = new THREE.Vector3();
const tWrist = new THREE.Vector3();
const tDir = new THREE.Vector3();
const tRay = new THREE.Vector3();

export class BullpenPlayers {
  readonly group = new THREE.Group();
  readonly ready: Promise<void>;
  private readonly catcher = new THREE.Group();
  private readonly batter = new THREE.Group();
  private upper: THREE.Object3D | null = null;
  private fore: THREE.Object3D | null = null;
  private upperRest = new THREE.Quaternion();
  private foreRest = new THREE.Quaternion();
  private readonly restU = ELBOW.clone().sub(SHOULDER).normalize();
  private readonly restF = WRIST.clone().sub(ELBOW).normalize();
  private readonly lu = ELBOW.distanceTo(SHOULDER);
  private readonly lf = WRIST.distanceTo(ELBOW);
  private disposed = false;

  constructor(onError: (what: string) => void) {
    this.group.add(this.catcher, this.batter);
    const catcher = load('catcher.glb').then((g) => {
      if (this.disposed) return disposeTree(g);
      this.catcher.add(g);
      this.upper = g.getObjectByName('upperarm_L') ?? null;
      this.fore = g.getObjectByName('forearm_L') ?? null;
      if (this.upper) this.upperRest.copy(this.upper.quaternion);
      if (this.fore) this.foreRest.copy(this.fore.quaternion);
    }).catch(() => onError('キャッチャーのモデルを読み込めませんでした'));
    const batter = load('batter.glb').then((g) => {
      if (this.disposed) return disposeTree(g);
      this.batter.add(g);
    }).catch(() => onError('バッターのモデルを読み込めませんでした'));
    this.ready = Promise.all([catcher, batter]).then(() => undefined);
  }

  /**
   * The batter stands on the pitcher's own side, at the scale and the step toward the plate the view gives him; the
   * catcher shifts toward the target and reaches his glove arm out along the lens's line of sight to the mitt, so on
   * screen his hand disappears into it.
   */
  update(glove: THREE.Vector3, targetX: number, lens: THREE.Vector3, lefty: boolean, batter: { scale: number; shift: number }) {
    const side = lefty ? -1 : 1;
    this.batter.scale.set(side * batter.scale, batter.scale, batter.scale);
    this.batter.position.x = side * batter.shift;
    this.catcher.position.set(THREE.MathUtils.clamp(targetX * SHIFT, -0.2, 0.2), 0, SET_UP_Z);
    if (!this.upper || !this.fore) return;
    // the point behind the mitt, on the ray from the lens, at the depth just in front of the shoulder
    tShoulder.copy(SHOULDER).add(this.catcher.position);
    tRay.subVectors(glove, lens).normalize();
    const t = Math.max(0, (tShoulder.z - 0.32 - glove.z) / Math.max(1e-3, tRay.z));
    tTarget.copy(glove).addScaledVector(tRay, t).sub(this.catcher.position);
    tPole.set(-1, -0.7, 0.2).add(SHOULDER);
    solveTwoBone(SHOULDER, tTarget, tPole, this.lu, this.lf, tElbow, tWrist);
    this.upper.quaternion.setFromUnitVectors(this.restU, tDir.subVectors(tElbow, SHOULDER).normalize()).multiply(this.upperRest);
    this.fore.position.copy(tElbow);
    this.fore.quaternion.setFromUnitVectors(this.restF, tDir.subVectors(tWrist, tElbow).normalize()).multiply(this.foreRest);
  }

  dispose() {
    this.disposed = true;
    disposeTree(this.group);
  }
}
