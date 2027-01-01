import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SWING_LEAD_MS } from '../sim/batting';
import { WINDUP_MS } from '../sim/bullpen';
import { CAREER_MAX_LEVEL, CAREER_STAT_MAX } from '../sim/career';
import { defaultArsenal, type ChallengeArsenal } from '../sim/challenge';
import { activePlayerOf, createInitialRoster } from '../sim/roster';
import {
  BATTING_FIRST_MS,
  battedRevealMs,
  cancelAutoPitchTimer,
  cancelBullpenTimer,
  cancelCareerToastTimer,
  CAREER_TOAST_MS,
  usePitchStore,
} from './usePitchStore';

const initial = usePitchStore.getState();
const get = usePitchStore.getState;

describe('career progression store integration', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-01T12:00:00Z'));
    if (typeof localStorage !== 'undefined') localStorage.clear();
    const freshRoster = createInitialRoster('2026-04-01');
    const freshPlayer = activePlayerOf(freshRoster);
    usePitchStore.setState(
      { ...initial, roster: freshRoster, career: freshPlayer.career, myArsenal: freshPlayer.arsenal, careerToast: null, lastDuelGrant: null },
      true,
    );
  });

  afterEach(() => {
    cancelBullpenTimer();
    cancelAutoPitchTimer();
    cancelCareerToastTimer();
    if (typeof localStorage !== 'undefined') localStorage.clear();
    const freshRoster = createInitialRoster('2026-04-01');
    const freshPlayer = activePlayerOf(freshRoster);
    usePitchStore.setState(
      { ...initial, roster: freshRoster, career: freshPlayer.career, myArsenal: freshPlayer.arsenal, careerToast: null, lastDuelGrant: null },
      true,
    );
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

  it('accrues XP, pitch mastery, and applies velocity/spin stat upgrades in bullpen pitching', () => {
    get().enterBullpen('pitch');
    get().applyRecipe('fourSeam');
    get().setTarget(0, 0.78);

    // Baseline throw at Lv.1 (0 stats)
    get().throwBullpen();
    vi.advanceTimersByTime(WINDUP_MS);
    const baseThrow = get().bullpenThrows[0];
    expect(get().career.counters.bullpenPitches).toBe(1);
    expect(get().career.pitchMastery.fourSeam).toBe(1);
    expect(get().career.totalXp).toBeGreaterThan(0);
    expect(get().careerToast).not.toBeNull();

    // Toast clears cleanly after CAREER_TOAST_MS
    vi.advanceTimersByTime(CAREER_TOAST_MS + 50);
    expect(get().careerToast).toBeNull();

    // Grant SP, upgrade velocity & spin, verify the next bullpen throw is measurably faster and higher-RPM
    usePitchStore.setState((s) => ({ career: { ...s.career, sp: 6 } }));
    get().spendCareerPoint('velocity');
    get().spendCareerPoint('velocity');
    get().spendCareerPoint('velocity');
    get().spendCareerPoint('spin');
    get().spendCareerPoint('spin');
    expect(get().career.stats.velocity).toBe(3);
    expect(get().career.stats.spin).toBe(2);
    expect(get().career.sp).toBe(1);

    get().bullpenReady();
    get().throwBullpen();
    vi.advanceTimersByTime(WINDUP_MS);
    const boostedThrow = get().bullpenThrows[0];
    expect(boostedThrow.result.release.kmh).toBeGreaterThan(baseThrow.result.release.kmh + 3);
    expect(boostedThrow.result.release.rpm).toBeGreaterThan(baseThrow.result.release.rpm + 70);

    // Respec refunds all points
    get().resetCareerStats();
    expect(get().career.stats.velocity).toBe(0);
    expect(get().career.stats.spin).toBe(0);
    expect(get().career.sp).toBe(6);
  });

  it('applies batter power upgrades to real evaluateSwing exitKmh and populates lastDuelGrant on duel end', () => {
    get().enterBullpen('bat');
    get().setBattingAutoPitch(false);
    get().setBattingMatchMode('atbat');

    // Measure baseline perfect swing exit velocity
    toFlight(3);
    hitPerfect();
    const baseExit = get().battingSwing!.result.contact!.exitKmh;
    vi.advanceTimersByTime(SWING_LEAD_MS + 2);
    vi.advanceTimersByTime(battedRevealMs(get().battingSwing!.result));

    expect(get().duelState!.over).toBe(true);
    expect(get().lastDuelGrant).not.toBeNull();
    expect(get().lastDuelGrant!.xpGained).toBeGreaterThan(60);
    expect(get().career.counters.duelsPlayed).toBe(1);
    expect(get().career.counters.hrs).toBe(1);
    expect(get().career.level).toBeGreaterThanOrEqual(2);
    expect(get().career.sp).toBeGreaterThanOrEqual(2);

    // Spend SP on power & restart duel — same seed 3 should now produce higher exitKmh!
    get().spendCareerPoint('power');
    get().spendCareerPoint('power');
    get().restartDuel();
    expect(get().lastDuelGrant).toBeNull();

    toFlight(3);
    hitPerfect();
    const boostedExit = get().battingSwing!.result.contact!.exitKmh;
    expect(boostedExit).toBeGreaterThan(baseExit + 2);
  });

  it('applies challenger creatorPerks (nobi + strikeout at 2 strikes) during challenge duels', () => {
    const baseChallenger: ChallengeArsenal = {
      ...defaultArsenal({ vmax: 150, rpm0: 2300 }, false),
      pitches: [defaultArsenal().pitches[0], defaultArsenal().pitches[0]], // always fourSeam
      format: 'atbat',
    };
    const perkChallenger: ChallengeArsenal = {
      ...baseChallenger,
      creatorLevel: 20,
      creatorPerks: ['nobi', 'strikeout'],
    };

    // Baseline challenge pitch at 0-2 count
    get().startChallengeDuel(baseChallenger);
    get().setBattingAutoPitch(false);
    usePitchStore.setState((s) => ({ duelState: { ...s.duelState!, strikes: 2 } }));
    toFlight(7);
    const basePitch = get().battingPitch!;

    // Perk-stamped challenge pitch at 0-2 count (same seed)
    get().startChallengeDuel(perkChallenger);
    get().setBattingAutoPitch(false);
    usePitchStore.setState((s) => ({ duelState: { ...s.duelState!, strikes: 2 } }));
    toFlight(7);
    const perkPitch = get().battingPitch!;

    expect(perkPitch.result.release.kmh).toBeGreaterThan(basePitch.result.release.kmh + 1.5);
    expect(perkPitch.result.release.rpm).toBeGreaterThan(basePitch.result.release.rpm + 60);
  });

  it('pauses auto-pitch while showCareerSheet is open and resets cleanly via resetCareerAll', () => {
    get().enterBullpen('bat');
    expect(get().battingAutoAt).toBeGreaterThan(0);

    get().setShowCareerSheet(true);
    expect(get().battingAutoAt).toBe(0);
    vi.advanceTimersByTime(BATTING_FIRST_MS * 3);
    expect(get().bullpenPhase).toBe('aim');

    get().setShowCareerSheet(false);
    expect(get().battingAutoAt).toBeGreaterThan(0);

    usePitchStore.setState((s) => ({ career: { ...s.career, level: 10, sp: 8, totalXp: 999 } }));
    get().resetCareerAll();
    expect(get().career.level).toBe(1);
    expect(get().career.sp).toBe(0);
    expect(get().career.totalXp).toBe(0);
  });

  it('throws noticeably smaller breaking-ball movement at Lv.1 than at Lv.20 maxed spin + キレ◎', () => {
    get().enterBullpen('pitch');
    get().applyRecipe('sweeper');
    get().setTarget(0, 0.78);

    get().throwBullpen();
    vi.advanceTimersByTime(WINDUP_MS);
    const lv1Break = Math.abs(get().bullpenThrows[0].result.hbCm);

    usePitchStore.setState((s) => ({
      career: {
        ...s.career,
        level: CAREER_MAX_LEVEL,
        stats: { ...s.career.stats, spin: CAREER_STAT_MAX },
        perks: ['kire'],
      },
    }));
    get().bullpenReady();
    get().throwBullpen();
    vi.advanceTimersByTime(WINDUP_MS);
    const maxBreak = Math.abs(get().bullpenThrows[0].result.hbCm);

    expect(lv1Break).toBeLessThan(maxBreak * 0.65);
  });

  it('creates, switches, renames, and deletes independent players in the multi-player roster', () => {
    const firstId = get().roster.activeId;
    usePitchStore.setState((s) => ({ career: { ...s.career, level: 8, sp: 4 } }));
    get().renameActivePlayer('剛腕1号');
    expect(activePlayerOf(get().roster).name).toBe('剛腕1号');

    // Create a new lefty player -> starts fresh at Lv.1 and switches active state
    get().createPlayer({ name: '変則左腕', lefty: true, alpha: 5 });
    const secondId = get().roster.activeId;
    expect(secondId).not.toBe(firstId);
    expect(get().roster.players).toHaveLength(2);
    expect(get().career.level).toBe(1);
    expect(get().input.lefty).toBe(true);
    expect(get().input.alpha).toBe(5);

    // Switch back to first player -> restores Lv.8, righty, and 剛腕1号
    get().selectPlayer(firstId);
    expect(get().career.level).toBe(8);
    expect(get().input.lefty).toBe(false);
    expect(activePlayerOf(get().roster).name).toBe('剛腕1号');

    // Delete second player -> back to 1 player
    get().deletePlayer(secondId);
    expect(get().roster.players).toHaveLength(1);
    // Cannot delete last player
    get().deletePlayer(firstId);
    expect(get().roster.players).toHaveLength(1);
  });
});
