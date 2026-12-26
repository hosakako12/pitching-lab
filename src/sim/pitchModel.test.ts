import { describe, expect, it } from 'vitest';
import {
  armSlotTilt,
  DEFAULT_PROFILE,
  GRIP_STYLE_LIST,
  INPUT_LIMITS,
  PITCH_RECIPES,
  resolveGripStyle,
  SEAM_GRIP_LIST,
  SEAM_ORIENTATION_LIST,
  simulateBreakingPitch,
  toRelease,
  type GripStyleId,
  type PitcherInput,
} from './pitchModel';
import { computeReleaseFrame } from './releaseKinematics';

const neutral: PitcherInput = {
  alpha: 40, psi: 0, tau: 0, gripStyle: 'standard', seam: 'four', effort: 1, grip: 0.7, lefty: false,
};
const throwIt = (patch: Partial<PitcherInput>) => simulateBreakingPitch({ input: { ...neutral, ...patch } });

describe('Opus 5.6 5-Input Breaking Ball Acceptance Tests', () => {
  // league ranges at 150 km/h, 2300 rpm from a 3/4 slot
  const expectedRanges: Record<string, { ivb: [number, number]; hb: [number, number]; kmh?: [number, number]; rpm?: [number, number] }> = {
    fourSeam: { ivb: [38, 45], hb: [15, 22] },
    sinker: { ivb: [12, 24], hb: [29, 41] },
    cutter: { ivb: [18, 29], hb: [-14, -4] },
    gyroSlider: { ivb: [-4, 8], hb: [-14, -4] },
    sweeper: { ivb: [-5, 8], hb: [-44, -32] },
    curveball: { ivb: [-38, -24], hb: [-26, -14] },
    knuckleCurve: { ivb: [-40, -26], hb: [-24, -12] },
    changeup: { ivb: [10, 22], hb: [28, 39], kmh: [132, 137] },
    splitter: { ivb: [2, 14], hb: [12, 23], rpm: [1050, 1350] },
  };

  for (const recipe of PITCH_RECIPES) {
    for (const compareMode of ['same_launch', 'aim_zone'] as const) {
      it(`${recipe.nameJa} hits expected IVB & HB range (${compareMode})`, () => {
        const res = simulateBreakingPitch({
          input: { ...recipe.input, lefty: false },
          profile: DEFAULT_PROFILE,
          compareMode,
        });
        const range = expectedRanges[recipe.id];
        const within = (what: string, v: number, [lo, hi]: [number, number] = [-Infinity, Infinity]) => {
          expect(v, `${recipe.id} ${what}`).toBeGreaterThanOrEqual(lo);
          expect(v, `${recipe.id} ${what}`).toBeLessThanOrEqual(hi);
        };
        within('IVB', res.ivbCm, range.ivb);
        within('HB', res.hbCm, range.hb);
        within('km/h', res.release.kmh, range.kmh);
        within('rpm', res.release.rpm, range.rpm);
      });
    }
    it(`${recipe.nameJa} uses only twists a hand can do, and is recognised by name`, () => {
      for (const k of ['alpha', 'psi', 'tau', 'effort', 'grip'] as const) {
        expect(recipe.input[k], k).toBeGreaterThanOrEqual(INPUT_LIMITS[k][0]);
        expect(recipe.input[k], k).toBeLessThanOrEqual(INPUT_LIMITS[k][1]);
      }
      const label = throwIt(recipe.input).pitchLabelJa;
      const want: Record<string, string> = { sinker: 'シンカー / 2シーム', gyroSlider: 'ジャイロスライダー' };
      expect(label).toBe(want[recipe.id] ?? recipe.nameJa);
    });
  }

  it('the arm slot tilts a plain four-seam the way tracking data shows', () => {
    const slots: Array<[alpha: number, tilt: [number, number], ivb: [number, number], hb: [number, number]]> = [
      [72, [11, 13], [40, 46], [9.5, 13]],
      [40, [24, 26], [40, 43], [17, 21]],
      [0, [55, 58], [22, 26], [35, 39]],
      [-22, [76, 80], [0, 15], [42, 46]],
    ];
    for (const [alpha, tilt, ivb, hb] of slots) {
      const res = throwIt({ alpha });
      for (const [v, [lo, hi]] of [[armSlotTilt(alpha), tilt], [res.ivbCm, ivb], [res.hbCm, hb]] as Array<[number, [number, number]]>) {
        expect(v, `slot ${alpha}`).toBeGreaterThanOrEqual(lo);
        expect(v, `slot ${alpha}`).toBeLessThanOrEqual(hi);
      }
      expect(res.pitchLabelJa).toBe('4シーム');
    }
  });

  it('NO combination of grip, seam, twist, slot and force leaves the range of real pitches', () => {
    const alphas = [-25, -10, 10, 40, 75];
    const psis = [-32, -15, 0, 20, 60, 90, 105, 115, 125, 138];
    const taus = [-32, -10, 0, 16, 32];
    const bad: string[] = [];
    for (const alpha of alphas) for (const psi of psis) for (const tau of taus)
      for (const { id: gripStyle } of GRIP_STYLE_LIST) for (const { id: seam } of SEAM_ORIENTATION_LIST)
        for (const effort of [0.6, 1]) for (const grip of [0, 0.7, 1]) {
          const r = throwIt({ alpha, psi, tau, gripStyle, seam, effort, grip });
          const wake = Math.hypot(r.hbSswCm, r.ivbSswCm);
          if (!(Math.abs(r.hbCm) <= 49 && r.ivbCm >= -46 && r.ivbCm <= 50 && wake <= 11)) {
            bad.push(`${[alpha, psi, tau, gripStyle, seam, effort, grip].join('/')} HB ${r.hbCm.toFixed(1)} IVB ${r.ivbCm.toFixed(1)} SSW ${wake.toFixed(1)}`);
          }
        }
    expect(bad.slice(0, 10), `${bad.length} outside`).toEqual([]);
  }, 60000);

  it('inputs beyond the human range are held at the limit', () => {
    const far = throwIt({ alpha: -80, psi: -90, tau: 90, seam: 'index' });
    const edge = throwIt({ alpha: -25, psi: -32, tau: 32, seam: 'index' });
    expect(far.release).toEqual(edge.release);
  });

  it('pronating harder costs speed and spin efficiency', () => {
    const straight = toRelease(neutral);
    const turned = toRelease({ ...neutral, psi: -32 });
    expect(1 - turned.kmh / straight.kmh).toBeGreaterThan(0.02);
    expect(1 - turned.kmh / straight.kmh).toBeLessThan(0.035);
    expect(turned.eff).toBeLessThan(0.9);
    expect(turned.rpm).toBeLessThan(straight.rpm);
  });

  it('every grip style changes the ball its own way', () => {
    const at = (gripStyle: GripStyleId, patch: Partial<PitcherInput> = {}) => throwIt({ ...patch, gripStyle });
    const rpm = (['shallow', 'standard', 'deep', 'threeFinger', 'split'] as const).map((g) => at(g).release.rpm);
    expect([...rpm].sort((a, b) => b - a)).toEqual(rpm);
    expect(at('split').release.rpm / at('standard').release.rpm).toBeCloseTo(0.52, 2);
    const slower = (g: GripStyleId) => at('standard').release.kmh - at(g).release.kmh;
    expect(slower('circle')).toBeGreaterThan(12);
    expect(slower('circle')).toBeLessThan(16);
    expect(slower('threeFinger')).toBeGreaterThan(slower('circle'));
    expect(slower('deep')).toBeLessThan(5);
    // fade and sink of the deeper grips, gravity drop of the fork
    expect(at('deep').ivbCm).toBeLessThan(at('standard').ivbCm - 2);
    expect(at('circle').hbCm / at('circle').ivbCm).toBeGreaterThan(1.2 * (at('standard').hbCm / at('standard').ivbCm));
    expect(at('split').ivbCm).toBeLessThan(at('standard').ivbCm - 10);
    // the seams the fork likes push it further down than the same seams in a normal grip
    const push = (g: GripStyleId) => at(g, { seam: 'two', psi: -15 }).ivbSswCm;
    expect(push('split')).toBeLessThan(push('standard') - 3);
    // a fingertip grip forgives less
    const slip = (g: GripStyleId) => 1 - at(g, { grip: 0.3 }).release.rpm / at(g).release.rpm;
    expect(slip('shallow')).toBeGreaterThan(slip('standard'));
    // the spiked index finger hands the work to the middle finger and leaves first
    const pull = (g: GripStyleId) => {
      const { fingers } = computeReleaseFrame(at(g), 0);
      return { share: fingers.middle.pullForce.length() / fingers.index.pullForce.length(), index: fingers.index.releaseMs };
    };
    expect(pull('spike').share).toBeGreaterThan(2 * pull('standard').share);
    expect(pull('spike').index).toBe(-0.8);
    expect(pull('spike').index).toBeLessThan(pull('standard').index);
    const curve = { psi: 129, tau: 0 };
    expect(at('spike', curve).ivbCm).toBeLessThan(at('standard', curve).ivbCm);
    expect(at('spike', curve).release.kmh).toBeGreaterThan(at('standard', curve).release.kmh);
  });

  it('inputs without a grip style keep working', () => {
    const { gripStyle: _, ...old } = neutral;
    expect(resolveGripStyle({ seam: 'four' })).toBe('standard');
    expect(toRelease({ ...old, seam: 'split' })).toEqual(toRelease({ ...neutral, gripStyle: 'split', seam: 'two' }));
    expect(toRelease({ ...old, seam: 'change' })).toEqual(toRelease({ ...neutral, gripStyle: 'circle', seam: 'two' }));
  });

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
