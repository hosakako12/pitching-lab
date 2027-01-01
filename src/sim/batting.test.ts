import { describe, expect, it } from 'vitest';
import {
  addToStats, approachCue, averageJa, battedAt, battingBreakW, battingFlight, contactQuality, CORE_RADIUS_M, evaluateSwing,
  evaluateTake, INFIELD, infieldNeedS, MEET_RADIUS_M, NO_STATS, PARK, pickRandomBattingPitch, PITCH_MIX, isFair, REACH_M, readShare, simulateBattedBall,
  SWING_LEAD_MS, TIMING, timingOf, type HitOutcome, type SwingStyle,
} from './batting';
import { sampleZoneBreak, TARGET_BOUNDS, throwBullpenPitch, zoneBreakPath } from './bullpen';
import { BALL_RADIUS_M, STRIKE_ZONE } from './physics';
import { PITCH_RECIPES } from './pitchModel';

const BALL: [number, number] = [0, 0.78];
/** A swing with the ball `dx`, `dz` (m) from the cursor, `ms` late. */
const swing = (dx: number, dz: number, ms: number, batterLefty = false) =>
  evaluateSwing({ cursor: [BALL[0] - dx, BALL[1] - dz], ballAtSwing: BALL, timingDeltaMs: ms, batterLefty });
const HITS: HitOutcome[] = ['single', 'double', 'hr'];

