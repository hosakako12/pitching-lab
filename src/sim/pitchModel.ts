import {
  DRAG_K,
  GRAVITY_MS2,
  MOUND_RUBBER_Y,
  STRIKE_ZONE,
  Y_DECISION,
  Y_PLATE,
  applyAngularError,
  simulateTrajectory,
  sampleAtY,
  v3Add,
  v3Cross,
  v3Dot,
  v3Len,
  v3Norm,
  v3Scale,
} from './physics';
import { clamp } from './rng';
import type { TrajectoryPoint, V3 } from './types';

export type SeamGripId =
  | 'four'
  | 'two'
  | 'index'
  | 'middle'
  | 'slider'
  | 'split'
  | 'change';

/** The pure placements of the seams under the fingers ('split' / 'change' are legacy aliases of a grip style). */
export type SeamOrientationId = Exclude<SeamGripId, 'split' | 'change'>;

export type GripStyleId = 'standard' | 'shallow' | 'deep' | 'spike' | 'split' | 'circle' | 'threeFinger';

export interface SeamGripSpec {
  id: SeamGripId;
  nameJa: string;
  shortJa: string;
  fingerNoteJa: string;
  sswHintJa: string;
  kv: number;
  ks: number;
  s: number;
  dir: number;   // SSW force angle phi in pitcher view (0=up, 90=arm-side, 180=down, 270=glove-side)
  pc: number;    // Optimal psi center for SSW
  pw: number;    // Gaussian width of psi for SSW
  color: string;
}

export const SEAM_GRIPS: Record<SeamGripId, SeamGripSpec> = {
  four: {
    id: 'four',
    nameJa: '4シーム横掛け',
    shortJa: '4シーム',
    fingerNoteJa: '縫い目を横切るように、指を直角に掛ける',
    sswHintJa: '対称な縫い目で純粋なマグヌス変化',
    kv: 1.0,
    ks: 1.0,
    s: 0.0,
    dir: 0,
    pc: 0,
    pw: 30,
    color: '#ef4444',
  },
  two: {
    id: 'two',
    nameJa: '2シーム縦掛け',
    shortJa: '2シーム',
    fingerNoteJa: '狭い2本の縫い目に沿って指を置く',
    sswHintJa: '利き腕側・やや下へ軽いSSW',
    kv: 0.99,
    ks: 0.96,
    s: 0.34,
    dir: 130,
    pc: -15,
    pw: 35,
    color: '#fb923c',
  },
  index: {
    id: 'index',
    nameJa: '人差し指シーム（SSW）',
    shortJa: '人差し指',
    fingerNoteJa: '縫い目を人差し指側に寄せて非対称を作る',
    sswHintJa: '利き腕側＋下向きへ強いSSW発生',
    kv: 0.985,
    ks: 0.94,
    s: 0.52,
    dir: 130,
    pc: -15,
    pw: 35,
    color: '#f97316',
  },
  middle: {
    id: 'middle',
    nameJa: '中指シーム（SSW）',
    shortJa: '中指',
    fingerNoteJa: '縫い目の角を中指に掛け、側面を強く弾く',
    sswHintJa: 'グラブ側へ大きく滑る強いSSW',
    kv: 1.0,
    ks: 1.02,
    s: 0.58,
    dir: 288,
    pc: 112,
    pw: 26,
    color: '#06b6d4',
  },
  slider: {
    id: 'slider',
    nameJa: 'カット・スライダー掛け',
    shortJa: '外寄せ',
    fingerNoteJa: 'ボールの外側の縫い目に指を寄せて切る',
    sswHintJa: '縫い目の引っ掛かりでジャイロ・横回転を安定',
    kv: 1.0,
    ks: 1.02,
    s: 0.0,
    dir: 0,
    pc: 90,
    pw: 30,
    color: '#eab308',
  },
  split: {
    id: 'split',
    nameJa: '深く挟む（スプリット）',
    shortJa: 'スプリット',
    fingerNoteJa: '2本指でボールを深く挟み込み回転を殺す',
    sswHintJa: '低回転＋下向きのSSWでホーム手前から急落',
    kv: 0.95,
    ks: 0.50,
    s: 0.58,
    dir: 180,
    pc: -35,
    pw: 35,
    color: '#a855f7',
  },
  change: {
    id: 'change',
    nameJa: '5本包み（チェンジ）',
    shortJa: 'チェンジアップ',
    fingerNoteJa: '中指・薬指を中心に手のひら側で包んで抜く',
    sswHintJa: '減速しながら利き腕側・下へSSWで逃げる',
    kv: 0.90,
    ks: 0.80,
    s: 0.50,
    dir: 130,
    pc: -20,
    pw: 35,
    color: '#22c55e',
  },
};

/** The five placements offered in the UI: each one combines with every grip style. */
export const SEAM_ORIENTATION_LIST: SeamGripSpec[] = [
  SEAM_GRIPS.four,
  SEAM_GRIPS.two,
  SEAM_GRIPS.index,
  SEAM_GRIPS.slider,
  SEAM_GRIPS.middle,
];

export const SEAM_GRIP_LIST: SeamGripSpec[] = [...SEAM_ORIENTATION_LIST, SEAM_GRIPS.split, SEAM_GRIPS.change];

export interface GripStyleSpec {
  id: GripStyleId;
  nameJa: string;
  shortJa: string;
  /** Where the fingers go */
  fingerNoteJa: string;
  /** What that does to the pitch */
  effectJa: string;
  /** Velocity and spin retention against the two-finger grip */
  kv: number;
  ks: number;
  /** Extra spin lost when the ball is held too loosely (1 = two-finger grip) */
  slip: number;
  /** Natural tilt of the spin axis toward the arm side (deg) */
  tilt: number;
  /** Share of velocity lost by a full supination: a spiked finger lets the hand stay behind the ball longer */
  cutLoss: number;
  /** Seam-shifted wake of the arm-side seams (two / index): strength, and how far it turns downward (deg) */
  wake: number;
  wakeDown: number;
}

