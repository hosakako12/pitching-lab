import { computePitchMetrics, computeTunnelMetrics } from './metrics';
import {
  DRAG_K,
  MOUND_RUBBER_Y,
  Y_PLATE,
  applyAngularError,
  buildSpinVector,
  buildSswDirection,
  simulateTrajectory,
  solveLaunchVelocity,
} from './physics';
import { PITCH_GRIPS } from './presets';
import { SeededRng, clamp } from './rng';
import type {
  BiomechSummary,
  CauseDiagnosis,
  CommandEllipse,
  FatigueState,
  InjuryStage,
  KineticChainPoint,
  PitchDesign,
  PitcherPhysique,
  SimulatedPitch,
  TimingInput,
  V3,
} from './types';

/**
 * Evaluate injury stage from cumulative tissue damage (staged progression, never random sudden break).
 */
export function evaluateInjuryStage(tissueDamage: number): InjuryStage {
  if (tissueDamage >= 1.0) return 'injured';
  if (tissueDamage >= 0.72) return 'warning';
  if (tissueDamage >= 0.45) return 'velo_drop';
  if (tissueDamage >= 0.22) return 'tightness';
  return 'healthy';
}

export function getInjuryStageInfo(stage: InjuryStage): {
  labelJa: string;
  color: string;
  veloPenalty: number;
  noteJa: string;
} {
  switch (stage) {
    case 'healthy':
      return {
        labelJa: '正常',
        color: '#22c55e',
        veloPenalty: 1.0,
        noteJa: '肘・肩ともに良好。フル出力可能。',
      };
    case 'tightness':
      return {
        labelJa: '前腕の張り',
        color: '#eab308',
        veloPenalty: 0.99,
        noteJa: '前腕に軽い張り。高負荷の連投に注意。',
      };
    case 'velo_drop':
      return {
        labelJa: '球速低下',
        color: '#f97316',
        veloPenalty: 0.945,
        noteJa: '組織疲労により出力-5.5%。休養を推奨。',
      };
    case 'warning':
      return {
        labelJa: '故障警告',
        color: '#ef4444',
        veloPenalty: 0.89,
        noteJa: '肘靭帯への負荷が危険域！出力制限または休養必須。',
      };
    case 'injured':
      return {
        labelJa: '故障（休養要）',
        color: '#dc2626',
        veloPenalty: 0.76,
        noteJa: '肘の炎症発生。トレーニングで「積極的休養」を行い回復させてください。',
      };
  }
}

/**
 * Compute kinetic chain sequencing efficiency eta_seq from 3-beat timing errors (ms).
 * Ideal: plant=0, trunk=0, release=0 -> eta_seq = 1.0.
 */
export function computeSeqEfficiency(timing: TimingInput): number {
  const sPlant = 16;
  const sTrunk = 14;
  const sRel = 16;
  const z2 =
    Math.pow(timing.dtPlantMs / sPlant, 2) +
    Math.pow(timing.dtTrunkMs / sTrunk, 2) +
    Math.pow(timing.dtReleaseMs / sRel, 2);
  return 0.80 + 0.20 * Math.exp(-0.5 * z2);
}

/**
 * Compute body/biomechanical capabilities for the current pitcher, fatigue, and pitch design.
 */
