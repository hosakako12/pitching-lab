import * as THREE from 'three';
import { expect, it } from 'vitest';
import { PITCH_RECIPES, simulateBreakingPitch } from '../sim/pitchModel';
import { fingerDistalSegment, ReleaseClip } from './releaseClip';

/** Distance between the index and middle fingertip segments (mm), sampled finely. */
function gap(clip: ReleaseClip, t: number): number {
  const p = clip.sample(t, clip.createPose());
  const s = [0, 1, 2, 3].map(() => new THREE.Vector3());
  fingerDistalSegment('index', p.joints.index, s[0], s[1]);
  fingerDistalSegment('middle', p.joints.middle, s[2], s[3]);
  let best = Infinity;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  for (let i = 0; i <= 20; i++) {
    for (let j = 0; j <= 20; j++) {
      best = Math.min(best, a.lerpVectors(s[0], s[1], i / 20).distanceTo(b.lerpVectors(s[2], s[3], j / 20)));
    }
  }
  return best * 1000;
}

it('index and middle fingers never pass through each other', () => {
  const worst: Record<string, string> = {};
  const bad: string[] = [];
  for (const recipe of PITCH_RECIPES) {
    const clip = new ReleaseClip(simulateBreakingPitch({ input: { ...recipe.input, lefty: false } }));
    let min = Infinity;
    let at = 0;
    for (let t = -15; t <= 15; t += 0.5) {
      const g = gap(clip, t);
      if (g < min) [min, at] = [g, t];
    }
    worst[recipe.id] = `${min.toFixed(1)}mm @${at}`;
    if (min < 13.5) bad.push(recipe.id);
  }
  expect(bad, JSON.stringify(worst)).toEqual([]);
});
