import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recipeDelta, TARGET_HOME, WINDUP_MS } from '../sim/bullpen';
import { INPUT_LIMITS, PITCH_RECIPES, simulateBreakingPitch, type GripStyleId, type SeamGripId } from '../sim/pitchModel';
import { PROFILE_LIMITS } from '../sim/sanitize';
import { SWING_LEAD_MS } from '../sim/batting';
import {
  BATTED_MAX_MS, BATTED_PACE, BATTING_FIRST_MS, BATTING_GUARD_MS, BATTING_HOLD_MS, BATTING_NEXT_MS, BATTING_RESUME_MS, battedRevealMs,
  battedShowMs,
  cancelAutoPitchTimer, cancelBullpenTimer, RESULT_HOLD_MS, selectAtBatLive, selectBaseResult, selectBreakPreview, selectCourseSecret,
  selectGhostPreview, selectRecipeDelta, usePitchStore,
} from './usePitchStore';

const initial = usePitchStore.getState();
const get = usePitchStore.getState;
beforeEach(() => usePitchStore.setState(initial, true));
/** One pitch from the tap to the next set, without waiting for the clock. */
const pitch = () => {
  get().throwBullpen();
  get().bullpenLaunch();
  get().bullpenReady();
};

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
      pitch();
    }
    const throws = get().bullpenThrows;
    expect(throws.map((t) => t.n)).toEqual([7, 6, 5, 4, 3, 2]);
    for (const t of throws) expect(t.missCm).toBeLessThan(1);
    expect(throws[0].result.input).toEqual(get().input);
    get().clearBullpenThrows();
    pitch();
    expect(get().bullpenThrows).toHaveLength(1);
    expect(get().bullpenThrows[0]).toMatchObject({ n: 1, deltaKmh: null });
  });

  it('keeps the cursor inside its bounds', () => {
    get().setCameraView('bullpen');
    get().setTarget(9, 9);
    expect([get().targetX, get().targetZ]).toEqual([0.38, 1.3]);
  });

  it('leaves the other views as they were and finds its own cursor again', () => {
    const before = get().currentResult;
    get().setCameraView('bullpen');
    get().setBullpenAimMode('same_launch');
    get().setTarget(0.35, 0.3);
    expect(get().currentResult.plateX).not.toBeCloseTo(before.plateX, 2);
    get().setCameraView('release');
    expect(get().currentResult.trajectory).toEqual(before.trajectory);
    expect([get().targetX, get().targetZ]).toEqual([0, 0.78]);
    get().setCameraView('bullpen');
    expect([get().targetX, get().targetZ]).toEqual([0.35, 0.3]);
  });

  it('同じ投げ出し: a four-seam reaches the cursor and a curve breaks away from it, each throw keeping its mode', () => {
    get().setCameraView('bullpen');
    get().setBullpenAimMode('same_launch');
    get().setTarget(0.1, 1.0);
    get().applyRecipe('fourSeam');
    pitch();
    get().applyRecipe('curveball');
    pitch();
    const [curve, ff] = get().bullpenThrows;
    expect(ff.aimMode).toBe('same_launch');
    expect(ff.missCm).toBeLessThan(8);
    expect(curve.arrivalZ).toBeLessThan(ff.arrivalZ - 0.3);
    expect(curve.missCm).toBeGreaterThan(30);
    // switching the mode afterwards changes the next throw, not the record
    get().setBullpenAimMode('aim_zone');
    expect(get().bullpenThrows[0].aimMode).toBe('same_launch');
    pitch();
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

describe('1-tap pitching', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    get().setCameraView('bullpen');
  });
  afterEach(() => {
    cancelBullpenTimer();
    vi.useRealTimers();
  });

  it('one tap locks the course and starts the delivery; the ball leaves the hand at the end of it by itself', () => {
    expect(get().bullpenPhase).toBe('aim');
    get().setTarget(0.2, 0.5);
    get().throwBullpen();
    expect(get().bullpenPhase).toBe('delivery');
    expect(get().bullpenThrows).toEqual([]);
    // the course is locked while the pitcher delivers
    get().setTarget(-0.3, 1.2);
    expect([get().targetX, get().targetZ]).toEqual([0.2, 0.5]);
    vi.advanceTimersByTime(WINDUP_MS);
    const s = get();
    expect(s.bullpenPhase).toBe('flight');
    expect(s.bullpenLaunchAt).toBe(s.bullpenWindupAt + WINDUP_MS);
    expect(s.bullpenThrows[0]).toMatchObject({ n: 1, targetX: 0.2, targetZ: 0.5 });
    expect(s.bullpenThrows[0].missCm).toBeLessThan(1);
    expect(s.history[0]).toBe(s.bullpenThrows[0].result);
  });

  it('runs delivery -> flight -> result -> aim from that one tap, and aiming cuts the result short', () => {
    get().throwBullpen();
    vi.advanceTimersByTime(WINDUP_MS);
    expect(get().bullpenPhase).toBe('flight');
    vi.advanceTimersByTime(800);
    expect(get().bullpenPhase).toBe('result');
    vi.advanceTimersByTime(RESULT_HOLD_MS + 10);
    expect(get().bullpenPhase).toBe('aim');
    expect(get().bullpenThrows).toHaveLength(1);
    // the next one: aiming during the result goes straight back to aiming
    get().throwBullpen();
    vi.advanceTimersByTime(WINDUP_MS + 800);
    expect(get().bullpenPhase).toBe('result');
    get().setTarget(0.1, 0.9);
    expect(get().bullpenPhase).toBe('aim');
    expect([get().targetX, get().targetZ]).toEqual([0.1, 0.9]);
    // and 投げる during a result starts the next delivery at once
    get().throwBullpen();
    vi.advanceTimersByTime(WINDUP_MS + 800);
    get().throwBullpen();
    expect(get().bullpenPhase).toBe('delivery');
  });

  it('a second tap during the delivery changes nothing: neither the release nor the pitch', () => {
    get().throwBullpen();
    const { bullpenWindupAt, bullpenLock } = get();
    vi.advanceTimersByTime(WINDUP_MS / 2);
    get().throwBullpen();
    expect(get().bullpenWindupAt).toBe(bullpenWindupAt);
    expect(get().bullpenLock).toBe(bullpenLock);
    vi.advanceTimersByTime(WINDUP_MS / 2);
    expect(get().bullpenPhase).toBe('flight');
    expect(get().bullpenThrows).toHaveLength(1);
    expect(get().bullpenThrows[0].missCm).toBeLessThan(1);
  });

  it('実戦ブレ is the only source of error', () => {
    const misses = (on: boolean) => {
      get().setBullpenScatter(on);
      for (let i = 0; i < 6; i++) pitch();
      return Math.max(...get().bullpenThrows.map((t) => t.missCm));
    };
    expect(misses(false)).toBeLessThan(1);
    expect(misses(true)).toBeGreaterThan(1);
  });

  it('throws the setup locked at the start, whatever the sliders do during the delivery', () => {
    get().applyRecipe('curveball');
    get().throwBullpen();
    get().applyRecipe('fourSeam');
    vi.advanceTimersByTime(WINDUP_MS);
    expect(get().bullpenThrows[0].result.input.seam).toBe(PITCH_RECIPES.find((r) => r.id === 'curveball')!.input.seam);
    expect(get().bullpenThrows[0].baseRecipeId).toBe('curveball');
  });

  it('keeps the throw history across deliveries: six newest, numbered', () => {
    for (let i = 0; i < 8; i++) {
      get().throwBullpen();
      vi.advanceTimersByTime(WINDUP_MS + 800);
      get().bullpenReady();
    }
    expect(get().bullpenThrows.map((t) => t.n)).toEqual([8, 7, 6, 5, 4, 3]);
    get().clearBullpenThrows();
    expect(get().bullpenThrows).toEqual([]);
    expect(get().bullpenPhase).toBe('aim');
  });

  it('leaving the bullpen calls the delivery off', () => {
    get().throwBullpen();
    get().setCameraView('release');
    expect(get().bullpenPhase).toBe('aim');
    vi.advanceTimersByTime(WINDUP_MS * 2);
    expect(get().bullpenThrows).toEqual([]);
  });

  it('does nothing outside the bullpen, and nothing while the ball is in the air', () => {
    get().setCameraView('release');
    get().throwBullpen();
    expect(get().bullpenPhase).toBe('aim');
    get().setCameraView('bullpen');
    get().throwBullpen();
    vi.advanceTimersByTime(WINDUP_MS);
    expect(get().bullpenPhase).toBe('flight');
    get().throwBullpen();
    expect(get().bullpenPhase).toBe('flight');
    expect(get().bullpenThrows).toHaveLength(1);
  });
});