export const GRIP_STYLES: Record<GripStyleId, GripStyleSpec> = {
  standard: {
    id: 'standard', nameJa: '標準の2本指', shortJa: '標準',
    fingerNoteJa: '人差し指と中指を上、親指を真下に添える',
    effectJa: '回転と球速の基準になる握り',
    kv: 1.0, ks: 1.0, slip: 1, tilt: 0, cutLoss: 0.20, wake: 1, wakeDown: 0,
  },
  shallow: {
    id: 'shallow', nameJa: '浅め・指先', shortJa: '浅め',
    fingerNoteJa: '指先の腹だけで浅く持つ',
    effectJa: '回転 +6%。握力が緩むと抜けやすい',
    kv: 1.0, ks: 1.06, slip: 1.25, tilt: 0, cutLoss: 0.20, wake: 1, wakeDown: 0,
  },
  deep: {
    id: 'deep', nameJa: '深め・奥', shortJa: '深め',
    fingerNoteJa: '手のひら側へ深く入れて包む',
    effectJa: '回転 −10%。少し沈む重い球',
    kv: 0.975, ks: 0.90, slip: 0.9, tilt: 4, cutLoss: 0.20, wake: 1, wakeDown: 6,
  },
  spike: {
    id: 'spike', nameJa: 'スパイク', shortJa: 'スパイク',
    fingerNoteJa: '人差し指を折って立て、中指だけで切る',
    effectJa: '回転 +5%。曲がりが鋭く球速も落ちにくい',
    kv: 0.99, ks: 1.05, slip: 1.1, tilt: 0, cutLoss: 0.17, wake: 0.9, wakeDown: 0,
  },
  split: {
    id: 'split', nameJa: '挟み', shortJa: '挟み',
    fingerNoteJa: '2本指を広げてボールを挟む',
    effectJa: '回転 −48%。2シーム系の縫い目でさらに落ちる',
    kv: 0.95, ks: 0.52, slip: 0.8, tilt: 0, cutLoss: 0.20, wake: 1.6, wakeDown: 45,
  },
  circle: {
    id: 'circle', nameJa: 'OK握り', shortJa: 'OK',
    fingerNoteJa: '親指と人差し指で輪を作り、中指と薬指で運ぶ',
    effectJa: '球速 −10%。利き腕側へ逃げて沈む',
    kv: 0.90, ks: 0.80, slip: 0.8, tilt: 6, cutLoss: 0.20, wake: 1.4, wakeDown: 8,
  },
  threeFinger: {
    id: 'threeFinger', nameJa: '3本包み', shortJa: '3本',
    fingerNoteJa: '人差し指・中指・薬指の3本を上に並べる',
    effectJa: '球速 −12%・回転 −28%。力を抜いて沈める',
    kv: 0.88, ks: 0.72, slip: 0.8, tilt: 2, cutLoss: 0.20, wake: 1.2, wakeDown: 15,
  },
};

export const GRIP_STYLE_LIST: GripStyleSpec[] = [
  GRIP_STYLES.standard,
  GRIP_STYLES.shallow,
  GRIP_STYLES.deep,
  GRIP_STYLES.spike,
  GRIP_STYLES.split,
  GRIP_STYLES.circle,
  GRIP_STYLES.threeFinger,
];

/** Grip style of an input; older inputs carry it inside the seam id. */
export function resolveGripStyle(input: { seam: SeamGripId; gripStyle?: GripStyleId }): GripStyleId {
  return input.gripStyle ?? (input.seam === 'split' ? 'split' : input.seam === 'change' ? 'circle' : 'standard');
}

/** Pure seam placement of an input: the legacy split / change grips hold the ball along two seams. */
export function resolveSeam(seam: SeamGripId): SeamOrientationId {
  return seam === 'split' || seam === 'change' ? 'two' : seam;
}

/** What a hand can do at full speed. Everything outside is clamped. */
export const INPUT_LIMITS: Record<'alpha' | 'psi' | 'tau' | 'effort' | 'grip', [number, number]> = {
  alpha: [-25, 75],
  psi: [-32, 138],
  tau: [-32, 32],
  effort: [0.6, 1],
  grip: [0, 1],
};

/** The two fine levers of a fingertip. Zero, like a missing value, is the plain grip. */
export const FINE_LIMITS: Record<'seamMm' | 'press', [number, number]> = { seamMm: [-6, 6], press: [-1, 1] };

export interface PitcherInput {
  /** Arm angle in degrees: -25 (submarine) .. 0 (sidearm) .. 40 (3/4) .. 75 (overhand) */
  alpha: number;
  /** Finger / forearm twist psi in degrees: -32 (pronated) .. 0 (pure backspin) .. 90 (gyro) .. 138 (curve) */
  psi: number;
  /** Wrist tilt tau in degrees: -32 (wrist upright) .. 32 (wrist laid back) */
  tau: number;
  /** Seam placement under the fingers */
  seam: SeamGripId;
  /** How the hand holds the ball; derived from the seam when omitted */
  gripStyle?: GripStyleId;
  /** Arm swing effort: 0.60 .. 1.00 */
  effort: number;
  /** Grip pressure: 0.00 (loose/slip) .. 0.65-0.75 (optimal snap) .. 1.00 (death grip) */
  grip: number;
  /** Handedness */
  lefty: boolean;
  /** Fingers slid across the seam (mm) from the preset placement: + toward the middle finger's side. Absent = 0 */
  seamMm?: number;
  /** Share of the load between the two leading fingers: -1 (index side, 70:30) .. +1 (middle side, 30:70). Absent = 0 */
  press?: number;
}

export interface PitcherBaseProfile {
  vmax: number; // Base max fastball km/h (default 150)
  rpm0: number; // Base 4-seam RPM at vmax (default 2300)
}

export const DEFAULT_PROFILE: PitcherBaseProfile = {
  vmax: 150,
  rpm0: 2300,
};

export type CompareMode = 'same_launch' | 'aim_zone';

export interface ReleaseResult {
  kmh: number;
  rpm: number;
  /** Unit spin axis in pitcher-view local frame (x=pitcher right, y=toward plate, z=up) */
  axisLocal: V3;
  /** Spin efficiency |cos(psi)| in 0..1 */
  eff: number;
  /** Clock tilt in 0..12 hours (display only; 0 renders as 12:00) */
  clockHours: number;
  clockText: string;
  isGyro: boolean;
  /** SSW normalized intensity 0..1 */
  ssw: number;
  /** SSW force unit vector in pitcher-view local frame */
  sswDirLocal: V3;
  /** Release position in Statcast world coordinates (m) */
  posWorld: V3;
  /** Pitch angle offset from grip pressure (deg): +high slip, -low pull */
  dPitchDeg: number;
  /** Grip state classification */
  gripZone: 'loose' | 'optimal' | 'tight';
  /** Raw arm-slot base tilt phiArm (deg) */
  phiArmDeg: number;
  /** Grip velocity/spin retention multipliers */
  hv: number;
  hr: number;
}

export interface PitchSimulationResult {
  input: PitcherInput;
  release: ReleaseResult;
  pitchLabelJa: string;
  pitchColor: string;
  /** Full trajectory (Gravity + Drag + Magnus + SSW) */
  trajectory: TrajectoryPoint[];
  /** Magnus-only trajectory (SSW = 0) for exact SSW vs Magnus breakdown */
  magnusOnlyTrajectory: TrajectoryPoint[];
  /** No-spin ghost trajectory (same launch speed & direction, Magnus = 0, SSW = 0) */
  noSpinTrajectory: TrajectoryPoint[];
  /** World-space spin vector omega (rad/s) */
  omegaWorld: V3;
  /** World-space instantaneous aerodynamic force vectors at release (m/s^2) for 3D ball arrows */
  magnusAccelLocal: V3;
  sswAccelLocal: V3;
  netAccelLocal: V3;
  /** Metrics at home plate */
  ivbCm: number;
  hbCm: number;               // Positive = arm-side for current handedness (right for RHP, left for LHP)
  hbCatcherCm: number;        // Positive = catcher's right (+x in world)
  ivbMagnusCm: number;
  hbMagnusCm: number;
  ivbSswCm: number;
  hbSswCm: number;
  vaaDeg: number;
  flightTimeMs: number;
  plateX: number;             // Catcher-view X (m)
  plateZ: number;             // Height Z (m)
  ghostPlateX: number;
  ghostPlateZ: number;
  isStrike: boolean;
  /** One-line Japanese causal insight */
  insightJa: string;
  /** Optional tunnel comparison vs reference pitch */
  tunnel?: {
    dTunnelCm: number;
    dPlateCm: number;
    timeDiffMs: number;
    score: number;
    decisionPointCurr: V3;
    decisionPointRef: V3;
  };
}

