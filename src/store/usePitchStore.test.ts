import { beforeEach, describe, expect, it } from 'vitest';
import { INPUT_LIMITS, type GripStyleId, type SeamGripId } from '../sim/pitchModel';
import { PROFILE_LIMITS } from '../sim/sanitize';
import { usePitchStore } from './usePitchStore';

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

  it('a paused catch is still a catch after a visit to the bullpen', () => {
    get().setReleasePlaying(false);
    get().setReleaseTimeMs(1e6);
    get().setCameraView('bullpen');
    get().applyRecipe('curveball');
    get().setCameraView('release');
    expect(get().releaseTimeMs).toBe(get().currentResult.flightTimeMs);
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
