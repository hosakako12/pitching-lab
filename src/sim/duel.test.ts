import { describe, expect, it } from 'vitest';
import type { HitOutcome } from './batting';
import { advanceDuel, createDuelState, summarizeDuel, type PitchReactionSample } from './duel';

function sampleOf(
  outcome: HitOutcome,
  overrides: Partial<Omit<PitchReactionSample, 'n' | 'countBefore' | 'outcome'>> = {},
): Omit<PitchReactionSample, 'n' | 'countBefore'> {
  const swung = outcome !== 'ball' && outcome !== 'called_strike';
  return {
    pitchLabelJa: '4シーム',
    recipeId: 'fourSeam',
    kmh: 150,
    rpm: 2300,
    hbCm: 14,
    ivbCm: 42,
    sswCm: 1,
    tunnelDecisionCm: null,
    swung,
    timingDeltaMs: swung ? 18 : null,
    missCm: outcome === 'whiff' ? 14 : swung ? 2 : null,
    outcome,
    ...overrides,
  };
}

describe('duel engine', () => {
  it('tracks balls, strikes, and enforces foul-at-2-strikes rule', () => {
    let s = createDuelState('inning');
    s = advanceDuel(s, 'ball', sampleOf('ball'));
    expect([s.balls, s.strikes, s.outs]).toEqual([1, 0, 0]);
    s = advanceDuel(s, 'called_strike', sampleOf('called_strike'));
    expect([s.balls, s.strikes, s.outs]).toEqual([1, 1, 0]);
    s = advanceDuel(s, 'foul', sampleOf('foul'));
    expect([s.balls, s.strikes, s.outs]).toEqual([1, 2, 0]);
    // Subsequent fouls with 2 strikes do not strike the batter out
    s = advanceDuel(s, 'foul', sampleOf('foul'));
    s = advanceDuel(s, 'foul', sampleOf('foul'));
    expect([s.balls, s.strikes, s.outs, s.strikeouts, s.over]).toEqual([1, 2, 0, 0, false]);
    expect(s.pitches).toBe(5);
    expect(s.samples[0].countBefore).toEqual([0, 0]);
    expect(s.samples[3].countBefore).toEqual([1, 2]);
  });

  it('handles whiff & called-strike strikeouts and ends 1-at-bat immediately', () => {
    let ab = createDuelState('atbat');
    ab = advanceDuel(ab, 'whiff', sampleOf('whiff'));
    ab = advanceDuel(ab, 'whiff', sampleOf('whiff'));
    expect(ab.over).toBe(false);
    ab = advanceDuel(ab, 'whiff', sampleOf('whiff'));
    expect(ab).toMatchObject({
      balls: 0,
      strikes: 0,
      outs: 1,
      strikeouts: 1,
      whiffs: 3,
      plateAppearances: 1,
      over: true,
      lastEventJa: '空振り三振！',
    });
    // Further pitches after over are a pure no-op
    const frozen = advanceDuel(ab, 'hr', sampleOf('hr'));
    expect(frozen).toBe(ab);
  });

  it('force-advances runners on walks and scores a run with bases loaded', () => {
    let s = createDuelState('inning');
    const walk = () => {
      for (let i = 0; i < 4; i++) s = advanceDuel(s, 'ball', sampleOf('ball'));
    };
    walk();
    expect(s.bases).toEqual([true, false, false]);
    expect(s.runs).toBe(0);
    walk();
    expect(s.bases).toEqual([true, true, false]);
    walk();
    expect(s.bases).toEqual([true, true, true]);
    expect(s.runs).toBe(0);
    walk();
    expect(s.bases).toEqual([true, true, true]);
    expect(s.runs).toBe(1);
    expect(s.walks).toBe(4);
    expect(s.lastEventJa).toBe('押し出し四球！');
  });

  it('advances runners accurately on single, double, and grand-slam HR', () => {
    let s = createDuelState('inning');
    // Single puts runner on 1B
    s = advanceDuel(s, 'single', sampleOf('single'));
    expect(s.bases).toEqual([true, false, false]);
    expect(s.runs).toBe(0);

    // Double scores 2B/3B, moves 1B -> 3B, batter -> 2B
    s = advanceDuel(s, 'double', sampleOf('double'));
    expect(s.bases).toEqual([false, true, true]);
    expect(s.runs).toBe(0);

    // Single scores both 2B & 3B, batter -> 1B
    s = advanceDuel(s, 'single', sampleOf('single'));
    expect(s.bases).toEqual([true, false, false]);
    expect(s.runs).toBe(2);
    expect(s.lastEventJa).toContain('+2点');

    // Walk + Walk loads the bases -> Grand Slam HR scores 4
    for (let w = 0; w < 2; w++) {
      for (let i = 0; i < 4; i++) s = advanceDuel(s, 'ball', sampleOf('ball'));
    }
    expect(s.bases).toEqual([true, true, true]);
    s = advanceDuel(s, 'hr', sampleOf('hr'));
    expect(s.bases).toEqual([false, false, false]);
    expect(s.runs).toBe(6);
    expect(s.hrs).toBe(1);
    expect(s.hits).toBe(4);
    expect(s.lastEventJa).toBe('満塁ホームラン!!');
  });

  it('terminates a 1-inning match on the 3rd out across groundout, flyout, and K', () => {
    let s = createDuelState('inning');
    s = advanceDuel(s, 'groundout', sampleOf('groundout'));
    expect([s.outs, s.over]).toEqual([1, false]);
    s = advanceDuel(s, 'flyout', sampleOf('flyout'));
    expect([s.outs, s.over]).toEqual([2, false]);
    s = advanceDuel(s, 'called_strike', sampleOf('called_strike'));
    s = advanceDuel(s, 'called_strike', sampleOf('called_strike'));
    s = advanceDuel(s, 'called_strike', sampleOf('called_strike'));
    expect(s.outs).toBe(3);
    expect(s.over).toBe(true);
    expect(s.strikeouts).toBe(1);
    expect(s.lastEventJa).toContain('3アウトチェンジ');
  });

  it('summarizes whiff rate, average timing error, toughest pitch, max velocity, and share text', () => {
    let s = createDuelState('inning');
    s = advanceDuel(s, 'single', sampleOf('single', { pitchLabelJa: '4シーム', kmh: 154.2, timingDeltaMs: -10, missCm: 2 }));
    s = advanceDuel(s, 'whiff', sampleOf('whiff', { pitchLabelJa: 'スイーパー', kmh: 132.4, timingDeltaMs: 50, missCm: 18 }));
    s = advanceDuel(s, 'whiff', sampleOf('whiff', { pitchLabelJa: 'スイーパー', kmh: 133.1, timingDeltaMs: -30, missCm: 15 }));
    s = advanceDuel(s, 'ball', sampleOf('ball', { pitchLabelJa: 'スプリット', kmh: 139.0 }));

    const sum = summarizeDuel(s);
    // 2 whiffs out of 3 swings = 67%
    expect(sum.whiffRatePct).toBe(67);
    // (10 + 50 + 30) / 3 = 30 ms
    expect(sum.avgTimingErrMs).toBe(30);
    expect(sum.toughestPitchJa).toBe('スイーパー');
    expect(sum.maxKmh).toBe(154);

    const text = sum.shareTextJa('俺の魔球');
    expect(text).toContain('俺の魔球');
    expect(text).toContain('空振り率67%');
    expect(text).toContain('平均タイミング誤差30ms');
    expect(text).toContain('最難関: スイーパー');
  });
});