const RAD = Math.PI / 180;
/** Force coefficient of the seam-shifted wake: up to about 11 cm at the plate, the size seen in Statcast data */
export const SSW_COEFF = 0.07;
/** Lift trim on the fit in physics.ts: a 150 km/h, 2300 rpm four-seam moves about 46 cm in total, a typical MLB value. */
export const LIFT = 0.94;

const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Identity up to `max - soft`, then eases into `max` without ever passing it. */
const ceiling = (x: number, max: number, soft: number) => {
  const knee = max - soft;
  return x <= knee ? x : knee + soft * Math.tanh((x - knee) / soft);
};

/** Tilt of the backspin axis that comes with the arm slot (deg): 72 -> 13, 40 -> 25, 0 -> 55, -22 -> 78. */
export function armSlotTilt(alpha: number): number {
  const L = 90 - alpha;
  return 10.5 + 0.045 * L + 0.005 * L * L;
}

/**
 * Tilt of the spin axis (deg). An arm that is already low cannot lay the ball over past horizontal, so pronated and
 * straight pitches saturate below 88 deg. Cutting off the outer edge (psi ~ 68) stands the axis up past 12:00,
 * cutting round the side of the ball (psi ~ 110) lays it back.
 */
function spinTilt(phiArm: number, tau: number, psi: number, bias: number): number {
  const behind = 1 - smooth(45, 90, psi);
  const outerEdge = -10 * Math.exp(-(((psi - 68) / 16) ** 2));
  const roundSide = 24 * Math.exp(-(((psi - 108) / 15) ** 2));
  return ceiling(phiArm + tau + bias * behind + outerEdge + roundSide, 88 + 16 * (1 - behind), 18);
}

export function formatClockHours(clockHours: number): string {
  const norm = ((clockHours % 12) + 12) % 12;
  const totalMin = Math.round(norm * 60) % 720;
  let h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) h = 12;
  return `${h}:${m.toString().padStart(2, '0')}`;
}

/** Lift coefficient of the spin across the flight (the fit in physics.ts). */
function spinLift(rpmAcross: number, kmh: number): number {
  const S = (0.0369 * ((rpmAcross * 2 * Math.PI) / 60)) / (kmh / 3.6);
  return (LIFT * 1.04 * S) / (0.583 + 2.333 * S);
}

/** What is left of a push `d` (cm) on a pitch that already moves `now` (cm): the last 4 cm before `max` give way. */
function room(now: number, d: number, max: number): number {
  const total = now + d;
  if (total * d <= 0 || Math.abs(total) <= max - 4) return d;
  const held = (x: number) => ceiling(Math.max(0, x * Math.sign(d)), max, 4);
  return Math.sign(d) * (held(total) - held(now)) + (now * d < 0 ? -now : 0);
}

/** Strongest wake a seam can make (share of SSW_COEFF): about 11 cm at the plate. */
const MAX_WAKE = 0.62;
/** Wake one millimetre of offset adds: about 1 cm at the plate. */
const WAKE_PER_MM = 0.062;
/**
 * Where an offset pushes the wake (deg). Symmetric seams get one of their own: + arm side, - glove side. A seam that
 * already makes a wake has it turned: along the two seams it grows and turns, on one fingertip it mostly turns.
 */
const OFFSET_DIR: Record<SeamOrientationId, { own: number } | { turn: number }> = {
  four: { own: 110 }, slider: { own: 110 }, two: { turn: 60 }, index: { turn: 75 }, middle: { turn: 75 },
};
/** What finger pressure does at its end stop: tilt of the axis, twist round the side of the ball (deg), hold on the seam. */
const PRESS = { tilt: 8, twist: 4, wake: 0.15 };
/** Side movement (cm) that a force coefficient of 1 makes on the way to the plate. */
const CM_PER_COEFF = 250;

/** Finger pressure as the ball feels it: a spiked index finger has no pad on the ball to press with. */
export const activePress = (input: PitcherInput): number =>
  input.press && resolveGripStyle(input) !== 'spike' ? clamp(input.press, ...FINE_LIMITS.press) : 0;

/** 0..1: how far the fingers cut round the side of the ball instead of ripping down behind it or over its top. */
const roundShare = (psi: number) => smooth(40, 64, psi) * (1 - smooth(114, 126, psi));

/**
 * Pure continuous mapping from the 5 intuitive pitcher sensation inputs -> physical release conditions.
 * No pitch-type branching: psi continuously rotates backspin (0°) -> gyro (90°) -> topspin (128°+).
 */
