import { BALL_RADIUS_M, RESTITUTION, STRIKE_ZONE } from './physics';
import {
  GRIP_STYLES,
  PITCH_RECIPES,
  resolveGripStyle,
  simulateBreakingPitch,
  type CompareMode,
  type PitchRecipePreset,
  type PitcherBaseProfile,
  type PitcherInput,
  type PitchSimulationResult,
} from './pitchModel';
import { clamp, SeededRng } from './rng';

/** Where the mitt can be set up in the bullpen (Statcast metres at the front of the plate): the zone and its chase area. */
export const TARGET_BOUNDS: Record<'x' | 'z', [number, number]> = { x: [-0.42, 0.42], z: [0.22, 1.32] };
/** Heart of the zone. */
export const TARGET_HOME: [number, number] = [0, 0.78];
/** Pitches a session keeps for comparison. */
export const MAX_THROWS = 6;

/** Fastest a pitcher repeats a delivery: a share of full effort. */
const CALM_EFFORT = 0.875;
/** Launch-angle error of a well held ball (deg, one standard deviation): about 7 cm at the plate. */
const SIGMA_DEG = 0.25;

const { halfWidth: HW, zBottom: Z0, zTop: Z1 } = STRIKE_ZONE;

/** Height at which a ball reaches the plate: one that would pass below the ground arrives on a hop. */
export const arrivalHeight = (plateZ: number) =>
  plateZ < BALL_RADIUS_M ? BALL_RADIUS_M + RESTITUTION * (BALL_RADIUS_M - plateZ) : plateZ;

/**
 * Name of a spot at the plate. Inside and outside belong to the batter: the label assumes one who stands on the
 * pitcher's own side (right against right, left against left), so inside is always the pitcher's arm side.
 */
export function courseLabelJa(x: number, z: number, lefty: boolean): string {
  if (z < BALL_RADIUS_M) return '低めワンバウンド';
  const armSide = insideSign(lefty) * x;
  const side = armSide > 0 ? '内角' : '外角';
  // the same rule as the call: a ball that touches the zone is in it
  const wide = Math.abs(x) > HW + BALL_RADIUS_M;
  const height = z > Z1 + BALL_RADIUS_M ? '高め' : z < Z0 - BALL_RADIUS_M ? '低め' : '';
  if (height) return wide ? `${side}${height}のボール` : `${height}のボール`;
  if (wide) return `${side}ボール`;

  const third = (Z1 - Z0) / 3;
  const row = z > Z1 - third ? '高め' : z < Z0 + third ? '低め' : '';
  if (Math.abs(x) <= HW / 3) return row ? `真ん中${row}` : 'ど真ん中';
  return side + row;
}

/**
 * Side of the plate (Statcast x sign) that is inside for the batter the labels assume: the pitcher's arm side.
 * Statcast +x is the catcher's right, the pitcher's left.
 */
export const insideSign = (lefty: boolean): 1 | -1 => (lefty ? 1 : -1);

/** What the cursor means in each aim mode, and how the distance from it to the arrival is read. */
export const AIM_MODE_COPY: Record<CompareMode, { cursorJa: string; captionJa: string; hintJa: string; missJa: (cm: number) => string }> = {
  aim_zone: {
    cursorJa: '狙い',
    captionJa: '狙いコース',
    hintJa: 'ミットを動かして「投げる」。変化を逆算してミットに投げ込む',
    missJa: (cm) => `狙いから ${cm} cm`,
  },
  same_launch: {
    cursorJa: '直球ならここ',
    captionJa: '直球の到達点',
    hintJa: 'ミット＝同じ角度で投げた直球の到達点。変化球はそこから曲がる',
    missJa: (cm) => `直球の到達点から ${cm} cm 変化`,
  },
};

export type PitchCallJa = 'ストライク' | 'ボール' | 'ワンバウンド';

