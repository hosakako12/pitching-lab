import { sampleAtY, Y_DECISION, Y_PLATE } from './physics';
import { formatClockHours, resolveGripStyle, type PitcherInput, type PitchSimulationResult } from './pitchModel';

/** A movement shorter than this (cm) has no direction worth naming. */
export const LEAST_CM = 5;

/** Clock face of a movement as the pitcher sees it: 12:00 up, 3:00 to the pitcher's right. */
export const directionJa = (hb: number, ivb: number, lefty: boolean): string | null =>
  Math.hypot(hb, ivb) < LEAST_CM ? null : formatClockHours((Math.atan2(lefty ? -hb : hb, ivb) * 6) / Math.PI);

/** Turn (deg, -180..180) from one movement to another, + clockwise as the pitcher sees it. Null when either is too short. */
export function turnDeg(from: [number, number], to: [number, number], lefty: boolean): number | null {
  if (Math.hypot(...from) < LEAST_CM || Math.hypot(...to) < LEAST_CM) return null;
  const d = ((Math.atan2(to[0], to[1]) - Math.atan2(from[0], from[1])) * 180) / Math.PI;
  const turn = ((((d + 180) % 360) + 360) % 360) - 180;
  return (lefty ? -turn : turn) + 0;
}

/** What the seams add to the direction the spin alone would give (deg). */
export const seamTurnDeg = (r: PitchSimulationResult): number | null =>
  turnDeg([r.hbMagnusCm, r.ivbMagnusCm], [r.hbCm, r.ivbCm], r.input.lefty);

export interface PitchComparison {
  deltaHbCm: number;
  deltaIvbCm: number;
  /** Total movement, and its direction */
  deltaWidthCm: number;
  deltaDeg: number | null;
  deltaKmh: number;
  deltaRpm: number;
  /** Distance between the two balls (cm) where the batter has to decide, and at the plate */
  decisionCm: number;
  plateCm: number;
}

export function comparePitches(cur: PitchSimulationResult, base: PitchSimulationResult): PitchComparison {
  const apart = (y: number) => {
    const [a, b] = [sampleAtY(cur.trajectory, y).p, sampleAtY(base.trajectory, y).p];
    return Math.hypot(a[0] - b[0], a[2] - b[2]) * 100;
  };
  return {
    deltaHbCm: cur.hbCm - base.hbCm,
    deltaIvbCm: cur.ivbCm - base.ivbCm,
    deltaWidthCm: Math.hypot(cur.hbCm, cur.ivbCm) - Math.hypot(base.hbCm, base.ivbCm),
    deltaDeg: turnDeg([base.hbCm, base.ivbCm], [cur.hbCm, cur.ivbCm], cur.input.lefty),
    deltaKmh: Math.round(cur.release.kmh) - Math.round(base.release.kmh),
    deltaRpm: Math.round(cur.release.rpm) - Math.round(base.release.rpm),
    decisionCm: apart(Y_DECISION),
    plateCm: apart(Y_PLATE),
  };
}

/** Whether two hands do the same thing to the ball, whatever way it is written down. */
export const sameSetup = (a: PitcherInput, b: PitcherInput): boolean =>
  a.alpha === b.alpha && a.psi === b.psi && a.tau === b.tau && a.seam === b.seam && a.effort === b.effort &&
  a.grip === b.grip && a.lefty === b.lefty && resolveGripStyle(a) === resolveGripStyle(b) &&
  (a.seamMm ?? 0) === (b.seamMm ?? 0) && (a.press ?? 0) === (b.press ?? 0);