export function toRelease(
  input: PitcherInput,
  profile: PitcherBaseProfile = DEFAULT_PROFILE,
): ReleaseResult {
  const alpha = clamp(input.alpha, ...INPUT_LIMITS.alpha);
  const psi = clamp(input.psi, ...INPUT_LIMITS.psi);
  const tau = clamp(input.tau, ...INPUT_LIMITS.tau);
  const effort = clamp(input.effort, ...INPUT_LIMITS.effort);
  const grip = clamp(input.grip, ...INPUT_LIMITS.grip);

  const style = GRIP_STYLES[resolveGripStyle(input)];
  const g = SEAM_GRIPS[resolveSeam(input.seam)];

  const phiArm = armSlotTilt(alpha);
  const press = activePress(input);
  const seamMm = input.seamMm ? clamp(input.seamMm, ...FINE_LIMITS.seamMm) : 0;
  // the finger that presses harder leads the spin: the middle finger stands the axis up, the index finger lays it over.
  // Round the side of the ball it changes how far the fingers get round instead.
  const round = press ? roundShare(psi) : 0;
  const phiBase = spinTilt(phiArm, tau - PRESS.tilt * press * (1 - round), psi, style.tilt);
  const psiSpin = psi + PRESS.twist * press * round;

  // Arm swing effort (60% feel -> ~85% speed)
  const P = 1 - 0.375 * (1 - effort);

  // Grip pressure: flat sweet spot in [0.65, 0.75], smooth C1 roll-off on both sides
  const lo = Math.pow(clamp((0.65 - grip) / 0.65, 0, 1), 1.5);
  const hi = Math.pow(clamp((grip - 0.75) / 0.25, 0, 1), 2);
  const Hv = 1 - 0.10 * lo - 0.05 * hi;
  const Hr = 1 - 0.45 * style.slip * lo - 0.15 * hi;

  // Twist: turning the hand costs speed on both sides (3% at full pronation); cutting adds spin until the forearm
  // runs out of supination, tapering over the top into a realistic pro curveball spin rate
  const q = Math.pow(Math.sin((psi * RAD) / 2), 2);
  const Kv = 1 - (psi > 0 ? style.cutLoss : 0.39) * q;
  const Kr = psi > 0 ? (1 + 0.14 * q) * (1 - 0.27 * smooth(116, 140, psi)) : 1 - 0.5 * q;
  // Posture: a tilted wrist and a low slot both transfer a little less spin
  const Kp = (1 - 0.06 * (tau / 32) ** 2) * (1 - 0.09 * (phiArm / 80) ** 2);

  const kmh = profile.vmax * P * g.kv * style.kv * Kv * Hv;
  const rpm = profile.rpm0 * P * g.ks * style.ks * Kr * Kp * Hr;

  // Singularity-free unit spin axis in pitcher-view local frame (x=pitcher right, y=forward, z=up)
  const c = Math.cos(psiSpin * RAD);
  const s = Math.sin(psiSpin * RAD);
  const f = phiBase * RAD;
  let axisLocal: V3 = [c * Math.cos(f), s, -c * Math.sin(f)];

  // SSW intensity & direction: the wake turns with the arm slot; some grips strengthen it and point it down
  const armSide = g.dir === 130;
  const window = Math.exp(-Math.pow((psi - g.pc) / g.pw, 2));
  let ssw = Math.min(MAX_WAKE, g.s * (armSide ? style.wake : 1)) * window;
  const fs = (g.dir + (armSide ? style.wakeDown + 0.6 * (phiArm - 25) : 0.3 * (phiArm - 25))) * RAD;
  let sswDirLocal: V3 = [Math.sin(fs), 0, Math.cos(fs)];
  if (press && (g.id === 'index' || g.id === 'middle')) {
    // the seam bites when its own finger presses
    ssw = Math.min(MAX_WAKE, ssw * (1 + PRESS.wake * (g.id === 'middle' ? press : -press)));
  }
  if (seamMm) {
    const push = OFFSET_DIR[g.id as SeamOrientationId];
    const m = 'own' in push ? (push.own + 0.3 * (phiArm - 25)) * RAD : fs + push.turn * RAD;
    const k = seamMm * WAKE_PER_MM * (0.6 + 0.4 * window);
    // a pitch only moves so far: what the offset adds to the plain grip fades out as the movement gets there
    const lift = CM_PER_COEFF * spinLift(rpm * Math.abs(c), kmh) * Math.sign(c);
    const cm = CM_PER_COEFF * SSW_COEFF;
    const [x0, z0] = [ssw * sswDirLocal[0], ssw * sswDirLocal[2]];
    const dz = cm * k * Math.cos(m);
    const x = x0 + room(lift * Math.sin(f) + cm * x0, cm * k * Math.sin(m), 48) / cm;
    const z = z0 + (dz > 0 ? room(lift * Math.cos(f) + cm * z0, dz, 47) : dz) / cm;
    const w = Math.hypot(x, z);
    ssw = Math.min(MAX_WAKE, w);
    if (w > 1e-9) sswDirLocal = [x / w, 0, z / w];
  }

  // Release position (pitcher-view x=right, ext=1.85m, z=height)
  const a = alpha * RAD;
  let xPitcher = 0.15 + 0.75 * Math.cos(a);
  const extM = 1.85;
  const zWorld = 1.35 + 0.75 * Math.sin(a);
  const dPitchDeg = 2.5 * lo - 1.0 * hi;

  // Left-handed exact mirror (axis is a pseudovector: flip y & z, keep x!)
  if (input.lefty) {
    xPitcher = -xPitcher;
    sswDirLocal = [-sswDirLocal[0], 0, sswDirLocal[2]];
    axisLocal = [axisLocal[0], -axisLocal[1], -axisLocal[2]];
  }

  // Convert pitcher-view release position to Statcast world coordinates (+x = catcher right = -xPitcher)
  const posWorld: V3 = [-xPitcher, MOUND_RUBBER_Y - extM, zWorld];

  const eff = Math.abs(c);
  const phi = (((phiBase + (c < 0 ? 180 : 0)) % 360) + 360) % 360;
  const clockHours = ((input.lefty ? 360 - phi : phi) / 30) % 12;
  const isGyro = eff < 0.15;

  const gripZone: 'loose' | 'optimal' | 'tight' =
    grip < 0.65 ? 'loose' : grip > 0.75 ? 'tight' : 'optimal';

  return {
    kmh,
    rpm,
    axisLocal,
    eff,
    clockHours,
    clockText: isGyro ? 'ジャイロ' : formatClockHours(clockHours),
    isGyro,
    ssw,
    sswDirLocal,
    posWorld,
    dPitchDeg,
    gripZone,
    phiArmDeg: phiArm,
    hv: Hv,
    hr: Hr,
  };
}

/**
 * Build orthonormal pitcher-view local basis aligned with launch velocity direction vHat:
 * eY = vHat (forward toward plate)
 * eX = pitcher's right perpendicular to eY
 * eZ = up perpendicular to eY and eX
 */
function localToWorldVector(local: V3, vHat: V3): V3 {
  const worldUp: V3 = [0, 0, 1];
  // eY = vHat (approx [0, -1, 0])
  // vHat x worldUp = [0, -1, 0] x [0, 0, 1] = [-1, 0, 0] = pitcher's RIGHT!
  const eX = v3Norm(v3Cross(vHat, worldUp));
  const eZ = v3Norm(v3Cross(eX, vHat));
  return [
    local[0] * eX[0] + local[1] * vHat[0] + local[2] * eZ[0],
    local[0] * eX[1] + local[1] * vHat[1] + local[2] * eZ[1],
    local[0] * eX[2] + local[1] * vHat[2] + local[2] * eZ[2],
  ];
}

/**
 * Solve the nominal launch direction (yaw/pitch) for a given release setup to hit (targetX, targetZ).
 */
function solveAimDirection(params: {
  p0: V3;
  speedMs: number;
  omegaMag: number;
  axisLocal: V3;
  Cs: number;
  sswDirLocal: V3;
  targetX: number;
  targetZ: number;
  lift?: number;
}): V3 {
  const { p0, speedMs, omegaMag, axisLocal, Cs, sswDirLocal, targetX, targetZ, lift = LIFT } = params;
  const distY = p0[1] - Y_PLATE;
  const approxT = distY / Math.max(10, speedMs);

  let aimX = targetX;
  let aimZ = targetZ + 0.5 * GRAVITY_MS2 * approxT * approxT * 0.7;
  let vDir: V3 = [0, -1, 0];

  for (let i = 0; i < 5; i++) {
    vDir = v3Norm([aimX - p0[0], Y_PLATE - p0[1], aimZ - p0[2]]);
    const v0 = v3Scale(vDir, speedMs);
    const omegaWorld = v3Scale(localToWorldVector(axisLocal, vDir), omegaMag);
    const sswWorld = localToWorldVector(sswDirLocal, vDir);
    const path = simulateTrajectory(
      p0,
      v0,
      omegaWorld,
      { K: DRAG_K, Cs, n: sswWorld, spinOn: true, lift },
      0.004,
    );
    const atPlate = sampleAtY(path, Y_PLATE);
    const errX = targetX - atPlate.p[0];
    const errZ = targetZ - atPlate.p[2];
    if (Math.hypot(errX, errZ) < 0.0015) break;
    aimX += errX * 0.92;
    aimZ += errZ * 0.92;
  }
  return vDir;
}

/**
 * Auto-classify the pitch shape into an intuitive Japanese pitch name + color.
 */
