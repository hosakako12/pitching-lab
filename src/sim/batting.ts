import { TARGET_BOUNDS, ZONE_BREAK_EXP } from './bullpen';
import { BALL_RADIUS_M, DRAG_K, GRAVITY_MS2, STRIKE_ZONE, Y_PLATE } from './physics';
import { PITCH_RECIPES, type PitcherInput, type PitchSimulationResult } from './pitchModel';
import { clamp, SeededRng } from './rng';
import type { V3 } from './types';

/**
 * Batting practice: the meet cursor against the ball, the swing against the clock, and where the ball goes from there.
 * Everything is a pure function of its arguments. Plate coordinates are the simulation's (x the catcher's right, z up, m).
 */

// ---------------------------------------------------------------------------------------------------------------------
// The batter: average contact, average power
// ---------------------------------------------------------------------------------------------------------------------

/** Outer ring of the meet cursor, and the sweet spot inside it (m). */
export const MEET_RADIUS_M = 0.068;
export const CORE_RADIUS_M = 0.028;
/** Farthest the centre of the ball can be from the cursor and still be touched. */
export const REACH_M = MEET_RADIUS_M + BALL_RADIUS_M;

/**
 * 強振 hits with everything through a small cursor; ミート gives up some of the pace of the ball for a wider one.
 * Shares of the cursor's rings and of the exit speed.
 */
export type SwingStyle = 'power' | 'meet';
export const SWING_STYLES: Readonly<Record<SwingStyle, { labelJa: string; ring: number; core: number; exit: number }>> = {
  power: { labelJa: '強振', ring: 1, core: 1, exit: 1 },
  meet: { labelJa: 'ミート', ring: 1.28, core: 1.22, exit: 0.9 },
};
const reachOf = (style: SwingStyle) => MEET_RADIUS_M * SWING_STYLES[style].ring + BALL_RADIUS_M;

/** Timing windows (ms, either side of the arrival). ジャスト is two frames of a 60 Hz screen either way. */
export const TIMING = { just: 34, near: 66, far: 100 } as const;
/** Beyond this the ball goes foul whatever the contact. */
const FOUL_MS = 72;
/** Milliseconds from the tap to the bat crossing the plate. Longer than the far window: a tap that hits is always made before the ball arrives. */
export const SWING_LEAD_MS = 120;

export type TimingId = 'just' | 'early' | 'late' | 'very_early' | 'very_late' | 'miss_early' | 'miss_late';
export const TIMING_JA: Record<TimingId, string> = {
  just: 'ジャスト',
  early: 'やや早い',
  late: 'やや遅い',
  very_early: '早い',
  very_late: '遅い',
  miss_early: '早すぎ',
  miss_late: '遅すぎ',
};

/** `deltaMs` = when the bat crossed the plate less when the ball did: negative is early. */
export function timingOf(deltaMs: number): TimingId {
  const d = Math.abs(deltaMs);
  const early = deltaMs < 0;
  if (d <= TIMING.just) return 'just';
  if (d <= TIMING.near) return early ? 'early' : 'late';
  if (d <= TIMING.far) return early ? 'very_early' : 'very_late';
  return early ? 'miss_early' : 'miss_late';
}

/**
 * Seconds a pitch takes on screen in batting practice: its real flight, slowed by one factor for every pitch so that a
 * thumb on glass can follow it. Fast pitches stay fast against slow ones.
 */
export const FLIGHT_SLOWDOWN = 1.3;
export const battingFlight = (flightMs: number) => clamp((flightMs / 1000) * FLIGHT_SLOWDOWN, 0.42, 0.95);

/** Share of a flight (0..1) gone when ジャスト begins: from here on letting go is on time, so the course has to be told. */
export const readShare = (flightS: number) => clamp(1 - (SWING_LEAD_MS + TIMING.just) / (flightS * 1000), 0.01, 1);

/** The approach ring: how many ball radii wide it starts. */
const RING_FROM = 2.6;
export interface ApproachCue {
  /** radius of the ring, in ball radii: 1 = closed on the ball */
  scale: number;
  alpha: number;
  /** letting go now is ジャスト */
  just: boolean;
}
/**
 * The ring that closes on the ball marker. It touches it when letting go is dead on time, not when the ball is there:
 * by then it is too late. It is lit for exactly as long as ジャスト lasts, then fades out for a pitch that is taken.
 * `ageMs` = since the ball left the hand.
 */
