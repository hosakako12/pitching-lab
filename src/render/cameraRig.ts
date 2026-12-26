import * as THREE from 'three';
import type { ReleaseCameraAngle } from '../store/usePitchStore';

export interface CameraRig {
  /** yaw 0 = behind the pitcher, -90 = thumb side of a right-hander */
  yaw: number;
  pitch: number;
  dist: number;
  /** aim point between wrist (0) and ball (1) */
  aim: number;
}

export const FOV = 21;

export const RIGS: Record<ReleaseCameraAngle, CameraRig> = {
  // Collinear POV: Camera -> Wrist -> Ball -> Catcher in one straight line (yaw = 0)!
  behind: { yaw: 0, pitch: 8, dist: 0.80, aim: 0.58 },
  fingers: { yaw: -62, pitch: 17, dist: 0.62, aim: 0.8 },
  side: { yaw: -92, pitch: 4, dist: 1.02, aim: 0.46 },
};

/** Unit vector from the aim point to the lens. */
export function lensDirection(yawDeg: number, pitchDeg: number, out: THREE.Vector3): THREE.Vector3 {
  const y = (yawDeg * Math.PI) / 180;
  const p = (THREE.MathUtils.clamp(pitchDeg, -80, 80) * Math.PI) / 180;
  return out.set(Math.sin(y) * Math.cos(p), Math.sin(p), Math.cos(y) * Math.cos(p));
}

/** The operator pulls out a little as the ball leaves. */
const openUp = (t: number) => THREE.MathUtils.smoothstep(t, 0, 10);
/** Lens distance and aim after the ball has gone: hand and ball share the frame. */
export const openDist = (dist: number, t: number) => dist * (1 + 0.36 * openUp(t));
export const openAim = (aim: number, t: number) => aim + (0.52 - aim) * openUp(t);

/** Where the lens waits: hand and ball at the instant of release (the ball is at the origin). */
const WINDOW = new THREE.Vector3(-0.045, -0.045, 0.012);
/** Share of the arm's travel the operator does not follow, so the hand is seen whipping through the frame. */
const LAG = 0.18;

/** Aim of a telephoto camera that is framed on the release window and pans with the arm, slightly behind it. */
export function trackAim(
  wrist: THREE.Vector3, ball: THREE.Vector3, aim: number, t: number, out: THREE.Vector3,
): THREE.Vector3 {
  out.copy(wrist).lerp(ball, openAim(aim, t));
  // sideways the lens stays on the line wrist -> ball -> catcher: the portrait frame has no room to spare
  const lag = LAG * (1 - THREE.MathUtils.smoothstep(t, 1, 7));
  out.y += (WINDOW.y - out.y) * lag;
  out.z += (WINDOW.z - out.z) * lag;
  return out;
}

/**
 * Replay speed (ms of real time per second on screen): quick entry, a slow crawl while the seam is ripped,
 * clean departure. Never stops, so the ball is always seen moving through the release.
 */
export function playbackRate(t: number): number {
  const s = THREE.MathUtils.smoothstep;
  const crawl = s(t, -5.5, -2.8) * (1 - s(t, 1.6, 4.4));
  return 11 - 9.4 * crawl;
}
export const frameWidth = (aspect: number) => Math.max(1, 0.8 / aspect);