export function classifyPitch(
  input: PitcherInput,
  ivbCm: number,
  hbArmSideCm: number,
  kmh: number,
  eff: number,
): { labelJa: string; color: string } {
  const style = resolveGripStyle(input);
  if (style === 'split' && input.psi < 45 && ivbCm < 24) {
    return { labelJa: 'スプリット', color: '#a855f7' };
  }
  if (
    (style === 'circle' || style === 'threeFinger' || (style === 'spike' && input.psi < 0 && kmh < 138)) &&
    input.psi < 45 &&
    kmh < 142
  ) {
    return { labelJa: 'チェンジアップ', color: '#22c55e' };
  }
  if (ivbCm <= -18) {
    if (style === 'spike') return { labelJa: 'ナックルカーブ', color: '#6366f1' };
    return { labelJa: hbArmSideCm < -28 ? 'スラーブ / カーブ' : 'カーブ', color: '#3b82f6' };
  }
  if (hbArmSideCm <= -28 && ivbCm > -18 && ivbCm < 15) {
    return { labelJa: 'スイーパー', color: '#06b6d4' };
  }
  if (eff < 0.28 && hbArmSideCm <= 4 && ivbCm < 15) {
    return { labelJa: 'ジャイロスライダー', color: '#eab308' };
  }
  if (hbArmSideCm < -4 && ivbCm >= 12) {
    return { labelJa: 'カットボール', color: '#f59e0b' };
  }
  // a low slot runs on its own: with crossed seams and a straight wrist it is still a four-seam
  if (input.seam === 'four' && Math.abs(input.psi) <= 15 && Math.abs(input.tau) <= 12 && kmh >= 136) {
    return { labelJa: '4シーム', color: '#ef4444' };
  }
  if (hbArmSideCm >= 28 && ivbCm < 32) {
    return { labelJa: 'シンカー / 2シーム', color: '#f97316' };
  }
  if (ivbCm >= 30 && kmh >= 136) {
    return { labelJa: '4シーム', color: '#ef4444' };
  }
  if (hbArmSideCm <= -8 && ivbCm < 12) {
    return { labelJa: 'スライダー', color: '#eab308' };
  }
  return { labelJa: 'カスタム変化球', color: '#38bdf8' };
}

/**
 * Generate a crisp 1-line Japanese explanation of *why* this pitch moves the way it does.
 */
function buildCausalInsight(params: {
  input: PitcherInput;
  release: ReleaseResult;
  ivbCm: number;
  hbCm: number;
  ivbSswCm: number;
  hbSswCm: number;
}): string {
  const { input, release, ivbCm, hbCm, ivbSswCm, hbSswCm } = params;
  const sswTotal = Math.hypot(ivbSswCm, hbSswCm);

  if (release.gripZone === 'tight') {
    const loss = Math.round((1 - release.hr) * 100);
    return `握りが強すぎて力み発生（回転-${loss}%・低めに引っかけ傾向）。適正帯(65〜75%)へ緩めよう`;
  }
  if (release.gripZone === 'loose' && !['split', 'circle', 'threeFinger'].includes(resolveGripStyle(input))) {
    const loss = Math.round((1 - release.hr) * 100);
    return `握りが緩く指から抜けています（回転-${loss}%・高めへ抜けて落ちやすい）`;
  }
  if (release.isGyro) {
    return `回転軸が進行方向を向いたジャイロ回転（効率${Math.round(release.eff * 100)}%）：マグヌス力が小さく直球軌道から鋭く落ちます`;
  }
  if (sswTotal >= 7.5) {
    const dirJa =
      Math.abs(hbSswCm) > Math.abs(ivbSswCm)
        ? hbSswCm > 0
          ? '利き腕側'
          : 'グラブ側'
        : ivbSswCm > 0 ? '上方向' : '下方向';
    return `縫い目の段差(SSW)が空気を曲げ、回転に加えて${dirJa}へ約${Math.round(sswTotal)}cmの追加変化を発生`;
  }
  if (ivbCm <= -20) {
    return `トップスピン成分(${Math.round(release.eff * 100)}%)が下向きマグヌス力を生み、重力以上に急降下します`;
  }
  if (ivbCm >= 38) {
    return `高効率バックスピン(${Math.round(release.eff * 100)}%)の上向きマグヌス力が落下を抑え、沈みにくく伸びがあります`;
  }
  if (input.alpha <= 5) {
    return `低い腕の角度(${Math.round(input.alpha)}°)が回転軸を横に寝かせ、横変化(HB ${hbCm >= 0 ? '+' : ''}${Math.round(hbCm)}cm)が強調されます`;
  }
  return `腕の角度(${Math.round(input.alpha)}°)＋手首切り(${Math.round(input.psi)}°)により、時計軸${release.clockText}方向へ曲がります`;
}

/** Launch direction of the last reference four-seam: it only depends on slot, hand, profile and target. */
let refAim: { key: string; dir: V3 } | null = null;

/**
 * Full pitch simulation from PitcherInput!
 * Supports both:
 * - 'same_launch': Launch direction is calibrated for a standard 4-seam from the same arm slot (so switching wrist/seam/grip shows raw movement difference directly!)
 * - 'aim_zone': Re-solves launch angle so the pitch lands right at (targetX, targetZ).
 */
