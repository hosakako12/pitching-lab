import * as THREE from 'three';
import { sampleAtTime } from '../sim/physics';
import type { PitchSimulationResult } from '../sim/pitchModel';
import type { TrajectoryPoint, V3 } from '../sim/types';
import { gripOrientation, mirrorBallAxis, releaseClip } from './releaseClip';

/** Statcast (x catcher's right, y toward the mound, z up) -> three.js, origin at the rear tip of the plate */
export const toThree = (p: V3) => new THREE.Vector3(p[0], p[2], -p[1]);

/** `n` points of a flight, evenly spaced in time. */
export function resample(path: TrajectoryPoint[], n: number): THREE.Vector3[] {
  const T = path[path.length - 1].t;
  return Array.from({ length: n }, (_, i) => toThree(sampleAtTime(path, (T * i) / (n - 1)).p));
}

/** Spin of the flying ball: writes its axis and its orientation at release, returns the rate (rad/s). */
export function worldSpin(res: PitchSimulationResult, axis: THREE.Vector3, q0: THREE.Quaternion): number {
  axis.set(res.omegaWorld[0], res.omegaWorld[2], -res.omegaWorld[1]);
  const omega = axis.length();
  if (omega > 1e-3) axis.multiplyScalar(1 / omega);
  // same seam-to-axis relation as in the hand; the clip is a right-hander's, a left-hander's ball is its mirror image
  const clip = releaseClip(res);
  const inBall = clip.axis.clone().applyQuaternion(clip.sample(0, clip.createPose()).ballQ.clone().invert());
  q0.setFromUnitVectors(res.input.lefty ? mirrorBallAxis(inBall) : inBall, axis);
  if (!Number.isFinite(q0.x)) q0.copy(gripOrientation(res.input.seam, res.input.gripStyle, res.input.seamMm));
  return omega;
}