export function evaluateBiomechanics(
  p: PitcherPhysique,
  fatigue: FatigueState,
  design: PitchDesign,
): BiomechSummary {
  const grip = PITCH_GRIPS[design.gripId];

  // 1. Trade-off: excess hypertrophy (>0.65) and high body fat (>0.20) reduce effective ROM
  const hypertrophyPenalty = 0.5 * Math.pow(Math.max(0, p.muscleMass - 0.65), 1.5);
  const fatPenalty = 0.2 * Math.max(0, p.bodyFat - 0.20);
  const romPenalty = hypertrophyPenalty + fatPenalty;
  const effectiveRom = clamp(p.flexibility - romPenalty, 0.15, 1.0);
  const etaRom = 1 - 0.25 * Math.pow(1 - effectiveRom, 2);

  // 2. Trade-off: force-velocity curve on arm whip (optimal f = 0.5)
  const fvFactor = clamp(4 * p.armForceBias * (1 - p.armForceBias), 0.25, 1.0);
  const forceVelocityPenalty = 1 - fvFactor;
  const armEffective = clamp(fvFactor * p.armCapacity, 0.1, 1.0);

  // 3. Normalized mass contribution (weight + muscle)
  const massNorm = clamp(0.35 + 0.45 * p.muscleMass + 0.20 * ((p.weightKg - 70) / 40), 0.15, 1.0);
  const leg = clamp(p.legStrength, 0.1, 1.0);
  const trunk = clamp(p.trunkPower, 0.1, 1.0);

  // 4. CES function (rho = -2): weakest link bottlenecks velocity
  const rho = -2;
  const weighted =
    0.30 * Math.pow(leg, rho) +
    0.30 * Math.pow(trunk, rho) +
    0.25 * Math.pow(armEffective, rho) +
    0.15 * Math.pow(massNorm, rho);
  const cesComposite = Math.pow(weighted, 1 / rho);

  // Identify CES bottleneck
  const parts: Array<{ key: 'leg' | 'trunk' | 'arm' | 'mass'; val: number; label: string }> = [
    { key: 'leg', val: leg, label: '下半身筋力' },
    { key: 'trunk', val: trunk, label: '体幹回旋力' },
    { key: 'arm', val: armEffective, label: '腕のキレ（力-速度バランス）' },
    { key: 'mass', val: massNorm, label: '体重・筋量ベース' },
  ];
  parts.sort((a, b) => a.val - b.val);
  const bottleneck = parts[0];

  // 5. Fatigue & injury factor
  const combinedFatigue = clamp(
    0.60 * fatigue.shortFatigue + 0.40 * fatigue.dailyFatigue,
    0,
    1.2,
  );
  const injuryInfo = getInjuryStageInfo(fatigue.injuryStage);
  const etaFat = clamp((1 - 0.11 * combinedFatigue) * injuryInfo.veloPenalty, 0.65, 1.0);

  // Max 4-seam velocity at 100% effort, ideal sequencing
  const maxVeloKmh = (105 + 62 * cesComposite * 1.0 * etaRom * etaFat) * Math.pow(1.0, 0.5);
  const expectedVeloKmh = maxVeloKmh * Math.pow(design.effort, 0.5) * grip.veloRatio;

  // 6. Spin rate via Bauer Units (BU)
  const bauerUnits =
    20 + 8 * (0.65 * p.spinTalent + 0.20 * p.fingerStrength + 0.15 * design.gripQuality);
  const vMph = expectedVeloKmh / 1.609344;
  const expectedRpm =
    bauerUnits * vMph * grip.kPitchSpin * (1 - 0.08 * clamp(fatigue.forearmFatigue, 0, 1));

  // 7. Release geometry from height, arm slot, leg strength, and ROM
  const alphaRad = (p.armSlotDeg * Math.PI) / 180;
  const extensionM = p.heightM * (0.86 + 0.14 * leg + 0.06 * effectiveRom);
  const y0 = MOUND_RUBBER_Y - extensionM;
  const z0 =
    0.72 * p.heightM + 0.38 * p.heightM * Math.sin(alphaRad) - 0.15 * (extensionM - 1.85);
  // Right-handed pitcher: negative x in catcher view (pitcher's right)
  const x0 = -(0.10 + 0.38 * p.heightM * Math.cos(alphaRad));
  const naturalTiltDeg = 0.6 * (90 - p.armSlotDeg);

  // 8. Expected elbow torque (Nm) and capacity
  const speedMs = expectedVeloKmh / 3.6;
  const expectedElbowTorqueNm =
    90 * (p.weightKg / 95) * (p.heightM / 1.88) * Math.pow(speedMs / 42, 2);
  const cap0 = 112;
  const elbowCapacityNm =
    cap0 *
    (1 - 0.25 * clamp(fatigue.forearmFatigue, 0, 1)) *
    (0.8 + 0.4 * p.tissueAdaptation);

  // 9. Command dispersion ellipse at plate (aligned to arm slot plane)
  // Flexibility without sufficient strength slightly destabilizes command (trade-off)
  const stabilityPenalty = Math.max(0, p.flexibility - (leg + trunk) * 0.5 - 0.15) * 0.35;
  const effortOver = Math.max(0, design.effort - 0.9) / 0.1;
  const sigmaAngleDeg =
    0.65 *
    (1.5 - 0.8 * p.commandSkill + stabilityPenalty) *
    (1 + 0.6 * combinedFatigue) *
    (1 + 1.5 * effortOver * 0.2);

  const distM = y0 - Y_PLATE;
  const baseSigmaM = distM * Math.tan((sigmaAngleDeg * Math.PI) / 180);
  // Vertical dispersion slightly larger along arm swing plane
  const commandEllipse: CommandEllipse = {
    sigmaX: baseSigmaM * 0.85,
    sigmaZ: baseSigmaM * 1.18,
    angleRad: ((90 - p.armSlotDeg) * Math.PI) / 180 * 0.65,
    sigmaAngleDeg,
  };

  return {
    maxVeloKmh,
    expectedVeloKmh,
    expectedRpm,
    bauerUnits,
    effectiveRom,
    etaRom,
    armEffective,
    cesComposite,
    bottleneckPart: bottleneck.key,
    bottleneckLabelJa: bottleneck.label,
    extensionM,
    releasePos: [x0, y0, z0],
    naturalTiltDeg,
    expectedElbowTorqueNm,
    elbowCapacityNm,
    commandEllipse,
    romPenalty,
    forceVelocityPenalty,
  };
}

