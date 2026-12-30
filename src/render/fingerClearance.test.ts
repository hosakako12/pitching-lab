import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  GRIP_STYLE_LIST, PITCH_RECIPES, SEAM_ORIENTATION_LIST, simulateBreakingPitch, variantsForRecipe, type PitcherInput,
} from '../sim/pitchModel';
import type { FingerId } from '../sim/releaseKinematics';
import { gripInput } from './poseSheet';
import { fingerJoints, ReleaseClip } from './releaseClip';

const PAIRS: Array<[FingerId, FingerId]> = [['thumb', 'index'], ['index', 'middle'], ['middle', 'ring'], ['ring', 'pinky']];
/** Half width of the sculpted fingers (mm) at the PIP joint, the DIP joint and the rounded tip (scripts/make_hand.py). */
const HALF: Record<FingerId, [number, number, number]> = {
  thumb: [11.7, 11.2, 8.1], index: [10.4, 9.0, 6.9], middle: [10.6, 9.2, 7.1], ring: [10.0, 8.7, 6.7], pinky: [8.8, 7.6, 5.8],
};
/** Neighbouring fingers may press against each other: the flesh gives a little, the skin never passes through. */
const PRESS = 1.5;
const a = new THREE.Vector3();
const b = new THREE.Vector3();
/** Skin-to-skin distance of two phalanges (mm), sampled finely. The tips are rounded: their bone stops a radius short. */
function skinDistance(p: THREE.Vector3[], rp: number[], q: THREE.Vector3[], rq: number[]): number {
  let best = Infinity;
  for (let i = 0; i <= 10; i++) {
    a.lerpVectors(p[0], p[1], i / 10);
    for (let j = 0; j <= 10; j++) {
      const flesh = rp[0] + ((rp[1] - rp[0]) * i + (rq[1] - rq[0]) * j) / 10 + rq[0];
      best = Math.min(best, a.distanceTo(b.lerpVectors(q[0], q[1], j / 10)) * 1000 - flesh);
    }
  }
  return best;
}
/** Middle and distal phalanx of a finger as tapered capsules. */
function phalanges(id: FingerId, joints: THREE.Vector3[]) {
  const [r1, r2, r3] = HALF[id];
  const core = joints[3].clone().add(joints[2].clone().sub(joints[3]).setLength(r3 / 1000));
  return [{ s: [joints[1], joints[2]], r: [r1, r2] }, { s: [joints[2], core], r: [r2, r3] }];
}

function collisions(name: string, input: PitcherInput): string[] {
  const clip = new ReleaseClip(simulateBreakingPitch({ input }));
  const pose = clip.createPose();
  const bad: string[] = [];
  for (const [f, g] of PAIRS) {
    let worst = Infinity;
    let at = 0;
    // nothing moves inside the grip before -6 ms
    for (let t = -6; t <= 15; t += 0.5) {
      clip.sample(t, pose);
      for (const p of phalanges(f, fingerJoints(f, pose.joints[f]))) {
        for (const q of phalanges(g, fingerJoints(g, pose.joints[g]))) {
          const d = skinDistance(p.s, p.r, q.s, q.r);
          if (d < worst) [worst, at] = [d, t];
        }
      }
    }
    if (worst < -PRESS) bad.push(`${name} ${f}/${g} ${worst.toFixed(1)}mm @${at}`);
  }
  return bad;
}

describe('fingers never pass through each other', () => {
  it('in the nine pitches', () => {
    expect(PITCH_RECIPES.flatMap((r) => collisions(r.id, { ...r.input, lefty: false }))).toEqual([]);
  });

  it('in all curated per-pitch grip variants, with every pad seated on the leather', () => {
    const loose: string[] = [];
    const bad = PITCH_RECIPES.flatMap((r) =>
      variantsForRecipe(r.id).flatMap((v) => {
        const input: PitcherInput = { ...v.input, alpha: 40, lefty: false };
        const clip = new ReleaseClip(simulateBreakingPitch({ input }));
        for (const c of clip.contacts) {
          for (const t of [-10, -4, c.releaseMs]) {
            const mm = clip.contactError(c.id, t) * 1000;
            if (Math.abs(mm) > 2) loose.push(`${v.id} ${c.id}@${t} ${mm.toFixed(1)}mm`);
          }
        }
        return collisions(v.id, input);
      }),
    );
    expect(bad).toEqual([]);
    expect(loose).toEqual([]);
  });

  for (const { id } of GRIP_STYLE_LIST) {
    it(`${id}: every seam, from full pronation to a curveball`, () => {
      expect(
        SEAM_ORIENTATION_LIST.flatMap((s) =>
          [-32, 5, 90, 138].flatMap((psi) => collisions(`${s.id}/${psi}`, { ...gripInput(id, s.id), psi }))),
      ).toEqual([]);
    });
  }

  // sliding the fingers across the seam turns the ball, not the hand; pressing sinks one pad and lifts the other
  it.each([-1, 1])('with all the pressure on one finger (%i) and the seam at either end, and every pad on the leather', (press) => {
    const loose: string[] = [];
    const bad = GRIP_STYLE_LIST.flatMap(({ id }) => SEAM_ORIENTATION_LIST.flatMap((s) => [-6, 6].flatMap((seamMm) => {
      const input = { ...gripInput(id, s.id), press, seamMm };
      const clip = new ReleaseClip(simulateBreakingPitch({ input }));
      for (const c of clip.contacts) for (const t of [-10, -4, c.releaseMs]) {
        const mm = clip.contactError(c.id, t) * 1000;
        if (Math.abs(mm) > 2) loose.push(`${id}/${s.id} ${c.id}@${t} ${mm.toFixed(1)}mm`);
      }
      return collisions(`${id}/${s.id}`, input);
    })));
    expect(bad).toEqual([]);
    expect(loose).toEqual([]);
  }, 30000);
});