/** One standard deviation of the launch angles (deg): a slipping or a cramped hand and an all-out arm cost command. */
export function commandSigmaDeg(grip: number, effort: number): number {
  const loose = clamp((0.65 - grip) / 0.65, 0, 1);
  const tight = clamp((grip - 0.75) / 0.25, 0, 1);
  const strain = effort > CALM_EFFORT
    ? 0.25 * ((effort - CALM_EFFORT) / (1 - CALM_EFFORT)) ** 2
    : 0.1 * ((CALM_EFFORT - effort) / CALM_EFFORT);
  return SIGMA_DEG * (1 + 1.8 * loose + 1.1 * tight) * (1 + strain);
}

/** Launch error of one throw. Cut off at 2.5 sigma: a professional does not throw to the backstop. */
export function launchError(grip: number, effort: number, seed: number): { yawDeg: number; pitchDeg: number } {
  const rng = new SeededRng(seed);
  const sigma = commandSigmaDeg(grip, effort);
  const draw = () => clamp(rng.nextGaussian(), -2.5, 2.5) * sigma;
  // height depends on the timing of the release and varies a little more than the line
  return { yawDeg: draw() * 0.9, pitchDeg: draw() * 1.1 };
}

// ---------------------------------------------------------------------------------------------------------------------
// ProSpi timing: the delivery runs on its own clock and the release is a tap on a shrinking ring
// ---------------------------------------------------------------------------------------------------------------------

/** Milliseconds from the first move of the delivery to the release. */
export const WINDUP_MS = 1180;
/**
 * Moments of the delivery (share of WINDUP_MS): the ring appears at `open` with the stride, closes onto the target at
 * `perfect` and a late tap still counts until the ball leaves the hand at `close`.
 */
export const TIMING = { open: 0.22, perfect: 0.86, close: 1 } as const;

export type TimingGrade = 'best' | 'nice' | 'miss';
export type TimingSide = 'on' | 'early' | 'late' | 'timeout';
export interface TimingResult {
  grade: TimingGrade;
  side: TimingSide;
  /** Share of the delivery between the tap and the perfect moment (negative = early); null without a tap */
  offset: number | null;
  labelJa: string;
}

export const BEST_TIMING: TimingResult = { grade: 'best', side: 'on', offset: 0, labelJa: 'BEST PITCH!!' };

/**
 * Half widths (share of the delivery) of the best and the nice window. A calm hand gets the widest ones; a slipping or
 * a cramped grip and an all-out arm narrow them, as they cost command.
 */
export function timingWindow(grip: number, effort: number): { best: number; nice: number } {
  const k = clamp(SIGMA_DEG / commandSigmaDeg(grip, effort), 0.3, 1);
  return { best: 0.014 + 0.03 * k, nice: 0.07 + 0.06 * k };
}

/** Grade of a tap at `u` (share of the delivery), or of no tap at all (null). */
export function evaluateTiming(u: number | null, grip: number, effort: number): TimingResult {
  if (u === null || !Number.isFinite(u)) return { grade: 'miss', side: 'timeout', offset: null, labelJa: '失投（タイムアウト）' };
  const offset = u - TIMING.perfect;
  const w = timingWindow(grip, effort);
  if (Math.abs(offset) <= w.best) return { grade: 'best', side: 'on', offset, labelJa: 'BEST PITCH!!' };
  const side: TimingSide = offset < 0 ? 'early' : 'late';
  if (Math.abs(offset) <= w.nice) return { grade: 'nice', side, offset, labelJa: 'NICE' };
  return { grade: 'miss', side, offset, labelJa: side === 'early' ? '失投（早すぎ）' : '失投（遅すぎ）' };
}

/** Where a hanging pitch drifts (Statcast m): the middle of the zone, a little up. */
export const HANG_SPOT: [number, number] = [0, 0.9];

