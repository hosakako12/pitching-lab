import { describe, expect, it } from 'vitest';
import { battedAt, evaluateSwing, INFIELD, infieldNeedS, OUTFIELD, PARK, type HitOutcome, type SwingResult } from './batting';
import {
  BASES, createFielderState, createPlayBall, FIELDER_HOME, FIELDER_IDS, fielderStateAt, fieldingPlayOf, planFieldingPlay, playBallAt,
  playDurationS, playRevealS, PLAY_MAX_S, REVEAL_MIN_S, THROW_MS, wallCrossS, type FieldingPlay,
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
      // 138 km/h out of the hand, a little less by the time it is there, and never a lob
      const kmh = (3.6 * apart(play.throwFrom, play.throwTo)) / (play.throwEndT - play.throwStartT);
      expect(kmh).toBeGreaterThan(120);
      expect(kmh).toBeLessThan(138.5);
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
      // (one fielded at the bag itself: the man who threw it is right there)
      expect(Math.min(...at.map((p) => apart(p, BASES.second)))).toBeLessThan(apart(play.pickup, BASES.second) < 3.6 ? 5 : 0.6);
    }
  });

  it('is charged: the man who fields it never waits for it, and does not back up for a routine one', () => {
    const wrong: string[] = [];
    let slow = 0;
    for (const play of of('groundout')) {
      const home = FIELDER_HOME[play.fielder];
      const what = `${play.fielder} pickup ${play.pickup.map((n) => n.toFixed(1))} at ${play.pickupT.toFixed(2)}`;
      // moving from the first steps right into the ball: at most a moment on the spot
      let still = 0;
      for (let t = 0.3; t < play.pickupT; t += 1 / 60) if (fielderStateAt(play, play.fielder, t).speed < 0.4) still += 1 / 60;
      // (a bullet that comes down at his feet leaves him nowhere to go)
      const atHim = apart(home, play.pickup) < 1 && play.pickupT < 1.2;
      if (still > 0.25 && !atHim) wrong.push(`${what}: stands still for ${still.toFixed(2)} s`);
      // how far off his line it was hit, and how much nearer to the plate he met it
      const r = Math.hypot(home[0], home[1]);
      const across = Math.abs(play.pickup[0] * home[1] - play.pickup[1] * home[0]) / r;
      const closer = r - Math.hypot(play.pickup[0], play.pickup[1]);
      if (across < 3 && closer < -0.2) wrong.push(`${what}: backs up ${(-closer).toFixed(1)} m`);
      if (play.pickupT > 1.5 && across < 3) {
        slow++;
        if (closer < 2) wrong.push(`${what}: comes in only ${closer.toFixed(1)} m on a slow one`);
      }
    }
    expect([...new Set(wrong)].slice(0, 8)).toEqual([]);
    expect(slow).toBeGreaterThan(3);
  });

  it('is fielded as early as anybody could, and by the man who could', () => {
    for (const play of of('groundout')) {
      const need = (id: string) => infieldNeedS(apart(FIELDER_HOME[id as 'SS'], play.pickup));
      expect(need(play.fielder)).toBeLessThanOrEqual(play.pickupT + 1e-6);
      for (const id of ['3B', 'SS', '2B', '1B']) expect(need(play.fielder)).toBeLessThanOrEqual(need(id));
    }
  });

  it('nobody runs into anybody, and whoever backs up stays well clear', () => {
    const wrong: string[] = [];
    for (const play of of('groundout')) {
      for (let t = 0; t <= play.durationS; t += 1 / 20) {
        const at = FIELDER_IDS.map((id) => fielderStateAt(play, id, t).pos);
        for (let i = 0; i < at.length; i++) {
          for (let k = 0; k < i; k++) {
            const pair = `${FIELDER_IDS[k]}-${FIELDER_IDS[i]}`;
            if (apart(at[i], at[k]) < 2.8) wrong.push(`${pair} ${apart(at[i], at[k]).toFixed(1)} m at ${t.toFixed(2)}`);
          }
        }
        if (play.fielder === '3B' && apart(at[0], at[1]) < 4.5) wrong.push(`shortstop on the third baseman's back at ${t.toFixed(2)}`);
      }
    }
    expect([...new Set(wrong)].slice(0, 8)).toEqual([]);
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

  it('is not waited for: he is still moving in the last second, all but every time', () => {
    let waits = 0;
    for (const play of of('flyout')) {
      let still = 0;
      for (let t = play.pickupT - 1; t < play.pickupT; t += 1 / 30) if (fielderStateAt(play, play.fielder, t).speed < 0.3) still += 1 / 30;
      if (still > 0.3) waits++;
    }
    expect(waits / of('flyout').length).toBeLessThan(0.05);
  });

  it('leaps only for a ball over his head', () => {
    for (const play of of('flyout')) {
      const st = fielderStateAt(play, play.fielder, play.pickupT);
      expect(st.lift).toBeCloseTo(Math.max(0, play.pickup[2] - 2.05), 5);
      // no higher than a man leaps, and back on the ground when gravity has him there
      expect(st.lift).toBeLessThan(0.76);
      const fall = Math.sqrt((2 * st.lift) / 9.80665);
      expect(fielderStateAt(play, play.fielder, play.pickupT + fall + 1e-3).lift).toBe(0);
    }
  });

  it('comes down from a leap as anything falls: at 9.8 m/s^2, up and down alike', () => {
    let n = 0;
    for (const play of of('flyout')) {
      const top = fielderStateAt(play, play.fielder, play.pickupT).lift;
      if (top < 0.02) continue;
      n++;
      const fall = Math.sqrt((2 * top) / 9.80665);
      const lift = (s: number) => fielderStateAt(play, play.fielder, play.pickupT + s).lift;
      for (const s of [-0.6, -0.3, 0, 0.3, 0.6].map((k) => k * fall)) {
        const h = 0.1 * fall;
        expect((lift(s + h) - 2 * lift(s) + lift(s - h)) / h ** 2).toBeCloseTo(-9.80665, 2);
      }
    }
    expect(n).toBeGreaterThan(0);
  });
});