export function simulateBreakingPitch(params: {
  input: PitcherInput;
  profile?: PitcherBaseProfile;
  compareMode?: CompareMode;
  targetX?: number;
  targetZ?: number;
  disableSsw?: boolean;
  referencePitch?: PitchSimulationResult;
  /** Human error on top of the intended launch direction (+yaw = catcher's right, +pitch = up) */
  launchError?: { yawDeg: number; pitchDeg: number };
  /** Career movement scale (default 1 = pure lab physics; <1 reduces Magnus + SSW break proportionally for rookies) */
  breakScale?: number;
}): PitchSimulationResult {
  const {
    input,
    profile = DEFAULT_PROFILE,
    compareMode = 'same_launch',
    targetX = 0,
    targetZ = 0.78,
    disableSsw = false,
    referencePitch,
    launchError,
    breakScale = 1,
  } = params;

  const bs = Number.isFinite(breakScale) ? clamp(breakScale, 0.25, 1.5) : 1;
  const activeLift = bs === 1 ? LIFT : LIFT * bs;

  const release = toRelease(input, profile);
  const speedMs = release.kmh / 3.6;
  const omegaMag = (release.rpm * 2 * Math.PI) / 60;
  const activeCs = disableSsw ? 0 : SSW_COEFF * release.ssw * bs;

  let baseDir: V3;
  if (compareMode === 'aim_zone') {
    // Always solve aim with full SSW enabled so holding "縫い目OFF" reveals the exact SSW delta!
    const fullCs = SSW_COEFF * release.ssw * bs;
    baseDir = solveAimDirection({
      p0: release.posWorld,
      speedMs,
      omegaMag,
      axisLocal: release.axisLocal,
      Cs: fullCs,
      sswDirLocal: release.sswDirLocal,
      targetX,
      targetZ,
      lift: activeLift,
    });
  } else {
    // 'same_launch': Calibrate launch angle using a 4-seam from the SAME arm angle & handedness!
    // That way, changing wrist cut, seam, effort, or grip visibly shifts where the ball ends up!
    const ref4Seam = toRelease(
      {
        alpha: input.alpha,
        psi: 10,
        tau: 0,
        seam: 'four',
        effort: 1.0,
        grip: 0.70,
        lefty: input.lefty,
      },
      profile,
    );
    const key = [input.alpha, input.lefty, profile.vmax, profile.rpm0, targetX, targetZ, bs].join();
    if (refAim?.key !== key) {
      refAim = {
        key,
        dir: solveAimDirection({
          p0: ref4Seam.posWorld,
          speedMs: ref4Seam.kmh / 3.6,
          omegaMag: (ref4Seam.rpm * 2 * Math.PI) / 60,
          axisLocal: ref4Seam.axisLocal,
          Cs: 0,
          sswDirLocal: ref4Seam.sswDirLocal,
          targetX,
          targetZ,
          lift: activeLift,
        }),
      };
    }
    baseDir = refAim.dir;
  }

  // Apply grip-pressure pitch slip/pull offset (only in same_launch mode so grip effect is visible)
  const v0Base = v3Scale(baseDir, speedMs);
  const v0Meant =
    compareMode === 'same_launch' && Math.abs(release.dPitchDeg) > 0.01
      ? applyAngularError(v0Base, 0, release.dPitchDeg)
      : v0Base;
  const v0 = launchError ? applyAngularError(v0Meant, launchError.yawDeg, launchError.pitchDeg) : v0Meant;
  const vHat = v3Norm(v0);

  const omegaWorld = v3Scale(localToWorldVector(release.axisLocal, vHat), omegaMag);
  const sswWorld = localToWorldVector(release.sswDirLocal, vHat);

  // 1. Full trajectory (Magnus + SSW)
  const trajectory = simulateTrajectory(
    release.posWorld,
    v0,
    omegaWorld,
    { K: DRAG_K, Cs: activeCs, n: sswWorld, spinOn: true, lift: activeLift },
    0.0025,
  );

  // 2. Magnus-only trajectory (SSW off) for exact Magnus vs SSW attribution
  const magnusOnlyTrajectory =
    activeCs > 1e-6
      ? simulateTrajectory(
          release.posWorld,
          v0,
          omegaWorld,
          { K: DRAG_K, Cs: 0, n: [0, 0, 1], spinOn: true, lift: activeLift },
          0.0025,
        )
      : trajectory;

  // 3. No-spin gravity reference ghost (same speed, same launch angle, zero Magnus & SSW)
  const noSpinTrajectory = simulateTrajectory(
    release.posWorld,
    v0,
    [0, 0, 0],
    { K: DRAG_K, Cs: 0, n: [0, 0, 1], spinOn: false },
    0.0025,
  );

  const atPlate = sampleAtY(trajectory, Y_PLATE);
  const atPlateMagnus = sampleAtY(magnusOnlyTrajectory, Y_PLATE);
  const atPlateNoSpin = sampleAtY(noSpinTrajectory, Y_PLATE);

  const ivbCm = (atPlate.p[2] - atPlateNoSpin.p[2]) * 100;
  const ivbMagnusCm = (atPlateMagnus.p[2] - atPlateNoSpin.p[2]) * 100;
  const ivbSswCm = ivbCm - ivbMagnusCm;

  // Catcher view: +x = catcher's right (pitcher's left).
  // For RHP, arm-side is pitcher's right = -x. For LHP, arm-side is pitcher's left = +x.
  const hbCatcherCm = (atPlate.p[0] - atPlateNoSpin.p[0]) * 100;
  const armSign = input.lefty ? 1 : -1;
  const hbCm = hbCatcherCm * armSign;
  const hbMagnusCm = (atPlateMagnus.p[0] - atPlateNoSpin.p[0]) * 100 * armSign;
  const hbSswCm = hbCm - hbMagnusCm;

  const vaaDeg = (Math.atan2(atPlate.v[2], -atPlate.v[1]) * 180) / Math.PI;
  const plateX = atPlate.p[0];
  const plateZ = atPlate.p[2];
  const isStrike =
    Math.abs(plateX) <= STRIKE_ZONE.halfWidth + STRIKE_ZONE.ballRadius &&
    plateZ >= STRIKE_ZONE.zBottom - STRIKE_ZONE.ballRadius &&
    plateZ <= STRIKE_ZONE.zTop + STRIKE_ZONE.ballRadius;

  // Compute instantaneous Magnus & SSW accelerations in pitcher-view local frame (for 3D inset arrows!)
  // Local vHat = [0, 1, 0]; local omega = omegaMag * axisLocal
  const localCross = v3Cross(release.axisLocal, [0, 1, 0]); // unit-scaled transverse force dir
  const crossLen = v3Len(localCross);
  let magnusAccelLocal: V3 = [0, 0, 0];
  if (crossLen > 1e-6) {
    const omegaActive = omegaMag * crossLen;
    const S = (0.0369 * omegaActive) / Math.max(1, speedMs);
    const CL = (1.04 * S) / (0.583 + 2.333 * S);
    const magA = activeLift * DRAG_K * CL * speedMs * speedMs;
    magnusAccelLocal = v3Scale(localCross, magA / crossLen);
  }
  const sswA = DRAG_K * activeCs * speedMs * speedMs;
  const sswAccelLocal: V3 = v3Scale(release.sswDirLocal, sswA);
  const netAccelLocal: V3 = v3Add(magnusAccelLocal, sswAccelLocal);

  const { labelJa, color } = classifyPitch(input, ivbCm, hbCm, release.kmh, release.eff);
  const insightJa = buildCausalInsight({
    input,
    release,
    ivbCm,
    hbCm,
    ivbSswCm,
    hbSswCm,
  });

  let tunnel: PitchSimulationResult['tunnel'];
  if (referencePitch) {
    const decCurr = sampleAtY(trajectory, Y_DECISION);
    const decRef = sampleAtY(referencePitch.trajectory, Y_DECISION);
    const plateRef = sampleAtY(referencePitch.trajectory, Y_PLATE);
    const dTunnelM = Math.hypot(decCurr.p[0] - decRef.p[0], decCurr.p[2] - decRef.p[2]);
    const dPlateM = Math.hypot(plateX - plateRef.p[0], plateZ - plateRef.p[2]);
    const score =
      100 * Math.exp(-Math.pow(dTunnelM / 0.06, 2)) * (1 - Math.exp(-dPlateM / 0.25));
    tunnel = {
      dTunnelCm: dTunnelM * 100,
      dPlateCm: dPlateM * 100,
      timeDiffMs: (atPlate.t - plateRef.t) * 1000,
      score: Math.round(score),
      decisionPointCurr: decCurr.p,
      decisionPointRef: decRef.p,
    };
  }

  return {
    input: { ...input },
    release,
    pitchLabelJa: labelJa,
    pitchColor: color,
    trajectory,
    magnusOnlyTrajectory,
    noSpinTrajectory,
    omegaWorld,
    magnusAccelLocal,
    sswAccelLocal,
    netAccelLocal,
    ivbCm,
    hbCm,
    hbCatcherCm,
    ivbMagnusCm,
    hbMagnusCm,
    ivbSswCm,
    hbSswCm,
    vaaDeg,
    flightTimeMs: atPlate.t * 1000,
    plateX,
    plateZ,
    ghostPlateX: atPlateNoSpin.p[0],
    ghostPlateZ: atPlateNoSpin.p[2],
    isStrike,
    insightJa,
    tunnel,
  };
}

export interface PitchRecipePreset {
  id: string;
  nameJa: string;
  shortJa: string;
  color: string;
  recipeNoteJa: string;
  input: Omit<PitcherInput, 'lefty'>;
}

