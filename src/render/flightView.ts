import * as THREE from 'three';
import { STRIKE_ZONE, Y_PLATE } from '../sim/physics';
import type { CameraView } from '../store/usePitchStore';

/** Read-outs over the 3-D view (CSS px): title at the top, clock and view switch at the bottom. */
const TOP_PX = 78;
const BOTTOM_PX = 112;
const SIDE = 0.92;

export interface FlightShot {
  pos: THREE.Vector3;
  look: THREE.Vector3;
  fov: number;
}

function preset(view: CameraView, lefty: boolean): FlightShot {
  const m = lefty ? -1 : 1;
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  if (view === 'side') return { pos: v(15.5 * m, 2.2, -8.6), look: v(0, 1.15, -8.6), fov: 48 };
  if (view === 'catcher') return { pos: v(0.35 * m, 1.35, 3.4), look: v(0, 1.0, -8), fov: 34 };
  return { pos: v(-0.9 * m, 2.5, -21.5), look: v(0, 0.85, -2), fov: 17 };
}

/** Clear part of the frame in normalised device coordinates. */
export function clearBand(viewHeight: number): { top: number; bottom: number; side: number } {
  return {
    top: Math.max(0.35, 1 - (2 * TOP_PX) / viewHeight),
    bottom: Math.min(-0.3, -1 + (2 * BOTTOM_PX) / viewHeight),
    side: SIDE,
  };
}

/** What has to be visible whatever the pitch does: the release point and the surroundings of the strike zone. */
export function flightLandmarks(release: THREE.Vector3): THREE.Vector3[] {
  const w = STRIKE_ZONE.halfWidth + 0.3;
  const corners = [[-w, 0.05], [w, 0.05], [w, STRIKE_ZONE.zTop + 0.15], [-w, STRIKE_ZONE.zTop + 0.15]];
  return [release, ...corners.map(([x, y]) => new THREE.Vector3(x, y, -Y_PLATE))];
}

const probe = new THREE.PerspectiveCamera(20, 1, 0.1, 200);
const q = new THREE.Vector3();

/** The preset, pulled straight back until the whole flight fits the clear part of a frame of any shape. */
export function fitFlightShot(
  view: CameraView, lefty: boolean, release: THREE.Vector3, aspect: number, viewHeight: number,
): FlightShot {
  const shot = preset(view, lefty);
  const back = shot.pos.clone().sub(shot.look).normalize();
  const marks = flightLandmarks(release);
  const band = clearBand(viewHeight);
  probe.fov = shot.fov;
  probe.aspect = Math.max(0.2, aspect);
  probe.updateProjectionMatrix();
  for (let i = 0; i < 400; i++) {
    probe.position.copy(shot.pos);
    probe.lookAt(shot.look);
    probe.updateMatrixWorld();
    const fits = marks.every((p) => {
      q.copy(p).project(probe);
      return q.z < 1 && Math.abs(q.x) <= band.side && q.y <= band.top && q.y >= band.bottom;
    });
    if (fits) break;
    shot.pos.addScaledVector(back, 0.25);
  }
  return shot;
}
