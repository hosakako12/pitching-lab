import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WINDUP_MS } from '../sim/bullpen';
import { RELEASE_FLEX } from '../sim/releaseKinematics';
import { PITCH_RECIPES, toRelease } from '../sim/pitchModel';
import { MOUND, moundHeight, RUBBER_Z } from './bullpenField';
import {
  blendJoints, copyJoints, createJoints, DELIVERY, fromRig, groundAt, LAYBACK, PitcherPoser, PitcherRig, SEG, solveTwoBone, toRig,
} from './pitcherRig';
import { trunkGap } from './playerVisuals';
import { toThree } from './statcastScene';

const releaseFor = (alpha: number, lefty: boolean) => toThree(toRelease({ ...PITCH_RECIPES[0].input, alpha, lefty }).posWorld);
const poserFor = (alpha: number, lefty: boolean) => {
  const p = new PitcherPoser();
  p.setRelease(toRig(releaseFor(alpha, lefty), lefty), alpha);
  return p;
};
const MOMENTS = Array.from({ length: 32 }, (_, i) => (i / 31) * DELIVERY.finish);
const SLOTS = [-20, 0, 20, 40, 70, 75];
const RAD = Math.PI / 180;
/** How far a joint is bent from straight (deg). */
const bend = (a: THREE.Vector3, joint: THREE.Vector3, b: THREE.Vector3) =>
  THREE.MathUtils.radToDeg(joint.clone().sub(a).angleTo(b.clone().sub(joint)));

