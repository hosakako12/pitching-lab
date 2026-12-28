import { battedAt, INFIELD, OUTFIELD, PARK, type BattedBall, type Contact, type HitOutcome, type SwingResult } from './batting';
import { BALL_RADIUS_M, GRAVITY_MS2 } from './physics';
import { clamp } from './rng';
import type { V3 } from './types';

/**
 * Auto-fielding: what the seven fielders do about a batted ball whose outcome is already decided. A play is planned once,
 * as legs on a clock that starts at the bat, and then only sampled. Same coordinates as the batted ball (m): +x right
 * field, +y center field, z up. A yaw is the way a fielder faces: 0 = center field, + = toward right field.
 */

export type FielderId = '3B' | 'SS' | '2B' | '1B' | 'LF' | 'CF' | 'RF';
export const FIELDER_IDS: readonly FielderId[] = ['3B', 'SS', '2B', '1B', 'LF', 'CF', 'RF'];
const OUTFIELDERS: readonly FielderId[] = ['LF', 'CF', 'RF'];
const INFIELDERS: readonly FielderId[] = ['3B', 'SS', '2B', '1B'];

export type Spot = readonly [number, number];
export const BASES = { home: [0, 0], first: [19.4, 19.4], second: [0, 38.8], third: [-19.4, 19.4] } as const satisfies Record<string, Spot>;

const RAD = Math.PI / 180;
const polar = (deg: number, r: number): Spot => [r * Math.sin(deg * RAD), r * Math.cos(deg * RAD)];
/** The center fielder stands a step off dead center: not behind the ball as the pitcher lets it go. */
const CF_DEG = 1.5;
/** Where each fielder waits for the pitch. */
export const FIELDER_HOME: Readonly<Record<FielderId, Spot>> = {
  '3B': polar(...INFIELD[0]), SS: polar(...INFIELD[1]), '2B': polar(...INFIELD[2]), '1B': polar(...INFIELD[3]),
  LF: polar(...OUTFIELD[0]), CF: polar(CF_DEG, OUTFIELD[1][1]), RF: polar(...OUTFIELD[2]),
};

export type FieldingPhase = 'ready' | 'run' | 'field' | 'throw' | 'cover' | 'watch';

/** Seconds before a fielder moves: on the ground, and in the air. */
const REACT = 0.14;
const REACT_AIR = 0.16;
/** Average pace of a sprint, of a run into cover and of a jog (m/s); a sprint peaks a sixth above its average. */
const SPRINT = 7.4;
const COVER = 5.6;
const JOG = 4;
/** From the glove to the throw (s), and the pace of the throw (m/s): about 130 and 140 km/h. */
const TRANSFER = { infield: 0.28, outfield: 0.4 } as const;
const THROW_MS = { infield: 36, outfield: 39 } as const;
/** Share of the 'throw' phase at which the ball leaves the hand. */
export const THROW_RELEASE = 0.45;
/** Beyond this an outfielder throws to a cutoff man instead of the base (m). */
const RELAY_M = 42;
/** Nobody runs into the wall. */
const MAX_R = PARK.wallR - 0.7;
/** Heights of the glove (m): under a fly, for a throw, at the chest; the highest it gets without a jump. */
const FLY_Z = 1.95;
const TAKE_Z = 1.35;
const CHEST_Z = 1.15;
const REACH_Z = 2.05;
const RELEASE_Z = 1.85;
/** Seconds for the glove to go out for the ball. */
const REACH_S = 0.42;
/** Seconds for a fielder to turn: a flick of the shoulders for a small turn, a pivot for a big one. */
const TURN_S = { min: 0.1, half: 0.11 } as const;
const turnS = (from: number, to: number) => {
  const d = Math.abs(Math.atan2(Math.sin(to - from), Math.cos(to - from)));
  return TURN_S.min + (2 * TURN_S.half * d) / Math.PI;
};
/** Fastest a man may run anywhere in a play (m/s), and how long he wants to reach speed and to pull up (s). */
const TOP_MS = 9.2;
const SPEED_UP_S = 0.5;
const PULL_UP_S = 0.4;
/** A few steps take a moment: the least seconds for a run of `d` metres, from a standstill to a standstill. */
const burstS = (d: number) => 0.5 * Math.sqrt(d);
/** Longest a play is followed (s off the bat). */
export const PLAY_MAX_S = 8.5;
/** The throw back in is over by then: the later the pickup, the farther the cutoff man comes out for it. */
const THROWN_BY_S = PLAY_MAX_S - 0.4;
/** A foul is followed no longer than this. */
const FOUL_MAX_S = 5.4;

