import type * as THREE from 'three';

/** How far the batter crowds the plate from the middle of his box (m): his toes stay inside the chalk. */
export const BATTER_STEP_M = 0.2;

/** Puts the batter in the box on the pitcher's own side, at his real size. A left-hander is the right-hander mirrored. */
export function placeBatter(group: THREE.Object3D, lefty: boolean) {
  const side = lefty ? -1 : 1;
  group.scale.set(side, 1, 1);
  group.position.set(side * BATTER_STEP_M, 0, 0);
}