/**
 * What the timing of the release does to the launch. +yaw = catcher's right, +pitch = up.
 * - best: nothing, the ball goes exactly where it was meant to
 * - nice: early lets the ball go high to the arm side, late pulls it low to the glove side, more the farther off
 * - miss: early hangs it toward the middle of the zone; late (or no tap) yanks it wide and low
 * `hang` = share of the way from the aimed spot to HANG_SPOT.
 */
export function timingError(
  t: TimingResult, grip: number, effort: number, lefty: boolean, seed = 1,
): { yawDeg: number; pitchDeg: number; hang: number } {
  if (t.grade === 'best') return { yawDeg: 0, pitchDeg: 0, hang: 0 };
  const sigma = commandSigmaDeg(grip, effort);
  const arm = insideSign(lefty);
  const rng = new SeededRng(seed);
  const jitter = () => 1 + 0.15 * clamp(rng.nextGaussian(), -2, 2);
  if (t.grade === 'nice') {
    const e = clamp(Math.abs(t.offset ?? 0) / timingWindow(grip, effort).nice, 0, 1);
    const mag = sigma * (0.6 + 1.6 * e);
    const s = t.side === 'early' ? 1 : -1;
    return { yawDeg: s * arm * mag * 0.8 * jitter(), pitchDeg: s * mag * jitter(), hang: 0 };
  }
  if (t.side === 'early') return { yawDeg: arm * sigma * 0.6 * jitter(), pitchDeg: sigma * 1.2 * jitter(), hang: 0.6 };
  const k = t.side === 'timeout' ? 1.2 : 1;
  return { yawDeg: -arm * sigma * 3.4 * k * jitter(), pitchDeg: -sigma * 3 * k * jitter(), hang: 0 };
}

export interface BullpenThrow {
  /** Number of the pitch within the session, from 1 */
  n: number;
  /** Timing of the release when it was tapped (ProSpi style); null for a throw without the timing ring */
  timing: TimingResult | null;
  /** The simulated flight, with its name, colour, speed, spin and break */
  result: PitchSimulationResult;
  aimMode: CompareMode;
  targetX: number;
  targetZ: number;
  /** Where the ball is caught (a bounced pitch: after the hop) */
  arrivalX: number;
  arrivalZ: number;
  bounced: boolean;
  callJa: PitchCallJa;
  courseJa: string;
  /** From the aimed spot to the arrival */
  missCm: number;
  /** Against the previous pitch; null for the first one. Speeds are compared as displayed, in whole km/h. */
  deltaKmh: number | null;
  deltaSpreadCm: number | null;
  /** Recipe the pitch was built from, and whether the hand changed it (grip, seam, twist, effort, pressure) */
  baseRecipeId: string | null;
  custom: boolean;
  /** Short name of the grip when it is not the recipe's own */
  gripJa: string | null;
}