export function approachCue(ageMs: number, flightS: number): ApproachCue {
  const justMs = Math.max(1, flightS * 1000 - SWING_LEAD_MS);
  const late = ageMs - justMs;
  const closed = clamp(ageMs / justMs, 0, 1);
  const just = Math.abs(late) <= TIMING.just;
  return {
    scale: RING_FROM + (1 - RING_FROM) * closed,
    alpha: just ? 1 : late < 0 ? 0.4 + 0.45 * closed : 0.5 * clamp((TIMING.far - late) / (TIMING.far - TIMING.just), 0, 1),
    just,
  };
}

/**
 * How far along its zone path (初動 -> 終わり, see `sampleZoneBreak`) the ball marker is at bat, at flight progress `w`.
 * It holds its first line, breaks, and comes to rest on the arrival spot at `readW` (`readShare`), as the moment to let
 * go begins: the meet cursor is judged against that spot, so it has to be readable by then.
 */
export function battingBreakW(w: number, readW: number): number {
  const q = clamp(w / readW, 0, 1) ** 1.6;
  return (q * q * (3 - 2 * q)) ** (1 / ZONE_BREAK_EXP);
}

// ---------------------------------------------------------------------------------------------------------------------
// The ballpark, as far as a batted ball is concerned
// ---------------------------------------------------------------------------------------------------------------------

/** The outfield wall (radius from the plate, height), and the stands that rise behind it (m). */
export const PARK = { wallR: 120, wallH: 3.6, standsR: 121, standsDepth: 13, standsH: 9 } as const;

/** Where the fielders stand: spray angle (deg, + right field) and distance from the plate (m). 3B, SS, 2B, 1B; LF, CF, RF. */
export const INFIELD: ReadonlyArray<readonly [number, number]> = [[-31, 36.5], [-10.5, 46], [10.5, 46], [31, 36]];
export const OUTFIELD: ReadonlyArray<readonly [number, number]> = [[-27, 88], [0, 96], [27, 88]];
/** A ball is the infielders' as far out as this, and down to this height off the ground (m). */
const INFIELD_OUT_R = 51;
const GROUND_Z = 1.2;
/** A line drive is caught between these heights (m). */
const LINER_Z = [0.3, 2.15] as const;
/** A grounder is one that comes down this near (m), hit no higher than this (deg). */
const GROUNDER = { carryM: 38, launchDeg: 20 } as const;
/** An infielder who can choose waits this long (s) for the hop to come down rather than take it at his belt. */
const HOP = { waitS: 0.17, high: 0.45, low: 0.3 } as const;

/**
 * How an infielder gets to a ball: a moment to read it, up to speed (`rampS` is what that costs him against a flying
 * start), flat out, and a gather over the last step or two, through which he still moves. The glove goes ahead of him.
 */
export const INFIELD_RUN = { reactS: 0.2, rampS: 0.62, topMs: 7.8, gatherS: 0.24, gatherM: 0.4, gloveM: 0.45 } as const;

const RAD = Math.PI / 180;

/** Seconds off the bat an infielder needs to have a ball `d` metres from his place in his glove. */
export function infieldNeedS(d: number): number {
  const { reactS, rampS, topMs, gatherS, gatherM, gloveM } = INFIELD_RUN;
  const run = Math.max(0, d - gloveM - gatherM);
  return reactS + gatherS + (run > 0 ? Math.max(0.5 * Math.sqrt(run), run / topMs + rampS) : 0);
}
const INFIELD_SPOTS = INFIELD.map(([deg, r]) => [r * Math.sin(deg * RAD), r * Math.cos(deg * RAD)] as const);
/** The soonest any of the four infielders has a ball at a spot in his glove (s off the bat). */
const soonestS = (x: number, y: number) =>
  Math.min(...INFIELD_SPOTS.map(([fx, fy]) => infieldNeedS(Math.hypot(x - fx, y - fy))));