describe('single and double', () => {
  it('gets through the infield before it is a hit: nothing dies on the dirt with an infielder looking on', () => {
    for (const play of of('single')) {
      const { path } = play.ball;
      expect(Math.hypot(path[path.length - 1][0], path[path.length - 1][1])).toBeGreaterThan(47);
      expect(Math.hypot(play.pickup[0], play.pickup[1])).toBeGreaterThan(47);
    }
  });

  it('the infielder it goes by runs flat out at it and goes down for it, then the infield covers', () => {
    let beaten = 0;
    for (const play of of('single')) {
      if (!play.beaten) continue;
      beaten++;
      const { id, t, at } = play.beaten;
      const st = fielderStateAt(play, id, t);
      expect(apart(st.pos, at)).toBeGreaterThan(0.8);
      expect(apart(st.pos, at)).toBeLessThan(2.5);
      expect(st.phase).toBe('field');
      expect(st.glove).toBeGreaterThan(0.95);
      // the ball itself is there, going by him
      expect(apart(playBallAt(play, t).pos, at)).toBeLessThan(1e-6);
      if (apart(FIELDER_HOME[id], at) > 6) {
        let fastest = 0;
        for (let s = 0; s < t; s += 0.02) fastest = Math.max(fastest, fielderStateAt(play, id, s).speed);
        expect(fastest).toBeGreaterThan(5);
      }
      // and then he has a job to do
      expect(['cover', 'watch', 'run']).toContain(fielderStateAt(play, id, play.throwEndT).phase);
    }
    expect(beaten).toBeGreaterThan(5);
    for (const play of [...of('single'), ...of('double')]) {
      const at = FIELDER_IDS.map((id) => fielderStateAt(play, id, play.throwEndT).pos);
      for (const bag of [BASES.first, BASES.second, BASES.third]) expect(Math.min(...at.map((p) => apart(p, bag)))).toBeLessThan(0.6);
    }
  });

  it('the outfielder comes on to it: he never stands and waits for it to roll up', () => {
    for (const play of of('single')) {
      let still = 0;
      for (let t = 0.3; t < play.pickupT; t += 1 / 30) if (fielderStateAt(play, play.fielder, t).speed < 0.4) still += 1 / 30;
      expect(still).toBeLessThan(0.25);
    }
  });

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
    for (const play of of('double')) expect(Math.hypot(play.pickup[0], play.pickup[1])).toBeGreaterThan(93);
  });
});

