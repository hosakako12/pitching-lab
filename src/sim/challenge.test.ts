import { describe, expect, it } from 'vitest';
import {
  buildChallengeUrl,
  CHALLENGE_NAME_MAX,
  decodeChallenge,
  defaultArsenal,
  encodeChallenge,
  pickChallengePitch,
  readChallengeFromSearch,
  sanitizeChallenge,
  type ChallengeArsenal,
} from './challenge';
import { BALL_RADIUS_M, STRIKE_ZONE } from './physics';
import { FINE_LIMITS, INPUT_LIMITS, PITCH_RECIPES } from './pitchModel';
import { SeededRng } from './rng';
import { PROFILE_LIMITS } from './sanitize';

describe('challenge arsenal & URL codec', () => {
  it('builds a valid 3-pitch default arsenal', () => {
    const a = defaultArsenal();
    expect(a.v).toBe(1);
    expect(a.pitches).toHaveLength(3);
    expect(a.lefty).toBe(false);
    expect(a.format).toBe('inning');
  });

  it('round-trips every pitch parameter including seamMm, press, gripStyle, profile, lefty, name, and format', () => {
    const custom: ChallengeArsenal = {
      v: 1,
      name: '剛腕左サイド魔球セット',
      lefty: true,
      profile: { vmax: 161, rpm0: 2625 },
      format: 'atbat',
      pitches: [
        {
          recipeId: 'fourSeam',
          labelJa: '伸びる4シーム',
          input: { alpha: 12.5, psi: 4.5, tau: -4, seam: 'four', gripStyle: 'shallow', effort: 1, grip: 0.72, seamMm: 2.4, press: 0.45 },
        },
        {
          recipeId: 'sweeper',
          labelJa: '特大スイーパー',
          input: { alpha: 12.5, psi: 111.5, tau: 26, seam: 'middle', gripStyle: 'shallow', effort: 0.98, grip: 0.7, seamMm: 3.1, press: 0.65 },
        },
        {
          recipeId: 'splitter',
          labelJa: '落ちるスプリット',
          input: { alpha: 12.5, psi: -24, tau: 22, seam: 'index', gripStyle: 'split', effort: 0.95, grip: 0.62, seamMm: -2.8, press: -0.65 },
        },
        {
          recipeId: 'knuckleCurve',
          labelJa: 'ナックルカーブ',
          input: { alpha: 12.5, psi: 129, tau: -4, seam: 'four', gripStyle: 'spike', effort: 1, grip: 0.7 },
        },
      ],
    };

    const token = encodeChallenge(custom);
    // URL-safe base64url characters only and compact length budget
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(token.length).toBeLessThan(400);
    expect(encodeChallenge(defaultArsenal()).length).toBeLessThan(200);

    const decoded = decodeChallenge(token);
    expect(decoded).toEqual(custom);

    // Full URL round-trip preserving GitHub Pages subpath
    const url = buildChallengeUrl(custom, 'https://example.github.io/pitching-lab/?foo=bar#old');
    expect(url.startsWith('https://example.github.io/pitching-lab/?challenge=')).toBe(true);
    const parsedUrl = new URL(url);
    expect(readChallengeFromSearch(parsedUrl.search)).toEqual(custom);
  });

  it('never throws on malformed/corrupted tokens and clamps out-of-range values', () => {
    for (const bad of ['', '   ', '!!!not-base64!!!', 'e30', 'WzEsIiJd', 'a'.repeat(5000)]) {
      expect(decodeChallenge(bad)).toBeNull();
    }
    expect(readChallengeFromSearch('?challenge=corrupted!!!')).toBeNull();
    expect(readChallengeFromSearch('')).toBeNull();

    // Tampered out-of-range JSON payload gets clamped & sanitized
    const tampered = {
      v: 1,
      name: 'あ'.repeat(40),
      lefty: true,
      profile: { vmax: 999, rpm0: -500 },
      format: 'inning',
      pitches: [
        {
          recipeId: 'fourSeam',
          labelJa: '4シーム',
          input: { alpha: 999, psi: -999, tau: 500, seam: 'four', gripStyle: 'standard', effort: 5, grip: -2, seamMm: 99, press: -99 },
        },
        {
          recipeId: 'sweeper',
          labelJa: 'スイーパー',
          input: { ...PITCH_RECIPES[4].input, alpha: -999, effort: 0.1 },
        },
      ],
    };
    const clean = sanitizeChallenge(tampered);
    expect(clean).not.toBeNull();
    expect(clean!.name.length).toBe(CHALLENGE_NAME_MAX);
    expect(clean!.profile.vmax).toBe(PROFILE_LIMITS.vmax[1]);
    expect(clean!.profile.rpm0).toBe(PROFILE_LIMITS.rpm0[0]);
    expect(clean!.pitches[0].input.alpha).toBe(INPUT_LIMITS.alpha[1]);
    expect(clean!.pitches[0].input.psi).toBe(INPUT_LIMITS.psi[0]);
    expect(clean!.pitches[0].input.tau).toBe(INPUT_LIMITS.tau[1]);
    expect(clean!.pitches[0].input.effort).toBe(INPUT_LIMITS.effort[1]);
    expect(clean!.pitches[0].input.grip).toBe(INPUT_LIMITS.grip[0]);
    expect(clean!.pitches[0].input.seamMm).toBe(FINE_LIMITS.seamMm[1]);
    expect(clean!.pitches[0].input.press).toBe(FINE_LIMITS.press[0]);
    expect(clean!.pitches[1].input.alpha).toBe(INPUT_LIMITS.alpha[0]);
    expect(clean!.pitches[1].input.effort).toBe(INPUT_LIMITS.effort[0]);

    // Fewer than 2 pitches rejected
    expect(sanitizeChallenge({ ...tampered, pitches: [tampered.pitches[0]] })).toBeNull();
  });

  it('pickChallengePitch adapts pitch mix and strike-zone targeting to the count', () => {
    const arsenal = defaultArsenal(); // [0]=fourSeam (fast), [1]=sweeper, [2]=splitter
    const inZone = (x: number, z: number) =>
      Math.abs(x) <= STRIKE_ZONE.halfWidth + BALL_RADIUS_M &&
      z >= STRIKE_ZONE.zBottom - BALL_RADIUS_M &&
      z <= STRIKE_ZONE.zTop + BALL_RADIUS_M;

    const sampleCount = (balls: number, strikes: number, prevIndex: number | null) => {
      const rng = new SeededRng(12345);
      let fastCount = 0;
      let strikeCount = 0;
      let repeatCount = 0;
      const N = 300;
      for (let i = 0; i < N; i++) {
        const pick = pickChallengePitch(arsenal, { balls, strikes }, prevIndex, rng);
        if (pick.index === 0) fastCount++;
        if (inZone(pick.targetX, pick.targetZ)) strikeCount++;
        if (pick.index === prevIndex) repeatCount++;
      }
      return { fastRate: fastCount / N, strikeRate: strikeCount / N, repeatRate: repeatCount / N };
    };

    const behind = sampleCount(3, 0, null);
    const putaway = sampleCount(0, 2, 0);

    // Behind in the count (3-0): strongly favors fastball and strikes
    expect(behind.fastRate).toBeGreaterThan(0.55);
    expect(behind.strikeRate).toBeGreaterThan(0.85);

    // Putaway count (0-2 after a fastball): favors breaking/off-speed & chase zones & avoids repeating fastball
    expect(putaway.fastRate).toBeLessThan(0.2);
    expect(putaway.strikeRate).toBeLessThan(0.6);
    expect(putaway.repeatRate).toBeLessThan(0.2);
  });
});
