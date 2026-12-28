import { describe, expect, it } from 'vitest';
import { battedAt, evaluateSwing, INFIELD, OUTFIELD, PARK, type HitOutcome, type SwingResult } from './batting';
import {
  BASES, createFielderState, createPlayBall, FIELDER_HOME, FIELDER_IDS, fielderStateAt, fieldingPlayOf, planFieldingPlay, playBallAt,
  playDurationS, PLAY_MAX_S, type FieldingPlay,
} from './fielding';

/** Swings all over the reach of the bat, dozens of every outcome. */
const PLAYS: Partial<Record<HitOutcome, FieldingPlay[]>> = {};
const SWINGS: SwingResult[] = [];
for (const batterLefty of [false, true]) {
  for (let dz = -0.147; dz <= 0.147; dz += 0.0105) {
    for (const dx of [0, 0.07]) {
      for (let ms = -90; ms <= 90; ms += 7.5) {
        const r = evaluateSwing({ cursor: [-dx, 0.78 - dz], ballAtSwing: [0, 0.78], timingDeltaMs: ms, batterLefty });
        if (!r.contact) continue;
        SWINGS.push(r);
        (PLAYS[r.outcome] ??= []).push(planFieldingPlay(r.contact, r.outcome));
      }
    }
  }
}
const of = (o: HitOutcome) => PLAYS[o] ?? [];
const all = (['groundout', 'flyout', 'single', 'double', 'hr', 'foul'] as const).flatMap(of);
const apart = (a: ArrayLike<number>, b: ArrayLike<number>) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const OUTFIELDERS = ['LF', 'CF', 'RF'];

describe('the fielders', () => {
  it('wait where the outcome of a batted ball is judged from, the center fielder a step off the line of the pitch', () => {
    [...INFIELD, ...OUTFIELD].forEach(([deg, r], i) => {
      const spot = [r * Math.sin((deg * Math.PI) / 180), r * Math.cos((deg * Math.PI) / 180)];
      expect(apart(FIELDER_HOME[FIELDER_IDS[i]], spot)).toBeLessThan(FIELDER_IDS[i] === 'CF' ? 3 : 1e-9);
    });
    expect(FIELDER_HOME.CF[0]).toBeGreaterThan(1.5);
  });
});

