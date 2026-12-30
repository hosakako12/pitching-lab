import * as THREE from 'three';
import { BALL_RADIUS_M } from '../sim/physics';
import type { PitchSimulationResult } from '../sim/pitchModel';
import { FINGER_ORDER } from '../sim/releaseKinematics';
import type { ReleaseCameraAngle } from '../store/usePitchStore';
import { FLIGHT_RIGS, openDist, RIGS, Take, trackAim } from './cameraRig';
import { FlightTrack, statcastToScene } from './flightTrack';
import { fingerJoints, releaseClip } from './releaseClip';

export interface Disc { x: number; y: number; r: number }

/**
 * Hand and ball at the moment of release as discs on the screen (CSS px): what an instrument over the view has to keep
 * clear of. The same lens as the release view, without a browser.
 */
export function handOnScreen(res: PitchSimulationResult, view: ReleaseCameraAngle, W: number, H: number): Disc[] {
  const clip = releaseClip(res);
  const pose = clip.sample(0, clip.createPose());
  const m = res.input.lefty ? -1 : 1;
  const track = new FlightTrack(res);
  const near = { ...RIGS[view], dist: openDist(RIGS[view].dist, 0) };
  const aim = trackAim(pose.wristPos, pose.ballPos, near.aim, 0, new THREE.Vector3());
  aim.x *= m;
  const flip = (p: THREE.Vector3) => p.setX(p.x * m);
  const ball = flip(pose.ballPos.clone());
  const take = new Take().set({
    t: 0, flightMs: res.flightTimeMs, near, far: FLIGHT_RIGS[view], aim, ball,
    zone: statcastToScene([0, 0.43, 0.76], track.p0), aspect: W / H, viewHeight: H, mirror: m,
  });
  const cam = new THREE.PerspectiveCamera(take.fov, W / H, 0.05, 45);
  cam.position.copy(take.pos);
  cam.lookAt(take.view);
  cam.updateMatrixWorld();
  const perMetre = (p: THREE.Vector3) => H / (2 * Math.tan((take.fov * Math.PI) / 360) * cam.position.distanceTo(p));
  const disc = (p: THREE.Vector3, radius: number): Disc => {
    const q = p.clone().project(cam);
    return { x: ((q.x + 1) / 2) * W, y: ((1 - q.y) / 2) * H, r: radius * perMetre(p) };
  };
  const out = [disc(ball, BALL_RADIUS_M)];
  for (const id of FINGER_ORDER) {
    const j = fingerJoints(id, pose.joints[id]).map((p) => flip(p.applyQuaternion(pose.handW).add(pose.wristPos)));
    for (let k = 0; k < 3; k++) for (let i = 0; i <= 4; i++) out.push(disc(j[k].clone().lerp(j[k + 1], i / 4), 0.0095));
  }
  return out;
}