export function throwBullpenPitch(params: {
  input: PitcherInput;
  profile?: PitcherBaseProfile;
  aimMode?: CompareMode;
  targetX: number;
  targetZ: number;
  disableSsw?: boolean;
  /** Human command error; `seed` makes it repeatable */
  scatter?: boolean;
  seed?: number;
  prev?: BullpenThrow | null;
  /** Recipe the setup was built from */
  baseRecipeId?: string | null;
  /** Graded release: replaces the plain command error (a best pitch goes exactly where it was meant to) */
  timing?: TimingResult | null;
}): BullpenThrow {
  const { input, profile, aimMode = 'aim_zone', disableSsw, scatter = false, seed = 1, prev = null } = params;
  const baseRecipeId = params.baseRecipeId ?? null;
  const timing = params.timing ?? null;
  const targetX = clamp(params.targetX, ...TARGET_BOUNDS.x);
  const targetZ = clamp(params.targetZ, ...TARGET_BOUNDS.z);
  let error = scatter ? launchError(input.grip, input.effort, seed) : undefined;
  let aimX = targetX;
  let aimZ = targetZ;
  if (timing) {
    const t = timingError(timing, input.grip, input.effort, input.lefty, seed);
    // on top of a missed timing, the hand still has its own scatter; a best pitch has none
    const human = scatter && timing.grade !== 'best' ? launchError(input.grip, input.effort, seed + 1) : { yawDeg: 0, pitchDeg: 0 };
    error = { yawDeg: t.yawDeg + human.yawDeg, pitchDeg: t.pitchDeg + human.pitchDeg };
    aimX += (HANG_SPOT[0] - targetX) * t.hang;
    aimZ += (HANG_SPOT[1] - targetZ) * t.hang;
  }
  const result = simulateBreakingPitch({
    input,
    profile,
    compareMode: aimMode,
    targetX: aimX,
    targetZ: aimZ,
    disableSsw,
    launchError: error,
  });

  const bounced = result.plateZ < BALL_RADIUS_M;
  const arrivalX = result.plateX;
  const arrivalZ = arrivalHeight(result.plateZ);
  return {
    n: (prev?.n ?? 0) + 1,
    timing,
    result,
    aimMode,
    targetX,
    targetZ,
    arrivalX,
    arrivalZ,
    bounced,
    callJa: bounced ? 'ワンバウンド' : result.isStrike ? 'ストライク' : 'ボール',
    courseJa: courseLabelJa(result.plateX, result.plateZ, input.lefty),
    missCm: Math.hypot(arrivalX - targetX, arrivalZ - targetZ) * 100,
    deltaKmh: prev && Math.round(result.release.kmh) - Math.round(prev.result.release.kmh),
    deltaSpreadCm: prev && Math.hypot(arrivalX - prev.arrivalX, arrivalZ - prev.arrivalZ) * 100,
    baseRecipeId,
    custom: baseRecipeId !== null && differsFromRecipe(input, baseRecipeId),
    gripJa: baseRecipeId === null ? null : gripNoteJa(input, baseRecipeId),
  };
}

/** Session history, newest first. */
export const addThrow = (throws: BullpenThrow[], next: BullpenThrow): BullpenThrow[] =>
  [next, ...throws].slice(0, MAX_THROWS);

// ---------------------------------------------------------------------------------------------------------------------
// The recipe a pitch was built from, and what the hand has changed since
// ---------------------------------------------------------------------------------------------------------------------

export const findRecipe = (id: string): PitchRecipePreset | undefined => PITCH_RECIPES.find((r) => r.id === id);

/** A recipe thrown by this pitcher: the arm slot and the throwing hand belong to the pitcher, not to the pitch. */
export function recipeInput(id: string, pitcher: Pick<PitcherInput, 'alpha' | 'lefty'>): PitcherInput | null {
  const r = findRecipe(id);
  return r ? { ...r.input, alpha: pitcher.alpha, lefty: pitcher.lefty } : null;
}

/** Whether the hand holds, turns or drives the ball unlike the recipe: grip, seam, twist, effort or grip pressure. */
export function differsFromRecipe(input: PitcherInput, id: string): boolean {
  const r = findRecipe(id)?.input;
  if (!r) return false;
  return r.psi !== input.psi || r.tau !== input.tau || r.seam !== input.seam || r.effort !== input.effort ||
    r.grip !== input.grip || resolveGripStyle(r) !== resolveGripStyle(input);
}

/** The recipe the hand holds exactly, whatever the slot and the hand. */
export const matchingRecipeId = (input: PitcherInput): string | undefined =>
  PITCH_RECIPES.find((r) => !differsFromRecipe(input, r.id))?.id;

/** Short name of the grip when it is not the recipe's own (浅め, 深め, スパイク, 挟み, OK, 3本), else null. */
export function gripNoteJa(input: PitcherInput, id: string): string | null {
  const r = findRecipe(id)?.input;
  const own = resolveGripStyle(input);
  return r && resolveGripStyle(r) !== own ? GRIP_STYLES[own].shortJa : null;
}