describe('a throw', () => {
  const thrown = all.filter((p) => p.throwStartT !== Infinity);

  it('leaves the hand as fast as the hand is going, and the same way', () => {
    const h = 1e-4;
    let jump = 0;
    let turn = 0;
    for (const play of thrown) {
      const at = (s: number) => [...playBallAt(play, play.throwStartT + s).pos];
      const [a, b, c] = [at(-h), at(0), at(h)];
      const before = b.map((v, i) => (v - a[i]) / h);
      const after = c.map((v, i) => (v - b[i]) / h);
      const [v0, v1] = [Math.hypot(...before), Math.hypot(...after)];
      jump = Math.max(jump, Math.hypot(...after.map((v, i) => v - before[i])));
      turn = Math.max(turn, Math.acos(Math.min(1, before.reduce((sum, v, i) => sum + v * after[i], 0) / (v0 * v1))));
      expect(v0).toBeGreaterThan(30);
    }
    expect(jump).toBeLessThan(1);
    expect((turn * 180) / Math.PI).toBeLessThan(1);
  });
  it('is a thrown ball: out of the hand flat and hard, slower as it goes, and bending down into the glove', () => {
    expect(thrown.length).toBeGreaterThan(20);
    const h = 1e-3;
    for (const play of thrown) {
      const [t0, t1] = [play.throwStartT, play.throwEndT];
      const at = (t: number) => playBallAt(play, t).pos;
      const pace = (t: number) => apart(at(t + h), at(t)) / h;
      const top = play.outcome === 'groundout' ? THROW_MS.infield : THROW_MS.outfield;
      expect(pace(t0)).toBeCloseTo(top, 0);
      expect(pace(t1 - 2 * h)).toBeLessThan(pace(t0));
      expect(pace(t1 - 2 * h)).toBeGreaterThan(0.75 * top);
      const climb = (t: number) => (at(t + h)[2] - at(t)[2]) / h;
      // it falls away steadily: gravity, held up a little by the backspin
      const g = (climb(t0) - climb(t1 - 2 * h)) / (t1 - t0 - 2 * h);
      expect(g).toBeGreaterThan(5.5);
      expect(g).toBeLessThan(9.81);
      // above the straight line between the hands, but never a lob
      const mid = (t0 + t1) / 2;
      const over = at(mid)[2] - (play.throwFrom[2] + play.throwTo[2]) / 2;
      expect(over).toBeGreaterThan(0);
      expect(over).toBeLessThan(1.6);
    }
  });

  it('is one path from the glove to the hand to the next glove, without a jump at either end', () => {
    for (const play of thrown) {
      for (const t of [play.pickupT, play.throwStartT, play.throwEndT]) {
        const a = [...playBallAt(play, t - 1e-5).pos];
        const b = playBallAt(play, t + 1e-5).pos;
        expect(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])).toBeLessThan(0.01);
      }
    }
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
    for (const play of [...all.slice(0, 160), ...of('hr')]) {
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
    // a sprinter's first step is about 6 to 10 m/s/s, digging in to stop twice that; a lunge at the ball a little more
    expect(most).toBeLessThan(20);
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
