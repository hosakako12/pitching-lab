import { describe, expect, it } from 'vitest';
import {
  addToStats, averageJa, battedAt, battingFlight, contactQuality, CORE_RADIUS_M, evaluateSwing, evaluateTake, MEET_RADIUS_M,
  NO_STATS, PARK, pickRandomBattingPitch, PITCH_MIX, REACH_M, simulateBattedBall, SWING_LEAD_MS, TIMING, timingOf,
  type HitOutcome,
} from './batting';
import { TARGET_BOUNDS, throwBullpenPitch } from './bullpen';
import { BALL_RADIUS_M, STRIKE_ZONE } from './physics';
import { PITCH_RECIPES } from './pitchModel';

const BALL: [number, number] = [0, 0.78];
/** A swing with the ball `dx`, `dz` (m) from the cursor, `ms` late. */
const swing = (dx: number, dz: number, ms: number, batterLefty = false) =>
  evaluateSwing({ cursor: [BALL[0] - dx, BALL[1] - dz], ballAtSwing: BALL, timingDeltaMs: ms, batterLefty });
const HITS: HitOutcome[] = ['single', 'double', 'hr'];

describe('timing', () => {
  it('names the windows, and their edges belong to the better one', () => {
    expect([0, 24, -24].map(timingOf)).toEqual(['just', 'just', 'just']);
    expect([-25, 25, -58, 58].map(timingOf)).toEqual(['early', 'late', 'early', 'late']);
    expect([-59, 59, -92, 92].map(timingOf)).toEqual(['very_early', 'very_late', 'very_early', 'very_late']);
    expect([-93, 93].map(timingOf)).toEqual(['miss_early', 'miss_late']);
  });

  it('a swing that hits is always tapped before the ball is there', () => {
    expect(SWING_LEAD_MS).toBeGreaterThan(TIMING.far);
  });

  it('slows every pitch by the same share: about half a second for a fastball, 0.6 to 0.7 for the slow ones', () => {
    const flight = (id: string) => {
      const input = { ...PITCH_RECIPES.find((r) => r.id === id)!.input, lefty: false };
      return throwBullpenPitch({ input, targetX: 0, targetZ: 0.78 }).result.flightTimeMs;
    };
    const [ff, sw, cu] = ['fourSeam', 'sweeper', 'curveball'].map(flight);
    expect(battingFlight(ff)).toBeGreaterThan(0.48);
    expect(battingFlight(ff)).toBeLessThan(0.55);
    for (const t of [sw, cu]) {
      expect(battingFlight(t)).toBeGreaterThan(0.6);
      expect(battingFlight(t)).toBeLessThan(0.7);
    }
    expect(battingFlight(cu) / battingFlight(ff)).toBeCloseTo(cu / ff, 6);
  });
});

