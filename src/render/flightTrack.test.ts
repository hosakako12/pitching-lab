import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BALL_RADIUS_M, Y_PLATE } from '../sim/physics';
import { PITCH_RECIPES, simulateBreakingPitch } from '../sim/pitchModel';
import { mittRecoil, playbackRate } from './cameraRig';
import { FlightTrack, fracToMs, msToFrac, quantizeMs, RELEASE_FRAC, statcastToScene } from './flightTrack';
import { ReleaseClip } from './releaseClip';

const cases = PITCH_RECIPES.flatMap((r) =>
  [false, true].map((lefty) => {
    const res = simulateBreakingPitch({ input: { ...r.input, lefty } });
    return { name: `${r.id}/${lefty ? 'LHP' : 'RHP'}`, id: r.id, lefty, res, track: new FlightTrack(res) };
  }),
);
const get = (id: string, lefty = false) => cases.find((c) => c.id === id && c.lefty === lefty)!;

describe('from the fingertips to the mitt', () => {
  it('maps Statcast axes onto the pitcher point of view', () => {
    const p0: [number, number, number] = [-0.7, 16.6, 1.8];
    expect(statcastToScene([0.3, 16.6, 1.8], p0).x).toBeCloseTo(-1, 9); // catcher's right = pitcher's left
    expect(statcastToScene([-0.7, 6.6, 1.8], p0).z).toBeCloseTo(-10, 9); // toward the plate = -Z
    expect(statcastToScene([-0.7, 16.6, 2.8], p0).y).toBeCloseTo(1, 9);
  });

  it('starts exactly where the hand lets go', () => {
    for (const { name, res, track } of cases) {
      expect(track.position(0).toArray(), name).toEqual([0, 0, 0]);
      const clip = new ReleaseClip(res);
      expect(clip.sample(0, clip.createPose()).ballPos.length(), name).toBeLessThan(1e-9);
      expect(track.position(0.01).length(), name).toBeLessThan(0.001);
      // the simulated launch keeps the direction and speed the hand gave the ball
      const v = track.position(1).divideScalar(1);
      expect(v.length() / clip.exitSpeed, name).toBeCloseTo(1, 1);
      expect(v.normalize().z, name).toBeLessThan(-0.99);
    }
  });

  it('arrives at the simulated plate location within 1 mm', () => {
    for (const { name, res, track } of cases) {
      const want = statcastToScene([res.plateX, Y_PLATE, res.plateZ], res.trajectory[0].p);
      expect(track.position(res.flightTimeMs).distanceTo(want), name).toBeLessThan(0.001);
      expect(track.remaining(res.flightTimeMs), name).toBeLessThan(0.001);
      if (!track.bounces) expect(track.arrival.distanceTo(want), name).toBeLessThan(0.001);
      const ghost = statcastToScene([res.ghostPlateX, Y_PLATE, res.ghostPlateZ], res.trajectory[0].p);
      expect(track.ghost(1e4).distanceTo(ghost), name).toBeLessThan(0.001);
    }
  });

  it('never stalls or turns back, and is never drawn below the ground', () => {
    for (const { name, track, res } of cases) {
      let z = 1;
      for (let t = 0; t <= res.flightTimeMs; t += 2) {
        const p = track.shown(t);
        expect(p.z, `${name}@${t}`).toBeLessThan(z);
        z = p.z;
        expect(p.y + track.p0[2], `${name}@${t}`).toBeGreaterThanOrEqual(BALL_RADIUS_M - 1e-9);
      }
    }
  });

  it('breaks to the correct side for right- and left-handers', () => {
    const at = (id: string, lefty: boolean) => {
      const { track, res } = get(id, lefty);
      return track.position(res.flightTimeMs).x - track.ghost(1e4).x;
    };
    expect(at('sweeper', false)).toBeLessThan(-0.33);
    expect(at('sweeper', true)).toBeGreaterThan(0.33);
    expect(at('sinker', false)).toBeGreaterThan(0.3);
    expect(at('sinker', true)).toBeLessThan(-0.3);
    for (const { id } of PITCH_RECIPES) {
      const r = get(id, false).track.position(200);
      const l = get(id, true).track.position(200);
      expect(l.x, id).toBeCloseTo(-r.x, 3);
      expect(l.y, id).toBeCloseTo(r.y, 3);
    }
  });

  it('the four-seam rides above and the curve dives below the spinless ball', () => {
    const lift = (id: string) => get(id).track.position(1e4).y - get(id).track.ghost(1e4).y;
    expect(lift('fourSeam')).toBeGreaterThan(0.3);
    expect(lift('curveball')).toBeLessThan(-0.3);
  });

  it('the real path leaves the fingers without cutting through them', () => {
    const bad: string[] = [];
    const c = new THREE.Vector3();
    for (const { name, res, track, lefty } of cases) {
      const clip = new ReleaseClip(res);
      const pose = clip.createPose();
      for (let t = 0.25; t <= 12; t += 0.25) {
        clip.sample(t, pose);
        track.shown(t, c);
        if (lefty) c.x *= -1;
        c.sub(pose.wristPos).applyQuaternion(pose.handW.clone().invert());
        for (const f of ['thumb', 'index', 'middle', 'ring', 'pinky'] as const) {
          const mm = Math.min(...clip.boneGaps(f, pose.joints[f], c)) * 1000;
          if (mm < 6) bad.push(`${name}/${f}@${t} ${mm.toFixed(1)}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});

describe('one ruler', () => {
  it('is strictly monotonic and inverts exactly', () => {
    for (const { name, res } of cases) {
      const T = res.flightTimeMs;
      let last = -1;
      for (let t = -15; t <= T; t += 0.1) {
        const f = msToFrac(t, T);
        expect(f, `${name}@${t}`).toBeGreaterThan(last);
        last = f;
        expect(fracToMs(f, T), `${name}@${t}`).toBeCloseTo(t, 6);
      }
      expect(msToFrac(-15, T)).toBe(0);
      expect(msToFrac(15, T)).toBeCloseTo(RELEASE_FRAC, 12);
      expect(msToFrac(T, T)).toBe(1);
      expect(fracToMs(1, T)).toBeCloseTo(T, 9);
      expect(fracToMs(2, T)).toBeCloseTo(T, 9);
      expect(fracToMs(-1, T)).toBe(-15);
    }
  });

  it('keeps 0.1 ms steps in the hand and lands exactly on the catch', () => {
    expect(quantizeMs(-2.34, 407.3)).toBe(-2.3);
    expect(quantizeMs(200.4, 407.3)).toBe(200);
    expect(quantizeMs(407.1, 407.3)).toBe(407.3);
    expect(quantizeMs(999, 407.3)).toBe(407.3);
    expect(quantizeMs(-99, 407.3)).toBe(-15);
  });
});

describe('one take', () => {
  it('replays the approved release at its approved speed', () => {
    for (let t = -15; t <= 12; t += 0.1) expect(playbackRate(t, 430)).toBe(playbackRate(t));
  });

  it('never stalls, and the flight takes 1.1 to 1.7 s on screen', () => {
    for (const { name, res } of cases) {
      const T = res.flightTimeMs;
      let sec = 0;
      let prev = playbackRate(-15, T);
      for (let t = -15; t < T; t += 0.05) {
        const r = playbackRate(t, T);
        expect(r, `${name}@${t}`).toBeGreaterThan(1.4);
        expect(Math.abs(r - prev), `${name}@${t} jumps`).toBeLessThan(2);
        prev = r;
        if (t >= 15) sec += 0.05 / r;
      }
      expect(sec, name).toBeGreaterThan(1.1);
      expect(sec, name).toBeLessThan(1.7);
    }
    // tens of thousands of expectations: past the default 5 s when the whole suite runs in parallel
  }, 30000);

  it('the mitt gives about 12 cm and comes to rest', () => {
    let peak = 0;
    for (let a = 0; a < 1; a += 0.005) peak = Math.max(peak, mittRecoil(a));
    expect(peak).toBeGreaterThan(0.11);
    expect(peak).toBeLessThan(0.13);
    expect(mittRecoil(-1)).toBe(0);
    expect(Math.abs(mittRecoil(0.95))).toBeLessThan(0.001);
  });
});
