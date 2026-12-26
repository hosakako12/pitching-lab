import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { PITCH_RECIPES, simulateBreakingPitch } from '../sim/pitchModel';
import type { FingerId } from '../sim/releaseKinematics';
import { playbackRate } from './cameraRig';
import {
  boneGaps, fingerDistalSegment, gripOrientation, GRIP_POSES, gripContacts, ReleaseClip, seamPoint,
} from './releaseClip';

const clips = PITCH_RECIPES.map((r) => ({
  id: r.id,
  seam: r.input.seam,
  clip: new ReleaseClip(simulateBreakingPitch({ input: { ...r.input, lefty: false } })),
}));

describe('Release choreography (skinned hand IK)', () => {
  it('keeps every gripping fingertip on the leather until its own release time', () => {
    const bad: string[] = [];
    for (const { id, clip } of clips) {
      for (const c of clip.contacts) {
        for (const t of [-10, -4, c.releaseMs]) {
          if (t > c.releaseMs) continue;
          const mm = clip.contactError(c.id, t) * 1000;
          if (Math.abs(mm) > 2) bad.push(`${id}/${c.id}@${t}: ${mm.toFixed(1)}mm`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('locks every primary finger on the ball through -2 ms: nothing lets go early', () => {
    const bad: string[] = [];
    for (const { id, seam, clip } of clips) {
      const primary: FingerId[] = seam === 'change' ? ['thumb', 'index', 'middle', 'ring'] : ['thumb', 'index', 'middle'];
      for (const f of primary) {
        const c = clip.contacts.find((x) => x.id === f)!;
        const min = f === 'thumb' ? -2.2 : -1.2;
        if (c.releaseMs < min) bad.push(`${id}/${f} lets go at ${c.releaseMs}`);
        for (let t = -15; t <= -2; t += 0.25) {
          const mm = clip.contactError(f, t) * 1000;
          if (Math.abs(mm) >= 1.5) bad.push(`${id}/${f}@${t}: ${mm.toFixed(1)}mm`);
        }
      }
      expect(clip.last.releaseMs, id).toBe(0);
    }
    expect(bad).toEqual([]);
  });

  it('the ball stays in the pocket until -3.5 ms, then rolls 8-11 mm onto the fingertips', () => {
    for (const { id, clip } of clips) {
      const at = (t: number) => {
        const p = clip.sample(t, clip.createPose());
        return p.ballPos.clone().sub(p.wristPos).applyQuaternion(p.handW.clone().invert());
      };
      expect(at(-15).distanceTo(at(-3.5)) * 1000, id).toBeLessThan(0.01);
      const roll = at(-3.5).distanceTo(at(0)) * 1000;
      expect(roll, id).toBeGreaterThan(8);
      expect(roll, id).toBeLessThan(11);
    }
  });

  it('after 0 ms the gap to every finger only grows, and no phalanx touches the ball', () => {
    const bad: string[] = [];
    const c = new THREE.Vector3();
    for (const { id, clip } of clips) {
      const prev: Partial<Record<FingerId, number>> = {};
      let lead = -1;
      for (let t = 0; t <= 15; t += 0.25) {
        const p = clip.sample(t, clip.createPose());
        c.copy(p.ballPos).sub(p.wristPos).applyQuaternion(p.handW.clone().invert());
        const far = -p.ballPos.z;
        if (far <= lead) bad.push(`${id} ball stalls @${t}`);
        lead = far;
        for (const f of ['thumb', 'index', 'middle', 'ring', 'pinky'] as const) {
          const [mid, tip] = boneGaps(f, p.joints[f], c).map((x) => x * 1000);
          if (mid < 6 || tip < 6) bad.push(`${id}/${f}@${t} bone ${mid.toFixed(1)}/${tip.toFixed(1)}`);
          if (!clip.contacts.some((x) => x.id === f)) continue;
          const mm = clip.contactError(f, t) * 1000;
          if (mm < (prev[f] ?? -Infinity) - 0.05) bad.push(`${id}/${f}@${t} gap shrinks ${prev[f]!.toFixed(1)}->${mm.toFixed(1)}`);
          prev[f] = mm;
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('the hand carries the ball at its exit velocity: position and speed are continuous at 0 ms', () => {
    for (const { id, clip } of clips) {
      const at = (t: number) => clip.sample(t, clip.createPose()).ballPos.clone();
      const h = 0.01;
      const before = at(0).sub(at(-h)).divideScalar(h);
      const after = at(h).sub(at(0)).divideScalar(h);
      expect(before.distanceTo(after) / after.length(), id).toBeLessThan(0.03);
    }
  });

  it('the replay crawls through the seam rip without ever freezing', () => {
    for (let t = -15; t <= 15; t += 0.1) expect(playbackRate(t), `${t}`).toBeGreaterThan(1.4);
    for (let t = -2.5; t <= 1.5; t += 0.1) expect(playbackRate(t), `${t}`).toBeLessThan(2);
    expect(playbackRate(-10)).toBeGreaterThan(8);
    expect(playbackRate(8)).toBeGreaterThan(8);
  });

  it('puts a seam directly under the finger that owns the grip', () => {
    for (const seam of Object.keys(GRIP_POSES) as Array<keyof typeof GRIP_POSES>) {
      const inv = gripOrientation(seam).clone().invert();
      const n = gripContacts(seam).find((c) => c.id === GRIP_POSES[seam].lock)!.n.clone().applyQuaternion(inv);
      let best = Infinity;
      for (let i = 0; i < 2000; i++) best = Math.min(best, seamPoint((i / 2000) * Math.PI * 2).angleTo(n));
      expect(best * 36.6, seam).toBeLessThan(0.6);
    }
  });

  it('the ball leaves ahead of the hand and no freed finger cuts into it', () => {
    const worst: Record<string, [mm: number, t: number]> = {};
    const note = (key: string, mm: number, t: number) => {
      if (!worst[key] || mm < worst[key][0]) worst[key] = [Math.round(mm * 10) / 10, t];
    };
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    for (const { id, clip } of clips) {
      for (let t = -12; t <= 15; t += 0.5) {
        const p = clip.sample(t, clip.createPose());
        for (const f of ['thumb', 'index', 'middle', 'ring', 'pinky'] as const) {
          fingerDistalSegment(f, p.joints[f], a, b);
          c.copy(p.ballPos).sub(p.wristPos).applyQuaternion(p.handW.clone().invert());
          const seg = b.clone().sub(a);
          const k = THREE.MathUtils.clamp(c.clone().sub(a).dot(seg) / seg.lengthSq(), 0, 0.8);
          const mm = (c.distanceTo(a.clone().addScaledVector(seg, k)) - 0.0366) * 1000;
          if (mm < 3) note(`${id}/${f} depth`, mm, t);
          const lead = (clip.padWorld(f, p, new THREE.Vector3()).z - p.ballPos.z) * 1000;
          if (t >= 4 && lead < 15) note(`${id}/${f} lead`, lead, t);
        }
      }
    }
    expect(worst).toEqual({});
  });

  it('ball and joints move continuously through 0 ms and the spin axis is preserved', () => {
    for (const { id, clip } of clips) {
      const a = clip.sample(-0.02, clip.createPose());
      const b = clip.sample(0.02, clip.createPose());
      expect(a.ballPos.distanceTo(b.ballPos), id).toBeLessThan(0.002);
      expect(a.ballQ.angleTo(b.ballQ), id).toBeLessThan(0.05);
      const p = clip.sample(2, clip.createPose()).ballQ.clone();
      const q = clip.sample(3, clip.createPose()).ballQ.clone();
      const d = q.multiply(p.invert());
      const ax = new THREE.Vector3(d.x, d.y, d.z).normalize().multiplyScalar(Math.sign(d.w) || 1);
      expect(ax.angleTo(clip.axis), id).toBeLessThan(0.01);
    }
  });
});