describe('clearing the record of the movement map', () => {
  it('keeps the pitch on screen, but in the bullpen that one has not been thrown yet', () => {
    get().throwCurrentPitch(false);
    get().clearHistory();
    expect(get().history).toEqual([get().currentResult]);
    get().setCameraView('bullpen');
    get().clearHistory();
    expect(get().history).toEqual([]);
  });
});

describe('batting practice', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    get().setCameraView('bullpen');
    get().setBullpenRole('bat');
    // the mechanics of one pitch, asked for by hand: the automatic rhythm has a suite of its own below
    get().setBattingAutoPitch(false);
  });
  afterEach(() => {
    cancelBullpenTimer();
    cancelAutoPitchTimer();
    vi.useRealTimers();
  });
  /** Starts a pitch and waits until the ball leaves the hand. */
  const toFlight = (seed?: number) => {
    get().startBattingPitch(seed);
    vi.advanceTimersByTime(WINDUP_MS);
    expect(get().bullpenPhase).toBe('flight');
  };
  /** Puts the cursor on the ball and swings so that the bat is `ms` late. */
  const hit = (ms = 0, dz = 0) => {
    const { arrivalX, arrivalZ } = get().battingPitch!;
    get().setBattingCursor(arrivalX, arrivalZ - dz);
    vi.advanceTimersByTime(get().battingArriveAt + ms - SWING_LEAD_MS - Date.now());
    get().triggerBattingSwing();
  };
  /** Waits for the pitch to be told: at the mitt, or once a ball that was hit has been played out. */
  const toResult = () => {
    vi.advanceTimersByTime(1000);
    if (get().bullpenPhase === 'play') vi.advanceTimersByTime(battedRevealMs(get().battingSwing!.result));
    expect(get().bullpenPhase).toBe('result');
  };

  it('starts on the mound: 打つ is one tap away and leaves the session of 投げる alone', () => {
    expect(initial.bullpenRole).toBe('pitch');
    get().setBullpenRole('pitch');
    pitch();
    const { bullpenThrows } = get();
    get().setBullpenRole('bat');
    get().throwBullpen(); // the pitcher's button does nothing here
    expect(get().bullpenPhase).toBe('aim');
    toFlight();
    toResult();
    expect(get().bullpenThrows).toBe(bullpenThrows);
    get().setBullpenRole('pitch');
    get().startBattingPitch();
    expect(get().bullpenPhase).toBe('aim');
  });

  it('enterBullpen transitions atomically to either role and preserves target, throws, and stats across round-trips', () => {
    // start in release, enter 投げる, aim and throw one pitch
    get().setCameraView('release');
    get().enterBullpen('pitch');
    expect(get()).toMatchObject({ cameraView: 'bullpen', bullpenRole: 'pitch', bullpenPhase: 'aim' });
    get().setTarget(0.18, 0.92);
    pitch();
    const { bullpenThrows } = get();
    expect(bullpenThrows).toHaveLength(1);

    // switch straight to 打つ, see a pitch, then leave for 手元, then return directly to 投げる
    get().enterBullpen('bat');
    expect(get()).toMatchObject({ cameraView: 'bullpen', bullpenRole: 'bat', targetX: 0.18, targetZ: 0.92 });
    toFlight(5);
    toResult();
    expect(get().battingCount).toBe(1);

    get().setCameraView('release');
    expect(get().cameraView).toBe('release');
    get().enterBullpen('pitch');
    expect(get()).toMatchObject({ cameraView: 'bullpen', bullpenRole: 'pitch', targetX: 0.18, targetZ: 0.92 });
    expect(get().bullpenThrows).toBe(bullpenThrows);
    expect(get().battingCount).toBe(1);

    // re-entering the already active role is a no-op and never cancels a live pitch
    get().enterBullpen('bat');
    toFlight(7);
    const livePitch = get().battingPitch;
    get().enterBullpen('bat');
    expect(get().bullpenPhase).toBe('flight');
    expect(get().battingPitch).toBe(livePitch);
  });

  it('switching sides, or leaving the bullpen, calls the pitch off', () => {
    for (const leave of [() => get().setBullpenRole('pitch'), () => get().setCameraView('release')]) {
      get().setCameraView('bullpen');
      get().setBullpenRole('bat');
      toFlight();
      leave();
      vi.advanceTimersByTime(5000);
      expect(get()).toMatchObject({ bullpenPhase: 'aim', battingPitch: null, battingSwing: null, battingLast: null });
      expect(get().battingStats.takes).toBe(0);
    }
  });

  it('a swing on the ball and on time is a home run, told only once it is over the fence', () => {
    toFlight(3);
    hit();
    expect(get().bullpenPhase).toBe('flight');
    expect(get().battingLast).toBeNull();
    vi.advanceTimersByTime(SWING_LEAD_MS + 2);
    // the crack of the bat, and the ball in play: nothing told, nothing counted
    expect(get().bullpenPhase).toBe('play');
    expect(get().battingLast).toBeNull();
    expect(get().battingStats).toEqual({ ab: 0, hits: 0, hrs: 0, whiffs: 0, takes: 0 });
    const { result } = get().battingSwing!;
    expect(result).toMatchObject({ outcome: 'hr', timing: 'just' });
    const reveal = battedRevealMs(result);
    expect(reveal).toBeGreaterThan(500);
    expect(reveal).toBeLessThan(battedShowMs(result));
    // (the bat met it 2 ms ago)
    vi.advanceTimersByTime(reveal - 2 - 5);
    expect(get().bullpenPhase).toBe('play');
    expect(get().battingLast).toBeNull();
    vi.advanceTimersByTime(10);
    expect(get().bullpenPhase).toBe('result');
    const last = get().battingLast!;
    expect(last.result).toBe(result);
    expect(Math.abs(last.result.timingDeltaMs!)).toBeLessThan(2);
    expect(get().battingStats).toMatchObject({ ab: 1, hits: 1, hrs: 1 });
    // followed to the stands, then the next one can come by itself no more: the player asks for it
    vi.advanceTimersByTime(BATTING_HOLD_MS + BATTED_MAX_MS + 10);
    expect(get().bullpenPhase).toBe('aim');
    expect(get().battingLast).toBe(last);
  });

  it('a ball in play is told when the play decides itself, then held, then the rest of the play is seen out', () => {
    const seen = new Set<string>();
    // all over the reach of the bat and of the timing: grounders, flies, hits and fouls
    for (const [ms, dz] of [[0, 0], [-45, 0], [10, -0.08], [25, -0.05], [-20, 0.06], [55, 0], [-60, 0], [0, 0.1], [30, 0.03]]) {
      toFlight(3);
      hit(ms, dz);
      const swing = get().battingSwing!;
      vi.advanceTimersByTime(Math.max(get().battingArriveAt, swing.contactAt) - Date.now() + 1);
      if (!swing.result.contact) {
        // a miss is told at once at the mitt
        expect(get().bullpenPhase).toBe('result');
        get().bullpenReady();
        continue;
      }
      const { outcome } = swing.result;
      seen.add(outcome);
      // the ball goes into play when it meets the bat
      const contactAt = get().battingArriveAt;
      const stats = get().battingStats;
      expect(get()).toMatchObject({ bullpenPhase: 'play', battingLast: null });
      // nothing over the view while it is in play, and nothing the thumb does cuts it short
      expect(selectAtBatLive(get())).toBe(false);
      expect(get().battingReaim()).toBe(false);
      get().battingAction();
      get().triggerPracticeSwing();
      get().startBattingPitch(9);
      get().setTarget(0.2, 0.5);
      expect(get()).toMatchObject({ bullpenPhase: 'play', battingPracticeSwing: null, battingStats: stats });
      const reveal = battedRevealMs(swing.result);
      const show = battedShowMs(swing.result);
      expect(reveal, outcome).toBeGreaterThan(0);
      expect(reveal, outcome).toBeLessThanOrEqual(show);
      // (the fake clock keeps whole milliseconds: a few either way)
      vi.advanceTimersByTime(Math.max(0, Math.floor(contactAt + reveal) - Date.now() - 5));
      expect(get().bullpenPhase, outcome).toBe('play');
      vi.advanceTimersByTime(10);
      expect(get().bullpenPhase, outcome).toBe('result');
      expect(get().battingLast!.result).toBe(swing.result);
      expect(get().battingStats.ab).toBe(stats.ab + (outcome === 'foul' ? 0 : 1));
      // held for the whole hold, and the play is never cut off before it is over
      const readyAt = contactAt + BATTING_HOLD_MS + Math.max(reveal, show);
      vi.advanceTimersByTime(Math.floor(readyAt) - Date.now() - 5);
      expect(get().bullpenPhase, outcome).toBe('result');
      vi.advanceTimersByTime(10);
      expect(get().bullpenPhase, outcome).toBe('aim');
    }
    expect(seen.size).toBeGreaterThanOrEqual(3);
  });

  it('a miss, or a pitch taken (strike or ball), never goes into play: it is told at once at the mitt', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 30; seed++) {
      toFlight(seed);
      const swung = seed % 3 === 0;
      if (swung) get().triggerBattingSwing(); // as soon as it leaves the hand: a whiff
      const over = swung ? Math.max(get().battingArriveAt, get().battingSwing!.contactAt) : get().battingArriveAt;
      vi.advanceTimersByTime(Math.floor(over) - Date.now() - 1);
      expect(get().bullpenPhase).toBe('flight');
      expect(get().battingLast).toBeNull();
      vi.advanceTimersByTime(3);
      expect(get().bullpenPhase).toBe('result');
      const { outcome } = get().battingLast!.result;
      seen.add(outcome);
      expect(['whiff', 'called_strike', 'ball']).toContain(outcome);
      // held for the hold alone: there is no play to see out
      vi.advanceTimersByTime(BATTING_HOLD_MS + 5);
      expect(get().bullpenPhase).toBe('aim');
    }
    expect(seen).toEqual(new Set(['whiff', 'called_strike', 'ball']));
    expect(get().battingStats.whiffs + get().battingStats.takes).toBe(30);
  });

  it('a ball in play is called off cleanly with the side or the view: no result, nothing counted, no timer left', () => {
    for (const leave of [() => get().setBullpenRole('pitch'), () => get().setCameraView('release'), () => get().enterBullpen('pitch')]) {
      get().enterBullpen('bat');
      get().setBattingAutoPitch(false);
      toFlight(3);
      hit();
      vi.advanceTimersByTime(SWING_LEAD_MS + 2);
      expect(get().bullpenPhase).toBe('play');
      leave();
      vi.advanceTimersByTime(BATTING_HOLD_MS + BATTED_MAX_MS + 10);
      expect(get()).toMatchObject({ bullpenPhase: 'aim', battingLast: null });
      expect(get().battingStats).toEqual({ ab: 0, hits: 0, hrs: 0, whiffs: 0, takes: 0 });
    }
  });

  it('resetting the record while a ball is in play counts it as the first of the new session', () => {
    toFlight(3);
    hit();
    vi.advanceTimersByTime(SWING_LEAD_MS + 2);
    expect(get().bullpenPhase).toBe('play');
    get().resetBattingStats();
    expect(get().battingCount).toBe(1);
    vi.advanceTimersByTime(battedRevealMs(get().battingSwing!.result));
    expect(get()).toMatchObject({ bullpenPhase: 'result', battingStats: { ab: 1, hrs: 1 } });
  });

  it('keeps the course of a pitch that was hit secret while it is in play', () => {
    toFlight(3);
    get().setBattingCourseRandom(false);
    hit();
    vi.advanceTimersByTime(SWING_LEAD_MS + 2);
    expect(get().bullpenPhase).toBe('play');
    expect(selectCourseSecret(get())).toBe(true);
  });

  it('battedRevealMs keeps the pace of the batted ball, and is 0 without one', () => {
    toFlight(3);
    hit();
    const { result } = get().battingSwing!;
    expect(battedRevealMs(result) * BATTED_PACE).toBeLessThanOrEqual(battedShowMs(result) * BATTED_PACE + 1e-6);
    toResult();
    get().bullpenReady();
    toFlight(3);
    get().triggerBattingSwing(); // as soon as it leaves the hand: a miss
    expect(battedRevealMs(get().battingSwing!.result)).toBe(0);
  });

  it('judges the timing by the clock and the height by the cursor', () => {
    toFlight(3);
    hit(-45);
    toResult();
    expect(get().battingLast!.result.timing).toBe('early');
    get().bullpenReady();
    toFlight(3);
    hit(10, -0.08);
    toResult();
    expect(get().battingLast!.result.contact!.launchDeg).toBeLessThan(5);
    get().bullpenReady();
    toFlight(3);
    get().triggerBattingSwing(); // as soon as it leaves the hand
    toResult();
    expect(get().battingLast!.result).toMatchObject({ outcome: 'whiff', timing: 'miss_early' });
  });

  it('one swing per pitch, none before the ball is out of the hand, and none after it is over', () => {
    get().startBattingPitch(5);
    get().battingAction();
    expect(get().battingSwing).toBeNull();
    vi.advanceTimersByTime(WINDUP_MS);
    get().battingAction();
    const { battingSwing } = get();
    expect(battingSwing).not.toBeNull();
    get().setBattingCursor(0.3, 0.3);
    get().battingAction();
    expect(get().battingSwing).toBe(battingSwing);
    toResult();
    get().triggerBattingSwing();
    expect(get().battingSwing).toBe(battingSwing);
    expect(get().battingStats.ab).toBe(1);
  });

  it('a pitch let go is called, and is not an at-bat', () => {
    get().setBattingCourseRandom(false);
    toFlight();
    toResult();
    expect(get().battingLast).toMatchObject({ swing: null, result: { outcome: 'called_strike' } });
    expect(get().battingStats).toMatchObject({ ab: 0, takes: 1 });
  });

  it('a course that was hidden when the pitch started stays hidden until it is over, whatever is switched meanwhile', () => {
    expect(selectCourseSecret(get())).toBe(true);
    toFlight();
    get().setBattingCourseRandom(false);
    expect(selectCourseSecret(get())).toBe(true);
    toResult();
    expect(selectCourseSecret(get())).toBe(false);
    get().bullpenReady();
    // and one that was told stays told
    toFlight();
    get().setBattingCourseRandom(true);
    expect(selectCourseSecret(get())).toBe(false);
  });

  it('is live from the first move of the pitcher until the result, at bat only', () => {
    expect(selectAtBatLive(get())).toBe(false);
    get().startBattingPitch();
    expect(selectAtBatLive(get())).toBe(true);
    vi.advanceTimersByTime(WINDUP_MS);
    expect(selectAtBatLive(get())).toBe(true);
    toResult();
    expect(selectAtBatLive(get())).toBe(false);
    expect(selectAtBatLive({ cameraView: 'bullpen', bullpenRole: 'pitch', bullpenPhase: 'flight' })).toBe(false);
  });

  it('a tap that comes just after the result does not start the next pitch', () => {
    toFlight();
    vi.advanceTimersToNextTimer();
    expect(get().bullpenPhase).toBe('result');
    get().battingAction();
    expect(get().bullpenPhase).toBe('result');
    vi.advanceTimersByTime(BATTING_GUARD_MS);
    get().battingAction();
    expect(get().bullpenPhase).toBe('delivery');
    expect(get().battingLast).toBeNull();
  });

  it('clears the swing once ready for the next pitch, and lets two swung at-bats run back to back', () => {
    toFlight(7);
    get().triggerBattingSwing();
    expect(get().battingSwing).not.toBeNull();
    toResult();
    expect(get().bullpenPhase).toBe('result');
    // once the hold expires, the batter is ready again with no stale swing state
    get().bullpenReady();
    expect(get().bullpenPhase).toBe('aim');
    expect(get().battingSwing).toBeNull();
    expect(get().battingLast).not.toBeNull();
    // starting and swinging at a second consecutive pitch works cleanly
    get().battingAction();
    expect(get().bullpenPhase).toBe('delivery');
    vi.advanceTimersByTime(WINDUP_MS);
    expect(get().bullpenPhase).toBe('flight');
    get().battingAction();
    expect(get().battingSwing).not.toBeNull();
    toResult();
    expect(get().battingLast!.n).toBe(2);
    expect(get().battingStats.ab).toBe(2);
  });

  it('allows practice swings (素振り) before a pitch and during windup without affecting stats or live swing', () => {
    // in aim phase: can practice swing repeatedly at the cursor spot without starting a pitch or counting stats
    get().setBattingCursor(0.14, 0.92);
    get().triggerPracticeSwing();
    const first = get().battingPracticeSwing;
    expect(first).toEqual({ at: Date.now(), cursor: [0.14, 0.92] });
    expect(get().bullpenPhase).toBe('aim');
    expect(get().battingSwing).toBeNull();
    expect(get().battingStats).toEqual({ ab: 0, hits: 0, hrs: 0, whiffs: 0, takes: 0 });

    vi.advanceTimersByTime(300);
    get().setBattingCursor(-0.12, 0.64);
    get().triggerPracticeSwing();
    expect(get().battingPracticeSwing).toEqual({ at: Date.now(), cursor: [-0.12, 0.64] });
    expect(get().battingPracticeSwing).not.toBe(first);

    // starting a pitch clears any prior aim practice swing, but lifting during windup allows a practice swing
    get().startBattingPitch(11);
    expect(get().battingPracticeSwing).toBeNull();
    vi.advanceTimersByTime(200);
    get().triggerPracticeSwing();
    expect(get().battingPracticeSwing).not.toBeNull();
    expect(get().battingSwing).toBeNull();

    // once the ball is in flight, practice swing is ignored and real swing takes over cleanly
    vi.advanceTimersByTime(WINDUP_MS - 200);
    expect(get().bullpenPhase).toBe('flight');
    const beforeFlight = get().battingPracticeSwing;
    get().triggerPracticeSwing();
    expect(get().battingPracticeSwing).toBe(beforeFlight);
    hit();
    expect(get().battingSwing).not.toBeNull();
    expect(get().battingPracticeSwing).toBeNull();

    // while the ball that was hit is in play, practice swing is blocked
    vi.advanceTimersToNextTimer();
    expect(get().bullpenPhase).toBe('play');
    get().triggerPracticeSwing();
    expect(get().battingPracticeSwing).toBeNull();
    // during fresh result guard window, practice swing is blocked; after guard window it works again
    vi.advanceTimersToNextTimer();
    expect(get().bullpenPhase).toBe('result');
    get().triggerPracticeSwing();
    expect(get().battingPracticeSwing).toBeNull();
    vi.advanceTimersByTime(BATTING_GUARD_MS);
    get().triggerPracticeSwing();
    expect(get().battingPracticeSwing).not.toBeNull();

    // switching to pitching mode clears practice swing and blocks it
    get().setBullpenRole('pitch');
    expect(get().battingPracticeSwing).toBeNull();
    get().triggerPracticeSwing();
    expect(get().battingPracticeSwing).toBeNull();
  });

  it('球種固定 throws exactly what is set up, to a new course every time or to the same spot', () => {
    get().setTarget(0.15, 0.55);
    get().applyRecipe('sweeper');
    get().setInputPartial({ alpha: 10 });
    get().setGripStyle('deep');
    const courses = new Set<string>();
    for (let i = 0; i < 6; i++) {
      toFlight(i * 31 + 1);
      const p = get().battingPitch!;
      expect(p.result.input).toEqual(get().input);
      expect(p.custom).toBe(true);
      courses.add(`${p.targetX.toFixed(3)} ${p.targetZ.toFixed(3)}`);
      toResult();
      get().bullpenReady();
    }
    expect(courses.size).toBeGreaterThan(4);
    get().setBattingCourseRandom(false);
    // the aim mode of the mound does not follow to the plate
    get().setBullpenAimMode('same_launch');
    toFlight();
    expect(get().battingPitch).toMatchObject({ targetX: 0.15, targetZ: 0.55, aimMode: 'aim_zone' });
    expect(get().battingPitch!.missCm).toBeLessThan(1);
  });

  it("ランダム mixes the pitches from this pitcher's slot and leaves the deck as it was", () => {
    get().setInputPartial({ alpha: -5 });
    const { input, currentResult } = get();
    get().setBattingPitchMode('random');
    const seen = new Set<string>();
    for (let i = 0; i < 25; i++) {
      toFlight(i * 977 + 5);
      const p = get().battingPitch!;
      seen.add(p.baseRecipeId!);
      expect(p.result.input).toMatchObject({ alpha: -5, lefty: false });
      // a secret until it is over
      expect(get().battingLast).toBeNull();
      expect(get().currentResult).toBe(currentResult);
      toResult();
      expect(get().battingLast!.pitch).toBe(p);
      get().bullpenReady();
    }
    expect(seen.size).toBeGreaterThan(5);
    expect(get().input).toBe(input);
  });

  it('meets every pitch from the middle of the zone', () => {
    const swingLow = () => {
      get().setBattingCursor(0.3, 0.3);
      get().triggerBattingSwing();
      toResult();
      // the spot of the swing stays up with the result
      expect(get().battingCursor).toEqual([0.3, 0.3]);
    };
    // by itself once the result has been up
    toFlight(3);
    swingLow();
    vi.advanceTimersByTime(BATTING_HOLD_MS + BATTED_MAX_MS);
    expect(get()).toMatchObject({ bullpenPhase: 'aim', battingCursor: TARGET_HOME });
    // and straight from the result into the next pitch
    toFlight(3);
    swingLow();
    get().startBattingPitch(4);
    expect(get()).toMatchObject({ bullpenPhase: 'delivery', battingCursor: TARGET_HOME });
  });

  it('keeps a cursor that is aimed ahead, before the pitch or during the delivery', () => {
    get().setBattingCursor(0.1, 0.5);
    get().bullpenReady(); // nothing to get ready from
    get().startBattingPitch(3);
    expect(get().battingCursor).toEqual([0.1, 0.5]);
    get().setBattingCursor(-0.1, 0.6);
    vi.advanceTimersByTime(WINDUP_MS);
    expect(get()).toMatchObject({ bullpenPhase: 'flight', battingCursor: [-0.1, 0.6] });
  });

  it('forgets the cursor with the side or the view', () => {
    for (const leave of [() => get().setBullpenRole('pitch'), () => get().setCameraView('release')]) {
      get().setCameraView('bullpen');
      get().setBullpenRole('bat');
      get().setBattingCursor(0.3, 0.3);
      leave();
      expect(get().battingCursor).toEqual(TARGET_HOME);
    }
  });

  it('次の球 answers at once; aiming again ends the result too, but not in the first moment', () => {
    toFlight(3);
    vi.advanceTimersToNextTimer();
    expect(get().bullpenPhase).toBe('result');
    get().startBattingPitch(4);
    expect(get().bullpenPhase).toBe('delivery');
    vi.advanceTimersByTime(WINDUP_MS);
    get().setBattingCursor(0.3, 0.3);
    vi.advanceTimersByTime(get().battingArriveAt - Date.now() + 1);
    expect(get().bullpenPhase).toBe('result');
    expect(get().battingReaim()).toBe(false);
    expect(get().bullpenPhase).toBe('result');
    vi.advanceTimersByTime(BATTING_GUARD_MS);
    expect(get().battingReaim()).toBe(true);
    expect(get()).toMatchObject({ bullpenPhase: 'aim', battingCursor: TARGET_HOME });
    // no timer of the result is left to disturb what follows
    get().setBattingCursor(0.2, 0.5);
    vi.advanceTimersByTime(BATTING_HOLD_MS + BATTED_MAX_MS);
    expect(get().battingCursor).toEqual([0.2, 0.5]);
  });

  it('counts a swing from when the finger left the glass', () => {
    toFlight(3);
    const { arrivalX, arrivalZ } = get().battingPitch!;
    get().setBattingCursor(arrivalX, arrivalZ);
    // dead on time, heard of 45 ms later
    const at = get().battingArriveAt - SWING_LEAD_MS;
    vi.advanceTimersByTime(at + 45 - Date.now());
    get().triggerBattingSwing(at);
    expect(get().battingSwing).toMatchObject({ at, result: { timing: 'just', timingDeltaMs: 0 } });
    // and still in play when the bat meets the ball, told once it is over the fence
    vi.advanceTimersByTime(SWING_LEAD_MS - 45 - 2);
    expect(get().bullpenPhase).toBe('flight');
    vi.advanceTimersByTime(4);
    expect(get()).toMatchObject({ bullpenPhase: 'play', battingLast: null });
    vi.advanceTimersByTime(battedRevealMs(get().battingSwing!.result));
    expect(get().battingLast!.result.outcome).toBe('hr');
  });

  it('a finger lifted before the release, or after the arrival, never swings', () => {
    toFlight(3);
    get().triggerBattingSwing(get().bullpenLaunchAt - 1);
    expect(get().battingSwing).toBeNull();
    // the page was busy when the ball arrived: the result has not been called yet
    vi.setSystemTime(get().battingArriveAt + 5);
    get().triggerBattingSwing();
    expect(get().battingSwing).toBeNull();
    expect(get().bullpenPhase).toBe('flight');
    toResult();
    get().triggerBattingSwing();
    expect(get()).toMatchObject({ bullpenPhase: 'result', battingLast: { swing: null }, battingStats: { ab: 0, takes: 1 } });
  });

  it('swings the way it is set to when the finger leaves', () => {
    toFlight(3);
    get().setBattingStyle('meet');
    hit();
    get().setBattingStyle('power');
    const { result, style } = get().battingSwing!;
    expect(style).toBe('meet');
    expect(result.contact!.exitKmh).toBeLessThan(155);
  });

  it('keeps the cursor within its reach and ignores what is not a number', () => {
    get().setBattingCursor(9, -9);
    expect(get().battingCursor).toEqual([0.38, 0.24]);
    get().setBattingCursor(Number.NaN, Infinity);
    expect(get().battingCursor).toEqual([0.38, 0.24]);
  });

  it('リセット starts the session over', () => {
    toFlight();
    toResult();
    get().bullpenReady();
    expect(get()).toMatchObject({ battingCount: 1, battingStats: { takes: 1 } });
    get().resetBattingStats();
    expect(get()).toMatchObject({ battingCount: 0, battingLast: null, battingStats: { ab: 0, hits: 0, hrs: 0, whiffs: 0, takes: 0 } });
    toFlight();
    toResult();
    expect(get().battingLast!.n).toBe(1);
  });
});

