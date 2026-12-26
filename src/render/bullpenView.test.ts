import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { TARGET_BOUNDS, throwBullpenPitch } from '../sim/bullpen';
import { STRIKE_ZONE, Y_PLATE } from '../sim/physics';
import { PITCH_RECIPES } from '../sim/pitchModel';
import { bullpenBand, bullpenLandmarks, fitBullpenShot, flightWarp, screenFlight } from './bullpenView';

/** Size of the 3-D view (CSS px) in each layout, and the least height of the zone a finger can aim in. */
const VIEWS: Array<[string, number, number, number]> = [
  ['320x568 portrait', 320, 262, 32],
  ['375x667 portrait', 375, 350, 42],
  ['390x844 portrait', 390, 500, 80],
  ['844x390 landscape', 473, 390, 55],
  ['1440x900 desktop', 830, 860, 130],
];

describe.each(VIEWS)('%s', (_, W, H, least) => {
  const lensFor = (marks: THREE.Vector3[]) => {
    const shot = fitBullpenShot(marks, W / H, H);
    const cam = new THREE.PerspectiveCamera(shot.fov, W / H, 0.5, 140);
    cam.position.copy(shot.pos);
    cam.lookAt(shot.look);
    cam.updateMatrixWorld();
    return cam;
  };
  const expectInside = (marks: THREE.Vector3[]) => {
    const cam = lensFor(marks);
    const band = bullpenBand(H);
    for (const m of marks) {
      const q = m.clone().project(cam);
      expect(Math.abs(q.x)).toBeLessThanOrEqual(band.side + 0.002);
      expect(q.y).toBeLessThanOrEqual(band.top + 0.002);
      expect(q.y).toBeGreaterThanOrEqual(band.bottom - 0.002);
      expect(q.z).toBeLessThan(1);
    }
    return cam;
  };

  it('shows the glove everywhere it can go and every release point, with a zone large enough to aim in', () => {
    for (const lefty of [false, true]) {
      const cam = expectInside(bullpenLandmarks([lefty]));
      const y = (z: number) => (new THREE.Vector3(0, z, -Y_PLATE).project(cam).y * H) / 2;
      expect(y(STRIKE_ZONE.zTop) - y(STRIKE_ZONE.zBottom)).toBeGreaterThan(least);
    }
  });

  it('opens up for a pitch that breaks out of the frame, and for both hands in one session', () => {
    const thrown = PITCH_RECIPES.flatMap(({ input }) => TARGET_BOUNDS.x.map((targetX) => {
      const t = throwBullpenPitch({ input: { ...input, lefty: false }, aimMode: 'same_launch', targetX, targetZ: 0.5 });
      return [t.arrivalX, t.arrivalZ] as [number, number];
    }));
    expectInside(bullpenLandmarks([false, true], thrown));
  });

  it("the pitcher's right is on the right of the screen", () => {
    const cam = lensFor(bullpenLandmarks([false]));
    expect(new THREE.Vector3(-0.3, 0.8, -Y_PLATE).project(cam).x).toBeGreaterThan(new THREE.Vector3(0.3, 0.8, -Y_PLATE).project(cam).x);
  });
});

describe('flight on screen', () => {
  it('runs forward from hand to glove, slowest at the break and fastest into the glove', () => {
    expect(flightWarp(0)).toBe(0);
    expect(flightWarp(1)).toBeCloseTo(1, 9);
    const speed = Array.from({ length: 100 }, (_, i) => flightWarp((i + 1) / 100) - flightWarp(i / 100));
    expect(Math.min(...speed)).toBeGreaterThan(0.004);
    const slowest = speed.indexOf(Math.min(...speed)) / 100;
    expect(slowest).toBeGreaterThan(0.5);
    expect(slowest).toBeLessThan(0.8);
    expect(speed.indexOf(Math.max(...speed))).toBe(99);
  });

  it('takes 0.55 to 0.75 s, longer for a slower pitch', () => {
    const [ff, cu] = ['fourSeam', 'curveball'].map((id) =>
      screenFlight(throwBullpenPitch({ input: { ...PITCH_RECIPES.find((r) => r.id === id)!.input, lefty: false }, targetX: 0, targetZ: 0.78 }).result.flightTimeMs));
    expect(ff).toBeGreaterThanOrEqual(0.55);
    expect(cu).toBeLessThanOrEqual(0.75);
    expect(cu).toBeGreaterThan(ff);
  });
});
