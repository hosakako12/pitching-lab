import {
  battedAt, INFIELD, INFIELD_RUN, infieldNeedS, OUTFIELD, PARK, type BattedBall, type Contact, type HitOutcome, type SwingResult,
} from './batting';
import { BALL_RADIUS_M, DRAG_K, GRAVITY_MS2 } from './physics';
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
const REACT = INFIELD_RUN.reactS;
const REACT_AIR = 0.14;
/** Average pace of a sprint, of a run into cover and of a jog (m/s). */
const SPRINT = 7.6;
const COVER = 6.2;
const JOG = 4;
/** From the glove to the release (s): up out of the crouch, a crow hop, the arm. And how far the hop takes him (m). */
const TRANSFER = { infield: 0.52, outfield: 0.62 } as const;
const HOP_M = { infield: 0.8, outfield: 1.2 } as const;
/** Pace of the ball out of the hand (m/s): 138 km/h across the infield, 147 from the outfield. */
export const THROW_MS = { infield: 38.4, outfield: 40.8 } as const;
/** Drag on a thrown ball (1/m), and the lift of its backspin (1/m): it carries, but it does not float. */
const THROW_DRAG = DRAG_K * 0.3;
const THROW_LIFT = DRAG_K * 0.12;
/** Share of the 'throw' phase at which the ball leaves the hand. */
export const THROW_RELEASE = 0.45;
/** Beyond this an outfielder throws to a cutoff man instead of the base (m). */
const RELAY_M = 42;
/** Nobody runs into the wall. */
const MAX_R = PARK.wallR - 0.7;
/** How far out in front of him a man on a bag takes a throw (m). */
const STRETCH_M = 0.7;
/** Heights of the glove (m): under a fly, for a throw, at the chest; the highest it gets without a jump. */
const FLY_Z = 1.95;
const TAKE_Z = 1.25;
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
const TOP_MS = 8.7;
const SPEED_UP_S = 0.75;
const PULL_UP_S = 0.65;
/** A few steps take a moment: the least seconds for a run of `d` metres, from a standstill to a standstill. */
const burstS = (d: number) => 0.72 * Math.sqrt(d);
/**
 * The last of a run at a ball: he gathers himself over `s` seconds, still moving, from `inMs` down to a crawl. A man with
 * no time to lose runs through the ball instead: never a shorter gather than `leastS`, never faster into it than `mostMs`.
 */
