import { describe, expect, it } from 'vitest';
import { fingerJoints, ReleaseClip } from '../render/releaseClip';
import {
  matchingVariant, PITCH_RECIPES, simulateBreakingPitch, variantsForRecipe, type PitcherInput,
} from './pitchModel';
import { FINGER_ORDER } from './releaseKinematics';
import { selectComparison, selectPinName, usePitchStore } from '../store/usePitchStore';

describe('per-pitch grip variants', () => {
  it('provides at least 3 distinct curated grips for every pitch recipe, with variant 0 matching the canonical recipe', () => {
    for (const r of PITCH_RECIPES) {
      const list = variantsForRecipe(r.id);
      expect(list.length, r.id).toBeGreaterThanOrEqual(3);
      const v0 = list[0];
      expect(matchingVariant(r.id, { ...r.input, lefty: false })?.id).toBe(v0.id);
      expect(matchingVariant(r.id, { ...r.input, lefty: true })?.id).toBe(v0.id);
      // all variant ids and labels are unique within a pitch
      expect(new Set(list.map((v) => v.id)).size).toBe(list.length);
      expect(new Set(list.map((v) => v.nameJa)).size).toBe(list.length);
    }
  });

  it('keeps every variant strictly within realistic MLB/NPB movement & SSW bounds on both hands', () => {
    for (const r of PITCH_RECIPES) {
      for (const v of variantsForRecipe(r.id)) {
        for (const lefty of [false, true]) {
          const input: PitcherInput = { ...v.input, alpha: 40, lefty };
          const res = simulateBreakingPitch({ input });
          expect(res.release.kmh, `${v.id} kmh`).toBeGreaterThan(95);
          expect(res.release.kmh, `${v.id} kmh`).toBeLessThanOrEqual(162);
          expect(Math.abs(res.hbCm), `${v.id} hb`).toBeLessThanOrEqual(49);
          expect(res.ivbCm, `${v.id} ivb`).toBeGreaterThanOrEqual(-46);
          expect(res.ivbCm, `${v.id} ivb`).toBeLessThanOrEqual(50);
          expect(Math.hypot(res.hbSswCm, res.ivbSswCm), `${v.id} ssw`).toBeLessThanOrEqual(12);
        }
      }
    }
  });

  it('makes every variant inside a pitch produce a clearly perceptible movement or velocity difference', () => {
    for (const r of PITCH_RECIPES) {
      const list = variantsForRecipe(r.id);
      const results = list.map((v) => simulateBreakingPitch({ input: { ...v.input, alpha: 40, lefty: false } }));
      for (let i = 0; i < results.length; i++) {
        for (let j = i + 1; j < results.length; j++) {
          const a = results[i];
          const b = results[j];
          const moveDiff = Math.hypot(a.hbCm - b.hbCm, a.ivbCm - b.ivbCm);
          const speedDiff = Math.abs(a.release.kmh - b.release.kmh);
          const rpmDiff = Math.abs(a.release.rpm - b.release.rpm);
          expect(
            moveDiff >= 3 || speedDiff >= 3 || rpmDiff >= 120,
            `${r.id}: ${list[i].id} vs ${list[j].id} too similar (move=${moveDiff.toFixed(1)}cm, kmh=${speedDiff.toFixed(1)}, rpm=${rpmDiff.toFixed(0)})`,
          ).toBe(true);
        }
      }
    }
  });

  it('keeps all 3D fingers cleanly positioned with finite joints for every variant', () => {
    for (const r of PITCH_RECIPES) {
      for (const v of variantsForRecipe(r.id)) {
        const res = simulateBreakingPitch({ input: { ...v.input, alpha: 40, lefty: false } });
        const clip = new ReleaseClip(res);
        const pose = clip.sample(0, clip.createPose());
        for (const id of FINGER_ORDER) {
          for (const pt of fingerJoints(id, pose.joints[id])) {
            expect(Number.isFinite(pt.x) && Number.isFinite(pt.y) && Number.isFinite(pt.z), `${v.id} ${id}`).toBe(true);
          }
        }
      }
    }
  });

  it('applies variants cleanly in the store while preserving arm slot/handedness, flashing readout, and naming pins', () => {
    const s = usePitchStore.getState();
    s.setCameraView('release');
    s.applyRecipe('splitter');
    s.setInputPartial({ alpha: 15 }, false);
    s.applyVariant('splitter', 'sp_sff');

    const after = usePitchStore.getState();
    expect(after.baseRecipeId).toBe('splitter');
    expect(after.input.alpha).toBe(15);
    expect(after.input.gripStyle).toBe('shallow');
    expect(after.moveReadout).toBe(true);
    expect(matchingVariant('splitter', after.input)?.id).toBe('sp_sff');
    // automatically compares against the canonical splitter when unpinned
    const cmp = selectComparison(after);
    expect(cmp).not.toBeNull();
    expect(Math.abs(cmp!.deltaKmh) + Math.hypot(cmp!.deltaHbCm, cmp!.deltaIvbCm)).toBeGreaterThan(2);

    // pinning names the variant explicitly
    after.pinCurrent();
    expect(selectPinName(usePitchStore.getState())).toBe('スプリット・高速SFF');
    usePitchStore.getState().unpin();
    usePitchStore.getState().endMoveReadout();
    usePitchStore.getState().applyRecipe('fourSeam');
  });
});