describe('PitcherPoser', () => {
  it.each([-20, 10, 40, 65, 75])('puts the ball exactly at the simulated release at u = 1 (slot %d°, both hands)', (alpha) => {
    for (const lefty of [false, true]) {
      const release = releaseFor(alpha, lefty);
      for (const top of [0, 0.5, 1]) {
        const p = new PitcherPoser();
        p.setRelease(toRig(release, lefty), alpha, top);
        p.pose(DELIVERY.release, 0, 0);
        expect(fromRig(p.ball, lefty).distanceTo(release), `share of a curveball ${top}`).toBeLessThan(0.002);
        // the wrist of the clip up close at that moment
        expect(p.wrist.flex).toBeCloseTo(RELEASE_FLEX[0] + (RELEASE_FLEX[1] - RELEASE_FLEX[0]) * top, 6);
      }
    }
  });

  it('keeps every limb its length through the whole delivery', () => {
    const p = poserFor(40, false);
    for (const u of MOMENTS) {
      const j = p.pose(u, 0, 0);
      for (const s of ['L', 'R'] as const) {
        expect(j[`hip${s}`].distanceTo(j[`knee${s}`])).toBeCloseTo(SEG.thigh, 4);
        expect(j[`knee${s}`].distanceTo(j[`ankle${s}`])).toBeCloseTo(SEG.shin, 4);
        expect(j[`shoulder${s}`].distanceTo(j[`elbow${s}`])).toBeCloseTo(SEG.upper, 4);
        expect(j[`elbow${s}`].distanceTo(j[`hand${s}`])).toBeCloseTo(SEG.fore, 4);
      }
    }
  });

  it('never puts a foot into the mound, and stands on the rubber in the set', () => {
    for (const alpha of [-20, 40, 75]) {
      const p = poserFor(alpha, false);
      for (const u of MOMENTS) {
        const j = p.pose(u, 0, 0);
        for (const a of [j.ankleL, j.ankleR]) expect(a.y).toBeGreaterThan(groundAt(a.x, a.z) + 0.05);
      }
    }
    const set = poserFor(40, false).pose(0, 0, 0);
    expect(Math.abs(set.ankleR.z)).toBeLessThan(0.15);
    expect(set.head.y + MOUND.top).toBeGreaterThan(1.75);
  });

  it('lifts the front knee to the belt, strides 1.3-1.7 m toward the plate and lands before the release', () => {
    const p = poserFor(40, false);
    const lift = p.pose(DELIVERY.lift, 0, 0);
    expect(lift.kneeL.y).toBeGreaterThan(lift.hipL.y - 0.08);
    const strike = p.pose(DELIVERY.strike, 0, 0);
    expect(strike.ankleL.z - strike.ankleR.z).toBeGreaterThan(1.2);
    expect(strike.ankleL.z).toBeGreaterThan(1.3);
    expect(strike.ankleL.z).toBeLessThan(1.7);
    expect(strike.ankleL.y).toBeLessThan(groundAt(strike.ankleL.x, strike.ankleL.z) + 0.12);
    // the front foot stays planted from the strike to the finish
    for (const u of [DELIVERY.strike + 0.04, 1, 1.25, DELIVERY.finish]) expect(p.pose(u, 0, 0).ankleL.distanceTo(strike.ankleL)).toBeLessThan(0.01);
  });

  it('cocks the arm high behind the shoulder, then whips the hand forward and across the body', () => {
    const p = poserFor(40, false);
    const cock = p.pose(DELIVERY.strike, 0, 0);
    expect(cock.handR.y).toBeGreaterThan(cock.shoulderR.y);
    const release = p.pose(DELIVERY.release, 0, 0).handR.clone();
    const follow = p.pose(1.25, 0, 0);
    // across to the glove side (+x for a right-hander) and down
    expect(follow.handR.x).toBeGreaterThan(release.x + 0.3);
    expect(follow.handR.y).toBeLessThan(release.y - 0.4);
    // the back leg kicks up in the follow-through
    expect(follow.ankleR.y).toBeGreaterThan(0.4);
  });

  it('leans the trunk with the arm slot: over the top tilts to the glove side, a submarine bends low', () => {
    const tilt = (alpha: number) => {
      const j = poserFor(alpha, false).pose(DELIVERY.release, 0, 0);
      return new THREE.Vector3(0, 1, 0).applyQuaternion(j.chestQ);
    };
    // the trunk's up axis leans toward +x (glove side) over the top, toward -x low
    expect(tilt(70).x).toBeGreaterThan(tilt(10).x + 0.2);
    expect(tilt(-20).y).toBeLessThan(tilt(70).y);
  });

  it('mirrors a left-hander exactly', () => {
    const r = poserFor(40, false);
    const l = poserFor(40, true);
    for (const u of [0, 0.5, 1, 1.4]) {
      const a = fromRig(r.pose(u, 0, 0).handR, false);
      const b = fromRig(l.pose(u, 0, 0).handR, true);
      expect(b.x).toBeCloseTo(-a.x, 6);
      expect(b.y).toBeCloseTo(a.y, 6);
      expect(b.z).toBeCloseTo(a.z, 6);
    }
  });

  it('moves smoothly: no joint jumps between frames at 60 fps', () => {
    const p = poserFor(40, false);
    const prev = new THREE.Vector3();
    let worst = 0;
    for (let i = 0; i <= 120; i++) {
      const u = (i / 120) * DELIVERY.finish;
      const hand = p.pose(u, 0, 0).handR;
      if (i > 0) worst = Math.max(worst, hand.distanceTo(prev));
      prev.copy(hand);
    }
    // the hand outruns everything at the release but never teleports
    expect(worst).toBeLessThan(0.5);
  });

  it('stands tall on soft knees in the set and on the back leg of the lift', () => {
    const p = poserFor(40, false);
    const set = p.pose(0, 0, 0);
    for (const s of ['L', 'R'] as const) {
      const knee = bend(set[`hip${s}`], set[`knee${s}`], set[`ankle${s}`]);
      expect(knee).toBeGreaterThan(12);
      expect(knee).toBeLessThan(34);
    }
    const lift = p.pose(DELIVERY.lift, 0, 0);
    expect(bend(lift.hipR, lift.kneeR, lift.ankleR)).toBeLessThan(30);
  });

  it('hangs the shin of the lifted leg under a knee out in front, tucked in toward the rubber', () => {
    const j = poserFor(40, false).pose(DELIVERY.lift, 0, 0);
    const front = new THREE.Vector3(0, 0, 1).applyQuaternion(j.pelvisQ);
    const knee = j.kneeL.clone().sub(j.hipL).dot(front);
    const foot = j.ankleL.clone().sub(j.hipL).dot(front);
    expect(knee).toBeGreaterThan(0.35);
    // never folded back behind the hip, never kicked out past the knee
    expect(foot).toBeGreaterThan(0.25);
    expect(foot).toBeLessThan(knee);
    expect(j.kneeL.clone().sub(j.ankleL).normalize().y).toBeGreaterThan(0.94);
    const b = bend(j.hipL, j.kneeL, j.ankleL);
    expect(b).toBeGreaterThan(80);
    expect(b).toBeLessThan(122);
  });

  it('balances over the rubber at the top of the lift: the foot under the knee, not swung far out across the body', () => {
    for (const alpha of [-20, 40, 75]) {
      const j = poserFor(alpha, false).pose(DELIVERY.lift, 0, 0);
      // over the pivot foot, the way the rig faces in the set: neither kicked out ahead nor crossed over toward the plate
      expect(Math.abs(j.ankleL.x - j.ankleR.x)).toBeLessThan(0.38);
      expect(Math.abs(j.ankleL.z - j.ankleR.z)).toBeLessThan(0.2);
      // the head stays over the pivot foot
      expect(Math.hypot(j.head.x - j.ankleR.x, j.head.z - j.ankleR.z)).toBeLessThan(0.2);
    }
  });

  it('tips the trunk forward gradually: upright at the foot strike, a third of the way at the release, never folded in half', () => {
    const pitchOf = (q: THREE.Quaternion) => THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(q, 'YXZ').x);
    for (const alpha of [20, 40, 65]) {
      const p = poserFor(alpha, false);
      const strike = pitchOf(p.pose(DELIVERY.strike, 0, 0).chestQ);
      const release = pitchOf(p.pose(DELIVERY.release, 0, 0).chestQ);
      expect(strike).toBeGreaterThan(8);
      expect(strike).toBeLessThan(18);
      expect(release).toBeGreaterThan(26);
      expect(release).toBeLessThan(38);
      let last = pitchOf(p.pose(0, 0, 0).chestQ);
      let most = last;
      for (let u = 0.01; u <= DELIVERY.finish; u += 0.01) {
        const now = pitchOf(p.pose(u, 0, 0).chestQ);
        // no sudden fold: a trunk flexes at some 300 deg/s at the most, 3.5 degrees a hundredth of the delivery
        expect(Math.abs(now - last), `slot ${alpha} at ${u.toFixed(2)}`).toBeLessThan(3.5);
        most = Math.max(most, now);
        last = now;
      }
      expect(most).toBeLessThan(45);
    }
  });

  it('keeps the hips over the stride: the fit to the release moves them little, and they do not slide sideways after it', () => {
    for (const alpha of [20, 40, 65]) {
      const p = poserFor(alpha, false);
      expect((p as unknown as { delta: THREE.Vector3 }).delta.length(), `slot ${alpha}`).toBeLessThan(0.1);
      const at = p.pose(DELIVERY.release, 0, 0).pelvis.x;
      for (let u = DELIVERY.release; u <= 1.4; u += 0.05) expect(Math.abs(p.pose(u, 0, 0).pelvis.x - at)).toBeLessThan(0.08);
    }
  });

  describe.each(SLOTS)('slot %d°', (alpha) => {
    const p = poserFor(alpha, false);

    it('circles the ball back and up on the throwing side, never behind the head to the glove side', () => {
      for (let u = 0.45; u <= LAYBACK; u += 0.005) {
        const j = p.pose(u, 0, 0);
        expect(j.handR.x).toBeLessThan(-0.05);
        if (j.handR.y > j.shoulderR.y) expect(j.handR.x).toBeLessThan(j.head.x - 0.1);
      }
    });

    it('leads with a bent elbow, the forearm laid back, and lets go with the arm not quite straight', () => {
      const j = p.pose(LAYBACK, 0, 0);
      const lay = bend(j.shoulderR, j.elbowR, j.handR);
      expect(lay).toBeGreaterThan(75);
      expect(lay).toBeLessThan(105);
      // the elbow is ahead of the ball on the way to the plate
      expect(j.elbowR.z).toBeGreaterThan(j.handR.z + 0.15);
      const r = p.pose(DELIVERY.release, 0, 0);
      const flex = bend(r.shoulderR, r.elbowR, r.handR);
      expect(flex).toBeGreaterThan(18);
      expect(flex).toBeLessThan(28);
      for (let u = DELIVERY.strike; u <= 1.25; u += 0.005) {
        const q = p.pose(u, 0, 0);
        expect(bend(q.shoulderR, q.elbowR, q.handR)).toBeGreaterThan(14.9);
      }
    });

    it('lands on the ground and braces the front leg: neither locked nor in a squat', () => {
      const at = p.pose(DELIVERY.strike, 0, 0).ankleL.clone();
      expect(at.y - groundAt(at.x, at.z)).toBeLessThan(0.1);
      for (let u = DELIVERY.strike; u <= DELIVERY.finish; u += 0.01) {
        const j = p.pose(u, 0, 0);
        expect(j.ankleL.distanceTo(at)).toBeLessThan(0.005);
        const b = bend(j.hipL, j.kneeL, j.ankleL);
        expect(b).toBeGreaterThan(10);
        expect(b).toBeLessThan(60);
      }
    });

    it('reaches the glove to the plate in the stride and tucks it in at the release', () => {
      const s = p.pose(DELIVERY.strike, 0, 0);
      expect(s.handL.z - s.shoulderL.z).toBeGreaterThan(0.42);
      const r = p.pose(DELIVERY.release, 0, 0);
      expect(r.handL.distanceTo(r.shoulderL)).toBeLessThan(0.42);
      expect(r.elbowL.y).toBeLessThan(r.shoulderL.y);
    });

    it('bends both elbows in the stride: no scarecrow with its arms out straight', () => {
      for (let u = 0.5; u <= LAYBACK; u += 0.01) {
        const j = p.pose(u, 0, 0);
        const rear = bend(j.shoulderR, j.elbowR, j.handR);
        expect(rear, `throwing arm at ${u.toFixed(2)}`).toBeGreaterThan(45);
        expect(rear, `throwing arm at ${u.toFixed(2)}`).toBeLessThan(110);
        if (u > DELIVERY.strike) continue;
        const glove = bend(j.shoulderL, j.elbowL, j.handL);
        expect(glove, `glove arm at ${u.toFixed(2)}`).toBeGreaterThan(38);
        expect(glove, `glove arm at ${u.toFixed(2)}`).toBeLessThan(100);
      }
      const j = p.pose(DELIVERY.strike, 0, 0);
      expect(bend(j.shoulderR, j.elbowR, j.handR)).toBeGreaterThan(75);
    });

    it('opens the hips well before the shoulders at the foot strike', () => {
      const yaw = (q: THREE.Quaternion) => THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(q, 'YXZ').y);
      const j = p.pose(DELIVERY.strike, 0, 0);
      expect(yaw(j.pelvisQ) - yaw(j.chestQ)).toBeGreaterThan(35);
      expect(yaw(j.pelvisQ) - yaw(j.chestQ)).toBeLessThan(55);
    });

    it('straightens the front leg into the release: a wall, not a squat', () => {
      const knee = (u: number) => {
        const j = p.pose(u, 0, 0);
        return bend(j.hipL, j.kneeL, j.ankleL);
      };
      expect(knee(DELIVERY.strike)).toBeGreaterThan(28);
      expect(knee(DELIVERY.release)).toBeLessThan(28);
      expect(knee(DELIVERY.release)).toBeLessThan(knee(DELIVERY.strike) - 12);
    });

    it('decelerates across the body to the outside of the front knee, never down into the crotch', () => {
      for (let u = 1.15; u <= 1.4; u += 0.01) {
        const j = p.pose(u, 0, 0);
        expect(j.handR.x, `at ${u.toFixed(2)}`).toBeGreaterThan(j.kneeL.x + 0.1);
        expect(j.handR.x, `at ${u.toFixed(2)}`).toBeGreaterThan(j.hipL.x + 0.1);
        expect(j.handR.y, `at ${u.toFixed(2)}`).toBeLessThan(j.shoulderR.y - 0.35);
      }
    });

    it('keeps both arms outside the trunk all the way', () => {
      for (let u = 0; u <= DELIVERY.finish; u += 0.01) {
        const j = p.pose(u, 0, 0);
        const turned = j.chestQ.clone().invert();
        for (const s of ['L', 'R'] as const) {
          const [shoulder, elbow, hand] = [j[`shoulder${s}`], j[`elbow${s}`], j[`hand${s}`]].map((q) => q.clone().sub(j.chest).applyQuaternion(turned));
          for (let t = 0.5; t <= 1; t += 0.1) expect(trunkGap(shoulder.clone().lerp(elbow, t)), `upper ${s} at ${u.toFixed(2)}`).toBeGreaterThan(0.035);
          for (let t = 0; t <= 1; t += 0.1) expect(trunkGap(elbow.clone().lerp(hand, t)), `fore ${s} at ${u.toFixed(2)}`).toBeGreaterThan(0.015);
        }
      }
    });

    it('comes to rest ready to field: feet apart, knees bent, both hands in front', () => {
      const j = p.pose(DELIVERY.finish, 0, 0);
      expect(j.ankleL.x - j.ankleR.x).toBeGreaterThan(0.35);
      for (const s of ['L', 'R'] as const) {
        const knee = bend(j[`hip${s}`], j[`knee${s}`], j[`ankle${s}`]);
        expect(knee).toBeGreaterThan(35);
        expect(knee).toBeLessThan(65);
        expect(j[`hand${s}`].z).toBeGreaterThan(j.chest.z + 0.3);
      }
    });

    it('whips the ball through the release: fast there, and never stalling on the way', () => {
      /** speed of the ball in the hand (m/s) */
      const speed = (u: number) => {
        p.pose(u - 0.001, 0, 0);
        const a = p.ball.clone();
        p.pose(u + 0.001, 0, 0);
        return a.distanceTo(p.ball) / ((0.002 * WINDUP_MS) / 1000);
      };
      expect(speed(DELIVERY.release)).toBeGreaterThan(1.5 * speed(DELIVERY.strike));
      let top = 0;
      // out of the lay-back, through the release and into the follow-through
      for (let u = LAYBACK + 0.006; u <= 1.04; u += 0.004) {
        expect(speed(u), `at ${u.toFixed(3)}`).toBeGreaterThan(6);
        if (u <= DELIVERY.release) top = Math.max(top, speed(u));
      }
      // it does not brake with the ball still in it
      expect(speed(DELIVERY.release - 0.001)).toBeGreaterThan(0.8 * top);
      expect(top).toBeLessThan(41);
    });

    it('works from the ground up: hips, trunk, elbow, wrist, each at its fastest after the one before', () => {
      const yaw = (q: THREE.Quaternion) => new THREE.Euler().setFromQuaternion(q, 'YXZ').y;
      const h = 0.001;
      const at = (u: number) => {
        const j = p.pose(u, 0, 0);
        return [yaw(j.pelvisQ), yaw(j.chestQ), -bend(j.shoulderR, j.elbowR, j.handR) * RAD, p.wrist.flex * RAD];
      };
      const peaks = [0, 0, 0, 0].map(() => ({ v: 0, u: 0 }));
      for (let u = 0.7; u <= DELIVERY.release - h; u += h) {
        const [a, b] = [at(u - h), at(u + h)];
        peaks.forEach((k, i) => {
          const v = (b[i] - a[i]) / RAD / ((2 * h * WINDUP_MS) / 1000);
          if (v > k.v) Object.assign(k, { v, u });
        });
      }
      for (let i = 1; i < 4; i++) expect(peaks[i].u, `${i}`).toBeGreaterThan(peaks[i - 1].u + 0.005);
      // hips after the foot is down, and every joint as fast as a man's (deg/s)
      expect(peaks[0].u).toBeGreaterThan(DELIVERY.strike);
      const range = [[600, 900], [900, 1250], [2000, 3000], [3000, 4500]];
      peaks.forEach((k, i) => {
        expect(k.v, `${i}`).toBeGreaterThan(range[i][0]);
        expect(k.v, `${i}`).toBeLessThan(range[i][1]);
      });
    });

    it('rides down the mound into the foot strike at speed, and stops against the front leg, not in the air', () => {
      const h = 0.002;
      const z = (u: number) => p.pose(u, 0, 0).pelvis.z;
      const v = (u: number) => (z(u + h) - z(u - h)) / ((2 * h * WINDUP_MS) / 1000);
      expect(v(DELIVERY.strike)).toBeGreaterThan(1.2);
      let air = 0;
      let ground = 0;
      for (let u = 0.76; u <= DELIVERY.release; u += h) {
        const brake = (v(u - h) - v(u + h)) / ((2 * h * WINDUP_MS) / 1000);
        if (u < DELIVERY.strike - 2 * h) air = Math.max(air, brake);
        else if (u > DELIVERY.strike + 2 * h) ground = Math.max(ground, brake);
      }
      // with nothing under the front foot there is next to nothing to brake him
      expect(air).toBeLessThan(6);
      expect(ground).toBeGreaterThan(12);
      expect(ground).toBeLessThan(35);
    });

    it('raises the upper arm to about the line of the shoulders whatever the slot: the trunk makes the rest', () => {
      const j = p.pose(DELIVERY.release, 0, 0);
      const up = j.elbowR.clone().sub(j.shoulderR).applyQuaternion(j.chestQ.clone().invert());
      const abduction = up.angleTo(new THREE.Vector3(0, -1, 0)) / RAD;
      expect(abduction).toBeGreaterThan(90);
      expect(abduction).toBeLessThan(alpha > 70 ? 110 : 105);
    });

    it('keeps the ball in the fingers: round the wrist with the hand, never adrift of it', () => {
      const wrist = new THREE.Vector3();
      for (let u = 0; u <= DELIVERY.release; u += 0.01) {
        const j = p.pose(u, 0, 0);
        wrist.subVectors(j.handR, j.elbowR).setLength(0.275).add(j.elbowR);
        expect(p.ball.distanceTo(wrist), `at ${u.toFixed(2)}`).toBeCloseTo(SEG.fore - 0.275, 6);
        const off = p.ball.clone().sub(wrist).angleTo(j.handR.clone().sub(wrist)) / RAD;
        expect(off, `at ${u.toFixed(2)}`).toBeCloseTo(Math.abs(p.wrist.flex), 4);
      }
    });

    it('moves every joint without a jump at 60 fps', () => {
      const worst = (step: number) => {
        const prev = createJoints();
        copyJoints(p.pose(0, 0, 0), prev);
        let hand = 0;
        let rest = 0;
        for (let u = step; u <= DELIVERY.finish; u += step) {
          const j = p.pose(u, 0, 0);
          hand = Math.max(hand, j.handR.distanceTo(prev.handR));
          for (const k of ['pelvis', 'chest', 'head', 'kneeL', 'kneeR', 'ankleL', 'ankleR', 'shoulderR', 'elbowR', 'elbowL', 'handL'] as const) {
            rest = Math.max(rest, j[k].distanceTo(prev[k]));
          }
          copyJoints(j, prev);
        }
        return { hand, rest };
      };
      const frame = 1000 / 60 / WINDUP_MS;
      const at60 = worst(frame);
      // 0.62 m a frame is ~37 m/s: under the 41 m/s of a real hand that throws 150 km/h
      expect(at60.hand).toBeLessThan(0.62);
      expect(at60.rest).toBeLessThan(0.24);
      // speed, not a jump: a tenth of the time covers about a tenth of the way
      const fine = worst(frame / 10);
      expect(fine.hand).toBeLessThan(at60.hand * 0.16);
      expect(fine.rest).toBeLessThan(at60.rest * 0.16);
    });
  });
});

