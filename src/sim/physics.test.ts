import { describe, expect, it } from 'vitest';
import { computePitchMetrics, computeTunnelMetrics } from './metrics';
import {
  DRAG_K,
  MOUND_RUBBER_Y,
  Y_PLATE,
  buildSpinVector,
  buildSswDirection,
  simulateTrajectory,
  solveLaunchVelocity,
} from './physics';
import { INITIAL_FATIGUE, PITCHER_PRESETS, PITCH_GRIPS } from './presets';
import { evaluateBiomechanics, executePitchSimulation } from './biomech';
import type { PitchDesign } from './types';

function testCalibrationPitch(params: {
  speedKmh: number;
  rpm: number;
  effPct: number;
  tiltDeg: number;
  seamAsym: number;
  sswDirDeg: number;
}) {
  const { speedKmh, rpm, effPct, tiltDeg, seamAsym, sswDirDeg } = params;
  const gyroDeg = (Math.acos(effPct / 100) * 180) / Math.PI;
  const extensionM = 1.90;
  const p0: [number, number, number] = [-0.45, MOUND_RUBBER_Y - extensionM, 1.80];
  const speedMs = speedKmh / 3.6;
  const Cs = 0.06 * seamAsym * Math.min(1, rpm / 2000);

  const { v0, omega, sswDir } = solveLaunchVelocity({
    p0,
    speedMs,
    rpm,
    tiltDeg,
    gyroDeg,
    Cs,
    sswDirDeg,
    targetX: 0,
    targetZ: 0.78,
  });

  const traj = simulateTrajectory(p0, v0, omega, { K: DRAG_K, Cs, n: sswDir, spinOn: true }, 0.002);
  const noSpin = simulateTrajectory(
    p0,
    v0,
    [0, 0, 0],
    { K: DRAG_K, Cs: 0, n: [0, 0, 1], spinOn: false },
    0.002,
  );

  const dummyDesign: PitchDesign = {
    gripId: 'fourSeam',
    tiltDeg,
    gyroDeg,
    targetX: 0,
    targetZ: 0.78,
    effort: 1.0,
    gripQuality: 0.8,
  };

  return computePitchMetrics({
    trajectory: traj,
    noSpinTrajectory: noSpin,
    speedKmh,
    rpm,
    bauerUnits: rpm / (speedKmh / 1.609344),
    tiltDeg,
    gyroDeg,
    spinEfficiency: effPct / 100,
    extensionM,
    design: dummyDesign,
  });
}

