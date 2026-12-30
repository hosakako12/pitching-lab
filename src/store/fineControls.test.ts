import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pickBattingCourse } from '../sim/batting';
import { WINDUP_MS } from '../sim/bullpen';
import { PITCH_RECIPES, resolveGripStyle } from '../sim/pitchModel';
import { pressPair } from '../sim/releaseKinematics';
import { SeededRng } from '../sim/rng';
import {
  cancelAutoPitchTimer, cancelBullpenTimer, READ_HOLD_MS, selectAbPair, selectAbStats, selectBaseResult, selectComparison,
  selectGhostPreview, selectPinName, selectRecipeDelta, usePitchStore,
} from './usePitchStore';

const initial = usePitchStore.getState();
const get = usePitchStore.getState;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  usePitchStore.setState(initial, true);
});
afterEach(() => {
  cancelBullpenTimer();
  cancelAutoPitchTimer();
  vi.useRealTimers();
});
const recipe = (id: string) => PITCH_RECIPES.find((r) => r.id === id)!.input;

describe('the fine levers with the presets', () => {
  it('another seam placement takes the offset back, not the pressure; a recipe takes both', () => {
    get().applyRecipe('sinker');
    get().setInputPartial({ seamMm: 2.4, press: 0.4 });
    get().setSeam('two');
    expect(get().input.press).toBe(0.4);
    expect(get().input).not.toHaveProperty('seamMm');
    get().setInputPartial({ seamMm: -1 });
    get().resetToBaseRecipe();
    expect(get().input).toEqual({ ...recipe('sinker'), alpha: 40, lefty: false });
  });

  it('a tenth of a millimetre is a change of the recipe, and back at zero it is the recipe again', () => {
    get().setInputPartial({ seamMm: 0.1 });
    expect(selectRecipeDelta(get())).not.toBeNull();
    get().setInputPartial({ seamMm: 0 });
    expect(selectRecipeDelta(get())).toBeNull();
  });
});

describe('この球を基準に', () => {
  it('compares with the pinned pitch instead of the recipe, and with the recipe again once it is let go', () => {
    get().applyRecipe('sweeper');
    get().setInputPartial({ seamMm: 1.5 });
    get().pinCurrent();
    expect(selectPinName(get())).toBe('スイーパー改');
    expect(selectBaseResult(get())).toBeNull();
    get().applyRecipe('gyroSlider');
    const base = selectBaseResult(get())!;
    expect(base.input).toEqual({ ...recipe('sweeper'), seamMm: 1.5, alpha: 40, lefty: false });
    expect(selectRecipeDelta(get())).toMatchObject({ baseId: 'sweeper', baseShortJa: 'スイーパー改' });
    expect(selectComparison(get())!.deltaHbCm).toBeCloseTo(get().currentResult.hbCm - base.hbCm, 9);
    expect(selectGhostPreview(get())).not.toBeNull();
    get().unpin();
    expect(selectBaseResult(get())).toBeNull();
    expect(selectPinName(get())).toBeNull();
  });

  it('follows the aim, the pitcher and his hand, and keeps the arm slot it was pinned with', () => {
    get().applyRecipe('sweeper');
    get().pinCurrent();
    get().applyRecipe('fourSeam');
    const before = selectBaseResult(get())!;
    get().setInputPartial({ alpha: 10 });
    get().toggleLefty();
    get().setProfile({ vmax: 140 });
    const now = selectBaseResult(get())!;
    expect(now.input).toMatchObject({ alpha: 40, lefty: true });
    expect(now.release.kmh).toBeLessThan(before.release.kmh);
    get().enterBullpen('pitch');
    get().setTarget(0.2, 1);
    const aimed = selectBaseResult(get())!;
    expect(aimed.plateX).toBeCloseTo(0.2, 1);
    expect(aimed.plateZ).toBeCloseTo(1, 1);
  });

  it('gives React the same answers until something changes', () => {
    get().pinCurrent();
    get().setInputPartial({ press: 0.5 });
    const a = get();
    get().toggleSound();
    for (const select of [selectBaseResult, selectComparison, selectRecipeDelta, selectGhostPreview]) {
      expect(select(a)).not.toBeNull();
      expect(select(get())).toBe(select(a));
    }
    expect(selectAbStats(get())).toBe(selectAbStats(a));
    expect(pressPair(resolveGripStyle(a.input))).toBe(pressPair(resolveGripStyle(a.input)));
  });
});

