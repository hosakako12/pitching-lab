import { GRAVITY_MS2, STRIKE_ZONE, Y_DECISION, Y_PLATE, sampleAtY } from './physics';
import { SeededRng, clamp, sigmoid } from './rng';
import type {
  AtBatOutcomeType,
  BatterArchetype,
  BatterResult,
  PitcherPhysique,
  SimulatedPitch,
} from './types';

/**
 * Physics-grounded Batter AI:
 * The batter NEVER sees the true trajectory after the decision point (y = 7.2m).
 * Instead, the batter predicts plate crossing position and arrival time by:
 * 1) Extrapolating linear velocity + gravity from y = 7.2m to y = Y_PLATE
 * 2) Adding expected break for the pitcher's arm slot & average fastball expectation
 * 3) Blending with pitch-sequence prior (recent pitches & count)
 *
 * Spatial error e_s and timing error e_t naturally produce tunneling, rising fastballs,
 * and velocity-differential whiffs WITHOUT artificial magic bonuses!
 */
export function evaluateBatterAtBat(params: {
  pitch: SimulatedPitch;
  physique: PitcherPhysique;
  batter: BatterArchetype;
  recentPitches: SimulatedPitch[];
  balls: number;
  strikes: number;
  seed: number;
}): BatterResult {
  const { pitch, physique, batter, recentPitches, balls, strikes, seed } = params;
  const rng = new SeededRng(seed ^ 0x9e3779b9);

  const dec = sampleAtY(pitch.trajectory, Y_DECISION);
  const plate = sampleAtY(pitch.trajectory, Y_PLATE);

  // Remaining distance from decision point to plate
  const remY = Y_DECISION - Y_PLATE;
  const speedYAtDec = Math.max(8, -dec.v[1]);

  // Expected arrival time based on pitch speed at decision point blended with prior velocity expectation
  const lastPitch = recentPitches[recentPitches.length - 1];
  const expectedVeloKmh = lastPitch
    ? 0.55 * lastPitch.metrics.speedKmh + 0.45 * pitch.metrics.speedKmh
    : pitch.metrics.speedKmh * 0.5 + 148 * 0.5;
  const expectedSpeedY = (expectedVeloKmh / 3.6) * 0.92;
  const blendedSpeedY = 0.68 * speedYAtDec + 0.32 * expectedSpeedY;
  const tRemPred = remY / Math.max(8, blendedSpeedY);

  // Expected break from arm slot (batters expect an average ~30cm IVB fastball + arm-slot HB)
  // High-IVB pitches rise ABOVE batter expectation; breaking balls drop BELOW it!
  const alphaRad = (physique.armSlotDeg * Math.PI) / 180;
  const expectedMagnusAz = 3.2 * Math.sin(alphaRad) + 1.2; // ~3.5-4.3 m/s^2 upward lift expected
  const expectedMagnusAx = -2.2 * Math.cos(alphaRad);      // RHP arm-side expectation

  // If pitcher repeated the exact same grip consecutively, batter adapts prior!
  const repeatedSameGrip =
    recentPitches.length >= 1 &&
    recentPitches[recentPitches.length - 1].gripId === pitch.gripId;
  const adaptation = repeatedSameGrip ? 0.42 : 0.14;

  // Linear + gravity + expected-break extrapolation from decision point
  const rawPredX = dec.p[0] + dec.v[0] * tRemPred + 0.5 * expectedMagnusAx * tRemPred * tRemPred;
  const rawPredZ =
    dec.p[2] + dec.v[2] * tRemPred + 0.5 * (-GRAVITY_MS2 + expectedMagnusAz) * tRemPred * tRemPred;

  // Batter's skill + adaptation reduces blind extrapolation error slightly
  const readGain = clamp(0.15 + 0.25 * batter.skill + adaptation, 0.15, 0.72);
  const predictedX = rawPredX + (plate.p[0] - rawPredX) * readGain;
  const predictedZ = rawPredZ + (plate.p[2] - rawPredZ) * readGain;

  const actualTimeMs = plate.t * 1000;
  const predictedTimeMs = (dec.t + tRemPred) * 1000;

  // Spatial and temporal errors
  const spatialErrorM = Math.hypot(plate.p[0] - predictedX, plate.p[2] - predictedZ);
  const timingErrorS = Math.abs(actualTimeMs - predictedTimeMs) / 1000;

  // Decide whether the batter swings based on PREDICTED location & count
  const distOutsideX = Math.max(0, Math.abs(predictedX) - STRIKE_ZONE.halfWidth);
  const distOutsideZ = Math.max(
    0,
    STRIKE_ZONE.zBottom - predictedZ,
    predictedZ - STRIKE_ZONE.zTop,
  );
  const outsideM = Math.hypot(distOutsideX, distOutsideZ);

  // Two-strike protection increases swing rate; 3-ball count decreases it
  const countBias = (strikes === 2 ? 0.24 : 0) - (balls === 3 ? 0.22 : 0);
  const chaseDecay = Math.exp(-outsideM / (0.14 * (1.25 - 0.7 * batter.eyeDiscipline)));
  const swingProb = clamp(
    (outsideM < 0.01 ? 0.62 + 0.30 * batter.aggression : 0.48 * batter.aggression * chaseDecay) +
      countBias,
    0.04,
    0.96,
  );

  const swung = rng.next() < swingProb;

  // Whiff probability from Opus 5.6 formula:
  // P(whiff | swing) = sigmoid(-2.2 + e_s/0.05 + |e_t|/0.012 - batter.skill)
  const whiffProb = sigmoid(-2.2 + spatialErrorM / 0.05 + timingErrorS / 0.012 - batter.skill * 1.1);

  if (!swung) {
    const outcome: AtBatOutcomeType = pitch.metrics.isStrike ? 'called_strike' : 'ball';
    return {
      swung: false,
      predictedX,
      predictedZ,
      predictedTimeMs,
      spatialErrorCm: spatialErrorM * 100,
      timingErrorMs: timingErrorS * 1000,
      whiffProbPct: whiffProb * 100,
      outcome,
      outcomeLabelJa: outcome === 'called_strike' ? '見逃しストライク' : 'ボール',
      explanationJa:
        outcome === 'called_strike'
          ? `打者は予測位置(${(predictedX * 100).toFixed(0)}cm)をボールと判断し見送り → ゾーン内着弾！`
          : `打者はゾーン外を見極め（予測ズレ ${(spatialErrorM * 100).toFixed(1)}cm）。`,
    };
  }

  // Batter swung! Check whiff vs contact quality
  const roll = rng.next();
  if (roll < whiffProb) {
    const tunnelBonusNote =
      pitch.tunnel && pitch.tunnel.dTunnelCm <= 7.0
        ? `前球とのトンネル(D=${pitch.tunnel.dTunnelCm.toFixed(1)}cm)で`
        : '';
    return {
      swung: true,
      predictedX,
      predictedZ,
      predictedTimeMs,
      spatialErrorCm: spatialErrorM * 100,
      timingErrorMs: timingErrorS * 1000,
      whiffProbPct: whiffProb * 100,
      outcome: 'swinging_strike',
      outcomeLabelJa: '空振りストライク！',
      explanationJa: `${tunnelBonusNote}予測から空間 ${(spatialErrorM * 100).toFixed(1)}cm・タイミング ${(timingErrorS * 1000).toFixed(0)}ms ズレて空振り！`,
    };
  }

  // Contact made — quality depends inversely on spatial/timing error + hot zone match
  const hotDist = Math.hypot(plate.p[0] - batter.hotZone.x, plate.p[2] - batter.hotZone.z);
  const contactScore = clamp(
    1.0 - spatialErrorM / 0.14 - timingErrorS / 0.028 + (hotDist < 0.16 ? 0.18 : -0.08),
    0,
    1.15,
  );

  // Foul ball on marginal contact
  if (contactScore < 0.34) {
    return {
      swung: true,
      predictedX,
      predictedZ,
      predictedTimeMs,
      spatialErrorCm: spatialErrorM * 100,
      timingErrorMs: timingErrorS * 1000,
      whiffProbPct: whiffProb * 100,
      outcome: 'foul',
      outcomeLabelJa: 'ファウル',
      explanationJa: `芯を外すも（空間誤差 ${(spatialErrorM * 100).toFixed(1)}cm）バットにかすりファウル。`,
    };
  }

  const exitVeloKmh = Math.round(
    108 + contactScore * (44 + 26 * batter.power) + (rng.next() - 0.5) * 12,
  );
  // Steep VAA or low IVB produces groundballs; flat VAA + meatball produces lift
  const launchAngleDeg = Math.round(
    8 + (plate.p[2] - 0.72) * 35 + pitch.metrics.vaaDeg * 2.2 + (rng.next() - 0.5) * 24,
  );

  let outcome: AtBatOutcomeType;
  let outcomeLabelJa: string;
  if (exitVeloKmh >= 158 && launchAngleDeg >= 20 && launchAngleDeg <= 36) {
    outcome = 'homerun';
    outcomeLabelJa = 'ホームラン！';
  } else if (exitVeloKmh >= 146 && launchAngleDeg >= 10 && launchAngleDeg <= 28) {
    outcome = 'double';
    outcomeLabelJa = 'ツーベースヒット';
  } else if (contactScore >= 0.62 && launchAngleDeg >= 4 && launchAngleDeg <= 24) {
    outcome = 'single';
    outcomeLabelJa = 'ヒット（単打）';
  } else if (launchAngleDeg < 8) {
    outcome = 'groundout';
    outcomeLabelJa = '内野ゴロ（アウト）';
  } else {
    outcome = 'flyout';
    outcomeLabelJa = '外野フライ（アウト）';
  }

  return {
    swung: true,
    predictedX,
    predictedZ,
    predictedTimeMs,
    spatialErrorCm: spatialErrorM * 100,
    timingErrorMs: timingErrorS * 1000,
    whiffProbPct: whiffProb * 100,
    outcome,
    outcomeLabelJa,
    exitVeloKmh,
    launchAngleDeg,
    explanationJa: `打球速度 ${exitVeloKmh}km/h・角度 ${launchAngleDeg}°（予測ズレ ${(spatialErrorM * 100).toFixed(1)}cm / ${(timingErrorS * 1000).toFixed(0)}ms）`,
  };
}
