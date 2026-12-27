import { beforeEach, describe, expect, it } from 'vitest';
import { recipeDelta } from '../sim/bullpen';
import { INPUT_LIMITS, PITCH_RECIPES, simulateBreakingPitch, type GripStyleId, type SeamGripId } from '../sim/pitchModel';
import { PROFILE_LIMITS } from '../sim/sanitize';
import {
  selectBaseResult, selectBreakPreview, selectGhostPreview, selectRecipeDelta, usePitchStore,
} from './usePitchStore';

const initial = usePitchStore.getState();
const get = usePitchStore.getState;
beforeEach(() => usePitchStore.setState(initial, true));

const CHANGES: Array<[string, () => void]> = [
  ['recipe', () => get().applyRecipe('curveball')],
  ['grip style', () => get().setGripStyle('circle')],
  ['seam', () => get().setSeam('middle')],
  ['throwing hand', () => get().toggleLefty()],
  ['arm slot', () => get().setInputPartial({ alpha: 0 }, true)],
];

describe('choosing another pitch', () => {
  it.each(CHANGES)('restarts the running one-take shot from the layback: %s', (_, change) => {
    for (const t of [-3, 200]) {
      get().setReleaseTimeMs(t);
      change();
      expect(get().releaseTimeMs).toBe(-15);
      expect(get().releasePlaying).toBe(true);
    }
  });

  it.each(CHANGES)('keeps a paused moment in the hand: %s', (_, change) => {
    get().setReleasePlaying(false);
    get().setReleaseTimeMs(-3);
    change();
    expect(get().releaseTimeMs).toBe(-3);
    expect(get().releasePlaying).toBe(false);
  });

  it.each(CHANGES)('a pitch paused in the mitt stays in the mitt: %s', (_, change) => {
    get().setReleasePlaying(false);
    get().setReleaseTimeMs(1e6);
    change();
    expect(get().releaseTimeMs).toBe(get().currentResult.flightTimeMs);
  });

  it('a drag that shortens the flight never leaves the clock behind the catch', () => {
    get().applyRecipe('curveball');
    get().setReleasePlaying(false);
    get().setReleaseTimeMs(get().currentResult.flightTimeMs - 2);
    get().setInputPartial({ psi: 0, effort: 1 });
    expect(get().releaseTimeMs).toBeLessThanOrEqual(get().currentResult.flightTimeMs);
  });

  it('play on a caught ball starts over', () => {
    get().setReleasePlaying(false);
    get().setReleaseTimeMs(1e6);
    get().setReleasePlaying(true);
    expect(get().releaseTimeMs).toBe(-15);
  });
});

describe('bullpen', () => {
  it.each(CHANGES)('a new setup waits for the throw button: %s', (_, change) => {
    get().setCameraView('bullpen');
    const { history } = get();
    change();
    get().throwCurrentPitch(true); // what a slider does when it is let go
    expect(get().bullpenThrows).toEqual([]);
    expect(get().history).toBe(history);
  });

  it('throws what is set up at the cursor and keeps six', () => {
    get().setCameraView('bullpen');
    get().setTarget(0.2, 0.5);
    for (const id of ['fourSeam', 'sweeper', 'splitter', 'curveball', 'sinker', 'cutter', 'changeup']) {
      get().applyRecipe(id);
      get().throwBullpen();
    }
    const throws = get().bullpenThrows;
    expect(throws.map((t) => t.n)).toEqual([7, 6, 5, 4, 3, 2]);
    for (const t of throws) expect(t.missCm).toBeLessThan(1);
    expect(throws[0].result.input).toEqual(get().input);
    get().clearBullpenThrows();
    get().throwBullpen();
    expect(get().bullpenThrows).toHaveLength(1);
    expect(get().bullpenThrows[0]).toMatchObject({ n: 1, deltaKmh: null });
  });

  it('keeps the cursor inside its bounds', () => {
    get().setCameraView('bullpen');
    get().setTarget(9, 9);
    expect([get().targetX, get().targetZ]).toEqual([0.42, 1.32]);
  });

  it('leaves the other views as they were and finds its own cursor again', () => {
    const before = get().currentResult;
    get().setCameraView('bullpen');
    get().setBullpenAimMode('same_launch');
    get().setTarget(0.4, 0.3);
    expect(get().currentResult.plateX).not.toBeCloseTo(before.plateX, 2);
    get().setCameraView('release');
    expect(get().currentResult.trajectory).toEqual(before.trajectory);
    expect([get().targetX, get().targetZ]).toEqual([0, 0.78]);
    get().setCameraView('bullpen');
    expect([get().targetX, get().targetZ]).toEqual([0.4, 0.3]);
  });

  it('同じ投げ出し: a four-seam reaches the cursor and a curve breaks away from it, each throw keeping its mode', () => {
    get().setCameraView('bullpen');
    get().setBullpenAimMode('same_launch');
    get().setTarget(0.1, 1.0);
    get().applyRecipe('fourSeam');
    get().throwBullpen();
    get().applyRecipe('curveball');
    get().throwBullpen();
    const [curve, ff] = get().bullpenThrows;
    expect(ff.aimMode).toBe('same_launch');
    expect(ff.missCm).toBeLessThan(8);
    expect(curve.arrivalZ).toBeLessThan(ff.arrivalZ - 0.3);
    expect(curve.missCm).toBeGreaterThan(30);
    // switching the mode afterwards changes the next throw, not the record
    get().setBullpenAimMode('aim_zone');
    expect(get().bullpenThrows[0].aimMode).toBe('same_launch');
    get().throwBullpen();
    expect(get().bullpenThrows[0]).toMatchObject({ aimMode: 'aim_zone', n: 3 });
    expect(get().bullpenThrows[0].missCm).toBeLessThan(1);
  });

  it('a paused catch is still a catch after a visit to the bullpen', () => {
    get().setReleasePlaying(false);
    get().setReleaseTimeMs(1e6);
    get().setCameraView('bullpen');
    get().applyRecipe('curveball');
    get().setCameraView('release');
    expect(get().releaseTimeMs).toBe(get().currentResult.flightTimeMs);
  });
});