/**
 * Generate biomechanical kinetic chain angular velocity curve (0..150ms).
 * Pelvis (~30%, 650°/s) -> Trunk (~50%, 1100°/s) -> Elbow (~90%, 2400°/s) -> Shoulder (~98%, 4800°/s).
 */
export function buildKineticChainCurve(
  p: PitcherPhysique,
  timing: TimingInput,
  etaSeq: number,
): KineticChainPoint[] {
  const totalMs = 150;
  const pts: KineticChainPoint[] = [];

  const pelvisPeak = 45 + timing.dtPlantMs * 0.6;
  const trunkPeak = 75 + timing.dtTrunkMs * 0.85;
  const elbowPeak = 135 + timing.dtReleaseMs * 0.35;
  const shoulderPeak = 146 + timing.dtReleaseMs * 0.4;

  const pAmp = 540 + 180 * p.legStrength;
  const tAmp = (920 + 300 * p.trunkPower) * (0.85 + 0.15 * etaSeq);
  const eAmp = (2050 + 520 * p.armCapacity) * (0.85 + 0.15 * etaSeq);
  const sAmp = (4000 + 1150 * p.armCapacity) * (0.82 + 0.18 * etaSeq);

  for (let i = 0; i <= 30; i++) {
    const pct = (i / 30) * 100;
    const ms = (i / 30) * totalMs;
    const gauss = (center: number, sigma: number) =>
      Math.exp(-0.5 * Math.pow((ms - center) / sigma, 2));

    pts.push({
      pct,
      ms,
      pelvis: Math.round(pAmp * gauss(pelvisPeak, 18)),
      trunk: Math.round(tAmp * gauss(trunkPeak, 16)),
      elbow: Math.round(eAmp * gauss(elbowPeak, 12)),
      shoulder: Math.round(sAmp * gauss(shoulderPeak, 8)),
    });
  }
  return pts;
}

/**
 * Generate a single concise root-cause diagnostic message explaining *why* the pitch did what it did.
 */
