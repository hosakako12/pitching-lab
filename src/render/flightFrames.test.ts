import * as THREE from 'three';
import { expect, it } from 'vitest';
import { STRIKE_ZONE, Y_PLATE } from '../sim/physics';
import { PITCH_RECIPES, simulateBreakingPitch } from '../sim/pitchModel';
import type { ReleaseCameraAngle } from '../store/usePitchStore';
import { FLIGHT_RIGS, openDist, RIGS, Take, trackAim } from './cameraRig';
import { FlightTrack, HAND_GONE, settleHand, statcastToScene } from './flightTrack';
import { ReleaseClip } from './releaseClip';

/** The 3-D view of a 390 x 844 phone (CSS px), and the bands its read-outs cover. */
const W = 390;
const H = 465;
const TOP = 78;
const BOTTOM = 112;

const zoneZ = (STRIKE_ZONE.zBottom + STRIKE_ZONE.zTop) / 2;
const setup = (id: string, lefty: boolean) => {
  const res = simulateBreakingPitch({ input: { ...PITCH_RECIPES.find((r) => r.id === id)!.input, lefty } });
  return { res, track: new FlightTrack(res), clip: new ReleaseClip(res), lefty };
};
type Case = ReturnType<typeof setup>;

function frame({ res, track, clip, lefty }: Case, view: ReleaseCameraAngle, t: number) {
  const mirror = lefty ? -1 : 1;
  const pose = clip.sample(t, clip.createPose());
  const near = { ...RIGS[view], dist: openDist(RIGS[view].dist, t) };
  const aim = trackAim(pose.wristPos, pose.ballPos, near.aim, t, new THREE.Vector3());
  aim.x *= mirror;
  const ball = t > 0 ? track.shown(t) : pose.ballPos.clone().multiply(new THREE.Vector3(mirror, 1, 1));
  const zone = statcastToScene([0, Y_PLATE, zoneZ], track.p0);
  const take = new Take().set({
    t, flightMs: res.flightTimeMs, near, far: FLIGHT_RIGS[view], aim, ball, zone, aspect: W / H, mirror,
  });
  const camera = new THREE.PerspectiveCamera(take.fov, W / H, 0.05, 45);
  camera.position.copy(take.pos);
  camera.lookAt(take.view);
  camera.updateMatrixWorld();
  const px = (p: THREE.Vector3) => {
    const q = p.clone().project(camera);
    return { x: ((q.x + 1) / 2) * W, y: ((1 - q.y) / 2) * H };
  };
  const diameter = (0.0738 / (2 * camera.position.distanceTo(ball) * Math.tan((take.fov * Math.PI) / 360))) * H;
  return { take, ball, px, diameter };
}

const VIEWS = ['behind', 'fingers', 'side'] as const;
const all = PITCH_RECIPES.flatMap((r) => [false, true].map((lefty) => ({ name: `${r.id}/${lefty ? 'L' : 'R'}`, c: setup(r.id, lefty) })));

it('the default lens is untouched until 10 ms after release', () => {
  const { c } = all[0];
  for (let t = -15; t <= 10; t += 0.5) {
    const { take } = frame(c, 'behind', t);
    expect(take.leave).toBe(0);
    expect(take.reach).toBe(0);
    expect(take.fov).toBe(21);
  }
});

it('keeps the ball in the clear part of the phone screen all the way', () => {
  const bad: string[] = [];
  for (const { name, c } of all) {
    for (const v of VIEWS) {
      for (let t = 0; t <= c.res.flightTimeMs; t += 1) {
        const f = frame(c, v, t);
        const p = f.px(f.ball);
        if (p.x < 25 || p.x > W - 25 || p.y < TOP || p.y > H - BOTTOM) bad.push(`${name} ${v}@${t} ${p.x.toFixed()},${p.y.toFixed()}`);
        if (f.diameter < 14) bad.push(`${name} ${v}@${t} ball ${f.diameter.toFixed(1)}px`);
      }
    }
  }
  expect(bad.slice(0, 12), `${bad.length} frames`).toEqual([]);
});

