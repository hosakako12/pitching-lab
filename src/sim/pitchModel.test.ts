import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PROFILE,
  PITCH_RECIPES,
  SEAM_GRIP_LIST,
  simulateBreakingPitch,
  toRelease,
  type PitcherInput,
} from './pitchModel';

describe('Opus 5.6 5-Input Breaking Ball Acceptance Tests', () => {
  const expectedRanges: Record<string, { ivb: [number, number]; hb: [number, number] }> = {
    fourSeam: { ivb: [35, 48], hb: [10, 28] },
    sinker: { ivb: [10, 28], hb: [33, 48] },
    cutter: { ivb: [15, 30], hb: [-12, 0] },
    gyroSlider: { ivb: [-8, 10], hb: [-15, 0] },
    sweeper: { ivb: [-10, 8], hb: [-50, -30] },
    curveball: { ivb: [-45, -20], hb: [-30, -10] },
    changeup: { ivb: [8, 25], hb: [28, 45] },
    splitter: { ivb: [0, 15], hb: [15, 33] },
  };

  for (const recipe of PITCH_RECIPES) {
    it(`${recipe.nameJa} hits expected IVB & HB range`, () => {
      const res = simulateBreakingPitch({
        input: { ...recipe.input, lefty: false },
        profile: DEFAULT_PROFILE,
        compareMode: 'aim_zone',
      });
      const range = expectedRanges[recipe.id];
      expect(res.ivbCm, `${recipe.id} IVB=${res.ivbCm.toFixed(1)}`).toBeGreaterThanOrEqual(range.ivb[0]);
      expect(res.ivbCm, `${recipe.id} IVB=${res.ivbCm.toFixed(1)}`).toBeLessThanOrEqual(range.ivb[1]);
      expect(res.hbCm, `${recipe.id} HB=${res.hbCm.toFixed(1)}`).toBeGreaterThanOrEqual(range.hb[0]);
      expect(res.hbCm, `${recipe.id} HB=${res.hbCm.toFixed(1)}`).toBeLessThanOrEqual(range.hb[1]);
    });
  }

  it('Continuous psi sweep (-60..150 deg, 1 deg steps) has zero jumps around 90 deg', () => {
    let prevIvb: number | null = null;
    let prevHb: number | null = null;
    for (let psi = -60; psi <= 150; psi += 1) {
      const res = simulateBreakingPitch({
        input: { alpha: 40, psi, tau: 10, seam: 'four', effort: 1.0, grip: 0.70, lefty: false },
        compareMode: 'same_launch',
      });
      expect(Number.isFinite(res.ivbCm)).toBe(true);
      expect(Number.isFinite(res.hbCm)).toBe(true);
      if (prevIvb !== null && prevHb !== null) {
        expect(Math.abs(res.ivbCm - prevIvb)).toBeLessThan(3.0);
        expect(Math.abs(res.hbCm - prevHb)).toBeLessThan(3.0);
      }
      prevIvb = res.ivbCm;
      prevHb = res.hbCm;
    }
  });

  it('Left-handed pitcher is an exact mirror image of right-handed pitcher', () => {
    for (const recipe of PITCH_RECIPES) {
      const rhp = simulateBreakingPitch({
        input: { ...recipe.input, lefty: false },
        compareMode: 'same_launch',
      });
      const lhp = simulateBreakingPitch({
        input: { ...recipe.input, lefty: true },
        compareMode: 'same_launch',
      });
      expect(lhp.ivbCm).toBeCloseTo(rhp.ivbCm, 1);
      // Arm-side HB matches in magnitude and sign; catcher-view HB flips sign!
      expect(lhp.hbCm).toBeCloseTo(rhp.hbCm, 1);
      expect(lhp.hbCatcherCm).toBeCloseTo(-rhp.hbCatcherCm, 1);
      expect(lhp.plateX).toBeCloseTo(-rhp.plateX, 2);
      expect(lhp.plateZ).toBeCloseTo(rhp.plateZ, 2);
    }
  });

  it('Grip pressure has smooth transitions at 0.65 and 0.75 and drops on both extremes', () => {
    const base: Omit<PitcherInput, 'grip'> = {
      alpha: 40,
      psi: 10,
      tau: 0,
      seam: 'four',
      effort: 1.0,
      lefty: false,
    };
    const rOpt = toRelease({ ...base, grip: 0.70 });
    const r64 = toRelease({ ...base, grip: 0.649 });
    const r65 = toRelease({ ...base, grip: 0.65 });
    const r75 = toRelease({ ...base, grip: 0.75 });
    const r76 = toRelease({ ...base, grip: 0.751 });
    const rLoose = toRelease({ ...base, grip: 0.15 });
    const rTight = toRelease({ ...base, grip: 1.0 });

    expect(Math.abs(r64.rpm - r65.rpm)).toBeLessThan(2);
    expect(Math.abs(r76.rpm - r75.rpm)).toBeLessThan(2);
    expect(rLoose.rpm).toBeLessThan(rOpt.rpm * 0.8);
    expect(rTight.rpm).toBeLessThan(rOpt.rpm * 0.9);
    expect(rTight.kmh).toBeLessThan(rOpt.kmh);
  });

  it('Curveball in same_launch mode keeps accurate IVB/HB without ground-clamp corruption', () => {
    const curve = PITCH_RECIPES.find((r) => r.id === 'curveball')!;
    const res = simulateBreakingPitch({
      input: { ...curve.input, lefty: false },
      profile: DEFAULT_PROFILE,
      compareMode: 'same_launch',
    });
    expect(res.ivbCm).toBeGreaterThanOrEqual(-45);
    expect(res.ivbCm).toBeLessThanOrEqual(-20);
    expect(res.hbCm).toBeGreaterThanOrEqual(-30);
    expect(res.hbCm).toBeLessThanOrEqual(-10);
  });

  it('Holding SSW OFF in aim_zone mode visibly shifts Sweeper plate location by SSW delta', () => {
    const sweeper = PITCH_RECIPES.find((r) => r.id === 'sweeper')!;
    const withSsw = simulateBreakingPitch({
      input: { ...sweeper.input, lefty: false },
      compareMode: 'aim_zone',
      disableSsw: false,
    });
    const noSsw = simulateBreakingPitch({
      input: { ...sweeper.input, lefty: false },
      compareMode: 'aim_zone',
      disableSsw: true,
    });
    expect(Math.abs(withSsw.plateX - noSsw.plateX) * 100).toBeGreaterThan(6);
  });

  it('Extreme boundary inputs never produce NaN', () => {
    const alphas = [-30, 80];
    const psis = [-60, 90, 150];
    const taus = [-50, 60];
    const efforts = [0.6, 1.0];
    const grips = [0.0, 1.0];

    for (const alpha of alphas) {
      for (const psi of psis) {
        for (const tau of taus) {
          for (const effort of efforts) {
            for (const grip of grips) {
              const res = simulateBreakingPitch({
                input: {
                  alpha,
                  psi,
                  tau,
                  seam: SEAM_GRIP_LIST[0].id,
                  effort,
                  grip,
                  lefty: false,
                },
                compareMode: 'same_launch',
              });
              expect(Number.isFinite(res.ivbCm)).toBe(true);
              expect(Number.isFinite(res.hbCm)).toBe(true);
              expect(Number.isFinite(res.plateX)).toBe(true);
              expect(Number.isFinite(res.plateZ)).toBe(true);
            }
          }
        }
      }
    }
  });
});