function buildCauseDiagnosis(params: {
  timing: TimingInput;
  etaSeq: number;
  missDxCm: number;
  missDzCm: number;
  missDistCm: number;
  elbowTorqueNm: number;
  elbowCapacityNm: number;
  summary: BiomechSummary;
  fatigue: FatigueState;
  speedKmh: number;
  ivbCm: number;
  gripNameJa: string;
}): CauseDiagnosis {
  const {
    timing,
    missDxCm,
    missDzCm,
    missDistCm,
    elbowTorqueNm,
    elbowCapacityNm,
    summary,
    fatigue,
    ivbCm,
    gripNameJa,
  } = params;

  const torqueRatio = elbowTorqueNm / Math.max(1, elbowCapacityNm);

  // 1. Check severe elbow overload first
  if (fatigue.injuryStage === 'warning' || fatigue.injuryStage === 'injured') {
    return {
      headlineJa: `肘負荷が危険域（${Math.round(elbowTorqueNm)} N·m / 耐性 ${Math.round(elbowCapacityNm)}）`,
      detailJa: '組織ダメージが蓄積し出力が制限されています。育成画面で「積極的休養」を入れて回復してください。',
      severity: 'danger',
      factorTag: '肘ダメージ警告',
    };
  }

  // 2. Check trunk early opening (classic arm drag -> high miss + elbow torque spike)
  if (timing.dtTrunkMs <= -10) {
    const ms = Math.abs(Math.round(timing.dtTrunkMs));
    return {
      headlineJa: `体幹の開きが ${ms}ms 早い → 腕が遅れて高めへ ${Math.round(Math.abs(missDzCm))}cm 抜け`,
      detailJa: `運動連鎖の崩れで肘トルクが ${Math.round(elbowTorqueNm)} N·m へ上昇。接地後に一瞬タメを作って回旋しよう。`,
      severity: 'warn',
      factorTag: '体幹早開き',
    };
  }

  // 3. Check release timing error
  if (Math.abs(timing.dtReleaseMs) >= 10) {
    const ms = Math.abs(Math.round(timing.dtReleaseMs));
    const early = timing.dtReleaseMs < 0;
    return {
      headlineJa: early
        ? `リリースが ${ms}ms 早い → 高めへ ${Math.round(Math.max(4, missDzCm))}cm すっぽ抜け`
        : `リリースが ${ms}ms 遅い → 低めへ ${Math.round(Math.max(4, -missDzCm))}cm 引っ掛け`,
      detailJa: early
        ? '指先にかかる前に離れています。体幹回旋からもう半拍待って叩き込もう。'
        : '離すタイミングが遅れベース手前方向へ押し込んでいます。リリース点をわずかに手前へ。',
      severity: 'warn',
      factorTag: early ? '早リリース' : '遅リリース',
    };
  }

  // 4. Check plant timing error
  if (Math.abs(timing.dtPlantMs) >= 14) {
    const ms = Math.abs(Math.round(timing.dtPlantMs));
    return {
      headlineJa: `踏み出し接地が ${ms}ms ズレ → 連鎖効率低下で球速ロス`,
      detailJa: '下半身のエネルギーが体幹へ伝わり切っていません。1拍目の接地リズムを安定させよう。',
      severity: 'info',
      factorTag: '接地タイミング',
    };
  }

  // 5. Check biomechanical ROM / Force-Velocity bottleneck
  if (summary.romPenalty > 0.08) {
    return {
      headlineJa: `筋肥大による可動域低下（ROM -${Math.round(summary.romPenalty * 100)}%）が球速を抑制`,
      detailJa: '筋量が閾値(0.65)を超え胸郭・肩の可動域が狭まっています。モビリティ強化で捻転差を取り戻そう。',
      severity: 'info',
      factorTag: '可動域トレードオフ',
    };
  }

  // 6. Check command miss from fatigue / over-effort
  if (missDistCm > 16) {
    const dirH = missDxCm > 5 ? '外/右' : missDxCm < -5 ? '内/左' : '';
    const dirV = missDzCm > 5 ? '高め' : missDzCm < -5 ? '低め' : '';
    const dirStr = `${dirH}${dirV}` || 'コース外';
    if (fatigue.shortFatigue > 0.45) {
      return {
        headlineJa: `短期疲労によるばらつき拡大 → ${dirStr}へ ${Math.round(missDistCm)}cm ズレ`,
        detailJa: '投球数増加でリリース再現性が低下中。出力を90%前後に落とすと制球楕円が絞れます。',
        severity: 'warn',
        factorTag: '疲労コマンド低下',
      };
    }
    return {
      headlineJa: `高出力によるリリースばらつき → ${dirStr}へ ${Math.round(missDistCm)}cm ズレ`,
      detailJa: '腕の振り面に沿った自然なコマンド誤差。制球重視の場面では出力を90%付近へ調整しよう。',
      severity: 'info',
      factorTag: 'コマンド誤差',
    };
  }

  // 7. Great execution!
  if (torqueRatio > 0.92) {
    return {
      headlineJa: `狙い通り（誤差 ${missDistCm.toFixed(1)}cm）だが高トルク（${Math.round(elbowTorqueNm)} N·m）`,
      detailJa: `${gripNameJa}の質は極上。前腕疲労の蓄積に気をつけながら配球を組み立てよう。`,
      severity: 'great',
      factorTag: '高品質・高負荷',
    };
  }

  return {
    headlineJa: `理想的な運動連鎖！狙いから誤差 ${missDistCm.toFixed(1)}cm（IVB ${ivbCm >= 0 ? '+' : ''}${ivbCm.toFixed(1)}cm）`,
    detailJa: `骨盤→体幹→腕の伝達効率が極めて高く、${gripNameJa}の本来の軌道が出せています。`,
    severity: 'great',
    factorTag: 'ナイスピッチ',
  };
}