describe('planFieldingPlay', () => {
  it('covers every outcome of a ball that was hit', () => {
    for (const o of ['groundout', 'flyout', 'single', 'double', 'hr', 'foul'] as const) expect(of(o).length, o).toBeGreaterThan(3);
  });

  // the loops over every moment of every play collect what is wrong and assert once
  it('is finite, stays inside the wall, moves without jumps and no faster than a man runs', () => {
    const st = createFielderState();
    const dt = 1 / 20;
    const wrong: string[] = [];
    for (const play of all) {
      for (const id of FIELDER_IDS) {
        let x = NaN;
        let y = NaN;
        for (let t = 0; t <= PLAY_MAX_S + 0.5; t += dt) {
          fielderStateAt(play, id, t, st);
          const { pos, target, yawRad, speed, progress, runM, glove, hand, lift } = st;
          const sum = pos[0] + pos[1] + target[0] + target[1] + target[2] + yawRad + speed + progress + runM + glove + hand + lift;
          const pace = Math.hypot(pos[0] - x, pos[1] - y) / dt;
          if (!Number.isFinite(sum)) wrong.push(`${play.outcome} ${id} not finite at ${t}`);
          if (Math.hypot(pos[0], pos[1]) >= PARK.wallR) wrong.push(`${play.outcome} ${id} through the wall at ${t}`);
          if (progress < 0 || progress > 1) wrong.push(`${play.outcome} ${id} progress ${progress}`);
          if (pace > 9.5) wrong.push(`${play.outcome} ${id} runs ${pace.toFixed(1)} m/s at ${t.toFixed(2)}`);
          x = pos[0];
          y = pos[1];
        }
      }
    }
    expect([...new Set(wrong)].slice(0, 8)).toEqual([]);
  });

  it('starts everybody from his place, facing the plate, after a moment to read the ball', () => {
    for (const play of all) {
      const ok = FIELDER_IDS.every((id) => {
        const { pos, yawRad, phase } = fielderStateAt(play, id, 0.1);
        // facing the plate: one step ahead is nearer to it by a step
        const ahead = Math.hypot(pos[0] + Math.sin(yawRad), pos[1] + Math.cos(yawRad));
        return phase === 'ready' && apart(pos, FIELDER_HOME[id]) === 0 && Math.abs(Math.hypot(...pos) - 1 - ahead) < 1e-6;
      });
      expect(ok).toBe(true);
    }
  });

  it('keeps the ball in one piece: off the bat, into the glove, through the throw and into the next glove', () => {
    const b = createPlayBall();
    const dt = 1 / 120;
    const wrong: string[] = [];
    for (const play of all) {
      let [x, y, z] = [NaN, NaN, NaN];
      for (let t = 0; t <= play.durationS + 0.5; t += dt) {
        const { pos } = playBallAt(play, t, b);
        const pace = Math.hypot(pos[0] - x, pos[1] - y, pos[2] - z) / dt;
        if (pace > 60) wrong.push(`${play.outcome}: ${pace.toFixed(0)} m/s at ${t.toFixed(3)}, pickup ${play.pickupT}, throw ${play.throwStartT}-${play.throwEndT}`);
        if (!(pos[2] > 0)) wrong.push(`${play.outcome}: under the ground at ${t}`);
        [x, y, z] = pos;
      }
    }
    expect(wrong.slice(0, 8)).toEqual([]);
  });

  it('follows the batted ball itself until it is picked up', () => {
    for (const play of all) {
      const t = Math.min(play.pickupT, play.ball.durationS) * 0.6;
      const at = battedAt(play.ball, t);
      const b = playBallAt(play, t);
      expect(b).toMatchObject({ inThrow: false, caught: false });
      expect(Math.hypot(b.pos[0] - at[0], b.pos[1] - at[1], b.pos[2] - at[2])).toBeLessThan(1e-6);
    }
  });

  it('has the man with the ball at arm\'s length of it, glove out, when he gets it', () => {
    for (const play of all) {
      if (play.pickupT === Infinity) continue;
      const st = fielderStateAt(play, play.fielder, play.pickupT - 1e-4);
      expect(apart(st.pos, play.pickup), play.outcome).toBeLessThan(0.95);
      expect(st.phase).toBe('field');
      expect(st.glove).toBeCloseTo(1, 5);
      expect(playBallAt(play, play.pickupT + 0.02).caught).toBe(true);
    }
  });

  it('is over within the time it is followed for, after everything has happened', () => {
    for (const play of all) {
      const end = playDurationS(play);
      expect(end).toBeGreaterThan(0.5);
      expect(end).toBeLessThanOrEqual(PLAY_MAX_S);
      for (const t of play.catches) expect(t, play.outcome).toBeLessThan(end - 0.2);
    }
  });

  it('gives the same play for the same swing', () => {
    const r = SWINGS[7];
    expect(planFieldingPlay(r.contact!, r.outcome)).toEqual(planFieldingPlay(r.contact!, r.outcome));
    expect(fieldingPlayOf(r)).toBe(fieldingPlayOf(r));
    expect(fieldingPlayOf({ ...r, contact: null })).toBeNull();
  });
});

describe('groundout', () => {
  it('an infielder fields it where the ball ends up and gets it to first, where the first baseman is', () => {
    let thrown = 0;
    let alone = 0;
    for (const play of of('groundout')) {
      expect(['3B', 'SS', '2B', '1B']).toContain(play.fielder);
      expect(play.pickupT).toBeCloseTo(play.ball.durationS, 6);
      const end = playBallAt(play, playDurationS(play));
      expect(end.caught).toBe(true);
      expect(apart(end.pos, BASES.first)).toBeLessThan(1.3);
      const first = fielderStateAt(play, '1B', playDurationS(play));
      expect(first.phase).toBe('cover');
      expect(apart(first.pos, BASES.first)).toBeLessThan(0.6);
      if (play.fielder === '1B') {
        alone++;
        expect(play.receiver).toBeNull();
        continue;
      }
      thrown++;
      expect(play.receiver).toBe('1B');
      // on the bag before the ball is, and the ball into his glove
      const st = fielderStateAt(play, '1B', play.throwEndT);
      expect(st.phase).toBe('cover');
      expect(apart(st.pos, BASES.first)).toBeLessThan(0.6);
      expect(apart(st.pos, play.throwTo)).toBeLessThan(0.8);
      const ball = playBallAt(play, play.throwEndT - 1e-6).pos;
      ball.forEach((n, i) => expect(n).toBeCloseTo(play.throwTo[i], 3));
      // about 130 km/h, and never a lob
      const kmh = (3.6 * apart(play.throwFrom, play.throwTo)) / (play.throwEndT - play.throwStartT);
      expect(kmh).toBeGreaterThan(125);
      expect(kmh).toBeLessThan(135);
      const mid = playBallAt(play, (play.throwStartT + play.throwEndT) / 2);
      expect(mid.inThrow).toBe(true);
      expect(mid.pos[2]).toBeLessThan(4);
    }
    expect(thrown).toBeGreaterThan(3);
    expect(alone).toBeGreaterThan(0);
  });

  it('leaves second base to somebody', () => {
    for (const play of of('groundout')) {
      const at = FIELDER_IDS.map((id) => fielderStateAt(play, id, playDurationS(play)).pos);
      expect(Math.min(...at.map((p) => apart(p, BASES.second)))).toBeLessThan(0.6);
    }
  });
});

