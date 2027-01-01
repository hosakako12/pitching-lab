import { describe, expect, it } from 'vitest';
import { evaluateSwing } from './batting';
import { throwBullpenPitch } from './bullpen';
import {
  breakScaleFrom,
  CAREER_MAX_LEVEL,
  CAREER_MAX_TOTAL_SP,
  CAREER_STAT_KEYS,
  CAREER_STAT_MAX,
  careerBatterModifiers,
  careerBreakScale,
  careerPitcherModifiers,
  careerRankOf,
  createCareerState,
  masteryRankOf,
  mergeCareerGrants,
  PERK_LIST,
  recordBattingPlay,
  recordBullpenThrow,
  recordDuelFinished,
  resetCareerStats,
  sanitizeCareerState,
  SP_PER_LEVEL,
  spendCareerPoint,
  statGradeOf,
  totalSpOf,
  xpForNextLevel,
} from './career';
import { createDuelState } from './duel';
import { PITCH_RECIPES } from './pitchModel';

describe('career progression engine', () => {
  it('defines monotonically increasing XP curve starting at 60 XP for Lv.1 -> Lv.2', () => {
    expect(xpForNextLevel(1)).toBe(60);
    let prev = xpForNextLevel(1);
    for (let lv = 2; lv <= CAREER_MAX_LEVEL; lv++) {
      const next = xpForNextLevel(lv);
      expect(next).toBeGreaterThan(prev);
      prev = next;
    }
  });

  it('maps levels to the 6 career ranks across all boundaries (Lv.1..20)', () => {
    expect(CAREER_MAX_LEVEL).toBe(20);
    expect(careerRankOf(1).nameJa).toBe('草野球');
    expect(careerRankOf(2).nameJa).toBe('草野球');
    expect(careerRankOf(3).nameJa).toBe('甲子園');
    expect(careerRankOf(5).nameJa).toBe('甲子園');
    expect(careerRankOf(6).nameJa).toBe('大学代表');
    expect(careerRankOf(9).nameJa).toBe('大学代表');
    expect(careerRankOf(10).nameJa).toBe('ドラフト1位');
    expect(careerRankOf(13).nameJa).toBe('ドラフト1位');
    expect(careerRankOf(14).nameJa).toBe('プロ一軍');
    expect(careerRankOf(17).nameJa).toBe('プロ一軍');
    expect(careerRankOf(18).nameJa).toBe('球界のレジェンド');
    expect(careerRankOf(20).nameJa).toBe('球界のレジェンド');
  });

  it('maps stat grades E..S and pitch mastery ranks D..極 accurately', () => {
    expect(statGradeOf(0)).toBe('E');
    expect(statGradeOf(1)).toBe('D');
    expect(statGradeOf(2)).toBe('D');
    expect(statGradeOf(3)).toBe('C');
    expect(statGradeOf(5)).toBe('B');
    expect(statGradeOf(7)).toBe('A');
    expect(statGradeOf(9)).toBe('S');
    expect(statGradeOf(10)).toBe('S');

    expect(masteryRankOf(0)).toBe('D');
    expect(masteryRankOf(2)).toBe('D');
    expect(masteryRankOf(3)).toBe('C');
    expect(masteryRankOf(8)).toBe('B');
    expect(masteryRankOf(16)).toBe('A');
    expect(masteryRankOf(30)).toBe('S');
    expect(masteryRankOf(50)).toBe('極');
  });

  it('produces reduced rookie breakScale at Lv.1 and grows smoothly to pro ace at Lv.20 + spin + キレ◎', () => {
    const s = createCareerState('2026-04-01');
    expect(careerBreakScale(s)).toBeCloseTo(0.58, 6);
    expect(careerBreakScale(s)).toBeLessThan(0.65);
    expect(careerPitcherModifiers(s, { recipeId: 'fourSeam', twoStrikes: true })).toEqual({
      vmaxBonusKmh: 0,
      rpmBonus: 0,
      scatterScale: 1,
      breakScale: 0.58,
    });
    expect(careerPitcherModifiers(s, { recipeId: 'sweeper', twoStrikes: true })).toEqual({
      vmaxBonusKmh: 0,
      rpmBonus: 0,
      scatterScale: 1,
      breakScale: 0.58,
    });
    expect(breakScaleFrom(CAREER_MAX_LEVEL, 0, [])).toBeCloseTo(0.82, 6);
    expect(breakScaleFrom(CAREER_MAX_LEVEL, CAREER_STAT_MAX, [])).toBeGreaterThanOrEqual(1.0);
    expect(breakScaleFrom(CAREER_MAX_LEVEL, CAREER_STAT_MAX, ['kire'])).toBeCloseTo(1.12, 6);

    expect(careerBatterModifiers(s, { runnersOn: true })).toEqual({
      meetScale: 1,
      exitScale: 1,
      timingGraceMs: 0,
    });

    // Verify evaluateSwing & throwBullpenPitch are bit-for-bit identical with identity bonuses
    const swingBase = evaluateSwing({
      cursor: [0.02, 0.78],
      ballAtSwing: [0.04, 0.80],
      timingDeltaMs: 18,
      style: 'power',
      pitchKmh: 148,
    });
    const swingWithDefault = evaluateSwing({
      cursor: [0.02, 0.78],
      ballAtSwing: [0.04, 0.80],
      timingDeltaMs: 18,
      style: 'power',
      pitchKmh: 148,
      batterBonus: careerBatterModifiers(s, { runnersOn: true }),
    });
    expect(swingWithDefault).toEqual(swingBase);

    const pitchInput = { ...PITCH_RECIPES[0].input, lefty: false };
    const throwBase = throwBullpenPitch({ input: pitchInput, targetX: 0, targetZ: 0.78, scatter: true, seed: 42 });
    const throwDefault = throwBullpenPitch({
      input: pitchInput,
      targetX: 0,
      targetZ: 0.78,
      scatter: true,
      scatterScale: careerPitcherModifiers(s).scatterScale,
      seed: 42,
    });
    expect(throwDefault).toEqual(throwBase);

    // Verify Lv.1 breakScale produces visibly smaller curveball break than maxed ace breakScale
    const curveInput = { ...PITCH_RECIPES.find((r) => r.id === 'curveball')!.input, lefty: false };
    const rookieCurve = throwBullpenPitch({ input: curveInput, targetX: 0, targetZ: 0.78, breakScale: careerBreakScale(s) });
    const aceCurve = throwBullpenPitch({
      input: curveInput,
      targetX: 0,
      targetZ: 0.78,
      breakScale: breakScaleFrom(CAREER_MAX_LEVEL, CAREER_STAT_MAX, ['kire']),
    });
    expect(Math.abs(rookieCurve.result.ivbCm)).toBeLessThan(Math.abs(aceCurve.result.ivbCm) * 0.65);
  });

  it('enforces hard Lv.20 MAX cap and finite SP budget (38 SP < 50 max stat sum)', () => {
    expect(CAREER_MAX_TOTAL_SP).toBe(38);
    expect(CAREER_MAX_TOTAL_SP).toBeLessThan(CAREER_STAT_KEYS.length * CAREER_STAT_MAX);

    let s = createCareerState('2026-04-01');
    const hugeDuel = { ...createDuelState('inning'), hits: 10, runs: 10, hrs: 5, over: true };
    for (let day = 1; day <= 60; day++) {
      const date = `2026-04-${String(day).padStart(2, '0')}`;
      s = recordDuelFinished(s, hugeDuel, date).state;
    }
    expect(s.level).toBe(CAREER_MAX_LEVEL);
    expect(s.xp).toBe(0);
    expect(totalSpOf(s)).toBe(CAREER_MAX_TOTAL_SP);

    // Further plays past Lv.20 MAX grant 0 XP, 0 SP, and keep level at 20
    const extra = recordBullpenThrow(s, { recipeId: 'fourSeam', isStrike: true, today: '2026-09-01' });
    expect(extra.state.level).toBe(CAREER_MAX_LEVEL);
    expect(extra.state.xp).toBe(0);
    expect(extra.grant.xpGained).toBe(0);
    expect(extra.grant.spGained).toBe(0);
    expect(extra.grant.leveledUp).toBe(false);
    expect(totalSpOf(extra.state)).toBe(CAREER_MAX_TOTAL_SP);
  });

  it('handles multi-level-up SP grants, stat allocation up to 10, and full respec', () => {
    let s = createCareerState('2026-04-01');
    // Feed a big duel completion worth 200+ XP (Lv.1->60, Lv.2->105 => 165 XP => Lv.3!)
    const bigDuel = {
      ...createDuelState('inning'),
      hits: 8,
      runs: 6,
      hrs: 3,
      over: true,
    };
    const { state: after, grant } = recordDuelFinished(s, bigDuel, '2026-04-01');
    // Base XP: 45 + 64 + 60 + 36 = 205 + daily mission 70 XP (+1 SP) = 275 XP
    // Lv.1(60) + Lv.2(105) = 165 -> Lv.3 (remaining 110 < Lv.3 req 157)
    expect(grant.xpGained).toBe(275);
    expect(grant.leveledUp).toBe(true);
    expect(grant.prevLevel).toBe(1);
    expect(grant.newLevel).toBe(3);
    expect(grant.spGained).toBe(SP_PER_LEVEL * 2 + 1);
    expect(grant.completedMissions).toEqual(['真剣勝負を1試合完走する']);
    expect(after.level).toBe(3);
    expect(after.sp).toBe(5);

    // Spend points on velocity and meet
    s = spendCareerPoint(after, 'velocity');
    s = spendCareerPoint(s, 'velocity');
    s = spendCareerPoint(s, 'meet');
    expect(s.stats.velocity).toBe(2);
    expect(s.stats.meet).toBe(1);
    expect(s.sp).toBe(2);

    // Check non-zero modifiers
    const pMods = careerPitcherModifiers(s);
    expect(pMods.vmaxBonusKmh).toBeCloseTo(2.4, 6);
    expect(careerBatterModifiers(s).meetScale).toBeCloseTo(1.02, 6);

    // Cannot spend beyond CAREER_STAT_MAX
    let capped = { ...s, sp: 20 };
    for (let i = 0; i < 15; i++) capped = spendCareerPoint(capped, 'velocity');
    expect(capped.stats.velocity).toBe(CAREER_STAT_MAX);
    expect(capped.sp).toBe(12); // only 8 spent (2 -> 10)

    // Respec refunds all allocated points
    const respec = resetCareerStats(capped);
    for (const k of CAREER_STAT_KEYS) expect(respec.stats[k]).toBe(0);
    expect(respec.sp).toBe(12 + 10 + 1);
  });

  it('unlocks all 8 perks at their exact counter thresholds and applies their gameplay modifiers', () => {
    let s = createCareerState('2026-04-01');
    const unlocked = new Set<string>();

    // 1. nobi (8 fourSeam strikes) + 4. command_ace (10 bullpen strikes)
    for (let i = 0; i < 8; i++) {
      const r = recordBullpenThrow(s, { recipeId: 'fourSeam', isStrike: true, today: '2026-04-01' });
      s = r.state;
      r.grant.newPerks.forEach((p) => unlocked.add(p));
    }
    expect(s.perks).toContain('nobi');
    expect(s.perks).not.toContain('command_ace');

    // 2. kire (10 breaking pitches) — first 2 strikes also unlock command_ace
    for (let i = 0; i < 10; i++) {
      const r = recordBullpenThrow(s, { recipeId: 'sweeper', isStrike: i < 2, today: '2026-04-01' });
      s = r.state;
      r.grant.newPerks.forEach((p) => unlocked.add(p));
    }
    expect(s.perks).toContain('command_ace');
    expect(s.perks).toContain('kire');

    // 3. strikeout (3 duelStrikeouts)
    for (let i = 0; i < 3; i++) {
      const r = recordBattingPlay(s, { outcome: 'whiff', inDuel: true, duelStrikeout: true, today: '2026-04-01' });
      s = r.state;
      r.grant.newPerks.forEach((p) => unlocked.add(p));
    }
    expect(s.perks).toContain('strikeout');

    // 5. power_hitter (2 hrs) + 8. clutch (2 duelClutchHits) + 6. average_hitter (5 hits)
    for (let i = 0; i < 2; i++) {
      const r = recordBattingPlay(s, { outcome: 'hr', sweet: true, inDuel: true, runsScored: 2, today: '2026-04-01' });
      s = r.state;
      r.grant.newPerks.forEach((p) => unlocked.add(p));
    }
    expect(s.perks).toContain('power_hitter');
    expect(s.perks).toContain('clutch');

    for (let i = 0; i < 3; i++) {
      const r = recordBattingPlay(s, { outcome: 'single', today: '2026-04-01' });
      s = r.state;
      r.grant.newPerks.forEach((p) => unlocked.add(p));
    }
    expect(s.perks).toContain('average_hitter');

    // 7. eye (5 ballTakes)
    for (let i = 0; i < 5; i++) {
      const r = recordBattingPlay(s, { outcome: 'ball', today: '2026-04-01' });
      s = r.state;
      r.grant.newPerks.forEach((p) => unlocked.add(p));
    }
    expect(s.perks).toContain('eye');
    expect(unlocked.size).toBe(PERK_LIST.length);

    // Verify perk modifiers activate properly
    const p4s = careerPitcherModifiers(s, { recipeId: 'fourSeam', twoStrikes: true });
    expect(p4s.vmaxBonusKmh).toBe(2);
    expect(p4s.rpmBonus).toBe(70);
    expect(p4s.scatterScale).toBeCloseTo(1 - 0.15 - 0.12, 6);

    const pBreak = careerPitcherModifiers(s, { recipeId: 'sweeper', twoStrikes: false });
    expect(pBreak.vmaxBonusKmh).toBe(0);
    expect(pBreak.rpmBonus).toBe(80);
    expect(pBreak.scatterScale).toBeCloseTo(0.85, 6);

    const bNoRunners = careerBatterModifiers(s, { runnersOn: false });
    expect(bNoRunners.meetScale).toBeCloseTo(1.08, 6);
    expect(bNoRunners.exitScale).toBeCloseTo(1.04, 6);
    expect(bNoRunners.timingGraceMs).toBe(4);

    const bRunners = careerBatterModifiers(s, { runnersOn: true });
    expect(bRunners.meetScale).toBeCloseTo(1.14, 6);
    expect(bRunners.exitScale).toBeCloseTo(1.08, 6);

    // Confirm upgraded batterBonus measurably improves evaluateSwing exit velocity & timing grace
    const baseSwing = evaluateSwing({
      cursor: [0, 0.78],
      ballAtSwing: [0, 0.78],
      timingDeltaMs: 36, // just outside TIMING.just (34ms)
    });
    const boostedSwing = evaluateSwing({
      cursor: [0, 0.78],
      ballAtSwing: [0, 0.78],
      timingDeltaMs: 36,
      batterBonus: bRunners,
    });
    expect(baseSwing.timing).toBe('late');
    expect(boostedSwing.timing).toBe('just');
    expect(boostedSwing.contact!.exitKmh).toBeGreaterThan(baseSwing.contact!.exitKmh);
  });

  it('tracks daily missions, claims once per day, and refreshes on a new date', () => {
    let s = createCareerState('2026-04-01');
    for (let i = 0; i < 4; i++) {
      const r = recordBullpenThrow(s, { recipeId: 'fourSeam', isStrike: true, today: '2026-04-01' });
      s = r.state;
      expect(r.grant.completedMissions).toEqual([]);
    }
    const fifth = recordBullpenThrow(s, { recipeId: 'fourSeam', isStrike: true, today: '2026-04-01' });
    s = fifth.state;
    expect(fifth.grant.completedMissions).toEqual(['ブルペンで5球投げる']);
    expect(s.dailyMissions[0].claimed).toBe(true);

    // 6th throw same day does NOT re-claim
    const sixth = recordBullpenThrow(s, { recipeId: 'fourSeam', isStrike: true, today: '2026-04-01' });
    s = sixth.state;
    expect(sixth.grant.completedMissions).toEqual([]);

    // Next day resets daily missions cleanly
    const nextDay = sanitizeCareerState(s, '2026-04-02');
    expect(nextDay.dailyDate).toBe('2026-04-02');
    expect(nextDay.dailyMissions.every((m) => m.progress === 0 && !m.claimed)).toBe(true);
  });

  it('safely sanitizes corrupted or tampered localStorage payloads', () => {
    expect(sanitizeCareerState(null, '2026-04-01')).toEqual(createCareerState('2026-04-01'));
    expect(sanitizeCareerState('garbage', '2026-04-01')).toEqual(createCareerState('2026-04-01'));
    expect(sanitizeCareerState({ v: 99, level: 999 }, '2026-04-01')).toEqual(createCareerState('2026-04-01'));

    const clean = sanitizeCareerState(
      {
        v: 1,
        level: 999,
        xp: -50,
        totalXp: 1234.9,
        sp: -3,
        stats: { velocity: 99, spin: -4, command: 5, power: Number.NaN, meet: 2.7 },
        perks: ['nobi', 'fake_perk', 'nobi', 123],
        counters: { bullpenPitches: 12, hits: -5 },
        pitchMastery: { fourSeam: 15, bad: -2 },
        dailyDate: '2026-04-01',
        dailyMissions: [{ id: 'daily_bullpen', progress: 99, claimed: false }],
      },
      '2026-04-01',
    );
    expect(clean.level).toBe(CAREER_MAX_LEVEL);
    expect(clean.xp).toBe(0);
    expect(clean.totalXp).toBe(1234);
    expect(clean.sp).toBe(0);
    expect(clean.stats).toEqual({ velocity: 10, spin: 0, command: 5, power: 0, meet: 2 });
    expect(clean.perks).toEqual(['nobi']);
    expect(clean.counters.bullpenPitches).toBe(12);
    expect(clean.counters.hits).toBe(0);
    expect(clean.pitchMastery).toEqual({ fourSeam: 15 });
    expect(clean.dailyMissions[0]).toMatchObject({ id: 'daily_bullpen', progress: 5, claimed: true });
  });

  it('merges consecutive CareerGrants without losing level-ups, perks, or missions', () => {
    const merged = mergeCareerGrants(
      { xpGained: 35, leveledUp: false, prevLevel: 1, newLevel: 1, spGained: 0, newPerks: ['power_hitter'], completedMissions: [] },
      { xpGained: 95, leveledUp: true, prevLevel: 1, newLevel: 2, spGained: 3, newPerks: ['power_hitter', 'clutch'], completedMissions: ['真剣勝負を1試合完走する'] },
    );
    expect(merged).toEqual({
      xpGained: 130,
      leveledUp: true,
      prevLevel: 1,
      newLevel: 2,
      spGained: 3,
      newPerks: ['power_hitter', 'clutch'],
      completedMissions: ['真剣勝負を1試合完走する'],
    });
  });
});