describe('ProSpi A rhythm at bat: the pitcher throws by himself', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });
  afterEach(() => {
    cancelBullpenTimer();
    cancelAutoPitchTimer();
    vi.useRealTimers();
  });
  /** Lets the pitch under way run out without a swing: in the air, taken, and the result shown in full. */
  const takeAndShow = () => {
    vi.advanceTimersByTime(WINDUP_MS);
    expect(get().bullpenPhase).toBe('flight');
    vi.advanceTimersByTime(get().battingArriveAt - Date.now());
    expect(get().bullpenPhase).toBe('result');
    vi.advanceTimersByTime(BATTING_HOLD_MS + battedShowMs(get().battingLast!.result));
    expect(get().bullpenPhase).toBe('aim');
  };

  it('is on by default, and throws the first pitch a beat after 打つ is entered', () => {
    expect(initial.battingAutoPitch).toBe(true);
    get().setCameraView('release');
    get().enterBullpen('bat');
    expect(get().bullpenPhase).toBe('aim');
    expect(get().battingAutoAt).toBe(Date.now() + BATTING_FIRST_MS);
    expect(BATTING_FIRST_MS).toBeGreaterThanOrEqual(1000);
    expect(BATTING_FIRST_MS).toBeLessThanOrEqual(1200);
    vi.advanceTimersByTime(BATTING_FIRST_MS - 1);
    expect(get().bullpenPhase).toBe('aim');
    vi.advanceTimersByTime(1);
    expect(get()).toMatchObject({ bullpenPhase: 'delivery', battingAutoAt: 0 });
  });

  it('throws the next pitch by itself once the result has been shown, again and again', () => {
    expect(BATTING_NEXT_MS).toBeGreaterThanOrEqual(1400);
    expect(BATTING_NEXT_MS).toBeLessThanOrEqual(1600);
    get().enterBullpen('bat');
    vi.advanceTimersByTime(BATTING_FIRST_MS);
    for (let n = 1; n <= 3; n++) {
      takeAndShow();
      expect(get().battingCount).toBe(n);
      // a breath, or a 素振り, before the next one
      const due = get().battingAutoAt;
      // (the arrival falls between two milliseconds: the fake clock may have run past it by one)
      expect(Math.abs(due - Date.now() - BATTING_NEXT_MS)).toBeLessThanOrEqual(1);
      vi.advanceTimersByTime(BATTING_NEXT_MS / 2);
      get().triggerPracticeSwing();
      expect(get().battingPracticeSwing).not.toBeNull();
      vi.advanceTimersByTime(due - Date.now() - 1);
      expect(get().bullpenPhase).toBe('aim');
      vi.advanceTimersByTime(1);
      expect(get().bullpenPhase).toBe('delivery');
    }
  });

  it('a swing and a hit do not break the rhythm', () => {
    get().enterBullpen('bat');
    vi.advanceTimersByTime(BATTING_FIRST_MS + WINDUP_MS);
    const { arrivalX, arrivalZ } = get().battingPitch!;
    get().setBattingCursor(arrivalX, arrivalZ);
    vi.advanceTimersByTime(get().battingArriveAt - SWING_LEAD_MS - Date.now());
    get().triggerBattingSwing();
    vi.advanceTimersByTime(SWING_LEAD_MS + 1);
    // in play: the pitcher waits for the play, and does not throw meanwhile
    expect(get()).toMatchObject({ bullpenPhase: 'play', battingAutoAt: 0 });
    const { result } = get().battingSwing!;
    vi.advanceTimersByTime(battedRevealMs(result));
    expect(get().bullpenPhase).toBe('result');
    vi.advanceTimersByTime(BATTING_HOLD_MS + battedShowMs(result) - battedRevealMs(result) + BATTING_NEXT_MS);
    expect(get()).toMatchObject({ bullpenPhase: 'delivery', battingCount: 1 });
  });

  it('re-aiming during the result cuts it short and the next pitch still comes by itself', () => {
    get().enterBullpen('bat');
    vi.advanceTimersByTime(BATTING_FIRST_MS + WINDUP_MS);
    vi.advanceTimersByTime(get().battingArriveAt - Date.now());
    expect(get().bullpenPhase).toBe('result');
    vi.advanceTimersByTime(BATTING_GUARD_MS);
    expect(get().battingReaim()).toBe(true);
    expect(get().bullpenPhase).toBe('aim');
    vi.advanceTimersByTime(BATTING_NEXT_MS);
    expect(get().bullpenPhase).toBe('delivery');
  });

  it.each([
    ['menu', (open: boolean) => get().setMenuOpen(open)],
    ['movement map', (open: boolean) => get().setShowMovementMap(open)],
    ['pitcher sheet', (open: boolean) => get().setShowProfileSheet(open)],
    ['hidden tab', (open: boolean) => get().setPageHidden(open)],
  ] as const)('never throws while the %s is open, and resumes a beat after it closes', (_, cover) => {
    get().enterBullpen('bat');
    vi.advanceTimersByTime(BATTING_FIRST_MS / 2);
    cover(true);
    expect(get().battingAutoAt).toBe(0);
    vi.advanceTimersByTime(60_000);
    expect(get().bullpenPhase).toBe('aim');
    cover(false);
    expect(get().battingAutoAt).toBe(Date.now() + BATTING_RESUME_MS);
    vi.advanceTimersByTime(BATTING_RESUME_MS);
    expect(get().bullpenPhase).toBe('delivery');

    // opened while a result is up: the result ends, but the pitcher waits until it closes
    vi.advanceTimersByTime(WINDUP_MS);
    vi.advanceTimersByTime(get().battingArriveAt - Date.now());
    expect(get().bullpenPhase).toBe('result');
    cover(true);
    vi.advanceTimersByTime(BATTING_HOLD_MS + BATTED_MAX_MS + 60_000);
    expect(get().bullpenPhase).toBe('aim');
    cover(false);
    vi.advanceTimersByTime(BATTING_RESUME_MS);
    expect(get().bullpenPhase).toBe('delivery');
  });

  it('a sheet opened from the menu keeps the pitcher waiting all the way through', () => {
    get().enterBullpen('bat');
    get().setMenuOpen(true);
    get().setShowMovementMap(true);
    get().setMenuOpen(false);
    vi.advanceTimersByTime(60_000);
    expect(get()).toMatchObject({ bullpenPhase: 'aim', battingAutoAt: 0 });
    get().setShowMovementMap(false);
    vi.advanceTimersByTime(BATTING_RESUME_MS);
    expect(get().bullpenPhase).toBe('delivery');
  });

  it('自動投球 OFF: nothing comes until 次の球 (or the space bar), and ON again resumes the rhythm', () => {
    get().enterBullpen('bat');
    get().setBattingAutoPitch(false);
    expect(get().battingAutoAt).toBe(0);
    vi.advanceTimersByTime(60_000);
    expect(get().bullpenPhase).toBe('aim');
    get().battingAction();
    expect(get().bullpenPhase).toBe('delivery');
    takeAndShow();
    vi.advanceTimersByTime(60_000);
    expect(get().bullpenPhase).toBe('aim');
    get().setBattingAutoPitch(true);
    vi.advanceTimersByTime(BATTING_RESUME_MS);
    expect(get().bullpenPhase).toBe('delivery');
  });

  it('the space bar throws at once instead of waiting for the beat, and the pending pitch is not thrown twice', () => {
    get().enterBullpen('bat');
    get().battingAction();
    expect(get()).toMatchObject({ bullpenPhase: 'delivery', battingAutoAt: 0 });
    const windup = get().bullpenWindupAt;
    vi.advanceTimersByTime(BATTING_FIRST_MS);
    expect(get().bullpenWindupAt).toBe(windup);
  });

  it('leaving 打つ calls the pending pitch off, and the mound never throws by itself', () => {
    for (const leave of [() => get().enterBullpen('pitch'), () => get().setCameraView('release')]) {
      get().enterBullpen('bat');
      leave();
      expect(get().battingAutoAt).toBe(0);
      vi.advanceTimersByTime(60_000);
      expect(get().bullpenPhase).toBe('aim');
      expect(get().battingCount).toBe(0);
    }
    get().enterBullpen('pitch');
    get().setMenuOpen(true);
    get().setMenuOpen(false);
    vi.advanceTimersByTime(60_000);
    expect(get()).toMatchObject({ bullpenPhase: 'aim', bullpenThrows: [] });
  });
});

