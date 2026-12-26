import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { STRIKE_ZONE, Y_PLATE } from '../sim/physics';
import { PITCH_RECIPES, simulateBreakingPitch } from '../sim/pitchModel';
import { FLIGHT_RIGS, frameWidth, openDist, RIGS, Take, trackAim } from './cameraRig';
import { FlightTrack, statcastToScene } from './flightTrack';
import { clearBand, fitFlightShot, flightLandmarks } from './flightView';
import { ReleaseClip } from './releaseClip';

/** Size of the 3-D view (CSS px) in each layout. */
const VIEWS: Array<[string, number, number]> = [
  ['320x568 portrait', 320, 270],
  ['375x667 portrait', 375, 350],
  ['430x932 portrait', 430, 580],
  ['667x375 landscape', 377, 375],
  ['844x390 landscape', 473, 390],
  ['915x412 landscape', 525, 412],
  ['1024x768 tablet', 634, 768],
  ['1440x900 desktop', 830, 860],
];

describe.each(VIEWS)('%s', (_, W, H) => {
  it('one-take shot: ball and mitt stay in the frame, clear of the edges', () => {
    const bad: string[] = [];
    for (const r of PITCH_RECIPES) {
      for (const lefty of [false, true]) {
        const res = simulateBreakingPitch({ input: { ...r.input, lefty } });
        const track = new FlightTrack(res);
        const clip = new ReleaseClip(res);
        const m = lefty ? -1 : 1;
        const zone = statcastToScene([0, Y_PLATE, (STRIKE_ZONE.zBottom + STRIKE_ZONE.zTop) / 2], track.p0);
        for (const v of ['behind', 'fingers', 'side'] as const) {
          // in the approved close-up of the fingertips the layback itself whips in from the edge of the frame
          for (let t = -11; t <= res.flightTimeMs; t += t < 40 ? 1 : 5) {
            const pose = clip.sample(t, clip.createPose());
            const near = { ...RIGS[v], dist: openDist(RIGS[v].dist, t) };
            const aim = trackAim(pose.wristPos, pose.ballPos, near.aim, t, new THREE.Vector3());
            aim.x *= m;
            const ball = t > 0 ? track.shown(t) : pose.ballPos.clone().multiply(new THREE.Vector3(m, 1, 1));
            const take = new Take().set({
              t, flightMs: res.flightTimeMs, near, far: FLIGHT_RIGS[v], aim, ball, zone, aspect: W / H, viewHeight: H, mirror: m,
            });
            const cam = new THREE.PerspectiveCamera(take.fov, W / H, 0.05, 45);
            cam.position.copy(take.pos);
            cam.lookAt(take.view);
            cam.updateMatrixWorld();
            const marks: Array<[string, THREE.Vector3]> = [['ball', ball]];
            if (t > res.flightTimeMs - 5) marks.push(['mitt', track.arrival], ['ghost', track.ghostArrival]);
            for (const [what, p] of marks) {
              const q = p.clone().project(cam);
              const y = ((1 - q.y) / 2) * H;
              if (Math.abs(q.x) > 0.96 || y < 40 || y > H - 74) bad.push(`${r.id}${lefty ? 'L' : 'R'} ${v}@${t} ${what} ${q.x.toFixed(2)},${y.toFixed()}`);
            }
          }
        }
      }
    }
    expect(bad.slice(0, 8), `${bad.length} frames`).toEqual([]);
  });

  it('trajectory view: release point and strike zone are both visible from every seat', () => {
    const band = clearBand(H);
    for (const view of ['pitcher', 'side', 'catcher'] as const) {
      for (const lefty of [false, true]) {
        for (const alpha of [-25, 0, 40, 75]) {
          const { p } = simulateBreakingPitch({ input: { ...PITCH_RECIPES[0].input, alpha, lefty } }).trajectory[0];
          const release = new THREE.Vector3(p[0], p[2], -p[1]);
          const shot = fitFlightShot(view, lefty, release, W / H, H);
          const cam = new THREE.PerspectiveCamera(shot.fov, W / H, 0.1, 140);
          cam.position.copy(shot.pos);
          cam.lookAt(shot.look);
          cam.updateMatrixWorld();
          for (const mark of flightLandmarks(release)) {
            const q = mark.project(cam);
            const where = `${view} ${lefty ? 'L' : 'R'} ${alpha}`;
            expect(Math.abs(q.x), where).toBeLessThanOrEqual(band.side + 1e-6);
            expect(q.y, where).toBeLessThanOrEqual(band.top + 1e-6);
            expect(q.y, where).toBeGreaterThanOrEqual(band.bottom - 1e-6);
            expect(q.z, where).toBeLessThan(1);
          }
        }
      }
    }
  });
});

it('the approved portrait framing is untouched', () => {
  expect(frameWidth(390 / 465, 465)).toBe(1);
  expect(frameWidth(390 / 465)).toBe(1);
  expect(frameWidth(1.8, 860)).toBe(1);
  expect(frameWidth(1.2, 375)).toBeGreaterThan(1.1);
});