describe('timing', () => {
  it('names the windows, and their edges belong to the better one', () => {
    expect([0, 34, -34].map(timingOf)).toEqual(['just', 'just', 'just']);
    expect([-35, 35, -66, 66].map(timingOf)).toEqual(['early', 'late', 'early', 'late']);
    expect([-67, 67, -100, 100].map(timingOf)).toEqual(['very_early', 'very_late', 'very_early', 'very_late']);
    expect([-101, 101].map(timingOf)).toEqual(['miss_early', 'miss_late']);
  });

  it('gives ジャスト two frames of a 60 Hz screen either way, and no more than three', () => {
    expect(TIMING.just).toBeGreaterThanOrEqual(2000 / 60);
    expect(TIMING.just).toBeLessThan(3000 / 60);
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

describe('reading the pitch: the ring and the marker', () => {
  const pitches = PITCH_RECIPES.flatMap(({ id, input }) => [false, true].flatMap((lefty) =>
    ([[0, 0.78], [0.2, 0.5], [-0.2, 1]] as const).map(([targetX, targetZ]) => {
      const pitch = throwBullpenPitch({ input: { ...input, lefty }, targetX, targetZ });
      return { id, path: zoneBreakPath(pitch), flightS: battingFlight(pitch.result.flightTimeMs) };
    })));

  it('the ring closes on the ball when letting go is dead on time, not when the ball arrives', () => {
    for (const { flightS } of pitches) {
      const justMs = flightS * 1000 - SWING_LEAD_MS;
      expect(approachCue(justMs, flightS)).toMatchObject({ scale: 1, alpha: 1, just: true });
      // letting go then puts the bat over the plate with the ball
      expect(timingOf(justMs + SWING_LEAD_MS - flightS * 1000)).toBe('just');
      let last = Infinity;
      for (let ms = 0; ms <= justMs; ms += 20) {
        const { scale } = approachCue(ms, flightS);
        expect(scale).toBeLessThan(last);
        last = scale;
      }
    }
  });

  it('is lit exactly while letting go is ジャスト, and gone before the ball arrives', () => {
    for (const { flightS } of pitches) {
      for (let ms = 0; ms <= flightS * 1000; ms += 3) {
        expect(approachCue(ms, flightS).just).toBe(timingOf(ms + SWING_LEAD_MS - flightS * 1000) === 'just');
      }
      expect(approachCue(flightS * 1000, flightS).alpha).toBe(0);
    }
  });

  it('the marker is on the arrival spot for all of ジャスト, and stays there', () => {
    for (const { path, flightS } of pitches) {
      const off = (ms: number) => {
        const [x, z] = sampleZoneBreak(path, battingBreakW(ms / (flightS * 1000), readShare(flightS)));
        return Math.hypot(x - path.end[0], z - path.end[1]);
      };
      const justMs = flightS * 1000 - SWING_LEAD_MS;
      for (const ms of [justMs - TIMING.just, justMs, justMs + TIMING.just, flightS * 1000]) expect(off(ms)).toBeLessThan(1e-6);
      // readable a little ahead of it: a cursor on the marker already has the ball in its sweet spot
      expect(off(justMs - 50)).toBeLessThan(CORE_RADIUS_M);
    }
  });

  it('it still starts at 初動, holds that line first, and never goes back', () => {
    for (const { path, flightS } of pitches) {
      const readW = readShare(flightS);
      expect(sampleZoneBreak(path, battingBreakW(0, readW))).toEqual(path.start);
      const [x, z] = sampleZoneBreak(path, battingBreakW(readW * 0.3, readW));
      expect(Math.hypot(x - path.start[0], z - path.start[1])).toBeLessThan(0.15 * path.lengthM + 1e-9);
      let last = -1;
      for (let w = 0; w <= readW; w += 0.02) {
        const b = battingBreakW(w, readW);
        expect(b).toBeGreaterThan(last);
        last = b;
      }
    }
  });
});

describe('強振 and ミート', () => {
  const at = (dx: number, style: SwingStyle, ms = 0) =>
    evaluateSwing({ cursor: [BALL[0] - dx, BALL[1]], ballAtSwing: BALL, timingDeltaMs: ms, style });
  it('ミート reaches a ball that 強振 misses', () => {
    expect(at(REACH_M + 0.01, 'power').outcome).toBe('whiff');
    expect(at(REACH_M + 0.01, 'meet').contact).not.toBeNull();
    expect(at(MEET_RADIUS_M + 0.01, 'power').outcome).toBe('foul');
    expect(at(MEET_RADIUS_M + 0.01, 'meet').outcome).not.toBe('foul');
  });
  it('強振 hits a ball met in the middle harder and farther, and is what a swing is without a choice', () => {
    expect(at(0, 'power').contact!.exitKmh).toBeGreaterThan(at(0, 'meet').contact!.exitKmh + 10);
    expect(at(0, 'power').contact!.ball.carryM).toBeGreaterThan(at(0, 'meet').contact!.ball.carryM);
    expect(at(0, 'power')).toEqual(swing(0, 0, 0));
  });
  it('the timing is the same for both', () => {
    for (const ms of [-101, -50, 0, 34, 101]) expect(at(0, 'meet', ms).timing).toBe(at(0, 'power', ms).timing);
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
      for (const ms of [-TIMING.just, 0, TIMING.just]) {
        const r = swing(0.999 * CORE_RADIUS_M * Math.cos(t), 0.999 * CORE_RADIUS_M * Math.sin(t), ms);
        expect(r.contact!.sweet).toBe(true);
        expect(r.contact!.exitKmh).toBeGreaterThanOrEqual(155);
        expect(r.contact!.exitKmh).toBeLessThanOrEqual(166);
      }
    }
  });

  it('tops the ball when the cursor is over it', () => {
    for (const dz of [-0.035, -0.05, -0.065, -0.09]) {
      const r = swing(0, dz, 10);
      expect(r.contact!.launchDeg).toBeLessThan(5);
      expect(r.contact!.launchDeg).toBeGreaterThanOrEqual(-18);
    }
    expect(swing(0, -0.05, 20).outcome).toBe('groundout');
  });

  it('lets a grounder through the infield only when nobody can get to it', () => {
    let through = 0;
    let fielded = 0;
    for (let dz = -MEET_RADIUS_M; dz <= -0.02; dz += 0.005) {
      for (let ms = -66; ms <= 66; ms += 6) {
        const r = swing(0, dz, ms);
        const c = r.contact;
        if (!c || r.outcome === 'foul' || c.ball.carryM >= 38 || c.launchDeg >= 20) continue;
        const [x, y] = c.ball.path.at(-1)!;
        if (r.outcome === 'single') {
          through++;
          // out on the grass behind them, not dying at their feet
          expect(Math.hypot(x, y)).toBeGreaterThan(47);
          continue;
        }
        expect(['groundout', 'flyout']).toContain(r.outcome);
        fielded++;
        expect(Math.hypot(x, y)).toBeLessThanOrEqual(51);
        expect(c.ball.durationS).toBeCloseTo((c.ball.path.length - 1) / 60, 9);
        // the first moment an infielder could be there, give or take a hop
        const need = Math.min(...INFIELD.map(([deg, r0]) => {
          const a = (deg * Math.PI) / 180;
          return infieldNeedS(Math.hypot(x - r0 * Math.sin(a), y - r0 * Math.cos(a)));
        }));
        expect(need).toBeLessThanOrEqual(c.ball.durationS + 1e-6);
        // (one still in the air at him has to come down first)
        if (c.ball.hangS < 0.4) expect(need).toBeGreaterThan(c.ball.durationS - 0.35);
      }
    }
    expect(through).toBeGreaterThan(5);
    expect(fielded).toBeGreaterThan(through);
  });

  it('lifts the ball when the cursor is under it, and pops it up from too far under', () => {
    for (const dz of [0.005, 0.02, 0.03]) {
      const { launchDeg } = swing(0, dz, 0).contact!;
      expect(launchDeg).toBeGreaterThan(15);
      expect(launchDeg).toBeLessThanOrEqual(35);
    }
    for (const dz of [0.052, 0.058, 0.065]) {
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
    for (const ms of [-101, 101, -200, 200]) expect(swing(0, 0, ms).outcome).toBe('whiff');
    expect(swing(0, 0, 100).contact).not.toBeNull();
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
    for (const ms of [-TIMING.near, -30, 0, 30, TIMING.near]) {
      expect(Math.abs(spray(ms))).toBeLessThan(45);
      expect(swing(0, 0, ms).outcome).not.toBe('foul');
    }
    // the ball really goes there
    const { ball } = swing(0, 0, -40).contact!;
    expect(ball.path.at(-1)![0]).toBeLessThan(-20);
  });

  it('fouls off a ball far off time, or grazed by the edge of the cursor', () => {
    for (const ms of [-73, -85, 73, 100]) {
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
    for (let ms = 0; ms <= TIMING.far; ms += 4) {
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
    const sweet = rate(0, 0.022, TIMING.just);
    const poor = rate(0.042, 0.066, TIMING.near);
    expect(sweet).toBeGreaterThan(0.55);
    expect(poor).toBeLessThan(0.35);
  });

  it('shares out the hits: most of solid contact, few of poor, and about a fifth of the ground balls', () => {
    let ground = 0;
    let through = 0;
    for (let dz = -MEET_RADIUS_M; dz <= -0.02; dz += 0.004) {
      for (let ms = -66; ms <= 66; ms += 6) {
        const { contact: c, outcome } = swing(0, dz, ms);
        if (!c || outcome === 'foul' || c.ball.carryM >= 38 || c.launchDeg >= 20) continue;
        ground++;
        if (HITS.includes(outcome)) through++;
      }
    }
    expect(ground).toBeGreaterThan(150);
    expect(through / ground).toBeGreaterThan(0.15);
    expect(through / ground).toBeLessThan(0.22);
  });

  it('gives back some of the pace of the pitch: harder off a fast one, and 137 km/h over the plate is what it is without a word', () => {
    const at = (pitchKmh: number | undefined, dz = 0) =>
      evaluateSwing({ cursor: [0, 0.78 - dz], ballAtSwing: BALL, timingDeltaMs: 0, pitchKmh });
    for (const dz of [-0.08, 0, 0.03, 0.08]) {
      expect(at(137, dz)).toEqual(swing(0, dz, 0));
      let last = 0;
      for (const v of [100, 115, 130, 145, 160]) {
        const { exitKmh } = at(v, dz).contact!;
        expect(exitKmh).toBeGreaterThan(last);
        last = exitKmh;
      }
    }
    // a fifth of it, met in the middle
    expect(at(147).contact!.exitKmh - at(137).contact!.exitKmh).toBeCloseTo(2, 6);
  });

  it('a perfect swing is a home run off every pitch he throws', () => {
    for (const { id, input } of PITCH_RECIPES) {
      const { trajectory } = throwBullpenPitch({ input: { ...input, lefty: false }, targetX: 0, targetZ: 0.78 }).result;
      const pitchKmh = Math.hypot(...trajectory[trajectory.length - 1].v) * 3.6;
      expect(evaluateSwing({ cursor: BALL, ballAtSwing: BALL, timingDeltaMs: 0, pitchKmh }).outcome, id).toBe('hr');
    }
  });

  it('calls fair and foul by where the ball goes, not by how it left the bat', () => {
    for (let dz = -0.1; dz <= 0.1; dz += 0.02) {
      for (let ms = -100; ms <= 100; ms += 4) {
        const r = swing(0, dz, ms);
        if (r.contact && r.outcome !== 'foul') expect(isFair(r.contact.ball), `${dz.toFixed(2)} ${ms}`).toBe(true);
      }
    }
    // down the line and hooking: off the bat inside it, down outside it
    const hook = simulateBattedBall({ from: [0, 0.43, 0.8], exitKmh: 150, launchDeg: 28, sprayDeg: -44.6 });
    expect(isFair(hook)).toBe(false);
    expect(isFair(simulateBattedBall({ from: [0, 0.43, 0.8], exitKmh: 150, launchDeg: 28, sprayDeg: -40 }))).toBe(true);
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

  it('curves to the lines, alike on both sides, and not at all up the middle', () => {
    const off = (spray: number) => {
      const b = fly(150, 28, spray);
      const [x, y] = battedAt(b, b.hangS);
      return (Math.atan2(x, y - 0.43) * 180) / Math.PI - spray;
    };
    expect(off(0)).toBeCloseTo(0, 9);
    expect(off(35)).toBeGreaterThan(0.5);
    expect(off(35)).toBeLessThan(6);
    expect(off(-35)).toBeCloseTo(-off(35), 9);
    expect(off(35)).toBeGreaterThan(off(15));
  });

  it('comes off the grass by its grip: a bounce takes what friction can, and no more than has the ball rolling', () => {
    const b = fly(130, -8);
    const i = b.path.findIndex((_, k) => k * (1 / 60) > b.hangS);
    const v = (k: number, c: number) => (b.path[k + 1][c] - b.path[k][c]) * 60;
    const [before, after] = [v(i - 3, 1), v(i + 1, 1)];
    const lost = (before - after) / before;
    // off the grass at a low angle: a tenth or so, never two sevenths
    expect(lost).toBeGreaterThan(0.04);
    expect(lost).toBeLessThan(2 / 7);
    // dropped steeply it bites at the most: down to a roll
    const chop = fly(110, -60);
    const j = chop.path.findIndex((_, k) => k * (1 / 60) > chop.hangS);
    const flat = (110 / 3.6) * Math.cos(Math.PI / 3);
    const w = (chop.path[j + 2][1] - chop.path[j + 1][1]) * 60;
    expect(w / flat).toBeGreaterThan(0.66);
    expect(w / flat).toBeLessThan(0.74);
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