describe('the menu and the tuning sheet', () => {
  it('drop a drag that was under way, and the tuning sheet is no pause for the pitcher', () => {
    get().setDragging(true);
    get().setMenuOpen(true);
    expect(get()).toMatchObject({ menuOpen: true, isDragging: false });
    get().setMenuOpen(false);
    get().setDragging(true);
    get().setTuneOpen(true);
    expect(get()).toMatchObject({ tuneOpen: true, isDragging: false });
  });
});

describe('サウンド: effects and play-by-play, each on its own', () => {
  it('both start on', () => {
    expect(get()).toMatchObject({ soundEnabled: true, commentaryEnabled: true });
  });

  it('実況ボイス switches without touching the effects, and back', () => {
    get().toggleCommentary();
    expect(get()).toMatchObject({ soundEnabled: true, commentaryEnabled: false });
    get().toggleCommentary();
    expect(get().commentaryEnabled).toBe(true);
    get().setCommentaryEnabled(false);
    get().setCommentaryEnabled(false);
    expect(get().commentaryEnabled).toBe(false);
    get().setCommentaryEnabled(true);
    expect(get().commentaryEnabled).toBe(true);
  });

  it('効果音・歓声 switches without touching the voice', () => {
    get().setSoundEnabled(false);
    expect(get()).toMatchObject({ soundEnabled: false, commentaryEnabled: true });
    get().toggleSound();
    expect(get().soundEnabled).toBe(true);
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
    pitch();
    get().setGripStyle('shallow');
    pitch();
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
      // At Lv.1 (breakScale 0.58) the grip still shifts the preview arrow cleanly away from the ghost
      expect(ghost.dz - deep.dz).toBeGreaterThan(mode === 'aim_zone' ? 0.012 : 0.03);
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
