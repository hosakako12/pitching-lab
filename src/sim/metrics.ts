import { STRIKE_ZONE, Y_DECISION, Y_PLATE, sampleAtTime, sampleAtY } from './physics';
import type { PitchDesign, PitchMetrics, TrajectoryPoint, TunnelMetrics } from './types';

export function tiltDegToClock(tiltDeg: number): string {
  const norm = ((tiltDeg % 360) + 360) % 360;
  const totalMinutes = Math.round((norm / 360) * 720) % 720;
  let hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) hours = 12;
  return `${hours}:${minutes.toString().padStart(2, '0')}`;
}

export function computePitchMetrics(params: {
  trajectory: TrajectoryPoint[];
  noSpinTrajectory: TrajectoryPoint[];
  speedKmh: number;
  rpm: number;
  bauerUnits: number;
  tiltDeg: number;
  gyroDeg: number;
  spinEfficiency: number;
  extensionM: number;
  design: PitchDesign;
}): PitchMetrics {
  const {
    trajectory,
    noSpinTrajectory,
    speedKmh,
    rpm,
    bauerUnits,
    tiltDeg,
    gyroDeg,
    spinEfficiency,
    extensionM,
    design,
  } = params;

  const atPlate = sampleAtY(trajectory, Y_PLATE);
  const noSpinAtPlate = sampleAtY(noSpinTrajectory, Y_PLATE);

  const ivbCm = (atPlate.p[2] - noSpinAtPlate.p[2]) * 100;
  // Pitcher view: +HB = arm-side run for RHP (pitcher's right = -x in catcher view)
  const hbCm = -(atPlate.p[0] - noSpinAtPlate.p[0]) * 100;

  const vaaDeg = (Math.atan2(atPlate.v[2], -atPlate.v[1]) * 180) / Math.PI;
  const haaDeg = (Math.atan2(atPlate.v[0], -atPlate.v[1]) * 180) / Math.PI;

  const plateX = atPlate.p[0];
  const plateZ = atPlate.p[2];

  // Strike zone check (including ball radius edge)
  const isStrike =
    Math.abs(plateX) <= STRIKE_ZONE.halfWidth + STRIKE_ZONE.ballRadius &&
    plateZ >= STRIKE_ZONE.zBottom - STRIKE_ZONE.ballRadius &&
    plateZ <= STRIKE_ZONE.zTop + STRIKE_ZONE.ballRadius;

  const missDxCm = (plateX - design.targetX) * 100;
  const missDzCm = (plateZ - design.targetZ) * 100;
  const missDistCm = Math.hypot(missDxCm, missDzCm);

  // Perceived velocity: reference extension = 1.85m (~6.07 ft); +10cm extension adds ~0.9 km/h perceived
  const perceivedKmh = speedKmh * ((18.44 - 1.85) / Math.max(15.5, 18.44 - extensionM));

  return {
    speedKmh,
    speedMph: speedKmh / 1.609344,
    perceivedKmh,
    rpm,
    bauerUnits,
    tiltDeg: ((tiltDeg % 360) + 360) % 360,
    tiltClock: tiltDegToClock(tiltDeg),
    gyroDeg,
    spinEfficiencyPct: spinEfficiency * 100,
    ivbCm,
    hbCm,
    vaaDeg,
    haaDeg,
    plateX,
    plateZ,
    flightTimeMs: atPlate.t * 1000,
    extensionM,
    isStrike,
    missDistCm,
    missDxCm,
    missDzCm,
  };
}

/**
 * Compute tunneling metrics between two pitches:
 * - D_tunnel: spatial separation (x, z) at decision point y = 7.2m
 * - D_plate: spatial separation (x, z) at home plate y = 0.4318m
 * - D_sameTime: spatial separation (x, z, y) at the same elapsed time t_decision(ref)
 * - score: 100 * exp(-(D_tunnel/0.06)^2) * (1 - exp(-D_plate/0.25))
 */
export function computeTunnelMetrics(
  currPath: TrajectoryPoint[],
  prevPath: TrajectoryPoint[],
): TunnelMetrics {
  const decA = sampleAtY(currPath, Y_DECISION);
  const decB = sampleAtY(prevPath, Y_DECISION);
  const plateA = sampleAtY(currPath, Y_PLATE);
  const plateB = sampleAtY(prevPath, Y_PLATE);

  const dTunnelM = Math.hypot(decA.p[0] - decB.p[0], decA.p[2] - decB.p[2]);
  const dPlateM = Math.hypot(plateA.p[0] - plateB.p[0], plateA.p[2] - plateB.p[2]);

  // Same elapsed time comparison (using the previous pitch's decision time)
  const sameTimeA = sampleAtTime(currPath, decB.t);
  const dSameTimeM = Math.hypot(
    sameTimeA.p[0] - decB.p[0],
    sameTimeA.p[1] - decB.p[1],
    sameTimeA.p[2] - decB.p[2],
  );

  const score =
    100 *
    Math.exp(-Math.pow(dTunnelM / 0.06, 2)) *
    (1 - Math.exp(-dPlateM / 0.25));

  return {
    dTunnelCm: dTunnelM * 100,
    dPlateCm: dPlateM * 100,
    dSameTimeCm: dSameTimeM * 100,
    timeDiffMs: (plateA.t - plateB.t) * 1000,
    score: Math.round(score * 10) / 10,
    decisionPointA: decA.p,
    decisionPointB: decB.p,
  };
}
