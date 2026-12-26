import * as THREE from 'three';
import { TARGET_BOUNDS } from '../sim/bullpen';
import { STRIKE_ZONE, Y_PLATE } from '../sim/physics';
import { INPUT_LIMITS, PITCH_RECIPES, toRelease } from '../sim/pitchModel';
import { toThree } from './statcastScene';

/** Seen from behind the mound, looking at the catcher: the pitcher's right (-x) is on the right of the screen. */
export interface BullpenShot {
  pos: THREE.Vector3;
  look: THREE.Vector3;
  fov: number;
}

/** Room the glove needs around the spot it is held at (m). */
const MITT_M = 0.13;
const EYE_M = 2.25;
/** The zone should be at least this tall on screen (CSS px), so a thumb can aim inside it. */
const ZONE_PX = 130;
/** Lens distance behind the release point (m): nearest first. */
const NEAR_M = 9;
const FAR_M = 45;

/** Every release point of one hand, from submarine to overhand. */
export function releaseArc(lefty: boolean, n: number): THREE.Vector3[] {
  const [a, b] = INPUT_LIMITS.alpha;
  return Array.from({ length: n }, (_, i) =>
    toThree(toRelease({ ...PITCH_RECIPES[0].input, alpha: a + ((b - a) * i) / (n - 1), lefty }).posWorld));
}

/** Part of the frame the read-outs leave free (normalised device coordinates). */
export function bullpenBand(viewHeight: number): { top: number; bottom: number; side: number } {
  const low = viewHeight < 330;
  return {
    top: 1 - (2 * (low ? 54 : 74)) / viewHeight,
    bottom: -1 + (2 * (low ? 70 : 102)) / viewHeight,
    side: 0.93,
  };
}

/** What stays in the frame: the glove anywhere it can be aimed, the plate, every arm slot and what has been thrown. */
export function bullpenLandmarks(hands: boolean[], arrivals: Array<[number, number]> = []): THREE.Vector3[] {
  const { x, z } = TARGET_BOUNDS;
  const at = (px: number, pz: number) => new THREE.Vector3(px, pz, -Y_PLATE);
  return [
    at(x[0] - MITT_M, 0), at(x[1] + MITT_M, 0), at(x[0] - MITT_M, z[1] + MITT_M), at(x[1] + MITT_M, z[1] + MITT_M),
    ...arrivals.flatMap(([ax, az]) => [at(ax - MITT_M, az), at(ax + MITT_M, az)]),
    ...hands.flatMap((lefty) => releaseArc(lefty, 7)),
  ];
}

const probe = new THREE.PerspectiveCamera(10, 1, 0.1, 200);
const q = new THREE.Vector3();

/**
 * Frames the landmarks as large as the free part of the view allows. From close behind the mound the release points
 * spread so wide that the zone would shrink to a stamp, so on a small screen the lens walks back and gets longer.
 */
export function fitBullpenShot(landmarks: THREE.Vector3[], aspect: number, viewHeight: number): BullpenShot {
  const band = bullpenBand(viewHeight);
  const mid = (band.top + band.bottom) / 2;
  const releaseZ = releaseArc(false, 2)[0].z;
  const shot = { pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 10 };
  probe.aspect = aspect;
  for (let d = NEAR_M; d <= FAR_M; d += 2) {
    shot.pos.set(0, EYE_M, releaseZ - d);
    shot.look.set(0, 1, -Y_PLATE);
    const reach = shot.look.z - shot.pos.z;
    let tan = 0.1;
    for (let i = 0; i < 10; i++) {
      probe.fov = (Math.atan(tan) * 360) / Math.PI;
      probe.position.copy(shot.pos);
      probe.lookAt(shot.look);
      probe.updateProjectionMatrix();
      probe.updateMatrixWorld();
      const box = new THREE.Box2();
      for (const p of landmarks) {
        q.copy(p).project(probe);
        box.expandByPoint(new THREE.Vector2(q.x, q.y));
      }
      shot.look.x -= ((box.min.x + box.max.x) / 2) * reach * tan * aspect;
      shot.look.y += ((box.min.y + box.max.y) / 2 - mid) * reach * tan;
      tan *= Math.max((box.max.x - box.min.x) / (2 * band.side), (box.max.y - box.min.y) / (band.top - band.bottom));
    }
    tan *= 1.004; // the last step of the fit is still a hair short
    shot.fov = (Math.atan(tan) * 360) / Math.PI;
    if (((STRIKE_ZONE.zTop - STRIKE_ZONE.zBottom) / reach / (2 * tan)) * viewHeight >= ZONE_PX) break;
  }
  return shot;
}

/** Seconds on screen from hand to glove: slower pitches really take longer to arrive. */
export const screenFlight = (flightMs: number) => THREE.MathUtils.clamp((flightMs / 1000) * 1.32, 0.55, 0.75);

/** Screen time (0..1) -> flight time (0..1): the ball hangs for a beat where it breaks, then slams into the glove. */
export function flightWarp(u: number): number {
  const x = THREE.MathUtils.clamp(u, 0, 1);
  return x + (0.3 * Math.sin(2 * Math.PI * x ** 1.6)) / (2 * Math.PI);
}