const GATHER = {
  ground: { s: INFIELD_RUN.gatherS, inMs: 2.8 },
  fly: { s: 0.62, inMs: 2.4 },
  leastS: 0.16, mostMs: 5.5,
} as const;
/** How far ahead of his feet he fields a ball on the ground (m), and how much of the way it is run at he stays turned. */
const FIELD_AHEAD_M = 0.44;
const TURNED = 0.4;
/** Slowest a man goes after a fly, however long it hangs (m/s): rather than wait under it he reads it a little longer. */
const DRIFT_MS = 2;
/** He gets this far behind a high fly (m), so many seconds before it comes down (and a little more for the farther). */
const BEHIND = { least: 2, most: 7.2, s: 1.2 } as const;
/** An infielder who is beaten by a ball comes up this short of its line (m), and nobody else comes nearer to him. */
const BEATEN_M = 1;
const APART_M = 4.5;
/** Longest a play is followed (s off the bat). */
export const PLAY_MAX_S = 8.8;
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
  /** pace at the end, over the peak of a run; of a gather, paces at the start and the end over its average */
  a: number;
  b: number;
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
  /** an infielder the ball just gets by: who, when, and where he goes down for it */
  beaten: { id: FielderId; t: number; at: V3 } | null;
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
  /** metres he still has to go in a gather: his feet are down where he will have the ball */
  leftM: number;
  /** height at which he had the ball he throws (m): how deep a crouch he comes up out of */
  tookZ: number;
}
export const createFielderState = (): FielderPoseState => ({
  pos: [0, 0], yawRad: 0, speed: 0, phase: 'ready', progress: 0, runM: 0, glove: 0, hand: 0, target: [0, 0, 0], lift: 0, legM: 0, leftM: 0, tookZ: CHEST_Z,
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
 * A run gets up to speed over the share `up` of it, holds, and pulls up over the share `down` to `out` times its peak: the
 * share of the way covered by `p` of its time, and its pace there over the average pace.
 */
const runPeak = (up: number, down: number, out: number) => 1 / (1 - (up + down * (1 - out)) / 2);
const runShare = (p: number, up: number, down: number, out: number) => {
  const peak = runPeak(up, down, out);
  const q = 1 - p;
  return p < up ? (peak * p * p) / (2 * up) : q >= down ? peak * (p - up / 2) : 1 - peak * (out * q + ((1 - out) * q * q) / (2 * down));
};
const runPace = (p: number, up: number, down: number, out: number) =>
  runPeak(up, down, out) * Math.min(1, p / up, 1 - p < down ? out + ((1 - out) * (1 - p)) / down : 1);
/**
 * How the way of a throw goes by its time: the share covered by `p` (0..1). He comes into it off the run, at `STEP_IN` of
 * its average pace, and is at rest at the end of it.
 */
const STEP_IN = 0.8;
export const stepShare = (p: number) => p * p * (3 - 2 * p) + STEP_IN * p * (1 - p) ** 2;
const stepPace = (p: number) => 6 * p * (1 - p) + STEP_IN * (1 - p) * (1 - 3 * p);
/**
 * Shares of a run of `d` metres in `s` seconds, down to `outMs` at the end of it, spent speeding up and pulling up: as
 * long as he likes, as long as his peak stays under the fastest a man runs. Too fast to ease at all, he still takes a
 * step or two to get going. And the pace at the end over that peak.
 */
function rampsOf(d: number, s: number, outMs: number): [number, number, number] {
  const mean = d / s;
  const k = Math.min(1, (0.98 * s) / (SPEED_UP_S + PULL_UP_S));
  const peakAt = (f: number) => {
    const up = (f * SPEED_UP_S) / s;
    const down = (f * PULL_UP_S) / s;
    return (mean - (down * outMs) / 2) / (1 - (up + down) / 2);
  };
  let f = k;
  while (f > 0.12 && peakAt(f) > TOP_MS) f -= 0.02;
  return [(f * SPEED_UP_S) / s, (f * PULL_UP_S) / s, clamp(outMs / Math.max(1e-6, peakAt(f)), 0, 1)];
}

const shareOf = (leg: Leg, t: number) => (leg.t1 === Infinity ? 1 : clamp((t - leg.t0) / Math.max(1e-6, leg.t1 - leg.t0), 0, 1));
const movedOf = (leg: Leg, p: number) =>
  leg.phase === 'run' ? runShare(p, leg.up, leg.down, leg.b)
    : leg.phase === 'field' ? leg.a * p + ((leg.b - leg.a) * p * p) / 2
      : stepShare(p);
const paceOf = (leg: Leg, p: number) =>
  leg.phase === 'run' ? runPace(p, leg.up, leg.down, leg.b) : leg.phase === 'field' ? leg.a + (leg.b - leg.a) * p : stepPace(p);
const yawOf = (leg: Leg, t: number) => turned(leg.yaw0, leg.yaw1, smooth(t - leg.t0, 0, leg.turnS));

const NEVER: V3 = [0, 0, 0];

/** Writes what one fielder does, leg after leg. */
class Track {
  readonly legs: Leg[] = [];
  at: Spot;
  t = 0;
  private yaw: number;
  private run = 0;
  /** the way he last moved */
  private dir: Spot = [0, 0];

  constructor(id: FielderId, react: number) {
    this.at = FIELDER_HOME[id];
    this.yaw = yawTo(this.at, BASES.home);
    this.add('ready', react, this.at, this.yaw);
  }
  private add(phase: FieldingPhase, until: number, to: Spot, yaw: number, outMs = 0, inMs = outMs) {
    const length = dist(this.at, to);
    const mean = length / Math.max(1e-6, until - this.t);
    const [up, down, b] = phase === 'run' ? rampsOf(length, until - this.t, outMs) : [0.5, 0.5, mean > 1e-9 ? outMs / mean : 1];
    const a = phase === 'field' && mean > 1e-9 ? inMs / mean : 1;
    const leg: Leg = {
      t0: this.t, t1: until, phase, from: this.at, to, yaw0: this.yaw, yaw1: yaw, d0: this.run, length,
      turnS: turnS(this.yaw, yaw), up, down, a, b,
    };
    this.legs.push(leg);
    if (until !== Infinity) this.yaw = yawOf(leg, until);
    this.run += length;
    if (length > 1e-6) this.dir = [(to[0] - this.at[0]) / length, (to[1] - this.at[1]) / length];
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
  /**
   * Goes to a spot to have a ball there at a moment, still moving as he gets it: a run, then a gather over the last step
   * or two, out of which he comes at `outMs`. Early for it he takes his time, from the start and not at the end; late, he
   * runs right through it.
   */
  meet(spot: Spot, yaw: number, at: number, how: { s: number; inMs: number }, outMs: number, facing: Spot | V3, slowest = 0) {
    const d = dist(this.at, spot);
    const time = at - this.t;
    let s = Math.min(how.s, 0.6 * time);
    let inMs: number = Math.max(how.inMs, outMs);
    const run = () => d - ((inMs + outMs) / 2) * s;
    // no time: a shorter gather, and faster into it
    for (let i = 0; i < 20 && run() / (time - s) > TOP_MS - 1.6; i++) {
      s = Math.max(Math.min(GATHER.leastS, s), s - 0.015);
      inMs = Math.min(GATHER.mostMs, inMs + 0.3);
    }
    // hit right at him: small steps in on it, rather than none
    if (run() < 0.4 && slowest === 0) inMs = Math.max(outMs, 0.9);
    if (run() < (slowest === 0 ? 0.25 : 0.4)) {
      const idle = slowest > 0 ? 'watch' : 'ready';
      // a step or two is all it takes: no run, he walks into it
      const slide = Math.min(time, Math.max(how.s, (2 * d) / Math.max(1.2, outMs)));
      if (time - slide > 0.05) this.stay(idle, facing, at - slide);
      // from a standstill, or next to one
      const into = clamp((2 * d) / slide - outMs, 0, 0.3);
      return this.add('field', at, spot, yaw, (2 * d) / slide - into, into);
    }
    const spare = slowest > 0 ? time - s - Math.max(run() / slowest, burstS(run())) : 0;
    if (spare > 0.05) this.stay('watch', facing, this.t + spare);
    // never faster into the gather than he ran
    inMs = Math.max(outMs, Math.min(inMs, (1.15 * run()) / (at - s - this.t)));
    const from = toward(spot, this.at, ((inMs + outMs) / 2) * s);
    this.add('run', at - s, from, yawTo(this.at, from), inMs);
    return this.add('field', at, spot, yaw, outMs, inMs);
  }
  /** Comes to rest out of a gather, over `s` seconds. */
  ease(ms: number, s: number) {
    return this.add('field', this.t + s, [this.at[0] + this.dir[0] * ms * s * 0.5, this.at[1] + this.dir[1] * ms * s * 0.5], this.yaw, 0, ms);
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
  // met on the line, before it is down
  if (battedAt(ball, ball.hangS)[2] > 0.25) return ball.hangS;
  const z = ball.apexM > 4 ? FLY_Z : Math.min(0.9, ball.apexM * 0.8);
  let t = ball.hangS;
  while (t > 0 && battedAt(ball, t)[2] < z) t -= 1 / 120;
  return Math.max(0, t);
}

/** Seconds off the bat an outfielder needs to have a ball `d` metres from his place in his glove. */
const outfieldNeedS = (d: number) => {
  const run = Math.max(0, d - FIELD_AHEAD_M - 0.6);
  return REACT_AIR + GATHER.ground.s + Math.max(burstS(run), run / SPRINT + 0.6);
};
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
    if (outfieldNeedS(dist(FIELDER_HOME[id], p)) <= i * step) return { id, t: i * step };
  }
  // it dies on the grass before anybody is there: it waits for the nearest one
  const id = nearest(OUTFIELDERS, ball.path[n]);
  return { id, t: Math.max(ball.durationS, outfieldNeedS(dist(FIELDER_HOME[id], ball.path[n]))) };
}

/** How he faces to field a ball he runs at from `home`: square to the plate, but still turned the way he came. */
function facingFor(home: Spot, p: V3, turnedBy = TURNED): number {
  const square = yawTo(p, BASES.home);
  const came = yawTo(home, p);
  return square + turnedBy * clamp(Math.atan2(Math.sin(came - square), Math.cos(came - square)), -1.5, 1.5);
}
/** Where he stands to have a ball on the ground out in front of him, a touch to his glove side. */
const behind = (p: V3, yaw: number, ahead = FIELD_AHEAD_M): Spot => [
  p[0] - ahead * Math.sin(yaw) + 0.05 * Math.cos(yaw), p[1] - ahead * Math.cos(yaw) - 0.05 * Math.sin(yaw),
];

/** Metres an infielder has covered `t` seconds off the bat, going flat out from the start and gathering himself by then. */
function infieldReachM(t: number): number {
  const { reactS, rampS, topMs, gatherS } = INFIELD_RUN;
  const s = t - reactS - gatherS;
  return s <= 0 ? 0 : Math.min(4 * s * s, Math.max(0, s - rampS) * topMs) + 0.4;
}
/** Where each infielder comes nearest to getting to a ball that goes by all of them, and when: the nearest one first. */
function pursuit(ball: BattedBall): { id: FielderId; t: number; at: V3; late: number }[] {
  const step = ball.durationS / (ball.path.length - 1);
  return INFIELDERS.map((id) => {
    let best = { id, t: 0, at: NEVER, late: Infinity };
    for (let i = Math.ceil(0.7 / step); i < ball.path.length; i++) {
      const at = ball.path[i];
      if (Math.hypot(at[0], at[1]) > 49) break;
      if (at[2] > 2.6) continue;
      const late = infieldNeedS(dist(FIELDER_HOME[id], at)) - i * step;
      if (late < best.late) best = { id, t: i * step, at, late };
    }
    return best;
  }).filter((p) => p.late < 2.5).sort((a, b) => a.late - b.late);
}

/** Seconds a thrown ball is in the air over `d` metres, out of the hand at `v0`. */
const throwS = (d: number, v0: number) => Math.expm1(THROW_DRAG * d) / (THROW_DRAG * v0);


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
    beaten: null as FieldingPlay['beaten'], landingSpot: null as [number, number] | null, landingT: 0, catches: [] as number[],
  };
  const finish = (fielder: FielderId, durationS: number): FieldingPlay => {
    const legs = {} as Record<FielderId, readonly Leg[]>;
    for (const id of FIELDER_IDS) {
      if (tracks[id].t !== Infinity) tracks[id].stay('watch', play.pickupT < Infinity ? play.pickup : land);
      legs[id] = tracks[id].legs;
    }
    return { ...play, fielder, legs, durationS: Math.min(PLAY_MAX_S, durationS) };
  };
  const cover = (id: FielderId, base: Spot, facing: Spot | V3, by = Infinity, pace: number = COVER) => {
    if (done.has(id)) return;
    done.add(id);
    // on the side of the bag the ball comes from
    tracks[id].go(toward(base, facing, 0.35), pace, by).stay('cover', facing);
  };
  const help = (id: FielderId, to: Spot, pace: number, until: number, facing: Spot | V3, then: FieldingPhase = 'watch') => {
    if (done.has(id)) return;
    done.add(id);
    tracks[id].goToward(inPark(to, MAX_R - 2), pace, until).stay(then, facing);
  };
  /** The pace a man comes out of a pickup at, into his throw: they are one movement. */
  const crawl = (zone: 'infield' | 'outfield') => (STEP_IN * HOP_M[zone] * THROW_RELEASE) / TRANSFER[zone];
  /** A spot `m` metres farther out than a ball, and `right` metres to the right of it as seen from the plate. */
  const outOf = (p: Spot | V3, m: number, right: number): Spot => {
    const r = dist(p, BASES.home);
    return [p[0] + (p[0] * m + p[1] * right) / r, p[1] + (p[1] * m - p[0] * right) / r];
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
    const hop = toward(tr.at, spot, HOP_M[zone]);
    tr.step('throw', hop, spot, play.pickupT + TRANSFER[zone] / THROW_RELEASE).stay('watch', spot);
    const leg = tr.legs[tr.legs.length - 2];
    const k = movedOf(leg, THROW_RELEASE);
    const at: Spot = [leg.from[0] + (hop[0] - leg.from[0]) * k, leg.from[1] + (hop[1] - leg.from[1]) * k];
    const from: V3 = [0, 0, 0];
    beside(at, yawOf(leg, start), 0.25, 0.3, RELEASE_Z, from);
    const stand = toward(spot, from, 0.35);
    const mitt = toward(stand, from, STRETCH_M);
    play.receiver = receiver;
    play.throwStartT = start;
    play.throwFrom = from;
    play.throwTo = [mitt[0], mitt[1], TAKE_Z];
    play.throwEndT = start + throwS(dist(from, mitt), THROW_MS[zone]);
    // set, and facing the throw, before it is on its way if he can be
    cover(receiver, spot, from, play.throwEndT - 0.3, SPRINT);
    play.catches.push(play.throwEndT);
  };

  if (outcome === 'groundout') {
    const p = battedAt(ball, ball.durationS);
    play.pickupT = ball.durationS;
    play.pickup = [p[0], p[1], Math.max(BALL_RADIUS_M, p[2])];
    // the one who got to it, of the four
    const id = nearest(INFIELDERS, p);
    done.add(id);
    const tr = tracks[id];
    const face = facingFor(FIELDER_HOME[id], play.pickup);
    const out = id === '1B' ? 0.6 : crawl('infield');
    tr.meet(behind(play.pickup, face), face, play.pickupT, GATHER.ground, out, BASES.home);
    cover('3B', BASES.third, p);
    let end: number;
    if (id === '1B') {
      // his own bag is the shortest way
      tr.ease(out, 0.24).go(toward(BASES.first, p, 0.2), SPRINT);
      end = tr.t + 0.45;
      tr.stay('cover', BASES.second);
      play.catches.push(play.pickupT);
      cover('SS', BASES.second, p);
      help('2B', outOf(p, 6, -3), COVER, end, p);
    } else {
      throwTo(id, '1B', BASES.first, 'infield');
      end = play.throwEndT + 0.5;
      // the shortstop comes round behind the third baseman, never into him
      if (id === '3B') help('SS', outOf(p, 7, 4), SPRINT, play.throwStartT, p);
      const mate: FielderId = id === '2B' ? 'SS' : '2B';
      // the ball is fielded at the bag itself: his partner comes round behind it, not into him
      if (dist(p, BASES.second) < 3.6) help(mate, outOf(p, 4, mate === 'SS' ? -2 : 2), SPRINT, play.throwEndT, p);
      cover(mate, BASES.second, p);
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
    const drift = airborne ? 0.8 : 0.5;
    // under a high one there is time to get behind it, as far as fills the time best, and to come in through the catch
    if (airborne) {
      let best: { back: Spot; leave: number; by: number } | null = null;
      for (let deep: number = BEHIND.most; deep >= BEHIND.least; deep -= 0.4) {
        const back = inPark(toward(spot, BASES.home, -deep));
        const way = dist(FIELDER_HOME[id], back);
        const by = play.pickupT - BEHIND.s - 0.38 * (deep - BEHIND.least);
        if (way < 0.4 || Math.max(burstS(way), way / 5.5) + REACT_AIR > by) continue;
        const leave = Math.max(REACT_AIR, by - Math.max(burstS(way), way / DRIFT_MS));
        if (!best || leave < best.leave - 0.1) best = { back, leave, by };
      }
      if (best) tracks[id].stay('watch', land, best.leave).go(best.back, 0.1, best.by);
    }
    tracks[id].meet(spot, yawTo(spot, BASES.home), play.pickupT, airborne ? GATHER.fly : GATHER.ground, drift, BASES.home, DRIFT_MS)
      .ease(drift, 0.5).stay('field', BASES.home, play.pickupT + 1.2);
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
    const face = facingFor(FIELDER_HOME[id], play.pickup);
    tracks[id].meet(inPark(behind(play.pickup, face)), face, t, GATHER.ground, crawl('outfield'), land);

    // the infielders go after a ball that gets by them: flat out at its line, down for it as it passes, and beaten by it
    const [first, second] = pursuit(ball);
    if (first) {
      const from = FIELDER_HOME[first.id];
      const way = Math.min(dist(from, first.at) - BEATEN_M, infieldReachM(first.t));
      if (way > 0.4) {
        const to = toward(from, first.at, way);
        tracks[first.id].meet(to, facingFor(from, first.at, 0.7), first.t, GATHER.ground, 1.6, first.at).ease(1.6, 0.36);
        // up at the belt or lower he goes down for it; over that it is by him
        if (dist(to, first.at) < 2.4 && first.at[2] < 1.6) play.beaten = { id: first.id, t: first.t, at: [...first.at] };
        if (second && second.late < 1.6) {
          const room = Math.min(dist(FIELDER_HOME[second.id], to) - APART_M, infieldReachM(second.t));
          if (room > 1) tracks[second.id].goToward(toward(FIELDER_HOME[second.id], second.at, room), SPRINT, second.t);
        }
      }
    }

    const left = play.pickup[0] < 0;
    const near: FielderId = left ? 'SS' : '2B';
    const far: FielderId = left ? '2B' : 'SS';
    const d = dist(play.pickup, BASES.second);
    const reach = Math.min(RELAY_M, Math.max(20, 36 * (THROWN_BY_S - t - TRANSFER.outfield - 0.1)));
    if (d > reach) {
      throwTo(id, near, toward(play.pickup, BASES.second, Math.min(reach, d * 0.7)), 'outfield');
      cover(far, BASES.second, play.pickup);
    } else {
      throwTo(id, far, BASES.second, 'outfield');
      // the cutoff man: out into the lane, a step off the line of the throw on his own side, hands up for it
      const lane = d > 22 ? 0.5 * d : Math.max(5, d - 11);
      const [bx, by] = toward(play.pickup, BASES.second, lane);
      const [ux, uy] = [(BASES.second[0] - play.pickup[0]) / d, (BASES.second[1] - play.pickup[1]) / d];
      const side = Math.sign(uy * (FIELDER_HOME[near][0] - bx) - ux * (FIELDER_HOME[near][1] - by)) || 1;
      help(near, [bx + side * uy * 2.4, by - side * ux * 2.4], SPRINT, play.throwStartT, play.pickup, 'cover');
    }
    cover('1B', BASES.first, play.pickup, play.throwEndT);
    cover('3B', BASES.third, play.pickup, play.throwEndT);
    backUp(play.pickup, play.throwEndT);
    return finish(id, play.throwEndT + 0.45);
  }

  if (outcome === 'hr') {
    const end = battedAt(ball, ball.durationS);
    const id = nearest(OUTFIELDERS, end);
    done.add(id);
    // back to the wall, or as near it as he gets with time to pull up, and nothing to do there but look up
    const by = ball.hangS - 0.05;
    const pace = SPRINT * (1 - 0.35 / Math.max(1, by - tracks[id].t));
    tracks[id].goToward(inPark([end[0], end[1]], PARK.wallR - 1.8), pace, by).stay('watch', end);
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
  out.leftM = leg.phase === 'field' ? leg.length * (1 - moved) : 0;
  out.speed = leg.t1 === Infinity || leg.length === 0 ? 0 : (leg.length / (leg.t1 - leg.t0)) * paceOf(leg, p);
  // the last leg has no end: its pose settles in half a second
  out.progress = leg.t1 === Infinity ? clamp((t - leg.t0) / 0.5, 0, 1) : p;
}

const holder = createFielderState();
const chest: V3 = [0, 0, 0];
const armAt: V3 = [0, 0, 0];
/**
 * The arm of a throw: the ball comes to the chest, the hands break, and the arm swings it down past the hip at its
 * length, back, and up behind the ear with the elbow high, then whips it forward to the release. Every point (metres
 * ahead of him, to his right, and up) is reached between two shares of the time from the glove to the whip.
 */
const CHEST_BY = 0.42;
const ARM: readonly (readonly [number, number, number, number, number])[] = [
  [0.4, 0.55, 0.04, 0.3, 0.88],
  [0.52, 0.68, -0.42, 0.42, 1.1],
  [0.6, 1, -0.26, 0.34, 1.78],
];
/** The whip from the cocked arm to the release (s): as long as the way the hand has for it lets it gather speed all along. */
const WHIP_S = 0.04;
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
/** When the throwing hand has the ball out of the glove: shares of the time from the glove to the release. */
const HAND_TAKES = [0.3, 0.46] as const;

/**
 * A thrown ball between the two hands: drag takes the pace off it over the ground, and gravity less the lift of its
 * backspin bends it down, so that it leaves the hand a little uphill and drops into the glove.
 */
function throwPosAt(play: FieldingPlay, t: number, pos: V3): V3 {
  const { throwFrom: a, throwTo: b } = play;
  const T = play.throwEndT - play.throwStartT;
  const s = t - play.throwStartT;
  const d = dist(a, b);
  const gone = d > 1e-6 ? Math.log1p((Math.expm1(THROW_DRAG * d) * s) / T) / (THROW_DRAG * d) : s / T;
  pos[0] = a[0] + (b[0] - a[0]) * gone;
  pos[1] = a[1] + (b[1] - a[1]) * gone;
  pos[2] = a[2] + ((b[2] - a[2]) * s) / T + 0.5 * (GRAVITY_MS2 - THROW_LIFT * (d / T) ** 2) * s * (T - s);
  return pos;
}

/** The velocity a throw leaves the hand at (m/s): the slope of `throwPosAt` at its start. */
function throwVelocity(play: FieldingPlay, out: V3): V3 {
  const { throwFrom: a, throwTo: b } = play;
  const T = play.throwEndT - play.throwStartT;
  const d = dist(a, b);
  const rate = (d > 1e-6 ? Math.expm1(THROW_DRAG * d) / (THROW_DRAG * d) : 1) / T;
  out[0] = (b[0] - a[0]) * rate;
  out[1] = (b[1] - a[1]) * rate;
  out[2] = (b[2] - a[2]) / T + 0.5 * (GRAVITY_MS2 - THROW_LIFT * (d / T) ** 2) * T;
  return out;
}

/** The ball in the hands of the man who throws it, `a` seconds after he got it, up to the arm cocked behind the ear. */
function windUpAt(play: FieldingPlay, a: number, pos: V3) {
  const T = play.throwStartT - play.pickupT;
  place(play.legs[play.fielder], play.pickupT + a, holder);
  beside(holder.pos, holder.yawRad, 0.34, -0.1, CHEST_Z, chest);
  // from the glove to the chest, back past the hip and up behind the ear
  mix(pos, play.pickup, chest, smooth(a, 0, T * CHEST_BY));
  const by = T - WHIP_S;
  if (a <= by * ARM[0][0]) return;
  // round the shoulder from there on
  beside(holder.pos, holder.yawRad, SHOULDER[0], SHOULDER[1], SHOULDER[2], pivot);
  for (let i = 0; i < 3; i++) rel[i] = pos[i] - pivot[i];
  for (const [from, to, ahead, right, z] of ARM) {
    beside(holder.pos, holder.yawRad, ahead, right, z, armAt);
    for (let i = 0; i < 3; i++) armAt[i] -= pivot[i];
    swing(rel, armAt, smooth(a, by * from, by * to));
  }
  for (let i = 0; i < 3; i++) pos[i] = pivot[i] + rel[i];
}

const cocked: V3 = [0, 0, 0];
const cockedBefore: V3 = [0, 0, 0];
const leaves: V3 = [0, 0, 0];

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
    throwPosAt(play, t, pos);
    out.inThrow = true;
    return out;
  }
  out.caught = true;
  const received = t >= play.throwEndT && play.receiver !== null;
  place(play.legs[received ? play.receiver! : play.fielder], t, holder);
  beside(holder.pos, holder.yawRad, 0.34, -0.1, CHEST_Z, chest);
  if (received) return mix(pos, play.throwTo, chest, smooth(t - play.throwEndT, 0.14, 0.8)), out;
  const a = t - play.pickupT;
  if (play.throwStartT === Infinity) return mix(pos, play.pickup, chest, smooth(a, 0.08, 0.5)), out;
  const T = play.throwStartT - play.pickupT;
  if (a <= T - WHIP_S) {
    windUpAt(play, a, pos);
    return out;
  }
  // the whip gathers speed all the way into the release: there the hand moves exactly as the throw leaves it, as fast and
  // the same way
  const h = 1e-3;
  windUpAt(play, T - WHIP_S - h, cockedBefore);
  windUpAt(play, T - WHIP_S, cocked);
  throwVelocity(play, leaves);
  const k = (a - (T - WHIP_S)) / WHIP_S;
  const k2 = k * k;
  const k3 = k2 * k;
  for (let i = 0; i < 3; i++) {
    pos[i] = (2 * k3 - 3 * k2 + 1) * cocked[i] + ((k3 - 2 * k2 + k) * WHIP_S * (cocked[i] - cockedBefore[i])) / h
      + (3 * k2 - 2 * k3) * play.throwFrom[i] + (k3 - k2) * WHIP_S * leaves[i];
  }
  return out;
}

const held = createPlayBall();

/** What a fielder is doing `t` seconds off the bat. */
export function fielderStateAt(
  play: FieldingPlay, id: FielderId, t: number, out: FielderPoseState = createFielderState(),
): FielderPoseState {
  place(play.legs[id], t, out);
  out.glove = out.hand = out.lift = 0;
  out.tookZ = id === play.fielder && play.pickupT < Infinity ? play.pickup[2] : CHEST_Z;
  const first = id === play.fielder && t < play.throwStartT;
  const second = id === play.receiver;
  if (play.beaten?.id === id && t < play.beaten.t + 0.4) {
    mix(out.target, play.beaten.at, NEVER, 0);
    out.glove = smooth(t, play.beaten.t - 0.3, play.beaten.t - 0.02) * (1 - smooth(t, play.beaten.t + 0.08, play.beaten.t + 0.36));
    return out;
  }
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
  // a ball over his head, at the wall: up for it, and down again, as gravity has it
  if (first && play.pickup[2] > REACH_Z) {
    out.lift = Math.max(0, play.pickup[2] - REACH_Z - 0.5 * GRAVITY_MS2 * (t - play.pickupT) ** 2);
  }
  return out;
}