/** One thing a fielder does: from one spot to another (or in place) between two moments. */
interface Leg {
  t0: number;
  /** Infinity for the last one */
  t1: number;
  phase: FieldingPhase;
  from: Spot;
  to: Spot;
  /** facing at the start, and turned to */
  yaw0: number;
  yaw1: number;
  /** metres run before this leg */
  d0: number;
  length: number;
  /** seconds to turn from yaw0 to yaw1 */
  turnS: number;
  /** of a run: shares of it spent getting up to speed and pulling up */
  up: number;
  down: number;
}

export interface FieldingPlay {
  outcome: HitOutcome;
  ball: BattedBall;
  legs: Readonly<Record<FielderId, readonly Leg[]>>;
  /** who goes after the ball */
  fielder: FielderId;
  /** who the throw goes to; null without a throw */
  receiver: FielderId | null;
  /** when and where the ball goes into the glove (s off the bat); Infinity when nobody gets it */
  pickupT: number;
  pickup: V3;
  /** the throw; Infinity without one */
  throwStartT: number;
  throwEndT: number;
  throwFrom: V3;
  throwTo: V3;
  /** where a ball in the air comes down, for the ring on the grass */
  landingSpot: [number, number] | null;
  /** when the ring has done its work: caught, or the first bounce */
  landingT: number;
  /** moments a ball pops into a glove */
  catches: readonly number[];
  durationS: number;
}

export interface FielderPoseState {
  pos: [number, number];
  yawRad: number;
  /** m/s over the ground */
  speed: number;
  phase: FieldingPhase;
  /** 0..1 through the phase */
  progress: number;
  /** metres run so far: the stride goes by it, so that feet do not slide */
  runM: number;
  /** how far the glove (or, when throwing, the hand) is out at `target`, 0..1 */
  glove: number;
  hand: number;
  target: V3;
  /** feet off the ground, for a ball over his head (m) */
  lift: number;
  /**
   * metres the leg he is in moves him over the ground, all told: a crow hop, the step of a throw. Its feet are planted
   * by it, `legM * stepShare(progress)` being how far it has taken him so far (0 for a run, which has its stride)
   */
  legM: number;
}
export const createFielderState = (): FielderPoseState => ({
  pos: [0, 0], yawRad: 0, speed: 0, phase: 'ready', progress: 0, runM: 0, glove: 0, hand: 0, target: [0, 0, 0], lift: 0, legM: 0,
});

export interface PlayBall {
  pos: V3;
  inThrow: boolean;
  /** in somebody's glove or hand */
  caught: boolean;
}
export const createPlayBall = (): PlayBall => ({ pos: [0, 0, 0], inThrow: false, caught: false });

// ---------------------------------------------------------------------------------------------------------------------
// Small geometry
// ---------------------------------------------------------------------------------------------------------------------

