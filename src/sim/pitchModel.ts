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
    fingerNoteJa: '馬蹄の広い面に2本指を直角に掛ける',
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
    s: 0.25,
    dir: 130,
    pc: -15,
    pw: 35,
    color: '#fb923c',
  },
  index: {
    id: 'index',
    nameJa: '人差し指シーム（SSW）',
    shortJa: 'シンカー掛け',
    fingerNoteJa: '人差し指側に縫い目を寄せて非対称を作る',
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
    shortJa: 'スイーパー掛け',
    fingerNoteJa: '中指を縫い目の角に掛け側面を強く弾く',
    sswHintJa: 'グラブ側へ大きく滑る強いSSW',
    kv: 1.0,
    ks: 1.02,
    s: 0.58,
    dir: 270,
    pc: 115,
    pw: 38,
    color: '#06b6d4',
  },
  slider: {
    id: 'slider',
    nameJa: 'カット・スライダー掛け',
    shortJa: 'スライダー掛け',
    fingerNoteJa: 'ボールの外側の縫い目に2本指を寄せて切る',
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

export const SEAM_GRIP_LIST: SeamGripSpec[] = [
  SEAM_GRIPS.four,
  SEAM_GRIPS.two,
  SEAM_GRIPS.index,
  SEAM_GRIPS.slider,
  SEAM_GRIPS.middle,
  SEAM_GRIPS.split,
  SEAM_GRIPS.change,
];

export interface PitcherInput {
  /** Arm angle in degrees: -30 (submarine) .. 0 (sidearm) .. 40 (3/4) .. 80 (overhand) */
  alpha: number;
  /** Wrist cut angle psi in degrees: -60 (pronate/fade) .. 0 (pure backspin) .. 90 (gyro) .. 150 (curve) */
  psi: number;
  /** Wrist tilt offset tau in degrees: -50 (stand wrist up) .. 60 (lay wrist down) */
  tau: number;
  /** Seam grip placement */
  seam: SeamGripId;
  /** Arm swing effort: 0.60 .. 1.00 */
  effort: number;
  /** Grip pressure: 0.00 (loose/slip) .. 0.65-0.75 (optimal snap) .. 1.00 (death grip) */
  grip: number;
  /** Handedness */
  lefty: boolean;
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
export const SSW_COEFF = 0.07; // calibrated per Opus 5.6 spec for realistic SSW contribution

export function formatClockHours(clockHours: number): string {
  const norm = ((clockHours % 12) + 12) % 12;
  const totalMin = Math.round(norm * 60) % 720;
  let h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) h = 12;
  return `${h}:${m.toString().padStart(2, '0')}`;
}

/**
 * Pure continuous mapping from the 5 intuitive pitcher sensation inputs -> physical release conditions.
 * No pitch-type branching: psi continuously rotates Backspin (0°) -> Gyro (90°) -> Topspin (130°+).
 */
export function toRelease(
  input: PitcherInput,
  profile: PitcherBaseProfile = DEFAULT_PROFILE,
): ReleaseResult {
  const alpha = clamp(input.alpha, -30, 80);
  const psi = clamp(input.psi, -60, 150);
  const tau = clamp(input.tau, -50, 60);
  const effort = clamp(input.effort, 0.6, 1.0);
  const grip = clamp(input.grip, 0.0, 1.0);

  const g = SEAM_GRIPS[input.seam];
  const L = 90 - alpha;

  // Arm angle -> natural base tilt angle
  const phiArm = 0.55 * L + 0.0025 * L * L;
  const phiBase = phiArm + tau;

  // Arm swing effort (60% feel -> ~85% speed)
  const P = 1 - 0.375 * (1 - effort);

  // Grip pressure: flat sweet spot in [0.65, 0.75], smooth C1 roll-off on both sides
  const lo = Math.pow(clamp((0.65 - grip) / 0.65, 0, 1), 1.5);
  const hi = Math.pow(clamp((grip - 0.75) / 0.25, 0, 1), 2);
  const Hv = 1 - 0.10 * lo - 0.05 * hi;
  const Hr = 1 - 0.45 * lo - 0.15 * hi;

  // Wrist cut psi: cutting slows ball slightly; supination side (+psi) increases spin
  const q = Math.pow(Math.sin((psi * RAD) / 2), 2);
  const Kv = 1 - 0.20 * q;
  const Kr = psi > 0 ? 1 + 0.20 * q : 1;

  const kmh = profile.vmax * P * g.kv * Kv * Hv;
  const rpm = profile.rpm0 * P * g.ks * Kr * Hr;

  // Singularity-free unit spin axis in pitcher-view local frame (x=pitcher right, y=forward, z=up)
  const c = Math.cos(psi * RAD);
  const s = Math.sin(psi * RAD);
  const f = phiBase * RAD;
  let axisLocal: V3 = [c * Math.cos(f), s, -c * Math.sin(f)];

  // SSW intensity & direction
  const ssw = g.s * Math.exp(-Math.pow((psi - g.pc) / g.pw, 2));
  const fs = (g.dir + 0.3 * (phiArm - 34)) * RAD;
  let sswDirLocal: V3 = [Math.sin(fs), 0, Math.cos(fs)];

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
}): V3 {
  const { p0, speedMs, omegaMag, axisLocal, Cs, sswDirLocal, targetX, targetZ } = params;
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
      { K: DRAG_K, Cs, n: sswWorld, spinOn: true },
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
  if (input.seam === 'split' && ivbCm < 20) {
    return { labelJa: 'スプリット', color: '#a855f7' };
  }
  if (input.seam === 'change' && kmh < 142 && hbArmSideCm > 18) {
    return { labelJa: 'チェンジアップ', color: '#22c55e' };
  }
  if (ivbCm <= -18) {
    return { labelJa: hbArmSideCm < -18 ? 'スラーブ / カーブ' : 'カーブ', color: '#3b82f6' };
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
  if (hbArmSideCm >= 30 && ivbCm < 32) {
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
  if (release.gripZone === 'loose' && input.seam !== 'change' && input.seam !== 'split') {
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
        : '下方向';
    return `縫い目の段差(SSW)が空気を曲げ、回転に加えて${dirJa}へ約${Math.round(sswTotal)}cmの追加変化を発生`;
  }
  if (ivbCm <= -20) {
    return `トップスピン成分(${Math.round(release.eff * 100)}%)が下向きマグヌス力を生み、重力以上に急降下します`;
  }
  if (ivbCm >= 38) {
    return `高効率バックスピン(${Math.round(release.eff * 100)}%)で上向きマグヌス力が強く、重力に逆らいホップします`;
  }
  if (input.alpha <= 5) {
    return `低い腕の角度(${Math.round(input.alpha)}°)が回転軸を横に寝かせ、横変化(HB ${hbCm >= 0 ? '+' : ''}${Math.round(hbCm)}cm)が強調されます`;
  }
  return `腕の角度(${Math.round(input.alpha)}°)＋手首切り(${Math.round(input.psi)}°)により、時計軸${release.clockText}方向へ曲がります`;
}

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
}): PitchSimulationResult {
  const {
    input,
    profile = DEFAULT_PROFILE,
    compareMode = 'same_launch',
    targetX = 0,
    targetZ = 0.78,
    disableSsw = false,
    referencePitch,
  } = params;

  const release = toRelease(input, profile);
  const speedMs = release.kmh / 3.6;
  const omegaMag = (release.rpm * 2 * Math.PI) / 60;
  const activeCs = disableSsw ? 0 : SSW_COEFF * release.ssw;

  let baseDir: V3;
  if (compareMode === 'aim_zone') {
    // Always solve aim with full SSW enabled so holding "縫い目OFF" reveals the exact SSW delta!
    const fullCs = SSW_COEFF * release.ssw;
    baseDir = solveAimDirection({
      p0: release.posWorld,
      speedMs,
      omegaMag,
      axisLocal: release.axisLocal,
      Cs: fullCs,
      sswDirLocal: release.sswDirLocal,
      targetX,
      targetZ,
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
    baseDir = solveAimDirection({
      p0: ref4Seam.posWorld,
      speedMs: ref4Seam.kmh / 3.6,
      omegaMag: (ref4Seam.rpm * 2 * Math.PI) / 60,
      axisLocal: ref4Seam.axisLocal,
      Cs: 0,
      sswDirLocal: ref4Seam.sswDirLocal,
      targetX,
      targetZ,
    });
  }

  // Apply grip-pressure pitch slip/pull offset (only in same_launch mode so grip effect is visible)
  const v0Base = v3Scale(baseDir, speedMs);
  const v0 =
    compareMode === 'same_launch' && Math.abs(release.dPitchDeg) > 0.01
      ? applyAngularError(v0Base, 0, release.dPitchDeg)
      : v0Base;
  const vHat = v3Norm(v0);

  const omegaWorld = v3Scale(localToWorldVector(release.axisLocal, vHat), omegaMag);
  const sswWorld = localToWorldVector(release.sswDirLocal, vHat);

  // 1. Full trajectory (Magnus + SSW)
  const trajectory = simulateTrajectory(
    release.posWorld,
    v0,
    omegaWorld,
    { K: DRAG_K, Cs: activeCs, n: sswWorld, spinOn: true },
    0.0025,
  );

  // 2. Magnus-only trajectory (SSW off) for exact Magnus vs SSW attribution
  const magnusOnlyTrajectory =
    activeCs > 1e-6
      ? simulateTrajectory(
          release.posWorld,
          v0,
          omegaWorld,
          { K: DRAG_K, Cs: 0, n: [0, 0, 1], spinOn: true },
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
    const magA = DRAG_K * CL * speedMs * speedMs;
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
 * The 8 classic breaking ball & fastball recipes defined purely in terms of the 5 physical inputs.
 */
export const PITCH_RECIPES: PitchRecipePreset[] = [
  {
    id: 'fourSeam',
    nameJa: '4シーム',
    shortJa: '直球',
    color: '#ef4444',
    recipeNoteJa: '真後ろから押す(ψ=10°)＋4シーム横掛け＋適正握力',
    input: { alpha: 40, psi: 10, tau: 0, seam: 'four', effort: 1.0, grip: 0.70 },
  },
  {
    id: 'sinker',
    nameJa: 'シンカー',
    shortJa: 'シンカー',
    color: '#f97316',
    recipeNoteJa: 'やや回内(ψ=-15°)＋手首寝かせ＋人差し指シームSSW',
    input: { alpha: 40, psi: -15, tau: 25, seam: 'index', effort: 1.0, grip: 0.70 },
  },
  {
    id: 'cutter',
    nameJa: 'カットボール',
    shortJa: 'カット',
    color: '#f59e0b',
    recipeNoteJa: '手首を立て(τ=-48°)つつ鋭く切る(ψ=68°)',
    input: { alpha: 40, psi: 68, tau: -48, seam: 'slider', effort: 1.0, grip: 0.70 },
  },
  {
    id: 'gyroSlider',
    nameJa: 'ジャイロSL',
    shortJa: 'ジャイロ',
    color: '#eab308',
    recipeNoteJa: 'ψ=95°の弾丸ジャイロ回転でマグヌス揚力を消す',
    input: { alpha: 40, psi: 95, tau: 30, seam: 'slider', effort: 1.0, grip: 0.70 },
  },
  {
    id: 'sweeper',
    nameJa: 'スイーパー',
    shortJa: 'スイーパー',
    color: '#06b6d4',
    recipeNoteJa: '手首を寝かせて横切り(ψ=115°,τ=50°)＋中指SSW',
    input: { alpha: 40, psi: 115, tau: 50, seam: 'middle', effort: 1.0, grip: 0.70 },
  },
  {
    id: 'curveball',
    nameJa: 'カーブ',
    shortJa: 'カーブ',
    color: '#3b82f6',
    recipeNoteJa: '大きく回外(ψ=130°)し縦のトップスピンを掛ける',
    input: { alpha: 40, psi: 130, tau: -10, seam: 'four', effort: 1.0, grip: 0.70 },
  },
  {
    id: 'changeup',
    nameJa: 'チェンジアップ',
    shortJa: 'チェンジ',
    color: '#22c55e',
    recipeNoteJa: '5本包み＋やや緩い握力(55%)で減速＆腕側SSW',
    input: { alpha: 40, psi: -20, tau: 25, seam: 'change', effort: 1.0, grip: 0.55 },
  },
  {
    id: 'splitter',
    nameJa: 'スプリット',
    shortJa: 'スプリット',
    color: '#a855f7',
    recipeNoteJa: '深く挟み握力60%で低回転化＋下向きSSWで急落',
    input: { alpha: 40, psi: -40, tau: 25, seam: 'split', effort: 1.0, grip: 0.60 },
  },
];

// Keep v3Dot referenced cleanly if needed
void v3Dot;
