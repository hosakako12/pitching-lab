import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { PITCH_RECIPES, toRelease } from '../sim/pitchModel';
import { MOUND, moundHeight, RUBBER_Z } from './bullpenField';
import { DELIVERY, fromRig, groundAt, PitcherPoser, SEG, solveTwoBone, toRig } from './pitcherRig';
import { toThree } from './statcastScene';

const releaseFor = (alpha: number, lefty: boolean) => toThree(toRelease({ ...PITCH_RECIPES[0].input, alpha, lefty }).posWorld);
const poserFor = (alpha: number, lefty: boolean) => {
  const p = new PitcherPoser();
  p.setRelease(toRig(releaseFor(alpha, lefty), lefty), alpha);
  return p;
};
const MOMENTS = Array.from({ length: 32 }, (_, i) => (i / 31) * DELIVERY.finish);

describe('PitcherPoser', () => {
  it.each([-20, 10, 40, 65, 75])('puts the ball exactly at the simulated release at u = 1 (slot %d°, both hands)', (alpha) => {
    for (const lefty of [false, true]) {
      const release = releaseFor(alpha, lefty);
      const j = poserFor(alpha, lefty).pose(DELIVERY.release, 0, 0);
      expect(fromRig(j.handR, lefty).distanceTo(release)).toBeLessThan(0.01);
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
    for (const u of [0.84, 1, 1.25, DELIVERY.finish]) expect(p.pose(u, 0, 0).ankleL.distanceTo(strike.ankleL)).toBeLessThan(0.01);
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
    // the hand outruns everything at the release but never teleports (about 1.5 s for 1.55 of u)
    expect(worst).toBeLessThan(0.35);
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
