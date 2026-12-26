import { BALL_RADIUS_M, RESTITUTION, STRIKE_ZONE } from './physics';
import {
  simulateBreakingPitch,
  type CompareMode,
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
  const armSide = lefty ? x : -x;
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
}): BullpenThrow {
  const { input, profile, aimMode = 'aim_zone', disableSsw, scatter = false, seed = 1, prev = null } = params;
  const targetX = clamp(params.targetX, ...TARGET_BOUNDS.x);
  const targetZ = clamp(params.targetZ, ...TARGET_BOUNDS.z);
  const result = simulateBreakingPitch({
    input,
    profile,
    compareMode: aimMode,
    targetX,
    targetZ,
    disableSsw,
    launchError: scatter ? launchError(input.grip, input.effort, seed) : undefined,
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
  };
}

/** Session history, newest first. */
export const addThrow = (throws: BullpenThrow[], next: BullpenThrow): BullpenThrow[] =>
  [next, ...throws].slice(0, MAX_THROWS);