/**
 * Nine pitches of a 3/4 right-hander, defined purely by grip, seam, twist, slot and force.
 */
export const PITCH_RECIPES: PitchRecipePreset[] = [
  {
    id: 'fourSeam',
    nameJa: '4シーム',
    shortJa: '直球',
    color: '#ef4444',
    recipeNoteJa: '標準の握りを4シームに掛け、真後ろから押す',
    input: { alpha: 40, psi: 5, tau: 0, gripStyle: 'standard', seam: 'four', effort: 1.0, grip: 0.70 },
  },
  {
    id: 'sinker',
    nameJa: 'シンカー',
    shortJa: 'シンカー',
    color: '#f97316',
    recipeNoteJa: '深めに握り、やや回内しながら人差し指の縫い目で押す',
    input: { alpha: 40, psi: -15, tau: 24, gripStyle: 'deep', seam: 'index', effort: 1.0, grip: 0.70 },
  },
  {
    id: 'cutter',
    nameJa: 'カットボール',
    shortJa: 'カット',
    color: '#f59e0b',
    recipeNoteJa: '手首を立て、外寄せの縫い目を中指で切る',
    input: { alpha: 40, psi: 68, tau: -30, gripStyle: 'standard', seam: 'slider', effort: 1.0, grip: 0.70 },
  },
  {
    id: 'gyroSlider',
    nameJa: 'ジャイロSL',
    shortJa: 'ジャイロ',
    color: '#eab308',
    recipeNoteJa: 'ボールの横を切り、弾丸の回転で揚力を消す',
    input: { alpha: 40, psi: 92, tau: 14, gripStyle: 'standard', seam: 'slider', effort: 1.0, grip: 0.70 },
  },
  {
    id: 'sweeper',
    nameJa: 'スイーパー',
    shortJa: 'スイーパー',
    color: '#06b6d4',
    recipeNoteJa: '浅めに握り、手首を寝かせて中指の縫い目を横へ払う',
    input: { alpha: 40, psi: 109, tau: 26, gripStyle: 'shallow', seam: 'middle', effort: 1.0, grip: 0.70 },
  },
  {
    id: 'curveball',
    nameJa: 'カーブ',
    shortJa: 'カーブ',
    color: '#3b82f6',
    recipeNoteJa: '大きく回外し、縦のトップスピンを掛ける',
    input: { alpha: 40, psi: 130, tau: 2, gripStyle: 'standard', seam: 'four', effort: 0.96, grip: 0.70 },
  },
  {
    id: 'knuckleCurve',
    nameJa: 'ナックルカーブ',
    shortJa: 'Nカーブ',
    color: '#6366f1',
    recipeNoteJa: '人差し指を立て、中指だけで縫い目を強く切り下ろす',
    input: { alpha: 40, psi: 129, tau: -4, gripStyle: 'spike', seam: 'four', effort: 1.0, grip: 0.70 },
  },
  {
    id: 'changeup',
    nameJa: 'チェンジアップ',
    shortJa: 'チェンジ',
    color: '#22c55e',
    recipeNoteJa: 'OK握りで抜き、薬指側から利き腕側へ逃がす',
    input: { alpha: 40, psi: -18, tau: 20, gripStyle: 'circle', seam: 'two', effort: 1.0, grip: 0.62 },
  },
  {
    id: 'splitter',
    nameJa: 'スプリット',
    shortJa: 'スプリット',
    color: '#a855f7',
    recipeNoteJa: '2本指で挟んで回転を殺し、重力で落とす',
    input: { alpha: 40, psi: -20, tau: 20, gripStyle: 'split', seam: 'two', effort: 1.0, grip: 0.65 },
  },
];

export interface PitchGripVariant {
  id: string;
  nameJa: string;
  noteJa: string;
  input: Omit<PitcherInput, 'alpha' | 'lefty'>;
}

const recipeBase = (id: string): Omit<PitcherInput, 'alpha' | 'lefty'> => {
  const { alpha: _, ...rest } = PITCH_RECIPES.find((r) => r.id === id)!.input;
  return rest;
};

/**
 * Multiple authentic pro grip variations for each of the nine pitch types.
 * Variant 0 of every pitch is always its exact canonical recipe (zero regression).
 */
