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
export const TARGET_BOUNDS: Record<'x' | 'z', [number, number]> = { x: [-0.38, 0.38], z: [0.24, 1.3] };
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
    hintJa: 'ミットを動かして「投球」。変化を逆算してミットに投げ込む',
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

/** Milliseconds from the first move of the delivery to the release. */
export const WINDUP_MS = 1180;

export interface BullpenThrow {
  /** Number of the pitch within the session, from 1 */
  n: number;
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
  /** Who threw it, and whether the seam effect was off: what its path is drawn from afterwards */
  profile?: PitcherBaseProfile;
  disableSsw?: boolean;
  breakScale?: number;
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
  /** Multiplier on human command scatter (default 1; lower = tighter control) */
  scatterScale?: number;
  /** Career movement multiplier (default 1) */
  breakScale?: number;
  seed?: number;
  prev?: BullpenThrow | null;
  /** Recipe the setup was built from */
  baseRecipeId?: string | null;
}): BullpenThrow {
  const { input, profile, aimMode = 'aim_zone', disableSsw, scatter = false, scatterScale = 1, breakScale, seed = 1, prev = null } = params;
  const baseRecipeId = params.baseRecipeId ?? null;
  const targetX = clamp(params.targetX, ...TARGET_BOUNDS.x);
  const targetZ = clamp(params.targetZ, ...TARGET_BOUNDS.z);
  const rawErr = scatter ? launchError(input.grip, input.effort, seed) : undefined;
  const scale = clamp(scatterScale, 0.25, 2);
  const scaledErr = rawErr && scale !== 1
    ? { yawDeg: rawErr.yawDeg * scale, pitchDeg: rawErr.pitchDeg * scale }
    : rawErr;
  const result = simulateBreakingPitch({
    input,
    profile,
    compareMode: aimMode,
    targetX,
    targetZ,
    disableSsw,
    launchError: scaledErr,
    breakScale,
  });

  const bounced = result.plateZ < BALL_RADIUS_M;
  const arrivalX = result.plateX;
  const arrivalZ = arrivalHeight(result.plateZ);
  return {
    n: (prev?.n ?? 0) + 1,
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
    profile,
    disableSsw,
    ...(breakScale !== undefined ? { breakScale } : {}),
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

/** Whether the hand holds, turns or drives the ball unlike the recipe: grip, seam, its offset, twist, effort or pressure. */
export function differsFromRecipe(input: PitcherInput, id: string): boolean {
  const r = findRecipe(id)?.input;
  if (!r) return false;
  return r.psi !== input.psi || r.tau !== input.tau || r.seam !== input.seam || r.effort !== input.effort ||
    (r.seamMm ?? 0) !== (input.seamMm ?? 0) || (r.press ?? 0) !== (input.press ?? 0) ||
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
  x: [TARGET_BOUNDS.x[0] - 0.05, TARGET_BOUNDS.x[1] + 0.05],
  z: [TARGET_BOUNDS.z[0] - 0.015,TARGET_BOUNDS.z[1] + 0.01],
};

type P2 = [number, number];

/**
 * Four-seam has zero perceived break (no artificial upward hop); breaking balls are measured purely against it.
 */
export const HOP_SHARE = 0;
/**
 * Post-tunnel share of pitch break perceived across the strike zone in コース狙い and live batting (初動 → 終わり).
 * A breaking ball thrown at the zone holds the fastball tunnel early, and the pitcher compensates most of the
 * full-flight speed-difference gravity drop by releasing slightly higher — so only the late aerodynamic break
 * and late-flight drop read as sharp zone movement (matching ProSpi A & real batter perception).
 */
export const TUNNEL_BREAK = { x: 0.58, zAero: 0.44, zGrav: 0.22 } as const;

interface FastballRef {
  plateX: number;
  plateZ: number;
  ivbM: number;
  targetZ: number;
}
/** Reference standard four-seam of 同じ投げ出し (same slot and hand), so a standard four-seam has zero break. */
const refCache = new Map<string, FastballRef>();
function fourSeamRef(input: PitcherInput, profile: PitcherBaseProfile | undefined, disableSsw = false, breakScale = 1): FastballRef {
  const key = [input.alpha, input.lefty, profile?.vmax, profile?.rpm0, disableSsw, breakScale].join();
  let ref = refCache.get(key);
  if (!ref) {
    const ff: PitcherInput = { ...PITCH_RECIPES[0].input, alpha: input.alpha, lefty: input.lefty };
    const r = simulateBreakingPitch({ input: ff, profile, compareMode: 'same_launch', targetX: 0, targetZ: 0.78, disableSsw, breakScale });
    ref = { plateX: r.plateX, plateZ: r.plateZ, ivbM: r.ivbCm / 100, targetZ: 0.78 };
    if (refCache.size > 64) refCache.clear();
    refCache.set(key, ref);
  }
  return ref;
}

/**
 * Post-tunnel zone break vector (dx, dz in Statcast metres) for a pitch aimed into the zone:
 * separates real aerodynamic Magnus+SSW movement from speed-difference gravity drop relative to the standard
 * four-seam so four-seam shows zero break (no rise) and breaking balls break in true proportion.
 */
function perceivedZoneBreak(
  r: PitchSimulationResult,
  tx: number,
  tz: number,
  profile: PitcherBaseProfile | undefined,
  disableSsw: boolean | undefined,
  breakScale = 1,
): P2 {
  const ff = fourSeamRef(r.input, profile, disableSsw, breakScale);
  // Horizontal movement relative to standard four-seam (purely aerodynamic)
  const dxFull = (r.plateX - tx) - ff.plateX;
  // Vertical movement splits into aerodynamic lift diff vs four-seam + pure gravity diff from slower speed
  const dzAero = r.ivbCm / 100 - ff.ivbM;
  const dzFull = (r.plateZ - tz) - (ff.plateZ - ff.targetZ);
  const dzGrav = dzFull - dzAero;
  const dx = dxFull * TUNNEL_BREAK.x;
  const dz = (dzAero + HOP_SHARE * ff.ivbM) * TUNNEL_BREAK.zAero + dzGrav * TUNNEL_BREAK.zGrav;
  return [dx, dz];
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
  breakScale?: number;
}): BreakPreview {
  const { input, profile, aimMode, disableSsw, breakScale = 1 } = params;
  const tx = clamp(params.targetX, ...TARGET_BOUNDS.x);
  const tz = clamp(params.targetZ, ...TARGET_BOUNDS.z);
  const r = simulateBreakingPitch({ input, profile, compareMode: 'same_launch', targetX: tx, targetZ: tz, disableSsw, breakScale });
  let dx: number;
  let dz: number;
  let from: P2;
  let to: P2;
  let landing: P2;
  let k: number;
  if (aimMode === 'same_launch') {
    dx = r.plateX - tx;
    dz = r.plateZ - tz;
    landing = [r.plateX, arrivalHeight(r.plateZ)];
    const d: P2 = [landing[0] - tx, landing[1] - tz];
    k = fit([tx, tz], d);
    from = [tx, tz];
    to = k < 1 ? [tx + d[0] * k, tz + d[1] * k] : [landing[0], landing[1]];
  } else {
    [dx, dz] = perceivedZoneBreak(r, tx, tz, profile, disableSsw, breakScale);
    landing = [tx, tz];
    k = fit([tx, tz], [-dx, -dz]);
    from = [tx - dx * k, tz - dz * k];
    to = [tx, tz];
  }
  return { aimMode, from, bend: previewBend(from, to, input.lefty), to, dx, dz, landing, clipped: k < 1 - 1e-9 };
}

/**
 * ProSpi A-style in-flight strike-zone movement path: starts at the pitch's initial line (初動) right at release,
 * curves along the aerodynamic break, and finishes at the exact home-plate arrival (終わり).
 */
export interface ZoneBreakPath {
  /** Initial projected spot on the plate plane at release (初動) */
  start: P2;
  /** Quadratic Bezier control point giving the late-breaking curve */
  bend: P2;
  /** Exact final arrival spot at home plate (終わり) */
  end: P2;
  /** Displayed break span on the plate plane (m) */
  lengthM: number;
}

/** Break exponent: a real breaking ball holds its initial tunnel early and breaks sharply late. */
export const ZONE_BREAK_EXP = 1.85;

/** Builds the live strike-zone break curve (初動 → 終わり) for a thrown pitch. */
export function zoneBreakPath(
  pitch: Pick<BullpenThrow, 'result' | 'arrivalX' | 'arrivalZ' | 'profile' | 'disableSsw' | 'breakScale'>,
): ZoneBreakPath {
  const { profile, disableSsw, breakScale = 1 } = pitch;
  const end: P2 = [pitch.arrivalX, pitch.arrivalZ];
  const tx = clamp(end[0], ...TARGET_BOUNDS.x);
  const tz = clamp(end[1], ...TARGET_BOUNDS.z);
  const { input } = pitch.result;
  const r = simulateBreakingPitch({ input, profile, compareMode: 'same_launch', targetX: tx, targetZ: tz, disableSsw, breakScale });
  const [dx, dz] = perceivedZoneBreak(r, tx, tz, profile, disableSsw, breakScale);
  const k = fit(end, [-dx, -dz]);
  const start: P2 = [end[0] - dx * k, end[1] - dz * k];
  const bend = previewBend(start, end, input.lefty);
  return { start, bend, end, lengthM: Math.hypot(end[0] - start[0], end[1] - start[1]) };
}

/** Position of the live strike-zone ball marker at flight progress `w` (0 = release / 初動, 1 = plate / 終わり). */
export function sampleZoneBreak(path: ZoneBreakPath, w: number): P2 {
  const s = Math.pow(clamp(w, 0, 1), ZONE_BREAK_EXP);
  const u = 1 - s;
  return [
    u * u * path.start[0] + 2 * u * s * path.bend[0] + s * s * path.end[0],
    u * u * path.start[1] + 2 * u * s * path.bend[1] + s * s * path.end[1],
  ];
}
