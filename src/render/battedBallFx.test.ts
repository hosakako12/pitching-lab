import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { evaluateSwing } from '../sim/batting';
import { createPlayBall, fieldingPlayOf, playBallAt } from '../sim/fielding';
import {
  BATTED_TRAIL_CONFIG, BattedBallFx, battedSpin, battedStyleOf, detectBounces, fenceHitTime, hrWallCrossTime, impactPulse, throwSpin, THROW_SPIN,
} from './battedBallFx';

describe('ProSpi A batted-ball VFX system', () => {
  const swing = (timingDeltaMs: number, dz = 0, dx = 0, style: 'power' | 'meet' = 'power') =>
    evaluateSwing({
      cursor: [dx, 0.78 + dz],
      ballAtSwing: [0, 0.78],
      timingDeltaMs,
      batterLefty: false,
      style,
    });

  it('uses authentic ProSpi A crisp white short wake with zero persistent golden parabola', () => {
    expect(BATTED_TRAIL_CONFIG.arcFloor).toBe(0);
    expect(BATTED_TRAIL_CONFIG.coreTailSpan).toBeLessThanOrEqual(0.06);
    expect(BATTED_TRAIL_CONFIG.auraTailSpan).toBeLessThanOrEqual(0.09);

    const hr = swing(0, 0);
    expect(hr.outcome).toBe('hr');
    const hrStyle = battedStyleOf(hr);
    expect(hrStyle.tier).toBe('hr');
    expect(hrStyle.coreIntensity).toBeGreaterThan(1.2);
    expect(hrStyle.coreColor).toBe('#ffffff');
    // Verify clean white / cool-white palette (no golden/orange parabola hues)
    const auraColor = new THREE.Color(hrStyle.auraColor);
    expect(auraColor.b).toBeGreaterThanOrEqual(auraColor.r);

    const foul = swing(-85, 0);
    expect(foul.outcome).toBe('foul');
    const foulStyle = battedStyleOf(foul);
    expect(foulStyle.tier).toBe('foul');
    expect(foulStyle.coreIntensity).toBeLessThan(hrStyle.coreIntensity);

    const grounder = swing(10, 0.05);
    expect(battedStyleOf(grounder).tier).toBe('fair');
  });

  it('detects ground bounces on grounders and singles, and wall-crossing time on home runs', () => {
    const hr = swing(0, 0);
    const hrPlay = fieldingPlayOf(hr)!;
    expect(detectBounces(hrPlay)).toEqual([]);
    const crossT = hrWallCrossTime(hrPlay);
    expect(crossT).toBeGreaterThan(1.5);
    expect(crossT).toBeLessThan(hrPlay.ball.durationS);

    const grounder = swing(12, 0.052);
    const gPlay = fieldingPlayOf(grounder)!;
    const bounces = detectBounces(gPlay);
    expect(bounces.length).toBeGreaterThanOrEqual(1);
    expect(bounces[0].t).toBeGreaterThan(0);
    expect(bounces[0].t).toBeLessThanOrEqual(gPlay.pickupT + 0.01);
    expect(hrWallCrossTime(gPlay)).toBe(Infinity);
  });

  it('hears the wall only for a ball that stays in the park and gets there before a glove', () => {
    const hrPlay = fieldingPlayOf(swing(0, 0))!;
    expect(fenceHitTime(hrPlay)).toBe(Infinity);
    const gPlay = fieldingPlayOf(swing(12, 0.052))!;
    expect(fenceHitTime(gPlay)).toBe(Infinity);
    // a ball that is in the park when it reaches the wall: the thump comes as it gets there
    const path: Array<[number, number, number]> = Array.from({ length: 61 }, (_, i) => [0, i * 2.2, 1]);
    const toWall = { ...gPlay, pickupT: Infinity, ball: { ...gPlay.ball, path, durationS: 1, overWall: false } };
    const t = fenceHitTime(toWall);
    expect(t).toBeGreaterThan(0.85);
    expect(t).toBeLessThan(0.95);
    // picked up first: no thump
    expect(fenceHitTime({ ...toWall, pickupT: 0.5 })).toBe(Infinity);
  });

  it('computes backspin for fly/HR balls and topspin for grounders', () => {
    const hr = swing(0, 0);
    const g = swing(10, 0.052);
    const axHr = new THREE.Vector3();
    const axG = new THREE.Vector3();
    const wHr = battedSpin(hr.contact!, axHr);
    const wG = battedSpin(g.contact!, axG);
    expect(wHr).toBeGreaterThan(200);
    expect(wG).toBeGreaterThan(100);
    // opposite horizontal spin directions (backspin vs topspin)
    expect(axHr.x * axG.x).toBeLessThan(0);
    expect(axHr.length()).toBeCloseTo(1, 5);
    expect(axG.length()).toBeCloseTo(1, 5);
  });

  it('shows a throw as a ball and its shadow on the ground, with no trail left behind it', () => {
    const fx = new BattedBallFx();
    const r = swing(12, 0.052);
    const play = fieldingPlayOf(r)!;
    expect(play.receiver).not.toBeNull();
    const pb = createPlayBall();
    const cam = new THREE.PerspectiveCamera(20, 390 / 844, 0.3, 400);
    cam.position.set(0, 4.5, 4);
    cam.updateMatrixWorld();
    fx.start(play, r, (t, out) => {
      const { pos } = playBallAt(play, t, pb);
      out.set(pos[0], pos[2], -pos[1]);
    });
    const ballPos = new THREE.Vector3();
    const drawn = (t: number) => {
      const { pos, caught, inThrow } = playBallAt(play, t, pb);
      ballPos.set(pos[0], pos[2], -pos[1]);
      fx.update({ play, t, since: t, ballPos, caught, inThrow, camera: cam, px: 0.001, calm: true });
      const out: THREE.Object3D[] = [];
      fx.group.traverseVisible((o) => {
        if (o instanceof THREE.Mesh || o instanceof THREE.Points || o instanceof THREE.Line) out.push(o);
      });
      return out;
    };
    // off the bat: the short white wake, the halo and the shadow
    expect(drawn(play.pickupT * 0.4).length).toBeGreaterThan(2);
    // gone a quarter of a second after the pickup, long before the throw
    expect(drawn(play.pickupT + 0.25)).toHaveLength(0);
    const T = play.throwEndT - play.throwStartT;
    for (const k of [0.02, 0.3, 0.6, 0.95]) {
      const seen = drawn(play.throwStartT + k * T);
      // one thing only: the shadow, on the ground right under the ball
      expect(seen).toHaveLength(1);
      expect(seen[0].position.x).toBeCloseTo(ballPos.x, 6);
      expect(seen[0].position.z).toBeCloseTo(ballPos.z, 6);
      expect(seen[0].position.y).toBeLessThan(0.05);
      expect(ballPos.y).toBeGreaterThan(0.8);
    }
    expect(drawn(play.throwEndT + 0.1)).toHaveLength(0);
    fx.dispose();
  });

  it('turns a thrown ball over backwards, about a level axis square to its flight', () => {
    const play = fieldingPlayOf(swing(12, 0.052))!;
    const axis = new THREE.Vector3();
    expect(throwSpin(play, axis)).toBe(THROW_SPIN);
    expect((THROW_SPIN * 60) / (2 * Math.PI)).toBeCloseTo(1800, 6);
    expect(axis.length()).toBeCloseTo(1, 9);
    expect(axis.y).toBe(0);
    const fwd = new THREE.Vector3(play.throwTo[0] - play.throwFrom[0], 0, -(play.throwTo[1] - play.throwFrom[1])).normalize();
    expect(axis.dot(fwd)).toBeCloseTo(0, 9);
    // the top of the ball goes back toward the thrower
    expect(axis.clone().cross(new THREE.Vector3(0, 1, 0)).dot(fwd)).toBeCloseTo(-1, 9);
    expect(throwSpin(fieldingPlayOf(swing(0, 0))!, axis)).toBe(0);
  });

  it('runs BattedBallFx start, update, hide, and dispose cleanly across frames', () => {
    const fx = new BattedBallFx();
    const hr = swing(0, 0);
    const play = fieldingPlayOf(hr)!;
    const pb = createPlayBall();
    const cam = new THREE.PerspectiveCamera(20, 390 / 844, 0.3, 400);
    cam.position.set(0, 4.5, 4);
    cam.lookAt(0, 5, -60);
    cam.updateMatrixWorld();

    fx.start(play, hr, (t, out) => {
      const { pos } = playBallAt(play, t, pb);
      out.set(pos[0], pos[2], -pos[1]);
    });

    const ballPos = new THREE.Vector3();
    for (const since of [0.02, 0.1, 0.4, 1.5, 3.0]) {
      const t = since * 1.7;
      const { pos, caught, inThrow } = playBallAt(play, t, pb);
      ballPos.set(pos[0], pos[2], -pos[1]);
      fx.update({ play, t, since, ballPos, caught, inThrow, camera: cam, px: 0.001, calm: false });
    }
    fx.hide();
    fx.dispose();
    expect(impactPulse(0.04, 1)).toBeGreaterThan(0);
    expect(impactPulse(-0.1, 1)).toBe(0);
    expect(impactPulse(0.5, 1)).toBe(0);
  });
});