describe('evaluateSwing', () => {
  it('sends the ball over the wall when it is met in the middle, dead on time', () => {
    const r = swing(0, 0, 0);
    expect(r.outcome).toBe('hr');
    expect(r.timing).toBe('just');
    expect(r.contact).toMatchObject({ sweet: true, quality: 1 });
    expect(r.contact!.exitKmh).toBeGreaterThanOrEqual(155);
    expect(r.contact!.exitKmh).toBeLessThanOrEqual(166);
    expect(r.contact!.ball.carryM).toBeGreaterThan(PARK.wallR);
    expect(r.contact!.ball.carryM).toBeLessThan(132);
  });

  it('hits hard wherever the ball is in the sweet spot, as long as the timing is right', () => {
    for (let a = 0; a < 12; a++) {
      const t = (a / 12) * 2 * Math.PI;
      for (const ms of [-24, 0, 24]) {
        const r = swing(0.999 * CORE_RADIUS_M * Math.cos(t), 0.999 * CORE_RADIUS_M * Math.sin(t), ms);
        expect(r.contact!.sweet).toBe(true);
        expect(r.contact!.exitKmh).toBeGreaterThanOrEqual(155);
        expect(r.contact!.exitKmh).toBeLessThanOrEqual(166);
      }
    }
  });

  it('tops the ball when the cursor is over it', () => {
    for (const dz of [-0.04, -0.06, -0.09, -0.12]) {
      const r = swing(0, dz, 10);
      expect(r.contact!.launchDeg).toBeLessThan(5);
      expect(r.contact!.launchDeg).toBeGreaterThanOrEqual(-18);
    }
    expect(swing(0, -0.07, 20).outcome).toBe('groundout');
  });

  it('lifts the ball when the cursor is under it, and pops it up from too far under', () => {
    for (const dz of [0.005, 0.02, 0.03]) {
      const { launchDeg } = swing(0, dz, 0).contact!;
      expect(launchDeg).toBeGreaterThan(15);
      expect(launchDeg).toBeLessThanOrEqual(35);
    }
    for (const dz of [0.08, 0.1, 0.112]) {
      const r = swing(0, dz, 0);
      expect(r.contact!.launchDeg).toBeGreaterThan(45);
      expect(r.contact!.launchDeg).toBeLessThanOrEqual(68);
      expect(r.outcome).toBe('flyout');
    }
  });

  it('misses outside the cursor, and outside the timing', () => {
    for (const [dx, dz] of [[REACH_M + 0.001, 0], [0, -REACH_M - 0.001], [0.12, 0.12]]) {
      expect(swing(dx, dz, 0)).toMatchObject({ outcome: 'whiff', contact: null, timing: 'just' });
    }
    for (const ms of [-93, 93, -200, 200]) expect(swing(0, 0, ms).outcome).toBe('whiff');
    expect(swing(0, 0, 92).contact).not.toBeNull();
    expect(swing(0, 0, Number.NaN).outcome).toBe('whiff');
    expect(swing(Number.NaN, 0, 0).outcome).toBe('whiff');
  });

  it('pulls early and goes the other way late, mirrored for a left-hander', () => {
    const spray = (ms: number, lefty = false) => swing(0, 0, ms, lefty).contact!.sprayDeg;
    // -x, the left of the screen, is left field
    expect(spray(-40)).toBeLessThan(-15);
    expect(spray(40)).toBeGreaterThan(15);
    expect(Math.abs(spray(0))).toBeLessThan(1e-9);
    expect(spray(-40, true)).toBeCloseTo(-spray(-40), 9);
    for (const ms of [-58, -30, 0, 30, 58]) {
      expect(Math.abs(spray(ms))).toBeLessThan(45);
      expect(swing(0, 0, ms).outcome).not.toBe('foul');
    }
    // the ball really goes there
    const { ball } = swing(0, 0, -40).contact!;
    expect(ball.path.at(-1)![0]).toBeLessThan(-20);
  });

  it('fouls off a ball far off time, or grazed by the edge of the cursor', () => {
    for (const ms of [-63, -80, 63, 92]) {
      const r = swing(0, 0, ms);
      expect(r.outcome).toBe('foul');
      expect(Math.abs(r.contact!.sprayDeg)).toBeGreaterThan(45);
      expect(Math.sign(r.contact!.sprayDeg)).toBe(Math.sign(ms));
    }
    for (const [dx, dz] of [[MEET_RADIUS_M + 0.01, 0], [0, MEET_RADIUS_M + 0.02], [-MEET_RADIUS_M - 0.02, 0]]) {
      const r = swing(dx, dz, 0);
      expect(r.outcome).toBe('foul');
      expect(Math.abs(r.contact!.sprayDeg)).toBeGreaterThan(45);
    }
  });

  it('loses quality steadily with distance and with time', () => {
    let last = 2;
    for (let d = 0; d <= REACH_M; d += 0.005) {
      const q = contactQuality(d, 0);
      expect(q).toBeLessThan(last);
      last = q;
    }
    last = 2;
    for (let ms = 0; ms <= 92; ms += 4) {
      const q = contactQuality(0, ms);
      expect(q).toBeLessThan(last);
      last = q;
    }
  });

  it('gives an average batter his share: solid contact is rewarded, poor contact mostly is not', () => {
    const rate = (r0: number, r1: number, ms: number) => {
      let hits = 0;
      let n = 0;
      for (let r = r0; r <= r1 + 1e-9; r += (r1 - r0) / 4) {
        for (let a = 0; a < 16; a++) {
          const t = (a / 16) * 2 * Math.PI;
          for (const k of [-1, -0.5, 0, 0.5, 1]) {
            n++;
            if (HITS.includes(swing(r * Math.cos(t), r * Math.sin(t), ms * k).outcome)) hits++;
          }
        }
      }
      return hits / n;
    };
    const sweet = rate(0, 0.03, 24);
    const poor = rate(0.06, 0.11, 58);
    expect(sweet).toBeGreaterThan(0.55);
    expect(poor).toBeLessThan(0.35);
  });

  it('is finite everywhere and the same every time', () => {
    for (let dx = -0.16; dx <= 0.16; dx += 0.04) {
      for (let dz = -0.16; dz <= 0.16; dz += 0.04) {
        for (let ms = -100; ms <= 100; ms += 20) {
          const r = swing(dx, dz, ms);
          expect(swing(dx, dz, ms)).toEqual(r);
          if (!r.contact) continue;
          for (const v of [r.contact.exitKmh, r.contact.launchDeg, r.contact.sprayDeg, r.contact.ball.carryM, r.contact.ball.durationS]) {
            expect(Number.isFinite(v)).toBe(true);
          }
          expect(r.contact.exitKmh).toBeGreaterThanOrEqual(85);
          expect(r.contact.exitKmh).toBeLessThanOrEqual(166);
        }
      }
    }
  });
});