/** The customised pitch against its recipe, thrown from the same slot with the same hand at the same spot. */
export interface RecipeDelta {
  baseId: string;
  /** e.g. 'カーブ' */
  baseShortJa: string;
  /** compared as displayed, in whole km/h and rpm */
  deltaKmh: number;
  deltaRpm: number;
  /** arm side positive, like hbCm */
  deltaHbCm: number;
  deltaIvbCm: number;
}

export function recipeDelta(current: PitchSimulationResult, base: PitchSimulationResult, baseId: string): RecipeDelta {
  return {
    baseId,
    baseShortJa: findRecipe(baseId)?.shortJa ?? '',
    deltaKmh: Math.round(current.release.kmh) - Math.round(base.release.kmh),
    deltaRpm: Math.round(current.release.rpm) - Math.round(base.release.rpm),
    deltaHbCm: current.hbCm - base.hbCm,
    deltaIvbCm: current.ivbCm - base.ivbCm,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Break preview: the arrow on the plate that shows where the pitch goes before it is thrown
// ---------------------------------------------------------------------------------------------------------------------

/** Part of the plate's plane the bullpen lens always shows (Statcast m): the arrow is shortened to stay inside it. */
export const PREVIEW_BOX: Record<'x' | 'z', [number, number]> = {
  x: [TARGET_BOUNDS.x[0] - 0.13, TARGET_BOUNDS.x[1] + 0.13],
  z: [0.02, TARGET_BOUNDS.z[1] + 0.13],
};

type P2 = [number, number];

/**
 * Share of a four-seam's own rise a batter reads as hop. In コース狙い the arrow starts where the pitch would have gone
 * on a fastball line with this much less lift, so a four-seam shows a short climb into the mitt (more with a shallow
 * grip, less with a deep one) and every other pitch keeps its break against the four-seam.
 */
export const HOP_SHARE = 0.25;

/** Rise of the reference four-seam of 同じ投げ出し (same slot and hand), m. */
const riseCache = new Map<string, number>();
function fourSeamRiseM(input: PitcherInput, profile: PitcherBaseProfile | undefined, disableSsw = false): number {
  const key = [input.alpha, input.lefty, profile?.vmax, profile?.rpm0, disableSsw].join();
  let rise = riseCache.get(key);
  if (rise === undefined) {
    const ff: PitcherInput = { alpha: input.alpha, psi: 10, tau: 0, seam: 'four', effort: 1, grip: 0.7, lefty: input.lefty };
    rise = simulateBreakingPitch({ input: ff, profile, compareMode: 'same_launch', disableSsw }).ivbCm / 100;
    if (riseCache.size > 64) riseCache.clear();
    riseCache.set(key, rise);
  }
  return rise;
}

export interface BreakPreview {
  aimMode: CompareMode;
  /** Tail, bend (control point of a quadratic curve) and head of the arrow on the plate (Statcast x, z) */
  from: P2;
  bend: P2;
  to: P2;
  /**
   * Break the arrow shows, before any shortening (m, +x the catcher's right, +z up): against a four-seam launched the
   * same way from the same slot and hand; in コース狙い plus the hop (HOP_SHARE of that four-seam's rise).
   */
  dx: number;
  dz: number;
  /** Where the ball is caught: the end of the arrow in 同じ投げ出し, the mitt in コース狙い */
  landing: P2;
  /** The arrow was shortened to stay in view: its far end is not the real one */
  clipped: boolean;
}

/** Scale (0..1] that keeps `base + s * d` inside the box. */
function fit(base: P2, d: P2): number {
  let k = 1;
  ([['x', 0], ['z', 1]] as const).forEach(([axis, i]) => {
    const [lo, hi] = PREVIEW_BOX[axis];
    const end = base[i] + d[i];
    if (end < lo && d[i] < 0) k = Math.min(k, (lo - base[i]) / d[i]);
    if (end > hi && d[i] > 0) k = Math.min(k, (hi - base[i]) / d[i]);
  });
  return clamp(k, 0, 1);
}

/** Whether the quadratic curve from `a` pulled by `b` to `c` stays inside the preview box. */
function curveInView(a: P2, b: P2, c: P2): boolean {
  for (let i = 1; i < 16; i++) {
    const t = i / 16;
    const x = (1 - t) ** 2 * a[0] + 2 * t * (1 - t) * b[0] + t * t * c[0];
    const z = (1 - t) ** 2 * a[1] + 2 * t * (1 - t) * b[1] + t * t * c[1];
    if (x < PREVIEW_BOX.x[0] || x > PREVIEW_BOX.x[1] || z < PREVIEW_BOX.z[0] || z > PREVIEW_BOX.z[1]) return false;
  }
  return true;
}

/**
 * The curve between two points: it leaves the tail off the straight line and hooks into the head late, the way a
 * breaking ball holds its line and then goes. It bows upward (a vertical drop bows to the glove side), less where a
 * full bow would leave the view.
 */
export function previewBend(from: P2, to: P2, lefty: boolean): P2 {
  const cx = to[0] - from[0];
  const cz = to[1] - from[1];
  const len = Math.hypot(cx, cz);
  if (len < 1e-6) return [from[0], from[1]];
  let nx = -cz / len;
  let nz = cx / len;
  if (nz < 0 || (Math.abs(nz) < 1e-9 && nx * insideSign(lefty) > 0)) {
    nx = -nx;
    nz = -nz;
  }
  let bend: P2 = [from[0] + cx * 0.35, from[1] + cz * 0.35];
  for (const bow of [0.28, 0.2, 0.12, 0.06]) {
    const b: P2 = [from[0] + cx * 0.35 + nx * bow * len, from[1] + cz * 0.35 + nz * bow * len];
    if (curveInView(from, b, to)) {
      bend = b;
      break;
    }
  }
  return bend;
}

/**
 * Where the pitch on hand would go, drawn before it is thrown. Its break is measured exactly as 同じ投げ出し throws it:
 * against a four-seam launched the same way from the same arm slot and hand, so speed, spin, seam and grip all count.
 * - コース狙い: the arrow flows into the mitt from where the same launch would have gone without the break.
 * - 同じ投げ出し: the arrow flows from the mitt (a four-seam's arrival) to the predicted arrival.
 */
export function breakPreview(params: {
  input: PitcherInput;
  profile?: PitcherBaseProfile;
  aimMode: CompareMode;
  targetX: number;
  targetZ: number;
  disableSsw?: boolean;
}): BreakPreview {
  const { input, profile, aimMode, disableSsw } = params;
  const tx = clamp(params.targetX, ...TARGET_BOUNDS.x);
  const tz = clamp(params.targetZ, ...TARGET_BOUNDS.z);
  const r = simulateBreakingPitch({ input, profile, compareMode: 'same_launch', targetX: tx, targetZ: tz, disableSsw });
  const dx = r.plateX - tx;
  const dz = r.plateZ - tz + (aimMode === 'aim_zone' ? HOP_SHARE * fourSeamRiseM(input, profile, disableSsw) : 0);
  let from: P2;
  let to: P2;
  let landing: P2;
  let k: number;
  if (aimMode === 'same_launch') {
    landing = [r.plateX, arrivalHeight(r.plateZ)];
    const d: P2 = [landing[0] - tx, landing[1] - tz];
    k = fit([tx, tz], d);
    from = [tx, tz];
    to = k < 1 ? [tx + d[0] * k, tz + d[1] * k] : [landing[0], landing[1]];
  } else {
    landing = [tx, tz];
    k = fit([tx, tz], [-dx, -dz]);
    from = [tx - dx * k, tz - dz * k];
    to = [tx, tz];
  }
  return { aimMode, from, bend: previewBend(from, to, input.lefty), to, dx, dz, landing, clipped: k < 1 - 1e-9 };
}