describe('PitcherRig', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('eases from the finish back to the set at an even pace, starting and ending without a jump', () => {
    // the lettering is drawn on a canvas, which node does not have
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
    const rig = new PitcherRig();
    const release = releaseFor(40, false);
    const show = (u: number, dt: number) => {
      rig.update(u, release, 40, false, dt, 0, 0);
      return rig.ball.clone();
    };
    const set = show(0, 0);
    const finish = show(DELIVERY.finish, 1 / 60);
    const way = finish.distanceTo(set);
    rig.crossfade(0.5);
    const path = [finish, ...Array.from({ length: 30 }, () => show(0, 1 / 60))];
    const steps = path.slice(1).map((q, i) => q.distanceTo(path[i]));
    expect(steps[0]).toBeLessThan(way * 0.02);
    expect(Math.max(...steps)).toBeLessThan(way * 0.08);
    // halfway through the time, halfway there
    expect(path[15].distanceTo(finish) / way).toBeCloseTo(0.5, 1);
    expect(path[30].distanceTo(set)).toBeLessThan(1e-3);
    expect(show(0, 1 / 60).distanceTo(set)).toBeLessThan(1e-9);
    expect(rig.fading).toBe(false);
    rig.dispose();
  });

  it('keeps shoulder width and limb lengths constant throughout crossfade blends (no torso collapse)', () => {
    const p = poserFor(40, false);
    const finish = createJoints();
    const set = createJoints();
    copyJoints(p.pose(DELIVERY.finish, 0, 0), finish);
    copyJoints(p.pose(0, 0, 0), set);
    const mid = createJoints();
    for (const t of [0.2, 0.4, 0.5, 0.6, 0.8]) {
      copyJoints(finish, mid);
      blendJoints(mid, set, t);
      expect(mid.shoulderL.distanceTo(mid.shoulderR)).toBeCloseTo(0.38, 4);
      expect(mid.hipL.distanceTo(mid.hipR)).toBeCloseTo(0.2, 4);
      expect(mid.shoulderR.distanceTo(mid.elbowR)).toBeCloseTo(SEG.upper, 4);
      expect(mid.elbowR.distanceTo(mid.handR)).toBeCloseTo(SEG.fore, 4);
    }
  });
});