export const PITCH_GRIP_VARIANTS: Readonly<Record<string, readonly PitchGripVariant[]>> = {
  fourSeam: [
    {
      id: 'fourSeam_std',
      nameJa: '標準',
      noteJa: '王道の4シーム横掛け。純粋な高効率バックスピン',
      input: recipeBase('fourSeam'),
    },
    {
      id: 'fourSeam_highSpin',
      nameJa: '浅め高回転',
      noteJa: '指先の浅め＋中指圧で回転増・沈みにくさと伸びを強調',
      input: { psi: 4, tau: -4, gripStyle: 'shallow', seam: 'four', press: 0.45, effort: 1.0, grip: 0.70 },
    },
    {
      id: 'fourSeam_run',
      nameJa: 'シュート気味',
      noteJa: '深め2シーム＋人差し指圧で腕側へ食い込む重い直球',
      input: { psi: -6, tau: 8, gripStyle: 'deep', seam: 'two', seamMm: -1.8, press: -0.55, effort: 1.0, grip: 0.70 },
    },
    {
      id: 'fourSeam_cut',
      nameJa: 'カット気味',
      noteJa: '外寄せ縫い目＋中指圧で直球軌道からわずかにグラブ側へ',
      input: { psi: 20, tau: -10, gripStyle: 'standard', seam: 'slider', seamMm: 2.2, press: 0.6, effort: 1.0, grip: 0.70 },
    },
  ],
  sinker: [
    {
      id: 'sinker_std',
      nameJa: 'SSW標準',
      noteJa: '深め＋人差し指シームで腕側へ大きく沈む王道シンカー',
      input: recipeBase('sinker'),
    },
    {
      id: 'sinker_twoSeam',
      nameJa: '高速2シーム',
      noteJa: '標準の深さで球速を保ち、打者の手元で鋭くシュート',
      input: { psi: -8, tau: 14, gripStyle: 'standard', seam: 'two', press: -0.4, effort: 1.0, grip: 0.70 },
    },
    {
      id: 'sinker_turbo',
      nameJa: 'ターボ沈み',
      noteJa: '浅め＋強い人差し指圧と縫い目ずらしで急激に沈める',
      input: { psi: -20, tau: 26, gripStyle: 'shallow', seam: 'index', seamMm: -2.5, press: -0.75, effort: 1.0, grip: 0.70 },
    },
  ],
  cutter: [
    {
      id: 'cutter_std',
      nameJa: '標準カット',
      noteJa: '手首を立てて外寄せ縫い目を切る高速カットボール',
      input: recipeBase('cutter'),
    },
    {
      id: 'cutter_ssw',
      nameJa: '横ズレSSW',
      noteJa: '浅め＋中指シームで横変化の幅を大きく広げる',
      input: { psi: 76, tau: -20, gripStyle: 'shallow', seam: 'middle', seamMm: 2.4, press: 0.55, effort: 1.0, grip: 0.70 },
    },
    {
      id: 'cutter_heavy',
      nameJa: '重い深め',
      noteJa: '深めに握って回転を少し抑え、小さく沈みながら詰まらせる',
      input: { psi: 62, tau: -24, gripStyle: 'deep', seam: 'slider', seamMm: -1.5, press: 0.3, effort: 1.0, grip: 0.70 },
    },
  ],
  gyroSlider: [
    {
      id: 'gyro_std',
      nameJa: '高速ジャイロ',
      noteJa: '弾丸回転で揚力を消し、直球軌道から鋭く落ちる',
      input: recipeBase('gyroSlider'),
    },
    {
      id: 'gyro_vert',
      nameJa: '縦スラ',
      noteJa: '深め4シーム＋手首を立て気味にして縦の落差を強調',
      input: { psi: 102, tau: -12, gripStyle: 'deep', seam: 'four', press: 0.55, effort: 1.0, grip: 0.70 },
    },
    {
      id: 'gyro_sharp',
      nameJa: '横キレ',
      noteJa: '浅め＋中指シームでジャイロに横滑り成分を足す',
      input: { psi: 96, tau: 18, gripStyle: 'shallow', seam: 'middle', seamMm: 2.0, press: 0.5, effort: 1.0, grip: 0.70 },
    },
  ],
  sweeper: [
    {
      id: 'sweeper_std',
      nameJa: '特大SSW',
      noteJa: '浅め＋中指シームでグラブ側へ大きく滑らせる定番',
      input: recipeBase('sweeper'),
    },
    {
      id: 'sweeper_spike',
      nameJa: 'スパイク',
      noteJa: '人差し指を立てて球速を上げ、鋭く小さく横へ曲げる',
      input: { psi: 100, tau: 12, gripStyle: 'spike', seam: 'slider', seamMm: 2.6, effort: 1.0, grip: 0.70 },
    },
    {
      id: 'sweeper_twoSeam',
      nameJa: '2シーム系',
      noteJa: '2シームずらし＋中指圧で少し浮き気味に長く滑る',
      input: { psi: 112, tau: 24, gripStyle: 'standard', seam: 'two', seamMm: 3.0, press: 0.65, effort: 1.0, grip: 0.70 },
    },
  ],
  curveball: [
    {
      id: 'curve_std',
      nameJa: '王道12-6',
      noteJa: '4シーム掛けで真縦に大きく割れるオーソドックスなカーブ',
      input: recipeBase('curveball'),
    },
    {
      id: 'curve_slurve',
      nameJa: 'スラーブ',
      noteJa: '浅め2シーム＋やや横寝かせで斜めに大きく曲がる',
      input: { psi: 120, tau: 18, gripStyle: 'shallow', seam: 'two', seamMm: 2.0, press: 0.5, effort: 0.98, grip: 0.70 },
    },
    {
      id: 'curve_slow',
      nameJa: 'スローカーブ',
      noteJa: '深めに握って腕の振りを抜き、大きな緩急と落差を作る',
      input: { psi: 134, tau: 0, gripStyle: 'deep', seam: 'four', press: 0.35, effort: 0.78, grip: 0.66 },
    },
  ],
  knuckleCurve: [
    {
      id: 'nc_std',
      nameJa: '王道スパイク',
      noteJa: '人差し指を立てて4シームを強く縦に切り下ろす',
      input: recipeBase('knuckleCurve'),
    },
    {
      id: 'nc_slurve',
      nameJa: '斜め強変化',
      noteJa: '中指シーム＋ずらしで横変化も大きい斜め軌道に',
      input: { psi: 120, tau: 12, gripStyle: 'spike', seam: 'middle', seamMm: 2.2, effort: 1.0, grip: 0.70 },
    },
    {
      id: 'nc_power',
      nameJa: 'パワーカーブ',
      noteJa: '外寄せ縫い目で球速を保ち、打者の手元で鋭く落とす',
      input: { psi: 124, tau: -10, gripStyle: 'spike', seam: 'slider', seamMm: 1.5, effort: 1.0, grip: 0.72 },
    },
  ],
  changeup: [
    {
      id: 'ch_std',
      nameJa: 'OKサークル',
      noteJa: '王道のOK握りで減速しながら腕側へ逃げ落ちる',
      input: recipeBase('changeup'),
    },
    {
      id: 'ch_three',
      nameJa: '3本包み',
      noteJa: '3本指で大きく減速させ、真っすぐ手前から沈める',
      input: { psi: -10, tau: 14, gripStyle: 'threeFinger', seam: 'two', press: -0.3, effort: 1.0, grip: 0.64 },
    },
    {
      id: 'ch_vulcan',
      nameJa: 'バルカン',
      noteJa: '挟み＋人差し指シームで回転を殺して鋭く抜け落ちる',
      input: { psi: -16, tau: 18, gripStyle: 'split', seam: 'index', seamMm: -1.8, press: -0.4, effort: 0.94, grip: 0.62 },
    },
    {
      id: 'ch_kick',
      nameJa: 'キック系',
      noteJa: 'スパイク＋強回内＋人差し指シームで減速しながら鋭く沈む現代型',
      input: { psi: -22, tau: 26, gripStyle: 'spike', seam: 'index', seamMm: -2.4, effort: 0.84, grip: 0.56 },
    },
  ],
  splitter: [
    {
      id: 'sp_std',
      nameJa: '定番スプリット',
      noteJa: '2本指で挟んで回転を殺し、ホーム手前から急落',
      input: recipeBase('splitter'),
    },
    {
      id: 'sp_sff',
      nameJa: '高速SFF',
      noteJa: '浅めに緩く握り、直球に近い球速から鋭く落とす',
      input: { psi: -16, tau: 16, gripStyle: 'shallow', seam: 'two', seamMm: -2.0, press: -0.5, effort: 1.0, grip: 0.60 },
    },
    {
      id: 'sp_fork',
      nameJa: '深めフォーク',
      noteJa: 'さらに抜いて回転を徹底的に殺し、落差を最大化',
      input: { psi: -24, tau: 24, gripStyle: 'split', seam: 'two', seamMm: -2.5, effort: 0.94, grip: 0.56 },
    },
    {
      id: 'sp_fade',
      nameJa: '逃げ落ち',
      noteJa: '人差し指シーム＋強い人差し指圧で腕側へ逃げながら落ちる',
      input: { psi: -26, tau: 26, gripStyle: 'split', seam: 'index', seamMm: -2.8, press: -0.65, effort: 1.0, grip: 0.64 },
    },
  ],
};

/** Grip variations available for a given recipe id. */
export const variantsForRecipe = (recipeId: string): readonly PitchGripVariant[] =>
  PITCH_GRIP_VARIANTS[recipeId] ?? [];

/** Variant currently held for `recipeId` (ignoring arm slot & handedness), or null when custom-tweaked. */
export function matchingVariant(recipeId: string, input: PitcherInput): PitchGripVariant | null {
  for (const v of variantsForRecipe(recipeId)) {
    const t = v.input;
    if (
      t.psi === input.psi && t.tau === input.tau && t.seam === input.seam && t.effort === input.effort &&
      t.grip === input.grip && resolveGripStyle(t) === resolveGripStyle(input) &&
      (t.seamMm ?? 0) === (input.seamMm ?? 0) && (t.press ?? 0) === (input.press ?? 0)
    ) {
      return v;
    }
  }
  return null;
}

// Keep v3Dot referenced cleanly if needed
void v3Dot;