describe('base recipe', () => {
  const bullpen = () => {
    get().setCameraView('bullpen');
    get().setBullpenAimMode('aim_zone');
  };

  it('starts on the four-seam and follows the chosen recipe', () => {
    expect(get().baseRecipeId).toBe('fourSeam');
    get().applyRecipe('curveball');
    expect(get().baseRecipeId).toBe('curveball');
    expect(selectRecipeDelta(get())).toBeNull();
    expect(selectBaseResult(get())).toBeNull();
  });

  it('measures a changed grip against the recipe, apples to apples: same slot, same hand, same spot', () => {
    bullpen();
    get().applyRecipe('curveball');
    get().setInputPartial({ alpha: 10 });
    get().toggleLefty();
    get().setGripStyle('spike');
    const s = get();
    expect(s.baseRecipeId).toBe('curveball');
    const base = selectBaseResult(s)!;
    expect(base.input).toMatchObject({ ...PITCH_RECIPES.find((r) => r.id === 'curveball')!.input, alpha: 10, lefty: true });
    const expected = simulateBreakingPitch({
      input: base.input, profile: s.profile, compareMode: 'aim_zone', targetX: s.targetX, targetZ: s.targetZ,
    });
    expect(base.hbCm).toBeCloseTo(expected.hbCm, 9);
    const d = selectRecipeDelta(s)!;
    expect(d).toEqual(recipeDelta(s.currentResult, expected, 'curveball'));
    expect(d.baseShortJa).toBe('カーブ');
    expect(Math.abs(d.deltaHbCm) + Math.abs(d.deltaIvbCm) + Math.abs(d.deltaKmh)).toBeGreaterThan(1);
  });

  it.each<[string, () => void]>([
    ['grip', () => get().setGripStyle('deep')],
    ['seam', () => get().setSeam('two')],
    ['twist', () => get().setInputPartial({ psi: 20 })],
    ['effort', () => get().setInputPartial({ effort: 0.8 })],
    ['grip pressure', () => get().setInputPartial({ grip: 0.95 })],
  ])('a change of %s shows a delta; the arm slot alone does not', (_, change) => {
    bullpen();
    get().setInputPartial({ alpha: 70 });
    expect(selectRecipeDelta(get())).toBeNull();
    change();
    expect(selectRecipeDelta(get())).not.toBeNull();
    expect(selectGhostPreview(get())).not.toBeNull();
  });

  it('goes back to the recipe, keeping the slot and the hand', () => {
    bullpen();
    get().applyRecipe('sweeper');
    get().setInputPartial({ alpha: 20 });
    get().toggleLefty();
    get().setGripStyle('standard');
    get().setInputPartial({ effort: 0.8 });
    get().resetToBaseRecipe();
    const s = get();
    expect(s.input).toEqual({ ...PITCH_RECIPES.find((r) => r.id === 'sweeper')!.input, alpha: 20, lefty: true });
    expect(s.baseRecipeId).toBe('sweeper');
    expect(selectRecipeDelta(s)).toBeNull();
    expect(selectGhostPreview(s)).toBeNull();
    // no pitch was thrown on the way
    expect(s.bullpenThrows).toEqual([]);
  });

  it('a hand that lands exactly on another recipe takes that one as its base', () => {
    const sl = PITCH_RECIPES.find((r) => r.id === 'gyroSlider')!.input;
    get().applyRecipe('cutter');
    get().setInputPartial({ psi: sl.psi, tau: sl.tau });
    expect(get().baseRecipeId).toBe('gyroSlider');
    expect(selectRecipeDelta(get())).toBeNull();
  });

  it('tags a throw with its grip so 標準 and 浅め can be told apart', () => {
    bullpen();
    get().throwBullpen();
    get().setGripStyle('shallow');
    get().throwBullpen();
    const [b, a] = get().bullpenThrows;
    expect(a).toMatchObject({ n: 1, baseRecipeId: 'fourSeam', custom: false, gripJa: null });
    expect(b).toMatchObject({ n: 2, baseRecipeId: 'fourSeam', custom: true, gripJa: '浅め' });
  });

  it('gives React the same answer until something it depends on changes', () => {
    bullpen();
    get().setGripStyle('deep');
    const a = get();
    expect(selectRecipeDelta(a)).toBe(selectRecipeDelta(a));
    expect(selectBreakPreview(a)).toBe(selectBreakPreview(a));
    expect(selectGhostPreview(a)).toBe(selectGhostPreview(a));
    get().toggleSound();
    expect(selectRecipeDelta(get())).toBe(selectRecipeDelta(a));
    get().setTarget(0.2, 1);
    expect(selectBreakPreview(get())).not.toBe(selectBreakPreview(a));
  });

  it('previews the pitch on hand and, faintly, its recipe: the grip moves the live arrow away from the ghost', () => {
    bullpen();
    for (const mode of ['aim_zone', 'same_launch'] as const) {
      get().setBullpenAimMode(mode);
      get().applyRecipe('fourSeam');
      const plain = selectBreakPreview(get());
      expect(plain.aimMode).toBe(mode);
      get().setGripStyle('deep');
      const deep = selectBreakPreview(get());
      const ghost = selectGhostPreview(get())!;
      expect(ghost.dz).toBeCloseTo(plain.dz, 9);
      expect(ghost.dz - deep.dz).toBeGreaterThan(0.04);
    }
  });
});