describe('a drag', () => {
  it('shows the movement while it lasts and a moment longer', () => {
    get().setDragging(true);
    expect(get()).toMatchObject({ isDragging: true, moveReadout: true });
    get().setInputPartial({ seamMm: 1 });
    get().setInputPartial({ seamMm: 2 });
    expect(get().dragTrail).toHaveLength(3);
    get().setDragging(false);
    vi.advanceTimersByTime(READ_HOLD_MS - 10);
    expect(get().moveReadout).toBe(true);
    vi.advanceTimersByTime(20);
    expect(get().moveReadout).toBe(false);
  });

  it('that is taken away puts everything back, the recipe it is compared with included', () => {
    get().applyRecipe('cutter');
    get().setInputPartial({ seamMm: 1 });
    const before = get();
    get().setDragging(true);
    // on the way it passes over another recipe
    get().setInputPartial({ ...recipe('gyroSlider'), seamMm: 0 });
    expect(get().baseRecipeId).toBe('gyroSlider');
    get().cancelDrag();
    expect(get().input).toEqual(before.input);
    expect(get().baseRecipeId).toBe('cutter');
    expect(get().currentResult.hbCm).toBeCloseTo(before.currentResult.hbCm, 9);
    expect(get()).toMatchObject({ isDragging: false, moveReadout: false });
  });

  it('is over at once when the ruler is touched or the control goes away', () => {
    get().setDragging(true);
    get().setDragging(false);
    get().endMoveReadout();
    expect(get().moveReadout).toBe(false);
    get().setDragging(true);
    get().setActiveTab('arm');
    expect(get()).toMatchObject({ isDragging: false, moveReadout: false });
  });
});

describe('A/B対決', () => {
  const enter = () => {
    get().enterBullpen('bat');
    get().setBattingAutoPitch(false);
    get().setBattingPitchMode('ab');
  };
  const whole = (seed: number) => {
    get().startBattingPitch(seed);
    const { battingAb: ab, bullpenLock: lock } = get();
    vi.advanceTimersByTime(WINDUP_MS);
    vi.advanceTimersByTime(get().battingArriveAt - Date.now() + 1);
    expect(get().bullpenPhase).toBe('result');
    return { ab, lock: lock!, last: get().battingLast! };
  };
  const tune = () => {
    get().applyRecipe('sweeper');
    get().setInputPartial({ seamMm: -3, press: 0.5 });
  };

  it('mixes the standard and the customised pitch about evenly, and the same seed is the same pitch', () => {
    tune();
    enter();
    const seen = { A: 0, B: 0 };
    for (let seed = 1; seed <= 60; seed++) {
      const { ab, lock, last } = whole(seed);
      seen[ab!]++;
      expect(last.ab).toBe(ab);
      expect(lock.input).toEqual(ab === 'B' ? get().input : { ...recipe('sweeper'), alpha: 40, lefty: false });
      // the course is the one either pitch would get
      expect([lock.targetX, lock.targetZ]).toEqual(pickBattingCourse(new SeededRng(seed), 'sweeper'));
      if (seed % 20 === 0) expect(whole(seed).ab).toBe(ab);
    }
    expect(Math.min(seen.A, seen.B)).toBeGreaterThan(15);
  });

  it('A is the pinned pitch once there is one, arm slot and all', () => {
    tune();
    get().pinCurrent();
    get().applyRecipe('fourSeam');
    get().setInputPartial({ alpha: 20 });
    enter();
    const A = [1, 2, 3, 4, 5, 6, 7, 8].map(whole).find((p) => p.ab === 'A')!;
    expect(A.lock.input).toMatchObject({ seamMm: -3, press: 0.5, alpha: 40 });
    expect(A.lock.baseRecipeId).toBe('sweeper');
  });

  it('counts each side by itself, and starts over when either pitch changes; the session goes on', () => {
    tune();
    enter();
    for (let seed = 1; seed <= 6; seed++) whole(seed);
    const { A, B } = selectAbStats(get());
    expect(A.takes + B.takes + A.whiffs + B.whiffs).toBe(6);
    get().bullpenReady();
    get().setInputPartial({ press: 0.45 });
    expect(selectAbStats(get()).A.takes + selectAbStats(get()).B.takes).toBe(0);
    whole(7);
    const next = selectAbStats(get());
    expect(next.A.takes + next.B.takes).toBe(1);
    expect(get().battingCount).toBe(7);
    get().resetBattingStats();
    expect(get().abStats.A.takes + get().abStats.B.takes).toBe(0);
  });

  it('with nothing to tell apart it throws the pitch on hand and says so', () => {
    enter();
    expect(selectAbPair(get())).toBeNull();
    const { ab, lock, last } = whole(3);
    expect(ab).toBeNull();
    expect(last.ab).toBeNull();
    expect(lock.input).toEqual(get().input);
  });
});