const dist = (a: Spot | V3, b: Spot | V3) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const yawTo = (from: Spot | V3, to: Spot | V3) => Math.atan2(to[0] - from[0], to[1] - from[1]);
/** The spot `m` metres from `a` on the way to `b` (beyond `a` when negative). */
const toward = (a: Spot | V3, b: Spot | V3, m: number): Spot => {
  const d = dist(a, b);
  return d < 1e-6 ? [a[0], a[1]] : [a[0] + ((b[0] - a[0]) * m) / d, a[1] + ((b[1] - a[1]) * m) / d];
};
const inPark = (p: Spot, most = MAX_R): Spot => {
  const r = Math.hypot(p[0], p[1]);
  return r <= most ? p : [(p[0] * most) / r, (p[1] * most) / r];
};
const smooth = (x: number, a: number, b: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const turned = (from: number, to: number, k: number) => {
  const d = to - from;
  return from + Math.atan2(Math.sin(d), Math.cos(d)) * k;
};
const nearest = (ids: readonly FielderId[], to: Spot | V3): FielderId =>
  ids.reduce((a, b) => (dist(FIELDER_HOME[b], to) < dist(FIELDER_HOME[a], to) ? b : a));

/**
 * A run gets up to speed over the share `up` of it, holds, and pulls up over the share `down`: the share of the way
 * covered by `p` of its time, and its pace there over the average pace. The peak is 1 / (1 - (up + down) / 2).
 */
const runShare = (p: number, up: number, down: number) => {
  const peak = 1 / (1 - (up + down) / 2);
  return p < up ? (peak * p * p) / (2 * up) : p <= 1 - down ? peak * (p - up / 2) : 1 - (peak * (1 - p) ** 2) / (2 * down);
};
const runPace = (p: number, up: number, down: number) => Math.min(1, p / up, (1 - p) / down) / (1 - (up + down) / 2);
/** How the way of a leg that is not a run goes by its time: the share covered by `p` (0..1). */
export const stepShare = (p: number) => p * p * (3 - 2 * p);
/**
 * Shares of a run of `d` metres in `s` seconds spent speeding up and pulling up: as long as he likes, as long as his
 * peak stays under the fastest a man runs. Too fast to ease at all, he still takes a step or two to get going.
 */
function rampsOf(d: number, s: number): [number, number] {
  const sum = Math.max(0.06, Math.min(1, (SPEED_UP_S + PULL_UP_S) / s, 2 * (1 - d / s / TOP_MS)));
  const up = (sum * SPEED_UP_S) / (SPEED_UP_S + PULL_UP_S);
  return [up, sum - up];
}

const shareOf = (leg: Leg, t: number) => (leg.t1 === Infinity ? 1 : clamp((t - leg.t0) / Math.max(1e-6, leg.t1 - leg.t0), 0, 1));
const movedOf = (leg: Leg, p: number) => (leg.phase === 'run' ? runShare(p, leg.up, leg.down) : stepShare(p));
const yawOf = (leg: Leg, t: number) => turned(leg.yaw0, leg.yaw1, smooth(t - leg.t0, 0, leg.turnS));

/** Writes what one fielder does, leg after leg. */
class Track {
  readonly legs: Leg[] = [];
  at: Spot;
  t = 0;
  private yaw: number;
  private run = 0;

  constructor(id: FielderId, react: number) {
    this.at = FIELDER_HOME[id];
    this.yaw = yawTo(this.at, BASES.home);
    this.add('ready', react, this.at, this.yaw);
  }
  private add(phase: FieldingPhase, until: number, to: Spot, yaw: number) {
    const length = dist(this.at, to);
    const [up, down] = phase === 'run' ? rampsOf(length, until - this.t) : [0.5, 0.5];
    const leg: Leg = {
      t0: this.t, t1: until, phase, from: this.at, to, yaw0: this.yaw, yaw1: yaw, d0: this.run, length,
      turnS: turnS(this.yaw, yaw), up, down,
    };
    this.legs.push(leg);
    if (until !== Infinity) this.yaw = yawOf(leg, until);
    this.run += length;
    this.at = to;
    this.t = until;
    return this;
  }
  /**
   * Runs to a spot at a pace, faster if he has to be there by a moment. A few steps are not run at a sprint's pace: they
   * take him the moment it takes to get going and stop again. Too close to run: he stays.
   */
  go(to: Spot, pace: number, by = Infinity) {
    const d = dist(this.at, to);
    if (d < 0.4) return this;
    return this.add('run', Math.max(this.t + 0.12, Math.min(by, this.t + Math.max(d / pace, burstS(d)))), to, yawTo(this.at, to));
  }
  /** Runs toward a spot, as far as he gets by a moment. */
  goToward(to: Spot, pace: number, until: number) {
    const d = Math.min(dist(this.at, to), pace * Math.max(0, until - this.t));
    return this.go(toward(this.at, to, d), pace);
  }
  stay(phase: FieldingPhase, facing: Spot | V3, until = Infinity) {
    return until <= this.t ? this : this.add(phase, until, this.at, yawTo(this.at, facing));
  }
  /** Moves while he does something else than run. */
  step(phase: FieldingPhase, to: Spot, facing: Spot | V3, until: number) {
    return this.add(phase, until, to, yawTo(this.at, facing));
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The planner
// ---------------------------------------------------------------------------------------------------------------------

/** Moment a fly comes down to the glove: overhead, or in front of the body for a line drive. */
function catchMoment(ball: BattedBall): number {
  const z = ball.apexM > 4 ? FLY_Z : Math.min(0.9, ball.apexM * 0.8);
  let t = ball.hangS;
  while (t > 0 && battedAt(ball, t)[2] < z) t -= 1 / 120;
  return Math.max(0, t);
}

/** The outfielder who gets to a hit first, and when: after its first bounce, once it is low enough to pick up. */
function cutOff(ball: BattedBall, double: boolean): { id: FielderId; t: number } {
  const n = ball.path.length - 1;
  const step = ball.durationS / n;
  // a double gets past them, to the track or the wall
  const from = ball.hangS + (double ? 0.7 : 0.12);
  for (let i = Math.min(n, Math.ceil(from / step)); i <= n; i++) {
    const p = ball.path[i];
    if (p[2] > 1.1) continue;
    const id = nearest(OUTFIELDERS, p);
    if (dist(FIELDER_HOME[id], p) <= SPRINT * (i * step - REACT_AIR)) return { id, t: i * step };
  }
  // it dies on the grass before anybody is there: it waits for the nearest one
  const id = nearest(OUTFIELDERS, ball.path[n]);
  return { id, t: Math.max(ball.durationS, REACT_AIR + dist(FIELDER_HOME[id], ball.path[n]) / SPRINT) };
}

const NEVER: V3 = [0, 0, 0];

export function planFieldingPlay(contact: Contact, outcome: HitOutcome): FieldingPlay {
  const { ball } = contact;
  const airborne = ball.hangS > 0.8 && ball.apexM > 3;
  const react = airborne ? REACT_AIR : REACT;
  const tracks = Object.fromEntries(FIELDER_IDS.map((id) => [id, new Track(id, react)])) as Record<FielderId, Track>;
  const done = new Set<FielderId>();
  const land = battedAt(ball, ball.hangS);

  const play = {
    outcome, ball, receiver: null as FielderId | null,
    pickupT: Infinity, pickup: NEVER, throwStartT: Infinity, throwEndT: Infinity, throwFrom: NEVER, throwTo: NEVER,
    landingSpot: null as [number, number] | null, landingT: 0, catches: [] as number[],
  };
  const finish = (fielder: FielderId, durationS: number): FieldingPlay => {
    const legs = {} as Record<FielderId, readonly Leg[]>;
    for (const id of FIELDER_IDS) {
      if (tracks[id].t !== Infinity) tracks[id].stay('watch', play.pickupT < Infinity ? play.pickup : land);
      legs[id] = tracks[id].legs;
    }
    return { ...play, fielder, legs, durationS: Math.min(PLAY_MAX_S, durationS) };
  };
  const cover = (id: FielderId, base: Spot, facing: Spot | V3, by = Infinity) => {
    if (done.has(id)) return;
    done.add(id);
    // on the side of the bag the ball comes from
    tracks[id].go(toward(base, facing, 0.35), COVER, by).stay('cover', facing);
  };
  const help = (id: FielderId, to: Spot, pace: number, until: number, facing: Spot | V3) => {
    if (done.has(id)) return;
    done.add(id);
    tracks[id].goToward(inPark(to, MAX_R - 2), pace, until).stay('watch', facing);
  };
  /** The outfielders without the ball: the nearer one backs up from his own side, the other one drifts over. */
  const backUp = (spot: Spot | V3, until: number) => {
    const rest = OUTFIELDERS.filter((id) => !done.has(id)).sort((a, b) => dist(FIELDER_HOME[a], spot) - dist(FIELDER_HOME[b], spot));
    rest.forEach((id, i) => {
      const home = FIELDER_HOME[id];
      const room = Math.max(0, dist(home, spot) - 7);
      help(id, toward(home, spot, i === 0 ? room : Math.min(8, room)), i === 0 ? COVER : JOG, until, spot);
    });
  };
  /** `id` picks the ball up at `pickupT` and throws it to whoever waits at `spot`. */
  const throwTo = (id: FielderId, receiver: FielderId, spot: Spot, zone: 'infield' | 'outfield') => {
    const tr = tracks[id];
    const start = play.pickupT + TRANSFER[zone];
    // a crow hop toward the target while the ball changes hands, the follow-through after it
    const hop = toward(tr.at, spot, zone === 'infield' ? 0.5 : 1);
    tr.step('throw', hop, spot, play.pickupT + TRANSFER[zone] / THROW_RELEASE).stay('watch', spot);
    const leg = tr.legs[tr.legs.length - 2];
    const k = movedOf(leg, THROW_RELEASE);
    const at: Spot = [leg.from[0] + (hop[0] - leg.from[0]) * k, leg.from[1] + (hop[1] - leg.from[1]) * k];
    const from: V3 = [0, 0, 0];
    beside(at, yawOf(leg, start), 0.25, 0.3, RELEASE_Z, from);
    const stand = toward(spot, from, 0.35);
    const mitt = toward(stand, from, 0.6);
    play.receiver = receiver;
    play.throwStartT = start;
    play.throwFrom = from;
    play.throwTo = [mitt[0], mitt[1], TAKE_Z];
    play.throwEndT = start + dist(from, mitt) / THROW_MS[zone];
    cover(receiver, spot, from, play.throwEndT - 0.1);
    play.catches.push(play.throwEndT);
  };

  if (outcome === 'groundout') {
    const p = battedAt(ball, ball.durationS);
    play.pickupT = ball.durationS;
    play.pickup = [p[0], p[1], Math.max(BALL_RADIUS_M, p[2])];
    const id = nearest(INFIELDERS, p);
    done.add(id);
    const tr = tracks[id];
    // behind the ball, square to it
    tr.go(toward(p, BASES.home, -0.42), COVER, play.pickupT - 0.1).stay('field', BASES.home, play.pickupT);
    cover('3B', BASES.third, p);
    let end: number;
    if (id === '1B') {
      // his own bag is the shortest way
      tr.stay('field', BASES.first, play.pickupT + 0.22).go(toward(BASES.first, p, 0.2), SPRINT);
      end = tr.t + 0.45;
      tr.stay('cover', BASES.second);
      play.catches.push(play.pickupT);
      cover('SS', BASES.second, p);
      help('2B', toward(BASES.first, BASES.second, 7), COVER, end, BASES.first);
    } else {
      throwTo(id, '1B', BASES.first, 'infield');
      end = play.throwEndT + 0.5;
      if (id === '3B') help('SS', toward(p, BASES.home, -6), COVER, play.pickupT + 0.4, p);
      cover(id === '2B' ? 'SS' : '2B', BASES.second, p);
    }
    // the nearest outfielder comes in behind the ball
    const deep = nearest(OUTFIELDERS, p);
    help(deep, toward(p, BASES.home, -24), COVER, end, p);
    backUp(p, end);
    return finish(id, end);
  }

  if (outcome === 'flyout') {
    play.pickupT = catchMoment(ball);
    play.pickup = [...battedAt(ball, play.pickupT)];
    const spot = inPark(toward(play.pickup, BASES.home, -0.22));
    const id = nearest(FIELDER_IDS, spot);
    done.add(id);
    tracks[id].go(spot, SPRINT, play.pickupT - 0.06).stay('field', BASES.home, play.pickupT + 1.2);
    play.catches.push(play.pickupT);
    if (airborne) {
      // where he meets it: a flat one would only come down some steps behind him
      play.landingSpot = [play.pickup[0], play.pickup[1]];
      play.landingT = play.pickupT;
    }
    const end = play.pickupT + 0.85;
    const left = land[0] < 0;
    cover('1B', BASES.first, land);
    cover('3B', BASES.third, land);
    cover(left || done.has('SS') ? '2B' : 'SS', BASES.second, land);
    // the other one goes out part of the way for the ball to come back in
    help(left ? 'SS' : '2B', toward(BASES.second, land, Math.min(14, Math.max(0, dist(BASES.second, land) - 8))), COVER, end, land);
    backUp(play.pickup, end);
    return finish(id, end);
  }

  if (outcome === 'single' || outcome === 'double') {
    const { id, t } = cutOff(ball, outcome === 'double');
    play.pickupT = t;
    play.pickup = [...battedAt(ball, t)];
    if (airborne) {
      play.landingSpot = [land[0], land[1]];
      play.landingT = ball.hangS;
    }
    done.add(id);
    const home = FIELDER_HOME[id];
    const spot = inPark(toward(play.pickup, home, Math.min(0.4, dist(home, play.pickup))));
    tracks[id].go(spot, SPRINT, t - 0.04).stay('field', play.pickup, t);

    // an infielder goes after a ball that passes him low, and does not get there
    const hole = nearest(INFIELDERS, battedAt(ball, ball.path.findIndex(([x, y]) => Math.hypot(x, y) >= 38) / 60));
    const depth = Math.hypot(...FIELDER_HOME[hole]);
    const i = ball.path.findIndex(([x, y]) => Math.hypot(x, y) >= depth);
    if (i > 0 && ball.path[i][2] < 2.8) {
      const passT = i / 60;
      const past = ball.path[i];
      const lunge = Math.min(dist(FIELDER_HOME[hole], past) - 1.5, 5 * (passT - react));
      if (lunge > 0.4) tracks[hole].go(toward(FIELDER_HOME[hole], past, lunge), 5).stay('watch', play.pickup, Math.max(passT, tracks[hole].t) + 0.25);
    }

    const left = play.pickup[0] < 0;
    const near: FielderId = left ? 'SS' : '2B';
    const far: FielderId = left ? '2B' : 'SS';
    const d = dist(play.pickup, BASES.second);
    const reach = Math.min(RELAY_M, Math.max(20, THROW_MS.outfield * (THROWN_BY_S - t - TRANSFER.outfield)));
    if (d > reach) {
      throwTo(id, near, toward(play.pickup, BASES.second, Math.min(reach, d * 0.7)), 'outfield');
      cover(far, BASES.second, play.pickup);
    } else {
      throwTo(id, far, BASES.second, 'outfield');
      // out of the line of the throw, on his own side
      help(near, toward(FIELDER_HOME[near], play.pickup, 6), COVER, play.throwEndT, play.pickup);
    }
    cover('1B', BASES.first, play.pickup);
    cover('3B', BASES.third, play.pickup);
    backUp(play.pickup, play.throwEndT);
    return finish(id, play.throwEndT + 0.45);
  }

  if (outcome === 'hr') {
    const end = battedAt(ball, ball.durationS);
    const id = nearest(OUTFIELDERS, end);
    done.add(id);
    // back to the wall, and nothing to do there but look up
    tracks[id].go(inPark([end[0], end[1]], PARK.wallR - 1.8), SPRINT, ball.hangS - 0.25).stay('watch', end);
    backUp(inPark([end[0], end[1]], PARK.wallR - 8), ball.hangS);
    for (const f of INFIELDERS) tracks[f].stay('watch', end);
    return finish(id, ball.durationS + 0.4);
  }

  // foul: the man on that side starts after it and pulls up
  const chaseT = Math.max(ball.hangS, Math.min(1.6, ball.durationS));
  const at = battedAt(ball, chaseT);
  const right = at[0] >= 0;
  const id: FielderId = Math.hypot(at[0], at[1]) < 60 ? (right ? '1B' : '3B') : right ? 'RF' : 'LF';
  const gap = Math.max(0, dist(FIELDER_HOME[id], at) - 3);
  tracks[id].goToward(inPark(toward(FIELDER_HOME[id], at, Math.min(gap, 9)), MAX_R - 2), COVER, 2.2).stay('watch', at);
  return finish(id, Math.min(FOUL_MAX_S, ball.durationS));
}

const plans = new WeakMap<Contact, FieldingPlay>();
/** The play that follows a swing, planned once; null when the bat did not touch the ball. */
export function fieldingPlayOf({ contact, outcome }: SwingResult): FieldingPlay | null {
  if (!contact) return null;
  let play = plans.get(contact);
  if (play?.outcome !== outcome) {
    play = planFieldingPlay(contact, outcome);
    plans.set(contact, play);
  }
  return play;
}

export const playDurationS = (play: FieldingPlay): number => play.durationS;

/** Seconds off the bat when a ball over the wall crosses the fence (Infinity when it never does). */
export function wallCrossS(ball: BattedBall): number {
  if (!ball.overWall) return Infinity;
  const { path, durationS } = ball;
  const step = durationS / Math.max(1, path.length - 1);
  for (let i = 1; i < path.length; i++) {
    if (Math.hypot(path[i][0], path[i][1]) >= PARK.wallR) return i * step;
  }
  return Infinity;
}

/**
 * Earliest a play may be told (s off the bat): never at the crack of the bat itself, not even for a foul chopped into
 * the dirt in front of the plate. The ball is seen off the bat first.
 */
export const REVEAL_MIN_S = 0.5;

/**
 * Seconds off the bat at which the play has visibly decided itself, and its outcome may be told: the throw into the
 * first baseman's glove on a grounder, the catch on a fly, the ball over the fence for a home run, the throw back in
 * on a hit, the ball coming down foul. Always within (0, durationS].
 */
export function playRevealS(play: FieldingPlay): number {
  const { ball } = play;
  let t: number;
  switch (play.outcome) {
    case 'groundout':
      t = play.throwEndT !== Infinity ? play.throwEndT : play.pickupT;
      break;
    case 'flyout':
      t = play.pickupT;
      break;
    case 'hr':
      t = wallCrossS(ball);
      if (t === Infinity) t = ball.hangS;
      break;
    case 'single':
    case 'double':
      t = play.throwEndT !== Infinity ? play.throwEndT : play.pickupT;
      break;
    default:
      // a foul, and anything else: once it is down
      t = play.landingT > 0 ? play.landingT : ball.hangS;
  }
  if (!Number.isFinite(t)) t = play.durationS;
  return Math.min(play.durationS, Math.max(Math.min(REVEAL_MIN_S, play.durationS), t));
}

// ---------------------------------------------------------------------------------------------------------------------
// Sampling: every frame, so nothing is allocated when `out` is given
// ---------------------------------------------------------------------------------------------------------------------

function legAt(legs: readonly Leg[], t: number): Leg {
  let i = legs.length - 1;
  while (i > 0 && legs[i].t0 > t) i--;
  return legs[i];
}

/** A point beside a fielder: metres ahead of him, to his right, and up. */
function beside(at: Spot, yaw: number, ahead: number, right: number, z: number, out: V3): V3 {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  out[0] = at[0] + ahead * s + right * c;
  out[1] = at[1] + ahead * c - right * s;
  out[2] = z;
  return out;
}

function mix(out: V3, a: V3, b: V3, k: number): V3 {
  for (let i = 0; i < 3; i++) out[i] = a[i] + (b[i] - a[i]) * k;
  return out;
}

function place(legs: readonly Leg[], t: number, out: FielderPoseState) {
  const leg = legAt(legs, t);
  const p = shareOf(leg, t);
  const moved = movedOf(leg, p);
  out.pos[0] = leg.from[0] + (leg.to[0] - leg.from[0]) * moved;
  out.pos[1] = leg.from[1] + (leg.to[1] - leg.from[1]) * moved;
  out.yawRad = yawOf(leg, t);
  out.phase = leg.phase;
  out.runM = leg.d0 + leg.length * moved;
  out.legM = leg.phase === 'run' ? 0 : leg.length;
  const pace = leg.phase === 'run' ? runPace(p, leg.up, leg.down) : 6 * p * (1 - p);
  out.speed = leg.t1 === Infinity || leg.length === 0 ? 0 : (leg.length / (leg.t1 - leg.t0)) * pace;
  // the last leg has no end: its pose settles in half a second
  out.progress = leg.t1 === Infinity ? clamp((t - leg.t0) / 0.5, 0, 1) : p;
}

const holder = createFielderState();
const chest: V3 = [0, 0, 0];
const armAt: V3 = [0, 0, 0];
/**
 * The arm of a throw: the ball comes to the chest, the hands break, and the arm swings it down past the hip at its
 * length, back, and up behind the ear with the elbow high, then whips it forward to the release. Every point (metres
 * ahead of him, to his right, and up) is reached between two shares of the time from the glove to the release.
 */
const CHEST_BY = 0.42;
const ARM: readonly (readonly [number, number, number, number, number])[] = [
  [0.4, 0.55, 0.04, 0.3, 0.88],
  [0.52, 0.68, -0.42, 0.42, 1.1],
  [0.65, 0.86, -0.4, 0.34, 1.72],
];
const RELEASE_FROM = 0.84;
/** About where his throwing shoulder is, that the arm swings round (metres ahead, to his right, up). */
const SHOULDER = [-0.12, 0.18, 1.36] as const;
const pivot: V3 = [0, 0, 0];
const rel: V3 = [0, 0, 0];

/** `v` swung toward `w` by `k` (0..1) round the origin, its length going from one to the other: an arc, not a chord. */
function swing(v: V3, w: V3, k: number) {
  if (k <= 0) return;
  const lv = Math.hypot(v[0], v[1], v[2]);
  const lw = Math.hypot(w[0], w[1], w[2]);
  const th = lv > 1e-9 && lw > 1e-9 ? Math.acos(clamp((v[0] * w[0] + v[1] * w[1] + v[2] * w[2]) / (lv * lw), -1, 1)) : 0;
  if (k >= 1 || th < 1e-4 || th > Math.PI - 1e-3) {
    mix(v, v, w, Math.min(1, k));
    return;
  }
  const s = Math.sin(th);
  const a = Math.sin((1 - k) * th) / (s * lv);
  const b = Math.sin(k * th) / (s * lw);
  const len = lv + (lw - lv) * k;
  for (let i = 0; i < 3; i++) v[i] = (a * v[i] + b * w[i]) * len;
}
/** When the throwing hand has the ball out of the glove: shares of the same time. */
const HAND_TAKES = [0.3, 0.46] as const;

/** Where the ball is `t` seconds off the bat: in the air, in the glove, in the throw, in the next glove. */
export function playBallAt(play: FieldingPlay, t: number, out: PlayBall = createPlayBall()): PlayBall {
  const { pos } = out;
  out.inThrow = false;
  out.caught = false;
  if (t < play.pickupT) {
    const { path, durationS } = play.ball;
    const last = path.length - 1;
    const k = durationS > 0 ? clamp(t / durationS, 0, 1) * last : 0;
    const i = Math.min(Math.floor(k), Math.max(0, last - 1));
    mix(pos, path[i], path[Math.min(last, i + 1)], k - i);
    return out;
  }
  if (t >= play.throwStartT && t < play.throwEndT) {
    // straight over the ground, under gravity between the two hands
    const T = play.throwEndT - play.throwStartT;
    const a = t - play.throwStartT;
    mix(pos, play.throwFrom, play.throwTo, a / T);
    pos[2] += 0.5 * GRAVITY_MS2 * a * (T - a);
    out.inThrow = true;
    return out;
  }
  out.caught = true;
  const received = t >= play.throwEndT && play.receiver !== null;
  place(play.legs[received ? play.receiver! : play.fielder], t, holder);
  beside(holder.pos, holder.yawRad, 0.34, -0.1, CHEST_Z, chest);
  if (received) return mix(pos, play.throwTo, chest, smooth(t - play.throwEndT, 0.1, 0.55)), out;
  const a = t - play.pickupT;
  if (play.throwStartT === Infinity) return mix(pos, play.pickup, chest, smooth(a, 0.08, 0.5)), out;
  // from the glove to the chest, back past the hip, up behind the ear and out to the release
  const T = play.throwStartT - play.pickupT;
  mix(pos, play.pickup, chest, smooth(a, 0, T * CHEST_BY));
  if (a <= T * ARM[0][0]) return out;
  // round the shoulder from there on
  beside(holder.pos, holder.yawRad, SHOULDER[0], SHOULDER[1], SHOULDER[2], pivot);
  for (let i = 0; i < 3; i++) rel[i] = pos[i] - pivot[i];
  for (const [from, to, ahead, right, z] of ARM) {
    beside(holder.pos, holder.yawRad, ahead, right, z, armAt);
    for (let i = 0; i < 3; i++) armAt[i] -= pivot[i];
    swing(rel, armAt, smooth(a, T * from, T * to));
  }
  // the whip gathers speed into the release, where the throw takes over
  for (let i = 0; i < 3; i++) armAt[i] = play.throwFrom[i] - pivot[i];
  swing(rel, armAt, clamp((a - T * RELEASE_FROM) / (T * (1 - RELEASE_FROM)), 0, 1) ** 2);
  for (let i = 0; i < 3; i++) pos[i] = pivot[i] + rel[i];
  return out;
}

const held = createPlayBall();

/** What a fielder is doing `t` seconds off the bat. */
export function fielderStateAt(
  play: FieldingPlay, id: FielderId, t: number, out: FielderPoseState = createFielderState(),
): FielderPoseState {
  place(play.legs[id], t, out);
  out.glove = out.hand = out.lift = 0;
  const first = id === play.fielder && t < play.throwStartT;
  const second = id === play.receiver;
  if (!first && !second) return out;
  const catchT = first ? play.pickupT : play.throwEndT;
  if (catchT === Infinity) return out;
  if (t < catchT) {
    mix(out.target, first ? play.pickup : play.throwTo, NEVER, 0);
    out.glove = smooth(t, catchT - REACH_S, catchT - 0.04);
  } else {
    mix(out.target, playBallAt(play, t, held).pos, NEVER, 0);
    const T = play.throwStartT - catchT;
    const throwing = first && play.throwStartT < Infinity ? smooth(t, catchT + T * HAND_TAKES[0], catchT + T * HAND_TAKES[1]) : 0;
    out.hand = throwing;
    out.glove = 1 - throwing;
  }
  // a ball over his head, at the wall: up for it, and down again
  if (first && play.pickup[2] > REACH_Z) {
    const up = clamp(1 - Math.abs(t - play.pickupT) / 0.36, 0, 1);
    out.lift = (play.pickup[2] - REACH_Z) * up * (2 - up);
  }
  return out;
}
