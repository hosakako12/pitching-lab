import * as THREE from 'three';
import { expect, it } from 'vitest';
import { PITCH_RECIPES, simulateBreakingPitch } from '../sim/pitchModel';
import { FINGER_ORDER } from '../sim/releaseKinematics';
import type { ReleaseCameraAngle } from '../store/usePitchStore';
import { FOV, frameWidth, lensDirection, openDist, RIGS, trackAim } from './cameraRig';
import { fingerRotations, ReleaseClip } from './releaseClip';

/**
 * Pose sheet: the exact skeleton, ball and lens the app uses, as data.
 * scripts/preview_grip.py renders it in Cycles. After an intentional change to the motion: vitest run -u
 */
const r5 = (a: number[]) => a.map((x) => Math.round(x * 1e5) / 1e5 + 0);

it('pose sheet matches the reviewed choreography', async () => {
  const sheet: Record<string, unknown> = {};
  const aspect = 390 / 540;
  for (const recipe of PITCH_RECIPES) {
    const clip = new ReleaseClip(simulateBreakingPitch({ input: { ...recipe.input, lefty: false } }));
    for (const t of [-15, -9, -5, -3, -2, 0, 2, 5, 12]) {
      const p = clip.sample(t, clip.createPose());
      const bones: Record<string, number[]> = {};
      const s = (p.supinationDeg * Math.PI) / 180;
      const Y = new THREE.Vector3(0, 1, 0);
      const t1 = new THREE.Quaternion().setFromAxisAngle(Y, s * 0.34);
      const t2 = new THREE.Quaternion().setFromAxisAngle(Y, s * 0.78);
      bones.twist1 = r5(t1.toArray());
      bones.twist2 = r5(t1.clone().invert().multiply(t2).toArray());
      bones.hand = r5(t2.clone().invert().multiply(p.handR).toArray());
      const q = [0, 1, 2].map(() => new THREE.Quaternion());
      for (const id of FINGER_ORDER) {
        fingerRotations(id, p.joints[id], q);
        bones[`${id}_1`] = r5(q[0].toArray());
        bones[`${id}_2`] = r5(q[0].clone().invert().multiply(q[1]).toArray());
        bones[`${id}_3`] = r5(q[1].clone().invert().multiply(q[2]).toArray());
      }
      const cams: Record<string, unknown> = {};
      for (const [name, rig] of Object.entries(RIGS) as Array<[ReleaseCameraAngle, (typeof RIGS)['side']]>) {
        const aim = trackAim(p.wristPos, p.ballPos, rig.aim, t, new THREE.Vector3());
        const dir = lensDirection(rig.yaw, rig.pitch, new THREE.Vector3());
        const pos = aim.clone().addScaledVector(dir, openDist(rig.dist, t) * frameWidth(aspect));
        cams[name] = { aim: r5(aim.toArray()), pos: r5(pos.toArray()) };
      }
      sheet[`${recipe.id}@${t}`] = {
        wrist: r5(p.wristPos.toArray()), forearm: r5(p.forearmQ.toArray()),
        ball: r5(p.ballPos.toArray()), ballQ: r5(p.ballQ.toArray()), bones, cams, fov: FOV,
      };
    }
  }
  await expect(JSON.stringify(sheet, null, 1)).toMatchFileSnapshot('./__snapshots__/poses.json');
});