it('shows mitt, spinless arrival and strike zone together at the catch', () => {
  const bad: string[] = [];
  for (const { name, c } of all) {
    for (const v of VIEWS) {
      const f = frame(c, v, c.res.flightTimeMs);
      const marks: Array<[string, THREE.Vector3]> = [['mitt', c.track.arrival], ['ghost', c.track.ghostArrival]];
      for (const x of [-1, 1]) for (const z of [STRIKE_ZONE.zBottom, STRIKE_ZONE.zTop])
        marks.push(['zone', statcastToScene([x * STRIKE_ZONE.halfWidth, Y_PLATE, z], c.track.p0)]);
      const low = f.px(c.track.arrival).y;
      if (low > H - BOTTOM - 25) bad.push(`${name} ${v} mitt behind the read-out ${low.toFixed()}`);
      for (const [what, p] of marks) {
        const q = f.px(p);
        if (q.x < 8 || q.x > W - 8 || q.y < 40 || q.y > H - 90) bad.push(`${name} ${v} ${what} ${q.x.toFixed()},${q.y.toFixed()}`);
      }
    }
  }
  expect(bad).toEqual([]);
});

it('the lens never jumps while it leaves the hand', () => {
  for (const { name, c } of all) {
    for (const v of VIEWS) {
      const last = new THREE.Vector3();
      for (let t = 0; t <= c.res.flightTimeMs; t += 0.5) {
        const { take } = frame(c, v, t);
        if (t > 0) expect(take.pos.distanceTo(last), `${name} ${v}@${t}`).toBeLessThan(0.075); // ball: 0.021 m per step
        last.copy(take.pos);
      }
    }
  }
});

it('the lens never flies through the hand it leaves behind', () => {
  for (const { name, c } of all) {
    const wrist = new THREE.Vector3();
    const knuckles = new THREE.Vector3();
    for (const v of VIEWS) {
      for (let t = 0; t < HAND_GONE; t += 0.5) {
        const pose = c.clip.sample(t, c.clip.createPose());
        settleHand(pose, t);
        const q = pose.forearmQ.clone().multiply(pose.handR);
        wrist.copy(pose.wristPos);
        knuckles.set(0, 0.17, 0).applyQuaternion(q).add(wrist);
        const elbow = new THREE.Vector3(0, -0.25, 0).applyQuaternion(pose.forearmQ).add(wrist);
        const { pos } = frame(c, v, t).take;
        const lens = pos.clone().multiply(new THREE.Vector3(c.lefty ? -1 : 1, 1, 1));
        const gap = Math.min(...[[elbow, wrist], [wrist, knuckles]].map(([a, b]) =>
          new THREE.Line3(a, b).closestPointToPoint(lens, true, new THREE.Vector3()).distanceTo(lens)));
        expect(gap, `${name} ${v}@${t}`).toBeGreaterThan(0.14);
      }
    }
  }
});

/** Flight sheet for scripts/preview_flight.py. After an intentional change to the shot: vitest run -u */
it('flight sheet matches the reviewed shot', async () => {
  const r5 = (a: number[]) => a.map((x) => Math.round(x * 1e4) / 1e4 + 0);
  const sheet: Record<string, unknown> = {};
  for (const [id, lefty] of [['fourSeam', false], ['sweeper', false], ['sweeper', true], ['curveball', false]] as const) {
    const c = setup(id, lefty);
    const T = c.res.flightTimeMs;
    const line = (f: (t: number) => THREE.Vector3, t: number) => Array.from({ length: 60 }, (_, i) => r5(f((t * i) / 59).toArray()));
    for (const [label, t] of [['m3', -3], ['p5', 5], ['p15', 15], ['p25', 25], ['p40', 40], ['p120', 120], ['mid', T * 0.62], ['late', T * 0.85], ['catch', T]] as const) {
      const cams = Object.fromEntries(VIEWS.map((v) => {
        const { take } = frame(c, v, t);
        return [v, { pos: r5(take.pos.toArray()), aim: r5(take.view.toArray()), fov: r5([take.fov])[0] }];
      }));
      const run = Math.max(0, t);
      sheet[`${id}${lefty ? 'L' : ''}@${label}`] = {
        t: r5([t])[0], p0: r5(c.track.p0), ball: r5(frame(c, 'behind', t).ball.toArray()), arrival: r5(c.track.arrival.toArray()),
        ghostArrival: r5(c.track.ghostArrival.toArray()), u: r5([run / T])[0], cams,
        trail: line((x) => c.track.shown(x), run), ghost: line((x) => c.track.shownGhost(x), run),
      };
    }
  }
  await expect(JSON.stringify(sheet)).toMatchFileSnapshot('./__snapshots__/flight.json');
});
