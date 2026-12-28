import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * The batter (scripts/make_batter.py), life-size. He is modelled in place in Blender (-y behind the plate, -x the
 * third-base side) and exported y-up, so he already stands on y = 0 with the plate's rear tip at the origin, facing the
 * mound: a right-hander in the box on the third-base side, screen left from behind the plate. A left-hander's batter is
 * the same model mirrored.
 */

/** How far he crowds the plate from where he was modelled (m): his toes stay inside the chalk of the box. */
export const BATTER_STEP_M = 0.2;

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

/** Puts the batter in the box on the pitcher's own side, at his real size. */
export function placeBatter(group: THREE.Object3D, lefty: boolean) {
  const side = lefty ? -1 : 1;
  group.scale.set(side, 1, 1);
  group.position.set(side * BATTER_STEP_M, 0, 0);
}

export class BullpenBatter {
  readonly group = new THREE.Group();
  private disposed = false;

  constructor(onError: (what: string) => void) {
    load('batter.glb').then((g) => {
      if (this.disposed) disposeTree(g);
      else this.group.add(g);
    }).catch(() => onError('バッターのモデルを読み込めませんでした'));
  }

  stand(lefty: boolean) {
    placeBatter(this.group, lefty);
  }

  dispose() {
    this.disposed = true;
    disposeTree(this.group);
  }
}
