import * as THREE from 'three';
import { BALL_RADIUS_M, sampleAtTime, sampleAtY, Y_PLATE } from '../sim/physics';
import type { PitchSimulationResult } from '../sim/pitchModel';
import type { V3 } from '../sim/types';
import { T_MAX, T_MIN, type ReleasePose } from './releaseClip';

/**
 * From the fingertips to the mitt.
 *
 * Statcast: origin at the rear tip of the plate, +x catcher's right (= pitcher's left), +y to the mound, +z up.
 * Scene:    origin at the ball centre at release, +X pitcher's right, +Y up, -Z toward the catcher.
 */
export function statcastToScene(p: V3, p0: V3, out = new THREE.Vector3()): THREE.Vector3 {
  // "0 -" keeps the release point at +0 instead of -0
  return out.set(0 - (p[0] - p0[0]), p[2] - p0[2], 0 - (p0[1] - p[1]));
}

/** Share of vertical speed a baseball keeps on dirt. */
const RESTITUTION = 0.5;

export class FlightTrack {
  readonly p0: V3;
  readonly flightMs: number;
  /** Where the ball is caught, and where it would have arrived without spin (scene, as drawn). */
  readonly arrival = new THREE.Vector3();
  readonly ghostArrival = new THREE.Vector3();
  /** The pitch would pass below ground level: it is caught on one hop. */
  readonly bounces: boolean;
  private readonly res: PitchSimulationResult;
  private readonly ghostMs: number;

  constructor(res: PitchSimulationResult) {
    this.res = res;
    this.p0 = res.trajectory[0].p;
    this.flightMs = res.flightTimeMs;
    this.ghostMs = sampleAtY(res.noSpinTrajectory, Y_PLATE).t * 1000;
    this.bounces = res.plateZ < BALL_RADIUS_M;
    this.shown(res.flightTimeMs, this.arrival);
    this.shownGhost(this.ghostMs, this.ghostArrival);
  }

  /** Exact simulated ball centre. */
  position(tMs: number, out = new THREE.Vector3()): THREE.Vector3 {
    const t = Math.min(Math.max(tMs, 0), this.flightMs);
    return statcastToScene(sampleAtTime(this.res.trajectory, t / 1000).p, this.p0, out);
  }

  /** The same launch with the spin removed. */
  ghost(tMs: number, out = new THREE.Vector3()): THREE.Vector3 {
    const t = Math.min(Math.max(tMs, 0), this.ghostMs);
    return statcastToScene(sampleAtTime(this.res.noSpinTrajectory, t / 1000).p, this.p0, out);
  }

  /** The simulation ignores the ground; on screen a ball that would go under it takes a hop instead. */
  private hop(p: THREE.Vector3): THREE.Vector3 {
    const floor = BALL_RADIUS_M - this.p0[2];
    if (p.y < floor) p.y = floor + RESTITUTION * (floor - p.y);
    return p;
  }

  shown(tMs: number, out = new THREE.Vector3()): THREE.Vector3 {
    return this.hop(this.position(tMs, out));
  }

  shownGhost(tMs: number, out = new THREE.Vector3()): THREE.Vector3 {
    return this.hop(this.ghost(tMs, out));
  }

  /** Metres left to the front of the plate. */
  remaining(tMs: number): number {
    const t = Math.min(Math.max(tMs, 0), this.flightMs);
    return Math.max(0, sampleAtTime(this.res.trajectory, t / 1000).p[1] - Y_PLATE);
  }
}

// ------------------------------------------------------------------ the arm after the clip
/** The arm has sunk out of the frame (ms). */
export const HAND_GONE = 90;
const X_AXIS = new THREE.Vector3(1, 0, 0);
const settleQ = new THREE.Quaternion();
/** Past the end of the clip the arm keeps falling across the body instead of hanging in the air. */
export function settleHand(p: ReleasePose, t: number): void {
  if (t <= T_MAX) return;
  const u = THREE.MathUtils.smoothstep(t, T_MAX, HAND_GONE);
  p.wristPos.x -= 0.12 * u;
  p.wristPos.y -= 0.62 * u;
  p.wristPos.z -= 0.04 * u;
  p.forearmQ.premultiply(settleQ.setFromAxisAngle(X_AXIS, -0.7 * u));
}

// ------------------------------------------------------------------ one ruler for the release and the flight
/** The 30 ms of the release keep more than half of the ruler. */
export const RELEASE_FRAC = 0.56;

export function msToFrac(ms: number, flightMs: number): number {
  const t = Math.min(Math.max(ms, T_MIN), flightMs);
  if (t <= T_MAX) return (RELEASE_FRAC * (t - T_MIN)) / (T_MAX - T_MIN);
  return RELEASE_FRAC + ((1 - RELEASE_FRAC) * (t - T_MAX)) / (flightMs - T_MAX);
}

export function fracToMs(frac: number, flightMs: number): number {
  const f = Math.min(Math.max(frac, 0), 1);
  if (f <= RELEASE_FRAC) return T_MIN + (f / RELEASE_FRAC) * (T_MAX - T_MIN);
  return T_MAX + ((f - RELEASE_FRAC) / (1 - RELEASE_FRAC)) * (flightMs - T_MAX);
}

/** 0.1 ms steps while the ball is in the hand, 1 ms steps in flight, and exactly the catch at the end. */
export function quantizeMs(ms: number, flightMs: number): number {
  if (ms >= flightMs - 0.5) return flightMs;
  if (ms > T_MAX) return Math.max(T_MAX, Math.round(ms));
  return Math.max(T_MIN, Math.round(ms * 10) / 10);
}