describe('solveTwoBone', () => {
  it('reaches a point within reach and bends toward the pole', () => {
    const mid = new THREE.Vector3();
    const end = new THREE.Vector3();
    solveTwoBone(new THREE.Vector3(), new THREE.Vector3(0, -0.6, 0), new THREE.Vector3(0, -0.3, 1), 0.45, 0.44, mid, end);
    expect(end.y).toBeCloseTo(-0.6, 6);
    expect(mid.z).toBeGreaterThan(0);
    expect(mid.length()).toBeCloseTo(0.45, 6);
  });

  it('stretches straight toward a point out of reach', () => {
    const mid = new THREE.Vector3();
    const end = new THREE.Vector3();
    solveTwoBone(new THREE.Vector3(), new THREE.Vector3(3, 0, 0), new THREE.Vector3(0, 1, 0), 0.3, 0.36, mid, end);
    expect(end.x).toBeCloseTo(0.66, 3);
    expect(mid.distanceTo(end)).toBeCloseTo(0.36, 4);
  });
});

describe('mound', () => {
  it('is 10 in high around the rubber and level with the field at its edge', () => {
    expect(moundHeight(0, RUBBER_Z)).toBeCloseTo(MOUND.top, 9);
    expect(moundHeight(0, MOUND.centreZ + MOUND.radius)).toBe(0);
    expect(moundHeight(0, 0)).toBe(0);
    expect(moundHeight(0, RUBBER_Z + 1.5)).toBeLessThan(MOUND.top);
  });
});