describe('evaluateTake', () => {
  const at = (targetX: number, targetZ: number) =>
    evaluateTake(throwBullpenPitch({ input: { ...PITCH_RECIPES[0].input, lefty: false }, targetX, targetZ }).result).outcome;
  it('calls a strike a strike and a ball a ball', () => {
    expect(at(0, 0.78)).toBe('called_strike');
    expect(at(STRIKE_ZONE.halfWidth, 0.6)).toBe('called_strike');
    expect(at(0.36, 0.78)).toBe('ball');
    expect(at(0, 1.25)).toBe('ball');
    expect(at(0, 0.28)).toBe('ball');
  });
});

describe('simulateBattedBall', () => {
  const fly = (exitKmh: number, launchDeg: number, sprayDeg = 0) => simulateBattedBall({ from: [0, 0.43, 0.8], exitKmh, launchDeg, sprayDeg });

  it('carries a well hit ball about as far as a real one', () => {
    expect(fly(158, 27).carryM).toBeGreaterThan(115);
    expect(fly(158, 27).carryM).toBeLessThan(127);
    expect(fly(100, 27).carryM).toBeLessThan(70);
    // drag: well short of the 200 m it would fly in a vacuum
    expect(fly(160, 45).carryM).toBeLessThan(125);
  });

  it('hops a ground ball along the grass: never under it, never faster, and to a stop', () => {
    const b = fly(130, -8, 10);
    expect(b.carryM).toBeLessThan(10);
    expect(Math.min(...b.path.map((p) => p[2]))).toBeGreaterThanOrEqual(BALL_RADIUS_M - 1e-9);
    const r = b.path.map(([x, y]) => Math.hypot(x, y));
    for (let i = 1; i < r.length; i++) expect(r[i]).toBeGreaterThanOrEqual(r[i - 1] - 1e-9);
    expect(r.at(-1)!).toBeGreaterThan(35);
    expect(b.durationS).toBeLessThan(9);
  });

  it('leaves the park only in the air: into the stands, or back off the wall', () => {
    const hr = fly(166, 28, 20);
    expect(hr.overWall).toBe(true);
    const end = hr.path.at(-1)!;
    expect(Math.hypot(end[0], end[1])).toBeGreaterThan(PARK.wallR);
    expect(end[2]).toBeGreaterThan(PARK.wallH * 0.9);
    const low = fly(166, 17);
    expect(low.overWall).toBe(false);
    for (const [x, y] of low.path) expect(Math.hypot(x, y)).toBeLessThanOrEqual(PARK.wallR + 0.5);
  });

  it('can be asked where the ball is at any time', () => {
    const b = fly(150, 25);
    expect(battedAt(b, 0)).toEqual(b.path[0]);
    expect(battedAt(b, 1e6)).toEqual(b.path.at(-1));
    expect(battedAt(b, -1)).toEqual(b.path[0]);
    expect(battedAt(b, 1)[1]).toBeGreaterThan(battedAt(b, 0.9)[1]);
  });
});