/**
 * Predict nominal trajectory (zero random dispersion, zero timing error) for instant interactive preview
 * when dragging the 3D ball or moving the aim target!
 */
export function simulatePreviewTrajectory(
  physique: PitcherPhysique,
  fatigue: FatigueState,
  design: PitchDesign,
) {
  const summary = evaluateBiomechanics(physique, fatigue, design);
  const grip = PITCH_GRIPS[design.gripId];
  const speedMs = summary.expectedVeloKmh / 3.6;
  const Cs = 0.06 * grip.seamAsym * Math.min(1, summary.expectedRpm / 2000);

  const { v0, omega, sswDir } = solveLaunchVelocity({
    p0: summary.releasePos,
    speedMs,
    rpm: summary.expectedRpm,
    tiltDeg: design.tiltDeg,
    gyroDeg: design.gyroDeg,
    Cs,
    sswDirDeg: grip.sswDirDeg,
    targetX: design.targetX,
    targetZ: design.targetZ,
  });

  const trajectory = simulateTrajectory(
    summary.releasePos,
    v0,
    omega,
    { K: DRAG_K, Cs, n: sswDir, spinOn: true },
    0.004,
  );
  const noSpinTrajectory = simulateTrajectory(
    summary.releasePos,
    v0,
    [0, 0, 0],
    { K: DRAG_K, Cs: 0, n: [0, 0, 1], spinOn: false },
    0.004,
  );

  const metrics = computePitchMetrics({
    trajectory,
    noSpinTrajectory,
    speedKmh: summary.expectedVeloKmh,
    rpm: summary.expectedRpm,
    bauerUnits: summary.bauerUnits,
    tiltDeg: design.tiltDeg,
    gyroDeg: design.gyroDeg,
    spinEfficiency: Math.cos((design.gyroDeg * Math.PI) / 180),
    extensionM: summary.extensionM,
    design,
  });

  return { summary, trajectory, noSpinTrajectory, metrics };
}

/**
 * Execute a full pitch simulation:
 * Physique + Fatigue + PitchDesign + TimingInput + Seed -> Release -> RK4 Trajectory -> Metrics + Diagnosis + FatigueDelta.
 */
