import { describe, expect, it } from 'vitest';
import golden from './__golden__/pitches.json';
import { differsFromRecipe, matchingRecipeId } from './bullpen';
import { goldenRows } from './golden';
import {
  FINE_LIMITS, GRIP_STYLE_LIST, PITCH_RECIPES, SEAM_ORIENTATION_LIST, simulateBreakingPitch, toRelease, type PitcherInput,
} from './pitchModel';
import { computeReleaseFrame } from './releaseKinematics';
import { mergeInput } from './sanitize';

const neutral: PitcherInput = {
  alpha: 40, psi: 0, tau: 0, gripStyle: 'standard', seam: 'four', effort: 1, grip: 0.7, lefty: false,
};
const throwIt = (patch: Partial<PitcherInput>) => simulateBreakingPitch({ input: { ...neutral, ...patch } });
const recipe = (id: string): PitcherInput => ({ ...PITCH_RECIPES.find((r) => r.id === id)!.input, lefty: false });
/** the twist each seam placement is made for */
const PSI = { four: 5, two: -15, index: -15, slider: 90, middle: 110 } as const;
const SEAMS = ['four', 'two', 'index', 'slider', 'middle'] as const;

describe('fine levers at rest', () => {
  it.each([['absent', {}], ['zero', { seamMm: 0, press: 0 }]] as const)('%s: every pitch flies exactly as before', (_, extra) => {
    const now = goldenRows(extra);
    expect(Object.keys(now)).toEqual(Object.keys(golden));
    const moved = Object.entries(golden).filter(([k, v]) => v.some((x, i) => Math.abs(x - now[k][i]) > 1e-8)).map(([k]) => k);
    expect(moved).toEqual([]);
  });
});

describe('seam offset', () => {
  it('moves every placement about a centimetre per millimetre, without a jump', () => {
    for (const seam of SEAMS) {
      const at = (seamMm: number) => {
        const r = throwIt({ seam, psi: PSI[seam], seamMm });
        return [r.hbCm, r.ivbCm];
      };
      const [x0, z0] = at(0);
      for (const mm of [-1, 1]) {
        const [x, z] = at(mm);
        const d = Math.hypot(x - x0, z - z0);
        expect(d, `${seam} ${mm}mm`).toBeGreaterThan(0.5);
        expect(d, `${seam} ${mm}mm`).toBeLessThan(1.3);
      }
      let prev = at(-6);
      for (let i = -59; i <= 60; i++) {
        const p = at(i / 10);
        expect(Math.hypot(p[0] - prev[0], p[1] - prev[1]), `${seam} ${i / 10}mm`).toBeLessThan(0.2);
        prev = p;
      }
    }
  });

  it('turns the wake as well: more than 20 degrees over the range on every seam that has one', () => {
    const angle = (seam: 'two' | 'index' | 'middle', seamMm: number) => {
      const [x, , z] = toRelease({ ...neutral, seam, psi: PSI[seam], seamMm }).sswDirLocal;
      return (Math.atan2(x, z) * 180) / Math.PI;
    };
    for (const seam of ['two', 'index', 'middle'] as const) {
      const turn = (((angle(seam, 4) - angle(seam, -4)) % 360) + 360) % 360;
      expect(turn, seam).toBeGreaterThan(20);
      expect(turn, seam).toBeLessThan(150);
    }
  });

  it('pushes symmetric seams to the arm side with +, to the glove side with -', () => {
    for (const seam of ['four', 'slider'] as const) {
      expect(throwIt({ seam, psi: PSI[seam], seamMm: 3 }).hbSswCm).toBeGreaterThan(1.5);
      expect(throwIt({ seam, psi: PSI[seam], seamMm: -3 }).hbSswCm).toBeLessThan(-1.5);
    }
  });
});