describe('pickRandomBattingPitch', () => {
  const picks = Array.from({ length: 3000 }, (_, i) => pickRandomBattingPitch(i * 7919 + 1, { alpha: 5, lefty: true }));

  it('mixes all nine pitches, about 35 fastballs to 65 others', () => {
    const count = (ids: string[]) => picks.filter((p) => ids.includes(p.recipeId)).length / picks.length;
    expect(new Set(picks.map((p) => p.recipeId)).size).toBe(PITCH_RECIPES.length);
    expect(Object.keys(PITCH_MIX).sort()).toEqual(PITCH_RECIPES.map((r) => r.id).sort());
    const fast = count(['fourSeam', 'sinker', 'cutter']);
    expect(fast).toBeGreaterThan(0.31);
    expect(fast).toBeLessThan(0.39);
  });

  it('works the edges: about 78 % in the zone, the rest just off it, always within reach of the cursor', () => {
    const { halfWidth: hw, zBottom: z0, zTop: z1 } = STRIKE_ZONE;
    let strikes = 0;
    for (const { targetX: x, targetZ: z } of picks) {
      expect(Number.isFinite(x + z)).toBe(true);
      expect(x).toBeGreaterThanOrEqual(TARGET_BOUNDS.x[0]);
      expect(x).toBeLessThanOrEqual(TARGET_BOUNDS.x[1]);
      expect(z).toBeGreaterThanOrEqual(TARGET_BOUNDS.z[0]);
      expect(z).toBeLessThanOrEqual(TARGET_BOUNDS.z[1]);
      const off = Math.max(Math.abs(x) - hw, z - z1, z0 - z);
      if (off <= 0) strikes++;
      else expect(off).toBeLessThan(0.2);
    }
    expect(strikes / picks.length).toBeGreaterThan(0.74);
    expect(strikes / picks.length).toBeLessThan(0.82);
  });

  it("throws from this pitcher's own slot and hand, repeats itself for a seed, and arrives where it was aimed", () => {
    expect(pickRandomBattingPitch(42, { alpha: 5, lefty: true })).toEqual(pickRandomBattingPitch(42, { alpha: 5, lefty: true }));
    for (const p of picks.slice(0, 60)) {
      expect(p.input).toMatchObject({ alpha: 5, lefty: true });
      const t = throwBullpenPitch(p);
      expect(t.missCm).toBeLessThan(1.5);
      expect(Number.isFinite(t.result.flightTimeMs)).toBe(true);
    }
  });
});

describe('the session', () => {
  it('counts swings that settle something as at-bats; fouls and takes are free', () => {
    const outcomes: HitOutcome[] = ['hr', 'single', 'groundout', 'whiff', 'foul', 'called_strike', 'ball', 'flyout', 'double'];
    const s = outcomes.reduce(addToStats, NO_STATS);
    expect(s).toEqual({ ab: 6, hits: 3, hrs: 1, whiffs: 1, takes: 2 });
    expect(averageJa(s)).toBe('.500');
  });
  it('prints an average the way it is printed', () => {
    expect(averageJa(NO_STATS)).toBe('.---');
    expect(averageJa({ ...NO_STATS, ab: 3, hits: 1 })).toBe('.333');
    expect(averageJa({ ...NO_STATS, ab: 2, hits: 2 })).toBe('1.000');
    expect(averageJa({ ...NO_STATS, ab: 4 })).toBe('.000');
  });
});