export function executePitchSimulation(params: {
  physique: PitcherPhysique;
  fatigue: FatigueState;
  design: PitchDesign;
  timing: TimingInput;
  seed: number;
  previousPitch?: SimulatedPitch;
}): SimulatedPitch {
  const { physique, fatigue, design, timing, seed, previousPitch } = params;
  const rng = new SeededRng(seed);
  const grip = PITCH_GRIPS[design.gripId];

  const summary = evaluateBiomechanics(physique, fatigue, design);
  const etaSeq = computeSeqEfficiency(timing);

  // Actual speed incorporates kinetic chain efficiency ONLY on the dynamic kinetic term:
  // v = (105 + 62 * Q * eta_seq * eta_rom * eta_fat) * effort^0.5 * grip.veloRatio
  const combinedFatigue = clamp(
    0.60 * fatigue.shortFatigue + 0.40 * fatigue.dailyFatigue,
    0,
    1.2,
  );
  const injuryInfo = getInjuryStageInfo(fatigue.injuryStage);
  const etaFat = clamp((1 - 0.11 * combinedFatigue) * injuryInfo.veloPenalty, 0.65, 1.0);
  const speedKmh =
    (105 + 62 * summary.cesComposite * etaSeq * summary.etaRom * etaFat) *
    Math.pow(design.effort, 0.5) *
    grip.veloRatio;
  const speedMs = speedKmh / 3.6;

  // Actual RPM scales with actual speed and slight timing drop
  const vMph = speedKmh / 1.609344;
  const rpm =
    summary.bauerUnits *
    vMph *
    grip.kPitchSpin *
    (1 - 0.08 * clamp(fatigue.forearmFatigue, 0, 1));

  // Elbow torque rises when kinetic chain breaks down or trunk opens early (arm drag):
  // Effort-driven arm load stays high even as ball speed drops from poor sequencing!
  const intendedSpeedMs = summary.expectedVeloKmh / 3.6;
  const earlyTrunkFactor = timing.dtTrunkMs < 0 ? Math.abs(timing.dtTrunkMs) / 35 : 0;
  const elbowTorqueNm =
    90 *
    (physique.weightKg / 95) *
    (physique.heightM / 1.88) *
    Math.pow(intendedSpeedMs / 42, 2) *
    (1 + 0.65 * (1 - etaSeq) + 0.32 * earlyTrunkFactor);

  // Solve nominal aim launch velocity first (pitcher intends to hit targetX, targetZ)
  const Cs = 0.06 * grip.seamAsym * Math.min(1, rpm / 2000);
  const nominal = solveLaunchVelocity({
    p0: summary.releasePos,
    speedMs: summary.expectedVeloKmh / 3.6, // Pitcher aims assuming nominal velocity!
    rpm: summary.expectedRpm,
    tiltDeg: design.tiltDeg,
    gyroDeg: design.gyroDeg,
    Cs,
    sswDirDeg: grip.sswDirDeg,
    targetX: design.targetX,
    targetZ: design.targetZ,
  });

  // Deterministic timing errors -> angular deviations (0.4 deg per 10ms, tuned for playability)
  // Early release (dtReleaseMs < 0) -> positive pitch error (high); Late -> low
  // Early trunk (dtTrunkMs < 0) -> arm drag -> high (+pitch) & arm-side leak (-yaw in catcher view)
  const pitchTimingErrDeg =
    -timing.dtReleaseMs * 0.045 + (timing.dtTrunkMs < 0 ? Math.abs(timing.dtTrunkMs) * 0.055 : 0);
  const yawTimingErrDeg =
    timing.dtTrunkMs * 0.022 + timing.dtPlantMs * 0.014;

  // Stochastic command dispersion (2D elliptical Gaussian rotated along arm slot plane)
  const seqDispMult = 1 + 0.5 * (1 - etaSeq);
  const sigmaDeg = summary.commandEllipse.sigmaAngleDeg * seqDispMult;
  const g1 = rng.nextGaussian() * sigmaDeg * 0.62; // horizontal local
  const g2 = rng.nextGaussian() * sigmaDeg * 0.82; // vertical local
  const ang = summary.commandEllipse.angleRad;
  const randYawDeg = g1 * Math.cos(ang) - g2 * Math.sin(ang);
  const randPitchDeg = g1 * Math.sin(ang) + g2 * Math.cos(ang);

  const totalYawErrDeg = yawTimingErrDeg + randYawDeg;
  const totalPitchErrDeg = pitchTimingErrDeg + randPitchDeg;

  // Apply actual velocity magnitude + angular error
  const nominalScaled: V3 = [
    nominal.v0[0] * (speedMs / (summary.expectedVeloKmh / 3.6)),
    nominal.v0[1] * (speedMs / (summary.expectedVeloKmh / 3.6)),
    nominal.v0[2] * (speedMs / (summary.expectedVeloKmh / 3.6)),
  ];
  const v0Actual = applyAngularError(nominalScaled, totalYawErrDeg, totalPitchErrDeg);

  // Small natural tilt jitter (±3 deg)
  const actualTiltDeg = ((design.tiltDeg + rng.nextGaussian() * 2.5) % 360 + 360) % 360;
  const actualGyroDeg = clamp(design.gyroDeg + rng.nextGaussian() * 2.0, -89, 89);

  const omegaActual = buildSpinVector(rpm, actualTiltDeg, actualGyroDeg, v0Actual);
  const sswDirActual = buildSswDirection(grip.sswDirDeg, v0Actual);

  const trajectory = simulateTrajectory(
    summary.releasePos,
    v0Actual,
    omegaActual,
    { K: DRAG_K, Cs, n: sswDirActual, spinOn: true },
    0.002,
  );
  const noSpinTrajectory = simulateTrajectory(
    summary.releasePos,
    v0Actual,
    [0, 0, 0],
    { K: DRAG_K, Cs: 0, n: [0, 0, 1], spinOn: false },
    0.002,
  );

  const spinEfficiency = Math.cos((actualGyroDeg * Math.PI) / 180);
  const metrics = computePitchMetrics({
    trajectory,
    noSpinTrajectory,
    speedKmh,
    rpm,
    bauerUnits: summary.bauerUnits,
    tiltDeg: actualTiltDeg,
    gyroDeg: actualGyroDeg,
    spinEfficiency,
    extensionM: summary.extensionM,
    design,
  });

  const tunnel = previousPitch
    ? computeTunnelMetrics(trajectory, previousPitch.trajectory)
    : undefined;

  const kineticChain = buildKineticChainCurve(physique, timing, etaSeq);

  // Fatigue & tissue damage deltas (high-effort throws cause steep non-linear damage: (tau/cap)^7)
  const shortDelta = 0.012 * Math.pow(design.effort, 2.5) * (1.2 - 0.3 * physique.legStrength);
  const forearmDelta = 0.011 * grip.forearmLoadMult * (rpm / 2300);
  const ratio = elbowTorqueNm / Math.max(1, summary.elbowCapacityNm);
  const damageDelta = 0.014 * Math.pow(ratio, 7);

  const diagnosis = buildCauseDiagnosis({
    timing,
    etaSeq,
    missDxCm: metrics.missDxCm,
    missDzCm: metrics.missDzCm,
    missDistCm: metrics.missDistCm,
    elbowTorqueNm,
    elbowCapacityNm: summary.elbowCapacityNm,
    summary,
    fatigue,
    speedKmh,
    ivbCm: metrics.ivbCm,
    gripNameJa: grip.nameJa,
  });

  return {
    id: `pitch-${seed}-${Date.now()}`,
    seed,
    timestamp: Date.now(),
    gripId: design.gripId,
    design: { ...design },
    timing: { ...timing },
    release: {
      p0: summary.releasePos,
      v0: v0Actual,
      omega: omegaActual,
      speedMs,
      speedKmh,
      rpm,
      bauerUnits: summary.bauerUnits,
      tiltDeg: actualTiltDeg,
      gyroDeg: actualGyroDeg,
      spinEfficiency,
      extensionM: summary.extensionM,
      etaSeq,
      elbowTorqueNm,
      seamAsym: grip.seamAsym,
      sswDir: sswDirActual,
      Cs,
    },
    trajectory,
    noSpinTrajectory,
    metrics,
    tunnel,
    kineticChain,
    diagnosis,
    fatigueDelta: {
      shortDelta,
      forearmDelta,
      damageDelta,
    },
  };
}