describe('finger pressure', () => {
  it('turns a fastball, widens a sweeper, and does nothing under a spiked finger', () => {
    const hb = (id: string, press: number) => simulateBreakingPitch({ input: { ...recipe(id), press } }).hbCm;
    expect(hb('fourSeam', -1)).toBeGreaterThan(hb('fourSeam', 0) + 3);
    expect(hb('fourSeam', 1)).toBeLessThan(hb('fourSeam', 0) - 3);
    expect(hb('sweeper', 1)).toBeLessThan(hb('sweeper', 0) - 2);
    expect(hb('sweeper', -1)).toBeGreaterThan(hb('sweeper', 0) + 2);
    expect(toRelease({ ...recipe('knuckleCurve'), press: 1 })).toEqual(toRelease(recipe('knuckleCurve')));
  });

  it('loads the finger it names, and leaves the order of the release alone', () => {
    for (const { id: gripStyle } of GRIP_STYLE_LIST) {
      const at = (press: number) => computeReleaseFrame(throwIt({ gripStyle, press }), 0);
      const [lo, mid, hi] = [at(-1), at(0), at(1)];
      const [a, b] = gripStyle === 'circle' ? (['middle', 'ring'] as const) : (['index', 'middle'] as const);
      const share = (f: typeof lo) => f.fingers[b].weight / (f.fingers[a].weight + f.fingers[b].weight);
      if (gripStyle === 'spike') expect(share(hi)).toBe(share(lo));
      else {
        expect(share(hi)).toBeGreaterThan(share(mid) + 0.1);
        expect(share(lo)).toBeLessThan(share(mid) - 0.1);
      }
      expect(hi.lastFinger.id).toBe(mid.lastFinger.id);
      expect(lo.releaseSequence.map((f) => f.releaseMs)).toEqual(mid.releaseSequence.map((f) => f.releaseMs));
    }
  });
});

describe('both levers', () => {
  it('stay inside the range of real pitches at their end stops', () => {
    const bad: string[] = [];
    for (const alpha of [-25, 0, 10, 40, 75]) for (const psi of [-32, -15, 0, 60, 90, 105, 115, 138]) for (const tau of [-32, 0, 32])
      for (const { id: gripStyle } of GRIP_STYLE_LIST) for (const { id: seam } of SEAM_ORIENTATION_LIST)
        for (const seamMm of [-6, 0, 6]) for (const press of [-1, 1]) {
          const r = throwIt({ alpha, psi, tau, gripStyle, seam, seamMm, press });
          const wake = Math.hypot(r.hbSswCm, r.ivbSswCm);
          if (!(Math.abs(r.hbCm) <= 49 && r.ivbCm >= -46 && r.ivbCm <= 50 && wake <= 11)) {
            bad.push(`${[alpha, psi, tau, gripStyle, seam, seamMm, press].join('/')} HB ${r.hbCm.toFixed(1)} IVB ${r.ivbCm.toFixed(1)} SSW ${wake.toFixed(1)}`);
          }
        }
    expect(bad.slice(0, 10), `${bad.length} outside`).toEqual([]);
  }, 60000);

  it('mirror exactly for a left-hander', () => {
    for (const { input } of PITCH_RECIPES) for (const seamMm of [-4, 2.5]) for (const press of [-0.6, 1]) {
      const r = simulateBreakingPitch({ input: { ...input, seamMm, press, lefty: false } });
      const l = simulateBreakingPitch({ input: { ...input, seamMm, press, lefty: true } });
      expect(l.hbCm).toBeCloseTo(r.hbCm, 6);
      expect(l.ivbCm).toBeCloseTo(r.ivbCm, 6);
      expect(l.hbCatcherCm).toBeCloseTo(-r.hbCatcherCm, 6);
    }
  });

  it('are stored in steps, inside their limits, and not at all at rest', () => {
    const plain = recipe('sinker');
    expect(mergeInput(plain, { seamMm: 0, press: 0 })).toEqual(plain);
    expect('seamMm' in mergeInput(plain, { seamMm: 0.04 })).toBe(false);
    expect(mergeInput(plain, { seamMm: 2.34 }).seamMm).toBe(2.3);
    expect(mergeInput(plain, { seamMm: 99, press: -99 })).toMatchObject({ seamMm: FINE_LIMITS.seamMm[1], press: FINE_LIMITS.press[0] });
    const held = mergeInput(plain, { seamMm: 2, press: 0.5 });
    expect(mergeInput(held, { seamMm: NaN, press: 'x' as unknown as number })).toEqual(held);
    expect('press' in mergeInput(held, { press: 0 })).toBe(false);
    // another placement takes the offset with it, the same one does not; the pressure stays with the hand
    expect(mergeInput(held, { seam: 'index' })).toEqual(held);
    const moved = mergeInput(held, { seam: 'two' });
    expect(moved.press).toBe(0.5);
    expect('seamMm' in moved).toBe(false);
  });

  it('make a pitch its own, not the recipe', () => {
    const plain = recipe('sinker');
    expect(matchingRecipeId({ ...plain, seamMm: 0, press: 0 })).toBe('sinker');
    expect(differsFromRecipe({ ...plain, seamMm: 0.1 }, 'sinker')).toBe(true);
    expect(differsFromRecipe({ ...plain, press: 0.05 }, 'sinker')).toBe(true);
  });
});