/** Linear interpolation through [x, y] knots, flat outside them. */
function through(knots: ReadonlyArray<readonly [number, number]>, x: number): number {
  if (x <= knots[0][0]) return knots[0][1];
  for (let i = 1; i < knots.length; i++) {
    const [x1, y1] = knots[i];
    if (x <= x1) {
      const [x0, y0] = knots[i - 1];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return knots[knots.length - 1][1];
}

/**
 * Drag, the lift of the backspin a rising ball leaves the bat with, the sink of the topspin of one hit into the ground,
 * and the sideways lift of a ball hit to either side: a pulled one hooks, one the other way slices, both to the lines.
 */
const CD = 0.34;
const CL = 0.23;
const CL_TOP = -0.09;
const CL_SIDE = 0.05;
/** How a ball comes off the grass: how much of its fall it bounces back with, and how much the ground drags at it. */
const BOUNCE = 0.42;
const GRASS_MU = 0.4;
/** What the grass takes off a ball that rolls (m/s^2). */
const ROLL_MS2 = 5;
const DT = 1 / 240;
/** Points of a path are this far apart (s). */
const STEP = 1 / 60;
/** Longest a ball is followed (s). */
const MAX_S = 9;

export interface BattedBall {
  /** [x, y toward the mound, z up] every 1/60 s from the bat, bounces included */
  path: V3[];
  /** seconds from the bat to the end of the path */
  durationS: number;
  /** seconds to the first touch of the ground, or of the stands */
  hangS: number;
  /** distance over the ground from the plate at which the ball would come down on the field (m) */
  carryM: number;
  /** highest point (m) */
  apexM: number;
  /** left the park over the wall, whatever side of the foul line */
  overWall: boolean;
}

const standsAt = (r: number) =>
  PARK.wallH + (PARK.standsH - PARK.wallH) * clamp((r - PARK.standsR) / PARK.standsDepth, 0, 1);

/** Flies a ball off the bat: gravity, drag, backspin, hops on the ground and off the wall, and a roll to a stop. */
export function simulateBattedBall(params: {
  from: V3;
  exitKmh: number;
  launchDeg: number;
  /** 0 = center field, + = right field */
  sprayDeg: number;
}): BattedBall {
  const { from, exitKmh, launchDeg, sprayDeg } = params;
  const v0 = exitKmh / 3.6;
  const cl = Math.cos(launchDeg * RAD);
  const p: V3 = [from[0], from[1], Math.max(BALL_RADIUS_M, from[2])];
  const v: V3 = [v0 * cl * Math.sin(sprayDeg * RAD), v0 * cl * Math.cos(sprayDeg * RAD), v0 * Math.sin(launchDeg * RAD)];
  const lift = CL * clamp((launchDeg - 4) / 16, 0, 1) + CL_TOP * clamp((4 - launchDeg) / 12, 0, 1);
  const side = CL_SIDE * Math.sin(sprayDeg * RAD);

  const path: V3[] = [[...p]];
  let t = 0;
  let next = STEP;
  let hangS = 0;
  let carryM = 0;
  let apexM = p[2];
  let overWall = false;
  let landed = false;
  let rolling = false;
  let hitWall = false;

  while (t < MAX_S) {
    const speed = Math.hypot(v[0], v[1], v[2]);
    const flat = Math.hypot(v[0], v[1]);
    const drag = DRAG_K * CD * speed;
    // backspin about the horizontal axis across the flight: lift at right angles to it, up
    // (and sidespin about the upright one: level, and at right angles to it, + to the right)
    const up = landed ? 0 : DRAG_K * lift * speed;
    const out = landed ? 0 : DRAG_K * side * speed;
    const ax = -drag * v[0] - (flat > 1e-6 ? (up * v[2] * v[0]) / flat : 0) + out * v[1];
    const ay = -drag * v[1] - (flat > 1e-6 ? (up * v[2] * v[1]) / flat : 0) - out * v[0];
    const az = -drag * v[2] + up * flat - GRAVITY_MS2;
    v[0] += ax * DT;
    v[1] += ay * DT;
    if (rolling) {
      // grass takes the pace off a rolling ball
      const k = Math.max(0, 1 - (ROLL_MS2 * DT) / Math.max(flat, 1e-6));
      v[0] *= k;
      v[1] *= k;
      v[2] = 0;
    } else v[2] += az * DT;
    p[0] += v[0] * DT;
    p[1] += v[1] * DT;
    p[2] += v[2] * DT;
    t += DT;
    apexM = Math.max(apexM, p[2]);

    const r = Math.hypot(p[0], p[1]);
    if (!overWall && !hitWall && r >= PARK.wallR) {
      // a ball that has already touched the ground cannot leave the park: it stops at the wall
      if (p[2] > PARK.wallH && !landed) overWall = true;
      else {
        // off the padding, back onto the field
        hitWall = true;
        const nx = p[0] / r;
        const ny = p[1] / r;
        const into = v[0] * nx + v[1] * ny;
        v[0] = (v[0] - 1.3 * into * nx) * 0.7;
        v[1] = (v[1] - 1.3 * into * ny) * 0.7;
        p[0] = nx * (PARK.wallR - 0.01);
        p[1] = ny * (PARK.wallR - 0.01);
        if (!landed) {
          landed = true;
          hangS = t;
          carryM = r;
        }
      }
    }
    if (overWall && p[2] <= standsAt(r) && v[2] < 0) {
      hangS = t;
      // where it would have come down on level ground: along the last of its fall
      carryM = r + (Math.hypot(v[0], v[1]) * p[2]) / Math.max(1, -v[2]) * 0.96;
      path.push([...p]);
      break;
    }
    if (!overWall && !rolling && p[2] <= BALL_RADIUS_M && v[2] < 0) {
      p[2] = BALL_RADIUS_M;
      if (!landed) {
        landed = true;
        hangS = t;
        carryM = r;
      }
      // the grass drags at it as long as it skids: by its grip and the push of the bounce, no more than has it rolling
      const along = Math.hypot(v[0], v[1]);
      const lost = Math.min(GRASS_MU * (1 + BOUNCE) * -v[2], (2 / 7) * along);
      v[0] *= 1 - lost / Math.max(along, 1e-6);
      v[1] *= 1 - lost / Math.max(along, 1e-6);
      v[2] = -v[2] * BOUNCE;
      if (v[2] < 0.7) rolling = true;
    }
    if (t >= next - 1e-9) {
      path.push([...p]);
      next += STEP;
    }
    if (rolling && Math.hypot(v[0], v[1]) < 0.4) break;
  }
  return { path, durationS: (path.length - 1) * STEP, hangS: hangS || t, carryM, apexM, overWall };
}

/** Where a batted ball is `t` seconds off the bat. */
export function battedAt(ball: BattedBall, t: number): V3 {
  const { path } = ball;
  const k = clamp(t / STEP, 0, path.length - 1);
  const i = Math.min(path.length - 2, Math.floor(k));
  if (i < 0) return path[0];
  const f = k - i;
  const [a, b] = [path[i], path[i + 1]];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

/** From the plate to first and to third (m): a ball on the ground is fair or foul as it goes by there. */
const BASE_M = 27.43;
/**
 * Whether a ball is fair, by where it goes and not by how it left the bat: where it leaves the park or first comes down
 * beyond the bases, or else where it goes by them on the ground, or lies still short of them.
 */
export function isFair(ball: BattedBall): boolean {
  const { path, hangS, overWall } = ball;
  const down = Math.min(path.length - 1, Math.floor(hangS / STEP));
  let i = overWall ? path.findIndex(([x, y]) => Math.hypot(x, y) >= PARK.wallR) : down;
  if (i < 0) i = path.length - 1;
  while (i < path.length - 1 && Math.hypot(path[i][0], path[i][1]) < BASE_M) i++;
  const [x, y] = path[i];
  return y > 0 && Math.abs(x) <= y + BALL_RADIUS_M;
}

/** The same ball, fielded `t` seconds off the bat. */
function fieldedAt(ball: BattedBall, t: number): BattedBall {
  return fieldedAtPoint(ball, Math.ceil(t / STEP - 1e-6));
}
/** The same ball, fielded at the `i`-th point of its path; past the end of it, it lies there until then. */
function fieldedAtPoint(ball: BattedBall, i: number): BattedBall {
  const last = Math.max(1, i);
  const path = ball.path.slice(0, last + 1);
  while (path.length <= last) path.push([...ball.path[ball.path.length - 1]]);
  return { ...ball, path, durationS: last * STEP };
}

/**
 * The first point of its path at which an infielder has a ground ball: he does not wait for it, he meets it as early as
 * he can get to it. -1 when it is out of the infield before any of them is there.
 */
function groundIntercept(ball: BattedBall): number {
  const { path, hangS } = ball;
  const reached = (i: number) => {
    const [x, y, z] = path[Math.min(i, path.length - 1)];
    return z <= GROUND_Z && soonestS(x, y) <= i * STEP;
  };
  for (let i = Math.ceil(hangS / STEP); i <= MAX_S / STEP; i++) {
    const [x, y, z] = path[Math.min(i, path.length - 1)];
    if (Math.hypot(x, y) > INFIELD_OUT_R) return -1;
    if (!reached(i)) continue;
    // at the top of a hop he lets it come down, if that is only a moment and he is there for it
    if (z > HOP.high) {
      for (let j = i + 1; j <= i + HOP.waitS / STEP && j < path.length; j++) {
        if (path[j][2] <= HOP.low && Math.hypot(path[j][0], path[j][1]) <= INFIELD_OUT_R && reached(j)) return j;
      }
    }
    return i;
  }
  return -1;
}

/** The first point at which an infielder gets his glove on a line drive before it comes down; -1 when none does. */
function linerIntercept(ball: BattedBall): number {
  const { path, hangS } = ball;
  for (let i = 1; i < path.length && i * STEP < hangS; i++) {
    const [x, y, z] = path[i];
    if (Math.hypot(x, y) > INFIELD_OUT_R) break;
    if (z >= LINER_Z[0] && z <= LINER_Z[1] && soonestS(x, y) <= i * STEP) return i;
  }
  return -1;
}

// ---------------------------------------------------------------------------------------------------------------------
// Swing, contact and outcome
// ---------------------------------------------------------------------------------------------------------------------

export type HitOutcome =
  | 'hr' | 'double' | 'single' | 'foul' | 'groundout' | 'flyout' | 'whiff' | 'called_strike' | 'ball';

export const OUTCOME_JA: Record<HitOutcome, string> = {
  hr: 'ホームラン!!',
  double: '二塁打',
  single: 'ヒット',
  foul: 'ファウル',
  groundout: 'ゴロ',
  flyout: 'フライ',
  whiff: '空振り',
  called_strike: '見逃しストライク',
  ball: 'ボール',
};

export interface Contact {
  /** 0 (a graze) .. 1 (the middle of the sweet spot, dead on time) */
  quality: number;
  /** cursor on the ball within the sweet spot */
  sweet: boolean;
  exitKmh: number;
  launchDeg: number;
  /** + = right field */
  sprayDeg: number;
  ball: BattedBall;
}

export interface SwingResult {
  outcome: HitOutcome;
  /** null when the batter let it go */
  timing: TimingId | null;
  timingDeltaMs: number | null;
  /** from the cursor to the ball (m); null when the batter let it go */
  missX: number | null;
  missZ: number | null;
  contact: Contact | null;
}

/** Height of the ball over the cursor (m) -> launch angle (deg): under the ball lifts it, over the ball tops it. */
const LAUNCH: ReadonlyArray<readonly [number, number]> = [
  [-REACH_M, -18], [-MEET_RADIUS_M, -14], [-0.038, -8], [-0.02, 4], [-0.01, 15], [0, 25], [0.018, 31], [0.038, 37], [0.052, 48], [REACH_M, 68],
];
/** Timing error (ms) -> degrees off centre. */
const SPRAY: ReadonlyArray<readonly [number, number]> = [[0, 0], [TIMING.just, 11], [TIMING.near, 35], [FOUL_MS, 41], [TIMING.far, 70]];
/** The barrel comes up at the ball at about this angle (deg), and every degree a ball leaves below it is so many off its middle. */
const ATTACK_DEG = 10;
const TOPPED = 1.5;
/** The pitch those exit speeds are for, over the plate (km/h), and how much of any more or less of it a ball met clean gives back. */
const PITCH_KMH = 137;
const PITCH_SHARE = 0.2;
const EXIT: ReadonlyArray<readonly [number, number]> = [[0, 85], [0.35, 115], [0.5, 130], [0.84, 152], [0.845, 155], [1, 166]];
const TIMING_Q: ReadonlyArray<readonly [number, number]> = [[0, 1], [TIMING.just, 0.97], [TIMING.near, 0.62], [TIMING.far, 0.25]];

/** How well the ball was met, 0..1. */
export function contactQuality(dist: number, deltaMs: number, style: SwingStyle = 'power', meetScale = 1): number {
  const core = CORE_RADIUS_M * SWING_STYLES[style].core * meetScale;
  const reach = MEET_RADIUS_M * SWING_STYLES[style].ring * meetScale + BALL_RADIUS_M;
  const place = dist <= core
    ? 1 - 0.12 * (dist / core)
    : 0.88 * clamp((reach - dist) / (reach - core), 0, 1);
  return place * through(TIMING_Q, Math.abs(deltaMs));
}

/** The highest a fielder gets his glove: his reach, and a leap of three quarters of a metre (m). */
const LEAP_Z = 2.8;

/** What the fielders make of a ball in play. Decided by where it goes, never by chance. */
function fieldBall(ball: BattedBall, launchDeg: number): { outcome: HitOutcome; ball: BattedBall } {
  if (ball.overWall) return { outcome: 'hr', ball };
  const at = (deg: number, r: number) => [r * Math.sin(deg * RAD), r * Math.cos(deg * RAD)];
  // where it comes down, or meets the wall
  const [lx, ly, lz] = battedAt(ball, ball.hangS);
  const from = (list: typeof OUTFIELD) => Math.min(...list.map(([deg, r]) => {
    const [fx, fy] = at(deg, r);
    return Math.hypot(lx - fx, ly - fy);
  }));

  if (launchDeg < GROUNDER.launchDeg) {
    // on a line at an infielder: caught where he meets it, before it is down
    const caught = linerIntercept(ball);
    if (caught > 0) return { outcome: 'flyout', ball: { ...fieldedAtPoint(ball, caught), hangS: caught * STEP } };
    // on the ground: into the glove of the first infielder who can get to it, or past all of them and out of the infield
    if (ball.carryM < GROUNDER.carryM) {
      const met = groundIntercept(ball);
      return met < 0 ? { outcome: 'single', ball } : { outcome: 'groundout', ball: fieldedAtPoint(ball, met) };
    }
  }
  // in the air: a fielder needs a moment to read it, then runs
  const inReach = (list: typeof OUTFIELD, speed: number) => from(list) < speed * Math.max(0, ball.hangS - 0.9) + 1.5;
  // high off the wall, over the best leap there is: nobody has that one, it is off the padding
  const over = lz > LEAP_Z;
  if (!over && (inReach(OUTFIELD, 6.5) || inReach(INFIELD, 5.5))) return { outcome: 'flyout', ball: fieldedAt(ball, ball.hangS) };
  return { outcome: ball.carryM > 84 ? 'double' : 'single', ball };
}

export interface BatterBonus {
  meetScale?: number;
  exitScale?: number;
  timingGraceMs?: number;
}

export interface SwingEvaluationInput {
  cursor: readonly [number, number];
  ballAtSwing: readonly [number, number];
  timingDeltaMs: number;
  /** the batter stands on the first-base side: pulls to right field */
  batterLefty?: boolean;
  style?: SwingStyle;
  /** how fast the pitch really is as it gets to the plate (km/h) */
  pitchKmh?: number;
  /** Optional career growth bonuses; exact identity when omitted or { meetScale: 1, exitScale: 1, timingGraceMs: 0 }. */
  batterBonus?: BatterBonus;
}

/**
 * One swing. `ballAtSwing` is where the pitch crosses the front of the plate, the same spot the view marks afterwards,
 * so that what is judged is what is shown. The timing decides the direction, the height of the cursor the launch angle,
 * and both together how hard the ball is hit.
 */
export function evaluateSwing(params: SwingEvaluationInput): SwingResult {
  const { cursor, ballAtSwing, timingDeltaMs, batterLefty = false, style = 'power', pitchKmh = PITCH_KMH, batterBonus } = params;
  const meetScale = clamp(batterBonus?.meetScale ?? 1, 0.5, 2);
  const exitScale = clamp(batterBonus?.exitScale ?? 1, 0.5, 2);
  const timingGraceMs = clamp(batterBonus?.timingGraceMs ?? 0, 0, 20);
  const { ring, core, exit } = SWING_STYLES[style];
  const ringScaled = ring * meetScale;
  const coreScaled = core * meetScale;
  const reach = meetScale === 1 ? reachOf(style) : MEET_RADIUS_M * ringScaled + BALL_RADIUS_M;
  const effDelta = timingGraceMs === 0
    ? timingDeltaMs
    : Math.sign(timingDeltaMs) * Math.max(0, Math.abs(timingDeltaMs) - timingGraceMs);
  const dx = ballAtSwing[0] - cursor[0];
  const dz = ballAtSwing[1] - cursor[1];
  const dist = Math.hypot(dx, dz);
  const timing = timingOf(effDelta);
  const base = { timing, timingDeltaMs, missX: dx, missZ: dz };
  // written so that a value that is not a number misses
  if (!(Math.abs(effDelta) <= TIMING.far) || !(dist <= reach)) return { ...base, outcome: 'whiff', contact: null };

  const quality = contactQuality(dist, effDelta, style, meetScale);
  const launchDeg = through(LAUNCH, dz);
  // over the top of the ball, off the sweet spot, the bat glances off it: only what goes through its middle drives it
  const sweetM = CORE_RADIUS_M * coreScaled;
  const glance = Math.cos(TOPPED * Math.min(0, launchDeg - ATTACK_DEG) * clamp((dist - sweetM) / (0.25 * sweetM), 0, 1) * RAD);
  const rawExit = Math.max(EXIT[0][1], through(EXIT, quality) * exit * glance + PITCH_SHARE * quality * (pitchKmh - PITCH_KMH));
  const exitKmh = exitScale === 1 ? rawExit : rawExit * exitScale;
  const pull = batterLefty ? 1 : -1;
  // early pulls; an inside pitch is pulled a little more, an outside one a little less
  const inside = clamp(ballAtSwing[0] * pull, -0.4, 0.4);
  let pulled = -Math.sign(effDelta) * through(SPRAY, Math.abs(effDelta)) + 10 * inside;
  const foul = Math.abs(effDelta) > FOUL_MS || dist > MEET_RADIUS_M * ringScaled;
  if (foul && Math.abs(pulled) < 50) pulled = (pulled < 0 || (pulled === 0 && dx * pull < 0) ? -1 : 1) * (50 + Math.abs(pulled) * 0.3);
  const sprayDeg = pull * pulled + 0; // no negative zero

  const flown = simulateBattedBall({ from: [ballAtSwing[0], Y_PLATE, ballAtSwing[1]], exitKmh, launchDeg, sprayDeg });
  const { outcome, ball } = foul || !isFair(flown)
    ? { outcome: 'foul' as const, ball: flown }
    : fieldBall(flown, launchDeg);
  return {
    ...base,
    outcome,
    contact: { quality, sweet: dist <= sweetM, exitKmh, launchDeg, sprayDeg, ball },
  };
}

/** The batter lets the pitch go: the umpire calls it. */
export const evaluateTake = (pitch: Pick<PitchSimulationResult, 'isStrike' | 'plateZ'>): SwingResult => ({
  outcome: pitch.isStrike && pitch.plateZ >= BALL_RADIUS_M ? 'called_strike' : 'ball',
  timing: null,
  timingDeltaMs: null,
  missX: null,
  missZ: null,
  contact: null,
});

// ---------------------------------------------------------------------------------------------------------------------
// The session
// ---------------------------------------------------------------------------------------------------------------------

export interface BattingStats {
  /** swings that settled something: balls in play and misses. Fouls and takes do not count. */
  ab: number;
  hits: number;
  hrs: number;
  whiffs: number;
  takes: number;
}
export const NO_STATS: BattingStats = { ab: 0, hits: 0, hrs: 0, whiffs: 0, takes: 0 };

const HITS: ReadonlySet<HitOutcome> = new Set<HitOutcome>(['hr', 'double', 'single']);
export const isHit = (o: HitOutcome) => HITS.has(o);

export function addToStats(s: BattingStats, outcome: HitOutcome): BattingStats {
  const take = outcome === 'called_strike' || outcome === 'ball';
  return {
    ab: s.ab + (take || outcome === 'foul' ? 0 : 1),
    hits: s.hits + (isHit(outcome) ? 1 : 0),
    hrs: s.hrs + (outcome === 'hr' ? 1 : 0),
    whiffs: s.whiffs + (outcome === 'whiff' ? 1 : 0),
    takes: s.takes + (take ? 1 : 0),
  };
}

/** Batting average the way it is printed: .333, 1.000, or .--- before the first at-bat. */
export function averageJa({ ab, hits }: BattingStats): string {
  if (!ab) return '.---';
  const v = (hits / ab).toFixed(3);
  return v.startsWith('0') ? v.slice(1) : v;
}

// ---------------------------------------------------------------------------------------------------------------------
// What the pitcher throws
// ---------------------------------------------------------------------------------------------------------------------

/** Share of each pitch in the random mix (%): 35 fastballs, 65 breaking and off-speed. */
export const PITCH_MIX: Readonly<Record<string, number>> = {
  fourSeam: 18, sinker: 9, cutter: 8,
  gyroSlider: 14, sweeper: 13, curveball: 10, knuckleCurve: 8, changeup: 10, splitter: 10,
};
/** Share of pitches meant for the strike zone. */
export const STRIKE_SHARE = 0.78;
const RISING: ReadonlySet<string> = new Set(['fourSeam', 'cutter']);

const { halfWidth: HW, zBottom: Z0, zTop: Z1 } = STRIKE_ZONE;

/**
 * Where a pitcher who knows his job aims: mostly at the edges of the zone, now and then over the heart of it, and one
 * in five just off the edge. A fastball climbs out of the zone, everything else falls out of it or runs off the side.
 */
export function pickBattingCourse(rng: SeededRng, recipeId?: string): [number, number] {
  const between = (a: number, b: number) => a + (b - a) * rng.next();
  const side = rng.next() < 0.5 ? -1 : 1;
  let x: number;
  let z: number;
  if (rng.next() < STRIKE_SHARE) {
    const heart = rng.next() < 0.2;
    x = heart ? between(-0.08, 0.08) : side * between(0.45, 0.98) * HW;
    z = heart ? between(0.68, 0.9) : rng.next() < 0.6 ? between(Z0 + 0.01, Z0 + 0.22) : between(Z0 + 0.22, Z1 - 0.01);
  } else if (rng.next() < 0.5) {
    x = side * between(HW + BALL_RADIUS_M + 0.02, HW + BALL_RADIUS_M + 0.1);
    z = between(Z0, Z1 - 0.2);
  } else {
    x = between(-HW, HW);
    z = recipeId && RISING.has(recipeId)
      ? between(Z1 + BALL_RADIUS_M + 0.02, Z1 + BALL_RADIUS_M + 0.12)
      : between(Z0 - BALL_RADIUS_M - 0.14, Z0 - BALL_RADIUS_M - 0.02);
  }
  return [clamp(x, ...TARGET_BOUNDS.x), clamp(z, ...TARGET_BOUNDS.z)];
}

export interface BattingPick {
  recipeId: string;
  input: PitcherInput;
  targetX: number;
  targetZ: number;
}

/** A pitch out of the mix, thrown from this pitcher's own arm slot and hand. */
export function pickRandomBattingPitch(seed: number, pitcher: Pick<PitcherInput, 'alpha' | 'lefty'>): BattingPick {
  const rng = new SeededRng(seed);
  const weight = (id: string) => PITCH_MIX[id] ?? 0;
  let roll = rng.next() * PITCH_RECIPES.reduce((sum, r) => sum + weight(r.id), 0);
  const recipe = PITCH_RECIPES.find((r) => (roll -= weight(r.id)) < 0) ?? PITCH_RECIPES[0];
  const [targetX, targetZ] = pickBattingCourse(rng, recipe.id);
  return { recipeId: recipe.id, input: { ...recipe.input, alpha: pitcher.alpha, lefty: pitcher.lefty }, targetX, targetZ };
}