describe('flyout', () => {
  it('the fielder is under the ring when the ball comes down, and holds on to it', () => {
    let rings = 0;
    for (const play of of('flyout')) {
      expect(play.pickupT).toBeLessThanOrEqual(play.ball.hangS);
      expect(play.pickupT).toBeGreaterThan(play.ball.hangS - 0.4);
      if (play.landingSpot) {
        rings++;
        expect(apart(play.landingSpot, fielderStateAt(play, play.fielder, play.pickupT).pos)).toBeLessThan(0.95);
        expect(apart(play.landingSpot, battedAt(play.ball, play.ball.hangS))).toBeLessThan(6);
        expect(Math.hypot(...play.landingSpot)).toBeLessThan(PARK.wallR + 0.1);
      }
      expect(play.receiver).toBeNull();
      expect(playBallAt(play, play.pickupT + 1)).toMatchObject({ caught: true, inThrow: false });
    }
    expect(rings).toBeGreaterThan(10);
  });

  it('leaps only for a ball over his head', () => {
    for (const play of of('flyout')) {
      const st = fielderStateAt(play, play.fielder, play.pickupT);
      expect(st.lift).toBeCloseTo(Math.max(0, play.pickup[2] - 2.05), 5);
      expect(fielderStateAt(play, play.fielder, play.pickupT + 0.5).lift).toBe(0);
    }
  });
});

describe('single and double', () => {
  it('an outfielder picks it up after its first bounce and throws it in to a middle infielder', () => {
    for (const play of [...of('single'), ...of('double')]) {
      expect(OUTFIELDERS).toContain(play.fielder);
      expect(play.pickupT).toBeGreaterThan(play.ball.hangS);
      expect(['SS', '2B']).toContain(play.receiver);
      expect(playBallAt(play, (play.throwStartT + play.throwEndT) / 2).inThrow).toBe(true);
      const st = fielderStateAt(play, play.receiver!, play.throwEndT);
      expect(apart(st.pos, play.throwTo)).toBeLessThan(0.8);
      expect(Math.hypot(...play.throwTo.slice(0, 2))).toBeLessThan(Math.hypot(...play.pickup.slice(0, 2)));
    }
  });

  it('chases a double deep into the outfield', () => {
    for (const play of of('double')) expect(Math.hypot(play.pickup[0], play.pickup[1])).toBeGreaterThan(95);
  });
});

describe('home run and foul', () => {
  it('an outfielder goes back to the wall and looks up at the ball leaving', () => {
    for (const play of of('hr')) {
      expect(OUTFIELDERS).toContain(play.fielder);
      const st = fielderStateAt(play, play.fielder, play.ball.hangS);
      expect(st.phase).toBe('watch');
      expect(Math.hypot(...st.pos)).toBeGreaterThan(PARK.wallR - 5);
      expect(playBallAt(play, 99).caught).toBe(false);
    }
  });

  it('the man on the side of a foul starts after it and pulls up', () => {
    for (const play of of('foul')) {
      const st = fielderStateAt(play, play.fielder, 3);
      expect(Math.sign(FIELDER_HOME[play.fielder][0])).toBe(Math.sign(battedAt(play.ball, 1.5)[0]));
      expect(apart(st.pos, FIELDER_HOME[play.fielder])).toBeGreaterThan(1);
      expect(st.phase).toBe('watch');
      expect(play.catches).toHaveLength(0);
    }
  });
});
