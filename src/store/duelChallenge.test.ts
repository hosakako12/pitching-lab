import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SWING_LEAD_MS } from '../sim/batting';
import { WINDUP_MS } from '../sim/bullpen';
import { ARSENAL_MAX, ARSENAL_MIN, defaultArsenal, type ChallengeArsenal } from '../sim/challenge';
import {
  BATTED_MAX_MS,
  BATTING_FIRST_MS,
  BATTING_HOLD_MS,
  BATTING_NEXT_MS,
  battedRevealMs,
  cancelAutoPitchTimer,
  cancelBullpenTimer,
  usePitchStore,
} from './usePitchStore';

const initial = usePitchStore.getState();
const get = usePitchStore.getState;

describe('serious match & challenge store integration', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    usePitchStore.setState(initial, true);
  });

  afterEach(() => {
    cancelBullpenTimer();
    cancelAutoPitchTimer();
    usePitchStore.setState(initial, true);
    vi.useRealTimers();
  });

  const toFlight = (seed: number) => {
    get().startBattingPitch(seed);
    vi.advanceTimersByTime(WINDUP_MS);
    expect(get().bullpenPhase).toBe('flight');
  };

  const hitPerfect = () => {
    const { arrivalX, arrivalZ } = get().battingPitch!;
    get().setBattingCursor(arrivalX, arrivalZ);
    vi.advanceTimersByTime(get().battingArriveAt - SWING_LEAD_MS - Date.now());
    get().triggerBattingSwing();
  };

  it('keeps default battingMatchMode as free with null duelState', () => {
    expect(get().battingMatchMode).toBe('free');
    expect(get().duelState).toBeNull();
    expect(get().incomingChallenge).toBeNull();
  });

  it('advances duelState spoiler-free (only after battedRevealMs) and halts auto-pitch on duelState.over', () => {
    get().enterBullpen('bat');
    get().setBattingMatchMode('atbat');
    expect(get().duelState).toMatchObject({ format: 'atbat', balls: 0, strikes: 0, over: false });

    // Advance past auto-pitch windup or start explicitly with a repeatable seed
    toFlight(3);
    hitPerfect();
    vi.advanceTimersByTime(SWING_LEAD_MS + 2);

    // Ball is in play (HR): duelState must NOT be spoiled yet!
    expect(get().bullpenPhase).toBe('play');
    expect(get().duelState!.over).toBe(false);
    expect(get().duelState!.hits).toBe(0);
    expect(get().duelState!.pitches).toBe(0);

    // Once the play reveals, duelState updates and ends the 1-at-bat match
    vi.advanceTimersByTime(battedRevealMs(get().battingSwing!.result));
    expect(get().bullpenPhase).toBe('result');
    expect(get().duelState).toMatchObject({
      over: true,
      hits: 1,
      hrs: 1,
      runs: 1,
      pitches: 1,
      lastEventJa: 'ホームラン!!',
    });

    // Even with battingAutoPitch ON, advancing timers past result hold + next pitch NEVER starts another pitch
    expect(get().battingAutoPitch).toBe(true);
    vi.advanceTimersByTime(BATTING_HOLD_MS + BATTED_MAX_MS + BATTING_NEXT_MS * 3);
    expect(get().bullpenPhase).toBe('aim');
    expect(get().battingAutoAt).toBe(0);
    expect(get().duelState!.pitches).toBe(1);

    // Manual startBattingPitch / battingAction is also ignored while duel is over
    get().battingAction();
    get().startBattingPitch(9);
    expect(get().bullpenPhase).toBe('aim');
  });

  it('records tunnelDecisionCm on consecutive pitches in a serious match', () => {
    get().enterBullpen('bat');
    get().setBattingAutoPitch(false);
    get().setBattingMatchMode('inning');

    // Pitch 1: take
    toFlight(11);
    vi.advanceTimersByTime(get().battingArriveAt - Date.now() + 2);
    expect(get().bullpenPhase).toBe('result');
    expect(get().duelState!.samples).toHaveLength(1);
    expect(get().duelState!.samples[0].tunnelDecisionCm).toBeNull();

    // Pitch 2: take
    get().bullpenReady();
    toFlight(22);
    vi.advanceTimersByTime(get().battingArriveAt - Date.now() + 2);
    expect(get().duelState!.samples).toHaveLength(2);
    expect(typeof get().duelState!.samples[1].tunnelDecisionCm).toBe('number');
    expect(Number.isFinite(get().duelState!.samples[1].tunnelDecisionCm)).toBe(true);
  });

  it('adds and removes pitches in myArsenal respecting 2..4 bounds', () => {
    get().resetMyArsenal();
    expect(get().myArsenal.pitches).toHaveLength(3);

    // Add 4th pitch
    get().applyRecipe('curveball');
    get().addCurrentPitchToArsenal();
    expect(get().myArsenal.pitches).toHaveLength(ARSENAL_MAX);
    expect(get().myArsenal.pitches[3].recipeId).toBe('curveball');

    // 5th add is ignored
    get().applyRecipe('sinker');
    get().addCurrentPitchToArsenal();
    expect(get().myArsenal.pitches).toHaveLength(ARSENAL_MAX);

    // Remove down to ARSENAL_MIN (2)
    get().removeArsenalPitch(3);
    get().removeArsenalPitch(2);
    expect(get().myArsenal.pitches).toHaveLength(ARSENAL_MIN);

    // Cannot remove below 2
    get().removeArsenalPitch(0);
    expect(get().myArsenal.pitches).toHaveLength(ARSENAL_MIN);

    // Update meta
    get().updateArsenalMeta({ name: 'エースセット', format: 'atbat' });
    expect(get().myArsenal.name).toBe('エースセット');
    expect(get().myArsenal.format).toBe('atbat');
  });

  it('handles incoming challenge URL flow: pauses auto-pitch, launches duel with challenger lefty/profile, and exits cleanly', () => {
    const incoming: ChallengeArsenal = {
      ...defaultArsenal({ vmax: 160, rpm0: 2600 }, true),
      name: '左の剛腕',
      format: 'inning',
    };

    get().receiveIncomingChallenge(incoming);
    expect(get()).toMatchObject({
      cameraView: 'bullpen',
      bullpenRole: 'bat',
      incomingChallenge: incoming,
      battingAutoAt: 0,
    });

    // Auto-pitch stays paused while incoming challenge overlay is up
    vi.advanceTimersByTime(BATTING_FIRST_MS * 3);
    expect(get().bullpenPhase).toBe('aim');

    // Accepting starts the serious match and schedules auto-pitch
    get().startChallengeDuel(incoming, true);
    expect(get()).toMatchObject({
      incomingChallenge: null,
      activeChallenge: incoming,
      battingPitchMode: 'challenge',
      battingMatchMode: 'inning',
    });
    expect(get().duelState).toMatchObject({ format: 'inning', over: false });
    expect(get().battingAutoAt).toBeGreaterThan(0);

    // Let auto-pitch throw one ball and verify it uses the challenger's lefty + profile
    vi.advanceTimersByTime(BATTING_FIRST_MS + WINDUP_MS);
    expect(get().bullpenPhase).toBe('flight');
    expect(get().battingPitch!.result.input.lefty).toBe(true);
    expect(get().battingPitch!.profile).toEqual({ vmax: 160, rpm0: 2600 });

    // Exiting returns to free batting practice
    get().exitChallengeToFree();
    expect(get()).toMatchObject({
      battingMatchMode: 'free',
      duelState: null,
      activeChallenge: null,
      battingPitchMode: 'fixed',
    });
  });
});
