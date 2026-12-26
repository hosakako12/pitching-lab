import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { createLeatherMaterial, createThreadMaterial, type ContactUniforms } from './shaders';

let geometry: Promise<{ leather: THREE.BufferGeometry; thread: THREE.BufferGeometry }> | null = null;

function loadGeometry() {
  geometry ??= new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}assets/ball.glb`).then((g) => {
    const pick = (name: string) => (g.scene.getObjectByName(name) as THREE.Mesh).geometry;
    return { leather: pick('leather'), thread: pick('thread') };
  }).catch((e: unknown) => {
    geometry = null; // a dropped connection must not spoil the next attempt
    throw e;
  });
  return geometry;
}

/** Baseball with real seam relief and 216 modelled stitches (scripts/make_ball.py). Fills in when loaded. */
export function createBaseball(radius: number, contacts: ContactUniforms) {
  const group = new THREE.Group();
  const leather = createLeatherMaterial(contacts);
  const thread = createThreadMaterial(contacts);
  const ready = loadGeometry().then((g) => {
    for (const [geo, mat] of [[g.leather, leather], [g.thread, thread]] as const) {
      const m = new THREE.Mesh(geo, mat);
      m.scale.setScalar(radius);
      m.castShadow = m.receiveShadow = true;
      group.add(m);
    }
  });
  return {
    group,
    ready,
    dispose: () => {
      // frees this renderer's buffers; the shared vertex data stays for the next view
      for (const m of group.children) (m as THREE.Mesh).geometry.dispose();
      leather.dispose();
      thread.dispose();
    },
  };
}
