import { describe, expect, it } from 'vitest';
import { battedAt, evaluateSwing, INFIELD, OUTFIELD, PARK, type HitOutcome, type SwingResult } from './batting';
import {
  BASES, createFielderState, createPlayBall, FIELDER_HOME, FIELDER_IDS, fielderStateAt, fieldingPlayOf, planFieldingPlay, playBallAt,
  playDurationS, playRevealS, PLAY_MAX_S, REVEAL_MIN_S, wallCrossS, type FieldingPlay,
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

describe('playRevealS: the moment a play has decided itself and may be told', () => {
  const inRange = (play: FieldingPlay) => {
    const t = playRevealS(play);
    expect(Number.isFinite(t), play.outcome).toBe(true);
    expect(t, play.outcome).toBeGreaterThan(0);
    expect(t, play.outcome).toBeLessThanOrEqual(play.durationS);
    return t;
  };

  it('is never at the crack of the bat, and never after the play is over, for every ball that was hit', () => {
    expect(all.length).toBeGreaterThan(50);
    for (const play of all) expect(inRange(play), play.outcome).toBeGreaterThanOrEqual(Math.min(REVEAL_MIN_S, play.durationS));
    expect(REVEAL_MIN_S).toBeGreaterThanOrEqual(0.4);
  });

  it('a grounder: when the throw arrives in the glove at first (or the first baseman fields it himself)', () => {
    for (const play of of('groundout')) {
      const t = inRange(play);
      if (play.throwEndT !== Infinity) {
        expect(t).toBe(play.throwEndT);
        expect(play.receiver).toBe('1B');
        expect(play.catches).toContain(t);
        // in the glove at first, the ball no longer in the throw
        const ball = playBallAt(play, t + 1e-3);
        expect(ball.inThrow).toBe(false);
        expect(apart(ball.pos, BASES.first)).toBeLessThan(2);
      } else {
        expect(play.fielder).toBe('1B');
        expect(t).toBe(play.pickupT);
      }
      expect(t).toBeGreaterThanOrEqual(play.pickupT);
    }
  });

  it('a fly: when it comes down into the glove', () => {
    for (const play of of('flyout')) {
      const t = inRange(play);
      expect(t).toBe(play.pickupT);
      expect(play.catches).toContain(t);
      expect(playBallAt(play, t - 0.05).caught).toBe(false);
      expect(playBallAt(play, t + 0.01).caught).toBe(true);
    }
  });

  it('a home run: as the ball clears the fence, well after the bat and before it is over', () => {
    for (const play of of('hr')) {
      const t = inRange(play);
      expect(t).toBe(wallCrossS(play.ball));
      expect(t).toBeGreaterThan(1.5);
      // a moment before it is still inside the park, at that moment it is over the wall
      const before = battedAt(play.ball, t - 0.05);
      const at = battedAt(play.ball, t);
      expect(Math.hypot(before[0], before[1])).toBeLessThan(PARK.wallR);
      expect(Math.hypot(at[0], at[1])).toBeGreaterThanOrEqual(PARK.wallR - 1e-6);
      expect(at[2]).toBeGreaterThan(PARK.wallH);
    }
    // not a home run: nothing ever crosses
    for (const play of [...of('double'), ...of('flyout')]) expect(wallCrossS(play.ball)).toBe(Infinity);
  });

  it('a hit: once it has split the outfield and been thrown back in, after the pickup', () => {
    for (const play of [...of('single'), ...of('double')]) {
      const t = inRange(play);
      expect(play.throwEndT).not.toBe(Infinity);
      expect(t).toBe(Math.min(play.durationS, play.throwEndT));
      expect(t).toBeGreaterThan(play.pickupT);
    }
    // a double is told later than a single on average: it goes all the way to the track
    const mean = (ps: FieldingPlay[]) => ps.reduce((sum, p) => sum + playRevealS(p), 0) / ps.length;
    expect(mean(of('double'))).toBeGreaterThan(mean(of('single')));
  });

  it('a foul: once it is down', () => {
    for (const play of of('foul')) {
      const t = inRange(play);
      // a foul chopped down in front of the plate is still seen off the bat first
      expect(t).toBe(Math.min(play.durationS, Math.max(REVEAL_MIN_S, play.ball.hangS)));
      if (t === play.ball.hangS) expect(battedAt(play.ball, t)[2]).toBeLessThan(1);
    }
  });

  it('is the same for the same play, whoever asks', () => {
    for (const r of SWINGS.slice(0, 40)) expect(playRevealS(fieldingPlayOf(r)!)).toBe(playRevealS(fieldingPlayOf(r)!));
  });
});

describe('the way a fielder moves', () => {
  it('gets up to speed and pulls up like a man, never from a standstill to a sprint at once', () => {
    const dt = 1 / 60;
    let most = 0;
    let fastest = 0;
    for (const play of all.slice(0, 160)) {
      for (const id of FIELDER_IDS) {
        let [x, y, v] = [NaN, NaN, NaN];
        for (let t = 0; t <= play.durationS; t += dt) {
          const { pos } = fielderStateAt(play, id, t);
          const pace = Math.hypot(pos[0] - x, pos[1] - y) / dt;
          if (Number.isFinite(v)) most = Math.max(most, Math.abs(pace - v) / dt);
          if (Number.isFinite(pace)) fastest = Math.max(fastest, pace);
          [x, y, v] = [pos[0], pos[1], pace];
        }
      }
    }
    // a sprinter's first step is about 6 to 10 m/s/s; a fielder's lunge at the ball a little more
    expect(most).toBeLessThan(40);
    expect(fastest).toBeLessThan(9.5);
  });

  it('turns a little quickly and a long way round in its time', () => {
    for (const play of all.slice(0, 80)) {
      for (const id of FIELDER_IDS) {
        for (const leg of play.legs[id]) {
          const turn = Math.abs(Math.atan2(Math.sin(leg.yaw1 - leg.yaw0), Math.cos(leg.yaw1 - leg.yaw0)));
          expect(leg.turnS).toBeGreaterThanOrEqual(0.1);
          expect(leg.turnS).toBeLessThanOrEqual(0.33);
          if (turn < 0.2) expect(leg.turnS).toBeLessThan(0.12);
          if (turn > 2.5) expect(leg.turnS).toBeGreaterThan(0.25);
        }
      }
    }
  });

  it('swings the ball of a throw round the shoulder at the length of the arm, faster and faster into the release', () => {
    let thrown = 0;
    for (const play of all) {
      if (play.throwStartT === Infinity) continue;
      thrown++;
      const T = play.throwStartT - play.pickupT;
      for (let k = 0.5; k <= 1; k += 0.02) {
        const t = play.pickupT + T * k;
        const st = fielderStateAt(play, play.fielder, t);
        const { pos } = playBallAt(play, t);
        // about where the throwing shoulder is: never folded up against it
        const c = Math.cos(st.yawRad);
        const s = Math.sin(st.yawRad);
        const sh = [st.pos[0] - 0.12 * s + 0.18 * c, st.pos[1] - 0.12 * c - 0.18 * s, 1.36];
        expect(Math.hypot(pos[0] - sh[0], pos[1] - sh[1], pos[2] - sh[2]), `${play.outcome} at ${k.toFixed(2)}`).toBeGreaterThan(0.33);
      }
      // the hand is on its way at the release, not stopped
      const at = playBallAt(play, play.throwStartT - 1e-4).pos;
      const before = playBallAt(play, play.throwStartT - 0.01).pos;
      expect(Math.hypot(at[0] - before[0], at[1] - before[1], at[2] - before[2]) / 0.01, play.outcome).toBeGreaterThan(8);
    }
    expect(thrown).toBeGreaterThan(20);
  });
});