describe('malformed values never reach the simulation', () => {
  const BAD = [NaN, Infinity, -Infinity, undefined, null, '90', {}] as unknown as number[];

  it('ignores what is not a finite number', () => {
    const before = get();
    for (const v of BAD) {
      get().setInputPartial({ alpha: v, psi: v, tau: v, effort: v, grip: v });
      get().setProfile({ vmax: v, rpm0: v });
      get().setTarget(v, v);
      get().setReleaseTimeMs(v);
    }
    expect(get().input).toEqual(before.input);
    expect(get().profile).toEqual(before.profile);
    expect([get().targetX, get().targetZ, get().releaseTimeMs]).toEqual([before.targetX, before.targetZ, before.releaseTimeMs]);
    expect(Number.isFinite(get().currentResult.flightTimeMs)).toBe(true);
  });

  it('ignores unknown grips, including names inherited from Object', () => {
    const { input } = get();
    get().setSeam('constructor' as SeamGripId);
    get().setGripStyle('toString' as GripStyleId);
    expect(get().input).toEqual(input);
  });

  it('clamps numbers to what a pitcher can do', () => {
    get().setInputPartial({ alpha: 1e9, psi: -1e9 });
    get().setProfile({ vmax: 1e9, rpm0: -5 });
    get().setTarget(50, -50);
    expect(get().input.alpha).toBe(INPUT_LIMITS.alpha[1]);
    expect(get().input.psi).toBe(INPUT_LIMITS.psi[0]);
    expect(get().profile).toEqual({ vmax: PROFILE_LIMITS.vmax[1], rpm0: PROFILE_LIMITS.rpm0[0] });
    expect(Number.isFinite(get().currentResult.plateZ)).toBe(true);
  });
});