describe('Opus 5.6 Table 2-6 Physics Calibration', () => {
  it('4-seam fastball hits IVB +38..48cm, HB +18..28cm, VAA -4..-6 deg', () => {
    const m = testCalibrationPitch({
      speedKmh: 153,
      rpm: 2400,
      effPct: 95,
      tiltDeg: 30, // 1:00
      seamAsym: PITCH_GRIPS.fourSeam.seamAsym,
      sswDirDeg: PITCH_GRIPS.fourSeam.sswDirDeg,
    });
    expect(m.ivbCm).toBeGreaterThanOrEqual(38);
    expect(m.ivbCm).toBeLessThanOrEqual(48);
    expect(m.hbCm).toBeGreaterThanOrEqual(18);
    expect(m.hbCm).toBeLessThanOrEqual(28);
    expect(m.vaaDeg).toBeLessThanOrEqual(-3.8);
    expect(m.vaaDeg).toBeGreaterThanOrEqual(-6.5);
  });

  it('Sinker hits IVB +12..25cm, HB +35..48cm', () => {
    const m = testCalibrationPitch({
      speedKmh: 151,
      rpm: 2200,
      effPct: 88,
      tiltDeg: 67.5, // 2:15
      seamAsym: PITCH_GRIPS.sinker.seamAsym,
      sswDirDeg: PITCH_GRIPS.sinker.sswDirDeg,
    });
    expect(m.ivbCm).toBeGreaterThanOrEqual(12);
    expect(m.ivbCm).toBeLessThanOrEqual(25);
    expect(m.hbCm).toBeGreaterThanOrEqual(35);
    expect(m.hbCm).toBeLessThanOrEqual(48);
  });

  it('Gyro slider hits IVB 0..+12cm, HB -8..-22cm', () => {
    const m = testCalibrationPitch({
      speedKmh: 140,
      rpm: 2400,
      effPct: 25,
      tiltDeg: 285, // 9:30
      seamAsym: PITCH_GRIPS.slider.seamAsym,
      sswDirDeg: PITCH_GRIPS.slider.sswDirDeg,
    });
    expect(m.ivbCm).toBeGreaterThanOrEqual(0);
    expect(m.ivbCm).toBeLessThanOrEqual(12);
    expect(m.hbCm).toBeGreaterThanOrEqual(-22);
    expect(m.hbCm).toBeLessThanOrEqual(-8);
  });

  it('Curveball hits IVB -30..-45cm, HB -15..-28cm, VAA -8..-11 deg', () => {
    const m = testCalibrationPitch({
      speedKmh: 129,
      rpm: 2600,
      effPct: 70,
      tiltDeg: 210, // 7:00
      seamAsym: PITCH_GRIPS.curveball.seamAsym,
      sswDirDeg: PITCH_GRIPS.curveball.sswDirDeg,
    });
    expect(m.ivbCm).toBeGreaterThanOrEqual(-45);
    expect(m.ivbCm).toBeLessThanOrEqual(-30);
    expect(m.hbCm).toBeGreaterThanOrEqual(-28);
    expect(m.hbCm).toBeLessThanOrEqual(-15);
    expect(m.vaaDeg).toBeLessThanOrEqual(-7.8);
    expect(m.vaaDeg).toBeGreaterThanOrEqual(-11.5);
  });

  it('Biomechanics trade-off: over-bulked build loses ROM and force-velocity efficiency', () => {
    const balanced = PITCHER_PRESETS[0].physique;
    const bulked = PITCHER_PRESETS[4].physique;
    const design: PitchDesign = {
      gripId: 'fourSeam',
      tiltDeg: 30,
      gyroDeg: 18,
      targetX: 0,
      targetZ: 0.78,
      effort: 1.0,
      gripQuality: 0.8,
    };
    const sBal = evaluateBiomechanics(balanced, INITIAL_FATIGUE, design);
    const sBulk = evaluateBiomechanics(bulked, INITIAL_FATIGUE, design);

    expect(sBulk.romPenalty).toBeGreaterThan(0.08);
    expect(sBulk.forceVelocityPenalty).toBeGreaterThan(0.35);
    expect(sBal.maxVeloKmh).toBeGreaterThan(sBulk.maxVeloKmh);
  });

  it('Early trunk opening causes high miss diagnosis and higher elbow torque', () => {
    const pitcher = PITCHER_PRESETS[0].physique;
    const design: PitchDesign = {
      gripId: 'fourSeam',
      tiltDeg: 28,
      gyroDeg: 18,
      targetX: 0,
      targetZ: 0.78,
      effort: 0.96,
      gripQuality: 0.85,
    };
    const good = executePitchSimulation({
      physique: pitcher,
      fatigue: INITIAL_FATIGUE,
      design,
      timing: { dtPlantMs: 0, dtTrunkMs: 0, dtReleaseMs: 0, autoMode: false },
      seed: 12345,
    });
    const earlyTrunk = executePitchSimulation({
      physique: pitcher,
      fatigue: INITIAL_FATIGUE,
      design,
      timing: { dtPlantMs: 0, dtTrunkMs: -22, dtReleaseMs: 0, autoMode: false },
      seed: 12345,
    });

    expect(earlyTrunk.release.elbowTorqueNm).toBeGreaterThan(good.release.elbowTorqueNm);
    expect(earlyTrunk.metrics.plateZ).toBeGreaterThan(good.metrics.plateZ);
    expect(earlyTrunk.diagnosis.factorTag).toBe('体幹早開き');

    const tunnel = computeTunnelMetrics(good.trajectory, earlyTrunk.trajectory);
    expect(tunnel.dTunnelCm).toBeGreaterThan(0);
    expect(Y_PLATE).toBeCloseTo(0.4318, 4);
    expect(buildSpinVector(2400, 30, 18, [0, -1, 0]).length).toBe(3);
    expect(buildSswDirection(30, [0, -1, 0]).length).toBe(3);
  });
});
