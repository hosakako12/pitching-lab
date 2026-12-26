import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { PITCH_RECIPES, simulateBreakingPitch } from './pitchModel';
import { computeReleaseFrame, FINGER_ORDER } from './releaseKinematics';

describe('1000fps Release Kinematics & Torque Consistency Tests', () => {
  it('Sum of fingertip torques (n_i x F_i) matches axisScene within 0.1 deg for ALL 8 pitch recipes', () => {
    for (const recipe of PITCH_RECIPES) {
      const res = simulateBreakingPitch({
        input: { ...recipe.input, lefty: false },
        compareMode: 'same_launch',
      });
      const frame = computeReleaseFrame(res, 0.0);

      const totalTorque = new THREE.Vector3();
      for (const id of FINGER_ORDER) {
        const f = frame.fingers[id];
        totalTorque.add(f.contactNormal.clone().cross(f.pullForce));
      }
      expect(totalTorque.length()).toBeGreaterThan(0.1);
      const angleDeg = (totalTorque.normalize().angleTo(frame.axisScene) * 180) / Math.PI;
      expect(angleDeg, `${recipe.id} torque mismatch=${angleDeg.toFixed(3)} deg`).toBeLessThan(0.1);
    }
  });

  it('Last releasing finger is ALWAYS at strictly 0.0ms and thumb leaves before fingers', () => {
    for (const recipe of PITCH_RECIPES) {
      const res = simulateBreakingPitch({
        input: { ...recipe.input, lefty: false },
      });
      const frame = computeReleaseFrame(res, 0.0);
      expect(frame.lastFinger.releaseMs).toBe(0);
      expect(frame.fingers.thumb.releaseMs).toBeLessThan(0);

      // Verify release contact state transitions cleanly before & after 0ms
      const pre = computeReleaseFrame(res, -8.0);
      const post = computeReleaseFrame(res, 2.0);
      expect(pre.fingers.thumb.inContact).toBe(true);
      expect(post.lastFinger.inContact).toBe(false);
    }
  });

  it('Left-handed pitcher mirrors contact normals and pull forces consistently with mirrored axisScene', () => {
    const sweeper = PITCH_RECIPES.find((r) => r.id === 'sweeper')!;
    const rhp = simulateBreakingPitch({ input: { ...sweeper.input, lefty: false } });
    const lhp = simulateBreakingPitch({ input: { ...sweeper.input, lefty: true } });

    const fR = computeReleaseFrame(rhp, 0.0);
    const fL = computeReleaseFrame(lhp, 0.0);

    // Torque consistency still holds to < 0.1 deg for lefty!
    const torqL = new THREE.Vector3();
    for (const id of FINGER_ORDER) {
      torqL.add(fL.fingers[id].contactNormal.clone().cross(fL.fingers[id].pullForce));
    }
    const errDeg = (torqL.normalize().angleTo(fL.axisScene) * 180) / Math.PI;
    expect(errDeg).toBeLessThan(0.1);

    // Horizontal force of decisive middle finger flips sign for lefty!
    expect(fL.fingers.middle.pullForce.x).toBeCloseTo(-fR.fingers.middle.pullForce.x, 3);
  });
});
