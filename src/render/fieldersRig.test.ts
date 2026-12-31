import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { evaluateSwing, type HitOutcome } from '../sim/batting';
import {
  BASES, createFielderState, FIELDER_HOME, FIELDER_IDS, fielderStateAt, fieldingPlayOf, playBallAt, THROW_RELEASE, type FielderPoseState, type FieldingPlay,
} from '../sim/fielding';
import { fitBattingShot, fitBullpenShot, playShot, PLAY_LIFT, type BullpenShot } from './bullpenView';
import { FielderPoser, FieldersRig, type FieldersFrame } from './fieldersRig';
import { SEG, type PitcherJoints } from './pitcherRig';
import { armHinge } from './playerVisuals';

const PLAYS: Partial<Record<HitOutcome, FieldingPlay[]>> = {};
for (let dz = -0.147; dz <= 0.147; dz += 0.021) {
  for (let ms = -90; ms <= 90; ms += 9) {
    const r = evaluateSwing({ cursor: [0, 0.78 - dz], ballAtSwing: [0, 0.78], timingDeltaMs: ms });
    const play = fieldingPlayOf(r);
    if (play) (PLAYS[r.outcome] ??= []).push(play);
  }
}
const OUTCOMES = ['groundout', 'flyout', 'single', 'double', 'hr', 'foul'] as const;
const all = OUTCOMES.flatMap((o) => PLAYS[o] ?? []);
const PLATE = new THREE.Vector3(0, 0.8, 0);
/** Farthest the ball may be from the throwing hand as it leaves it (m). */
const HAND_GAP = 0.1;
const ballOf = (play: FieldingPlay, t: number) => {
  const { pos } = playBallAt(play, t);
  return new THREE.Vector3(pos[0], pos[2], -pos[1]);
};
const frame = (play: FieldingPlay | null, t: number, dt = 1 / 60): FieldersFrame => ({
  play, t, look: play ? ballOf(play, t) : PLATE, alert: 1, dt, time: t, breath: 1, px: 0.001,
});
/** From a fielder's own frame to the scene. */
const toScene = (p: THREE.Vector3, st: { pos: number[]; yawRad: number; lift: number }) =>
  p.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI - st.yawRad).add(new THREE.Vector3(st.pos[0], st.lift, -st.pos[1]));

describe('FielderPoser', () => {
  it('is finite and keeps every limb its length and every foot over the ground, all through every play', () => {
    for (const o of OUTCOMES) expect(PLAYS[o]?.length, o).toBeGreaterThan(0);
    const wrong: string[] = [];
    for (const play of all) {
      for (const id of FIELDER_IDS) {
        const poser = new FielderPoser();
        for (let t = 0; t <= play.durationS + 0.5; t += 0.12) {
          const j = poser.pose(fielderStateAt(play, id, t), ballOf(play, t), 1, 0.07, t, 1);
          const at = `${play.outcome} ${id} at ${t.toFixed(2)}`;
          for (const v of Object.values(j)) if (!v.toArray().every(Number.isFinite)) wrong.push(`${at}: not finite`);
          for (const s of ['L', 'R'] as const) {
            const off = [
              j[`hip${s}`].distanceTo(j[`knee${s}`]) - SEG.thigh, j[`knee${s}`].distanceTo(j[`ankle${s}`]) - SEG.shin,
              j[`shoulder${s}`].distanceTo(j[`elbow${s}`]) - SEG.upper, j[`elbow${s}`].distanceTo(j[`hand${s}`]) - SEG.fore,
            ];
            if (off.some((d) => Math.abs(d) > 1e-4)) wrong.push(`${at}: limb ${s} off by ${off}`);
            if (j[`ankle${s}`].y < 0.07) wrong.push(`${at}: foot in the ground`);
            if (j[`hand${s}`].y < 0) wrong.push(`${at}: hand in the ground`);
          }
          if (j.head.y < 0.6 || j.head.y > 1.75) wrong.push(`${at}: head at ${j.head.y}`);
        }
      }
    }
    expect([...new Set(wrong)].slice(0, 8)).toEqual([]);
  });

  it('has the glove on the ball when he fields it and when he takes the throw, and the ball in the hand as he throws', () => {
    for (const play of all) {
      const gap = (id: FieldingPlay['fielder'], t: number, hand: 'handL' | 'handR') => {
        const st = fielderStateAt(play, id, t);
        const poser = new FielderPoser();
        const j = poser.pose(st, ballOf(play, t), 1, 1, t, 0);
        return toScene(j[hand], st).distanceTo(ballOf(play, t));
      };
      if (play.pickupT < Infinity) expect(gap(play.fielder, play.pickupT - 1e-4, 'handL'), `${play.outcome} pickup`).toBeLessThan(0.3);
      if (play.receiver) {
        expect(gap(play.receiver, play.throwEndT, 'handL'), `${play.outcome} throw taken`).toBeLessThan(0.25);
        expect(gap(play.fielder, play.throwStartT - 1e-4, 'handR'), `${play.outcome} throw`).toBeLessThan(HAND_GAP);
      }
    }
  });

  it('crouches for the pitch, stands up to run, and strides with the ground he covers', () => {
    const play = PLAYS.flyout![0];
    const poser = new FielderPoser();
    const ready = poser.pose(fielderStateAt(play, 'CF', 0), PLATE, 1, 1, 0, 0).head.y;
    const { pos, yawRad } = fielderStateAt(play, 'CF', 0);
    const run = { ...fielderStateAt(play, 'CF', 0), pos, yawRad, phase: 'run' as const, speed: 7, runM: 0.9 };
    const j = poser.pose(run, PLATE, 1, 1, 0, 0);
    expect(j.head.y).toBeGreaterThan(ready + 0.15);
    const first = j.ankleL.z - j.ankleR.z;
    const next = poser.pose({ ...run, runM: 0.9 + 1.85 }, PLATE, 1, 1, 0, 0);
    expect(Math.sign(next.ankleL.z - next.ankleR.z)).toBe(-Math.sign(first));
    expect(Math.abs(first)).toBeGreaterThan(0.5);
  });
});

const DEG = 180 / Math.PI;
const UP = new THREE.Vector3(0, 1, 0);
/** How far the trunk is off upright (deg). */
const trunkLean = (j: PitcherJoints) => UP.clone().applyQuaternion(j.chestQ).angleTo(UP) * DEG;
/** How far a knee is bent (deg, 0 = straight). */
const kneeBend = (j: PitcherJoints, s: 'L' | 'R') =>
  180 - j[`hip${s}`].clone().sub(j[`knee${s}`]).angleTo(j[`ankle${s}`].clone().sub(j[`knee${s}`])) * DEG;
const facing = (q: THREE.Quaternion) => {
  const f = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
  return Math.atan2(f.x, f.z) * DEG;
};
/** A man running straight on at `speed`, `m` metres into it. */
const runner = (speed: number, m: number, yawRad = 0): FielderPoseState => ({ ...createFielderState(), phase: 'run', speed, runM: m, yawRad });
const AHEAD = new THREE.Vector3(0, 1.5, -40);
const legOf = (play: FieldingPlay, phase: string) => play.legs[play.fielder].find((l) => l.phase === phase)!;

describe('FielderPoser: the form of a ballplayer', () => {
  it('gets down to a grounder with his legs, not by folding in half, and has the glove on it with the bare hand over it', () => {
    let n = 0;
    for (const play of PLAYS.groundout!) {
      const t = play.pickupT - 1e-4;
      const st = fielderStateAt(play, play.fielder, t);
      const j = new FielderPoser().pose(st, ballOf(play, t), 1, 1, t, 0);
      n++;
      expect(trunkLean(j), `${play.fielder} lean`).toBeLessThan(55);
      expect(trunkLean(j)).toBeGreaterThan(30);
      for (const s of ['L', 'R'] as const) expect(kneeBend(j, s), `${play.fielder} knee ${s}`).toBeGreaterThan(90);
      expect(j.pelvis.y).toBeLessThan(0.55);
      expect(toScene(j.handL, st).distanceTo(ballOf(play, t)), `${play.fielder} glove`).toBeLessThan(0.12);
      // the bare hand caps the glove, just over it
      expect(j.handR.distanceTo(j.handL)).toBeLessThan(0.2);
      expect(j.handR.y).toBeGreaterThan(j.handL.y);
      // the glove foot ahead, a wide base
      expect(j.ankleL.z).toBeGreaterThan(j.ankleR.z + 0.15);
      expect(j.ankleL.distanceTo(j.ankleR)).toBeGreaterThan(0.6);
    }
    expect(n).toBeGreaterThan(10);
  });

  it('throws over the top: the elbow up at the shoulder, the hips open ahead of the shoulders, and a follow-through', () => {
    let n = 0;
    for (const play of all) {
      if (!play.receiver) continue;
      n++;
      const leg = legOf(play, 'throw');
      const at = (p: number) => {
        const t = leg.t0 + p * (leg.t1 - leg.t0);
        return new FielderPoser().pose(fielderStateAt(play, play.fielder, t), ballOf(play, t), 1, 1, t, 0);
      };
      let separation = -Infinity;
      for (let p = 0.3; p <= THROW_RELEASE; p += 0.01) {
        const j = at(p);
        expect(j.elbowR.y, `${play.outcome} elbow at ${p.toFixed(2)}`).toBeGreaterThan(j.shoulderR.y - 0.01);
        separation = Math.max(separation, facing(j.pelvisQ) - facing(j.chestQ));
      }
      expect(separation, play.outcome).toBeGreaterThan(35);
      expect(separation).toBeLessThan(70);
      let bow = 0;
      let low = Infinity;
      let trail = 0;
      for (let p = 0.55; p <= 0.95; p += 0.02) {
        const j = at(p);
        bow = Math.max(bow, trunkLean(j));
        low = Math.min(low, j.handR.y);
        trail = Math.max(trail, j.ankleR.y);
        // across the body: the throwing hand ends up on the glove side
        if (p > 0.75) expect(j.handR.x).toBeGreaterThan(0);
      }
      expect(bow).toBeGreaterThan(28);
      expect(bow).toBeLessThan(45);
      expect(low).toBeLessThan(0.95);
      // the back foot comes off the ground
      expect(trail).toBeGreaterThan(0.18);
    }
    expect(n).toBeGreaterThan(10);
  });

  it('runs with his knees and heels, the arms against the legs, the feet still on the ground, and no jumps', () => {
    const poser = new FielderPoser();
    const speed = 7.4;
    const dt = 1 / 60;
    let knee = 0;
    let heel = 0;
    let swing = 0;
    let slide = 0;
    let jump = 0;
    let last: PitcherJoints | null = null;
    for (let i = 0; i < 180; i++) {
      const m = 5 + i * speed * dt;
      const j = poser.pose(runner(speed, m), AHEAD, 1, dt, i * dt, 1);
      knee = Math.max(knee, j.kneeL.y);
      heel = Math.max(heel, j.ankleL.y);
      swing += (j.handL.z - j.handR.z) * (j.ankleL.z - j.ankleR.z);
      if (last) {
        for (const s of ['L', 'R'] as const) {
          // a planted foot stays where it is on the ground: back under him as fast as he runs
          if (j[`ankle${s}`].y < 0.085 && last[`ankle${s}`].y < 0.085) slide = Math.max(slide, Math.abs(j[`ankle${s}`].z - last[`ankle${s}`].z + speed * dt) / dt);
        }
        for (const k of ['kneeL', 'kneeR', 'ankleL', 'ankleR', 'handL', 'handR', 'elbowL', 'elbowR', 'head'] as const) jump = Math.max(jump, j[k].distanceTo(last[k]));
      }
      last = { ...j, ...Object.fromEntries(Object.entries(j).map(([k, v]) => [k, v.clone()])) } as PitcherJoints;
    }
    // the thigh comes up near level, the heel up behind
    expect(knee).toBeGreaterThan(0.7);
    expect(heel).toBeGreaterThan(0.35);
    // the opposite arm to the leg
    expect(swing).toBeLessThan(0);
    expect(slide).toBeLessThan(0.6);
    expect(jump).toBeLessThan(0.2);
    // leaning into a sprint, upright at a jog
    const sprint = trunkLean(new FielderPoser().pose(runner(7.4, 3), AHEAD, 1, 1, 0, 0));
    const jog = trunkLean(new FielderPoser().pose(runner(3.5, 3), AHEAD, 1, 1, 0, 0));
    expect(sprint).toBeGreaterThan(17);
    expect(sprint).toBeLessThan(26);
    expect(jog).toBeLessThan(sprint - 4);
  });

  it('banks into a turn, smoothly, and not at all from a standing start', () => {
    const poser = new FielderPoser();
    const straight = new FielderPoser();
    const dt = 1 / 60;
    let roll = 0;
    let step = 0;
    let before = 0;
    for (let i = 0; i < 60; i++) {
      // a curve to his right at 7 m/s, 2 rad/s, against the same strides straight on
      const j = poser.pose(runner(7, 4 + i * 7 * dt, i * dt * 2), AHEAD, 1, dt, i * dt, 0);
      const k = straight.pose(runner(7, 4 + i * 7 * dt, 0), AHEAD, 1, dt, i * dt, 0);
      // up tilts to his right: -x
      const tilt = new THREE.Vector3(0, 1, 0).applyQuaternion(k.chestQ).x - new THREE.Vector3(0, 1, 0).applyQuaternion(j.chestQ).x;
      if (i > 0) step = Math.max(step, Math.abs(tilt - before));
      before = tilt;
      if (i > 30) roll = Math.max(roll, tilt);
    }
    expect(roll).toBeGreaterThan(Math.sin(6 / DEG));
    expect(step).toBeLessThan(0.03);
    // a pose of the moment knows nothing of how he was turning
    const a = new FielderPoser().pose(runner(7, 4, 1), AHEAD, 1, 1, 0, 0);
    const b = new FielderPoser().pose(runner(7, 4, 0), AHEAD, 1, 1, 0, 0);
    expect(a.pelvisQ.angleTo(b.pelvisQ)).toBeLessThan(1e-9);
  });

  it('tucks his legs in a leap, and takes the landing in his knees', () => {
    const leaps = PLAYS.flyout!.filter((p) => fielderStateAt(p, p.fielder, p.pickupT).lift > 0.03);
    expect(leaps.length).toBeGreaterThan(0);
    for (const play of leaps) {
      const st = fielderStateAt(play, play.fielder, play.pickupT);
      const j = new FielderPoser().pose(st, ballOf(play, play.pickupT), 1, 1, play.pickupT, 0);
      // feet up off the floor of his own frame, toes pointed
      expect(Math.min(j.ankleL.y, j.ankleR.y)).toBeGreaterThan(0.12);
      expect(new THREE.Vector3(0, 0, 1).applyQuaternion(j.footLQ).y).toBeLessThan(-0.25);
      // and down: lower than he stands, for a moment, and back up
      const poser = new FielderPoser();
      const down = play.pickupT + Math.sqrt((2 * st.lift) / 9.80665);
      let lowest = Infinity;
      let after = 0;
      for (let t = play.pickupT - 0.5; t < play.pickupT + 1; t += 1 / 60) {
        const s = fielderStateAt(play, play.fielder, t);
        const p = poser.pose(s, ballOf(play, t), 1, 1 / 60, t, 0).pelvis.y;
        if (t > down && t < down + 0.3) lowest = Math.min(lowest, p);
        after = p;
      }
      expect(lowest).toBeLessThan(after - 0.03);
    }
  });

  it('stretches for the throw at first, the bag foot kept on the bag and the glove long out at the ball', () => {
    let n = 0;
    for (const play of PLAYS.groundout!) {
      if (play.receiver !== '1B') continue;
      n++;
      const st = fielderStateAt(play, '1B', play.throwEndT);
      const j = new FielderPoser().pose(st, ballOf(play, play.throwEndT), 1, 1, 0, 0);
      const bag = new THREE.Vector3(BASES.first[0], 0.08, -BASES.first[1]);
      expect(toScene(j.ankleR, st).distanceTo(bag)).toBeLessThan(0.3);
      expect(j.ankleL.distanceTo(j.ankleR)).toBeGreaterThan(0.85);
      expect(j.ankleL.z).toBeGreaterThan(0.5);
      expect(j.pelvis.y).toBeLessThan(0.8);
      // the bare arm back for balance
      expect(j.handR.z).toBeLessThan(j.shoulderR.z);
      // before the ball comes: square, the glove up as a target
      const wait = new FielderPoser().pose({ ...st, glove: 0 }, ballOf(play, play.throwEndT), 1, 1, 0, 0);
      expect(wait.handL.y).toBeGreaterThan(1.1);
      expect(wait.ankleL.distanceTo(wait.ankleR)).toBeLessThan(0.6);
    }
    expect(n).toBeGreaterThan(3);
  });

  it('sets for the pitch on his toes, the glove out low and the bare hand by it, and takes the prep step as it comes', () => {
    const at = (alert: number) => new FielderPoser().pose(createFielderState(), PLATE, alert, 1, 0, 0);
    const set = at(1);
    expect(trunkLean(set)).toBeGreaterThan(18);
    expect(trunkLean(set)).toBeLessThan(30);
    // not mirrored: the glove out on its side, the bare hand in by it and higher
    expect(set.handL.x).toBeGreaterThan(0.12);
    expect(Math.abs(set.handR.x)).toBeLessThan(0.12);
    expect(set.handR.y).toBeGreaterThan(set.handL.y);
    // up off his heels
    expect(new THREE.Vector3(0, 0, 1).applyQuaternion(set.footLQ).y).toBeLessThan(-0.05);
    // a little hop on the way down to lower than at ease: the hips come up for a moment as the pitch comes
    const ease = at(0).pelvis.y;
    let up = 0;
    for (let a = 0; a < 1; a += 0.05) up = Math.max(up, at(a + 0.05).pelvis.y - at(a).pelvis.y);
    expect(up).toBeGreaterThan(0.003);
    expect(set.pelvis.y).toBeLessThan(ease - 0.05);
  });

  it('watching, turns his shoulders after his eyes, never as far as the eyes', () => {
    const st = { ...createFielderState(), phase: 'watch' as const };
    // a ball off to his left, well up
    const left = new THREE.Vector3(-30, 8, -20);
    const poser = new FielderPoser();
    let j = poser.pose(st, left, 0, 1, 0, 0);
    const chest = facing(j.chestQ);
    const head = facing(j.headQ);
    expect(chest).toBeGreaterThan(10);
    expect(chest).toBeLessThan(40);
    expect(head).toBeGreaterThan(chest + 15);
    // and comes round to a ball that moves, in a few frames rather than one
    j = poser.pose(st, new THREE.Vector3(30, 8, -20), 0, 1 / 60, 0, 0);
    expect(facing(j.chestQ)).toBeGreaterThan(chest - 6);
    for (let i = 0; i < 90; i++) j = poser.pose(st, new THREE.Vector3(30, 8, -20), 0, 1 / 60, 0, 0);
    expect(facing(j.chestQ)).toBeLessThan(-10);
  });

  it('is the very pose of the moment for a long step of the clock, however he was before', () => {
    const play = PLAYS.groundout!.find((p) => p.receiver)!;
    const t = (play.throwStartT + play.pickupT) / 2;
    const st = fielderStateAt(play, play.fielder, t);
    const fresh = new FielderPoser().pose(st, ballOf(play, t), 1, 1, t, 0);
    const used = new FielderPoser();
    for (let i = 0; i < 30; i++) used.pose(runner(7, i * 0.12, i * 0.1), AHEAD, 1, 1 / 60, i / 60, 1);
    const j = used.pose(st, ballOf(play, t), 1, 0.5, t, 0);
    for (const k of Object.keys(j) as (keyof PitcherJoints)[]) {
      const a = j[k];
      const b = fresh[k];
      if (a instanceof THREE.Vector3) expect(a.distanceTo(b as THREE.Vector3), k).toBeLessThan(1e-9);
      else expect((a as THREE.Quaternion).angleTo(b as THREE.Quaternion), k).toBeLessThan(1e-6);
    }
  });

  it('frame by frame through every kind of play: finite, true to length, over the ground, and no arm ever flips', () => {
    const wrong: string[] = [];
    const dt = 1 / 60;
    const near = new THREE.Vector3();
    const far = new THREE.Vector3();
    for (const o of OUTCOMES) {
      for (const play of PLAYS[o]!.slice(0, 3)) {
        for (const id of FIELDER_IDS) {
          const poser = new FielderPoser();
          const hinges = [new THREE.Vector3(), new THREE.Vector3()];
          let first = true;
          for (let t = 0; t <= play.durationS + 0.3; t += dt) {
            const st = fielderStateAt(play, id, t);
            const j = poser.pose(st, ballOf(play, t), 1, dt, t, 1);
            const at = `${o} ${id} ${st.phase} at ${t.toFixed(2)}`;
            for (const v of Object.values(j)) if (!v.toArray().every(Number.isFinite)) wrong.push(`${at}: not finite`);
            (['L', 'R'] as const).forEach((s, i) => {
              const off = [
                j[`hip${s}`].distanceTo(j[`knee${s}`]) - SEG.thigh, j[`knee${s}`].distanceTo(j[`ankle${s}`]) - SEG.shin,
                j[`shoulder${s}`].distanceTo(j[`elbow${s}`]) - SEG.upper, j[`elbow${s}`].distanceTo(j[`hand${s}`]) - SEG.fore,
              ];
              if (off.some((d) => Math.abs(d) > 1e-4)) wrong.push(`${at}: limb ${s} off by ${off}`);
              if (j[`ankle${s}`].y < 0.07) wrong.push(`${at}: foot in the ground`);
              if (j[`hand${s}`].y < 0) wrong.push(`${at}: hand in the ground`);
              near.subVectors(j[`elbow${s}`], j[`shoulder${s}`]).normalize();
              far.subVectors(j[`hand${s}`], j[`elbow${s}`]).normalize();
              const h = armHinge(near, far, j.chestQ, s === 'L' ? 1 : -1, new THREE.Vector3());
              // a flip turns the arm right over; the whip of a throw turns it fast, but never half way round in a frame
              if (!first && h.angleTo(hinges[i]) * DEG > 100) wrong.push(`${at}: arm ${s} flips ${(h.angleTo(hinges[i]) * DEG).toFixed(0)} deg`);
              hinges[i].copy(h);
            });
            first = false;
          }
        }
      }
    }
    expect([...new Set(wrong)].slice(0, 8)).toEqual([]);
  });
});

describe('FieldersRig', () => {
  const meshes = (rig: FieldersRig) => {
    const out: THREE.Mesh[] = [];
    rig.root.traverseVisible((o) => {
      if (o instanceof THREE.Mesh) out.push(o);
    });
    return out;
  };

  it('draws all seven in three calls, in finite places', () => {
    const rig = new FieldersRig();
    rig.update(frame(null, 0));
    const drawn = meshes(rig);
    expect(drawn).toHaveLength(3);
    for (const m of drawn) {
      expect(m).toBeInstanceOf(THREE.InstancedMesh);
      expect([...(m as THREE.InstancedMesh).instanceMatrix.array].every(Number.isFinite)).toBe(true);
    }
    rig.dispose();
  });

  it('shows the ring under a fly until it is caught', () => {
    const rig = new FieldersRig();
    const fly = PLAYS.flyout!.find((p) => p.landingSpot)!;
    rig.update(frame(fly, fly.landingT * 0.5));
    expect(rig.ring.visible).toBe(true);
    expect(rig.ring.position.x).toBeCloseTo(fly.landingSpot![0], 6);
    expect(rig.ring.position.z).toBeCloseTo(-fly.landingSpot![1], 6);
    const wide = rig.ring.scale.x;
    rig.update(frame(fly, fly.landingT));
    expect(rig.ring.scale.x).toBeLessThan(wide);
    rig.update(frame(fly, fly.landingT + 0.6));
    expect(rig.ring.visible).toBe(false);
    rig.dispose();
  });

  it('draws no line of any kind for a throw: only the men and their shadows, before, during and after it', () => {
    const rig = new FieldersRig();
    for (const play of [PLAYS.groundout!.find((p) => p.receiver)!, PLAYS.single![0]]) {
      const T = play.throwEndT - play.throwStartT;
      for (const t of [play.throwStartT, play.throwStartT + 0.25 * T, play.throwStartT + 0.75 * T, play.throwEndT, play.throwEndT + 0.3]) {
        rig.update(frame(play, t));
        const drawn = meshes(rig);
        expect(drawn).toHaveLength(3);
        for (const m of drawn) expect(m).toBeInstanceOf(THREE.InstancedMesh);
      }
    }
    rig.dispose();
  });

  it('has everybody back in his place, facing the plate, within a second and a half of a play', () => {
    const rig = new FieldersRig();
    for (const o of OUTCOMES) {
      const play = PLAYS[o]![0];
      rig.update(frame(play, play.durationS));
      for (let i = 0; i < 90; i++) rig.update(frame(null, 0));
      FIELDER_IDS.forEach((id, i) => {
        const { pos, phase, yawRad } = rig.states[i];
        const home = FIELDER_HOME[id];
        expect(Math.hypot(pos[0] - home[0], pos[1] - home[1])).toBeLessThan(0.06);
        expect(phase).toBe('ready');
        expect(Math.cos(yawRad - Math.atan2(-home[0], -home[1]))).toBeGreaterThan(0.99);
      });
    }
    rig.dispose();
  });

  it('jogs back between two plays: gets going, pulls up and turns round, without a jerk', () => {
    const rig = new FieldersRig();
    const play = PLAYS.double![0];
    rig.update(frame(play, play.durationS));
    const dt = 1 / 60;
    const last = rig.states.map((st) => [...st.pos]);
    const pace = rig.states.map(() => 0);
    const away = rig.states.map((st, i) => Math.hypot(st.pos[0] - FIELDER_HOME[FIELDER_IDS[i]][0], st.pos[1] - FIELDER_HOME[FIELDER_IDS[i]][1]));
    FIELDER_IDS.forEach((id, i) => {
      const home = FIELDER_HOME[id];
      if (Math.hypot(last[i][0] - home[0], last[i][1] - home[1]) > 0.5) expect(rig.states[i].phase).not.toBe('ready');
    });
    for (let f = 0; f < 90; f++) {
      rig.update(frame(null, 0, dt));
      rig.states.forEach((st, i) => {
        const v = Math.hypot(st.pos[0] - last[i][0], st.pos[1] - last[i][1]) / dt;
        // the first step from a standstill, and every one after it, a little faster or slower than the one before
        expect(Math.abs(v - pace[i]), FIELDER_IDS[i]).toBeLessThan(Math.max(1, away[i] * 0.12));
        pace[i] = v;
        last[i] = [...st.pos];
      });
    }
    for (const v of pace) expect(v).toBeLessThan(1e-6);
    rig.dispose();
  });

  it('lets go of everything it made', () => {
    const rig = new FieldersRig();
    const kept = new Set<string>();
    rig.root.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const geometry: THREE.BufferGeometry = o.geometry;
      const material = o.material as THREE.Material;
      kept.add(geometry.uuid).add(material.uuid);
      geometry.addEventListener('dispose', () => kept.delete(geometry.uuid));
      material.addEventListener('dispose', () => kept.delete(material.uuid));
    });
    expect(kept.size).toBeGreaterThan(6);
    rig.dispose();
    expect(kept.size).toBe(0);
  });
});

describe('the view of a play', () => {
  const SIZES = [[390, 560], [1100, 900]] as const;
  const shotOf = (): BullpenShot => ({ pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 0 });
  const seen = (shot: BullpenShot, aspect: number, p: THREE.Vector3) => {
    const cam = new THREE.PerspectiveCamera(shot.fov, aspect, 0.1, 500);
    cam.position.copy(shot.pos);
    cam.lookAt(shot.look);
    cam.updateMatrixWorld();
    return p.clone().project(cam);
  };

  it('keeps the ball in the frame from the infield on, and the man under it as he gets there', () => {
    for (const [w, h] of SIZES) {
      const usual = fitBattingShot(w, h);
      for (const play of all) {
        if (play.outcome === 'foul') continue;
        for (let t = 0.6; t <= play.durationS; t += 0.2) {
          const ball = ballOf(play, t);
          const { pos } = fielderStateAt(play, t < play.throwStartT ? play.fielder : play.receiver!, t);
          const man = new THREE.Vector3(pos[0], 1, -pos[1]);
          const shot = playShot(ball, man, usual, w / h, shotOf());
          const b = seen(shot, w / h, ball);
          expect(Math.max(Math.abs(b.x), Math.abs(b.y)), `${w}x${h} ${play.outcome} at ${t.toFixed(1)}`).toBeLessThan(1);
          // the last strides before he has it, and the end of the throw
          if ((t > play.pickupT - 0.4 && t <= play.pickupT) || Math.abs(t - play.throwEndT) < 0.1) {
            const m = seen(shot, w / h, man);
            expect(Math.max(Math.abs(m.x), Math.abs(m.y)), `${w}x${h} ${play.outcome}: the man`).toBeLessThan(1);
          }
        }
      }
    }
  });

  it('looks from over the plate, a little farther back', () => {
    const usual = fitBattingShot(390, 560);
    const shot = playShot(new THREE.Vector3(5, 10, -50), new THREE.Vector3(5, 1, -80), usual, 390 / 560, shotOf());
    expect(shot.pos.y).toBeGreaterThan(3.5);
    expect(shot.pos.y).toBeLessThan(5.5);
    expect(shot.pos.z - usual.pos.z).toBeCloseTo(PLAY_LIFT.back, 6);
  });

  it('nobody in the field stands behind the strike zone', () => {
    for (const [w, h] of SIZES) {
      for (const shot of [fitBullpenShot(w, h), fitBattingShot(w, h), fitBattingShot(w, h, true)]) {
        const zone = [[-0.216, 0.48], [0.216, 1.08]].map(([x, y]) => seen(shot, w / h, new THREE.Vector3(x, y, -0.4318)));
        for (const id of FIELDER_IDS) {
          const [x, y] = FIELDER_HOME[id];
          for (const up of [0, 1.6]) {
            const p = seen(shot, w / h, new THREE.Vector3(x, up, -y));
            const inside = p.x > zone[0].x && p.x < zone[1].x && p.y > zone[0].y && p.y < zone[1].y;
            expect(inside, id).toBe(false);
          }
        }
      }
    }
  });
});

describe('the ring where a fly comes down', () => {
  it('feathers its wall of light where it turns away from the eye, and fades it in off the grass and out at the top', () => {
    const rig = new FieldersRig();
    const [disc, wall] = rig.ring.children as THREE.Mesh[];
    expect(disc.material).toBe(wall.material);
    const m = wall.material as THREE.ShaderMaterial;
    for (const v of ['vN', 'vView', 'vP']) {
      expect(m.vertexShader).toMatch(new RegExp(`varying vec3 ${v};`));
      expect(m.fragmentShader).toMatch(new RegExp(`varying vec3 ${v};`));
    }
    expect(m.fragmentShader).toContain('pow(abs(dot(normalize(vN), normalize(vView))), 1.2)');
    expect(m.fragmentShader).toMatch(/smoothstep\(0\., \.06, vP\.y\)/);
    // the wall has normals to feather with; the uniforms are numbers
    expect(wall.geometry.attributes.normal).toBeDefined();
    for (const u of Object.values(m.uniforms)) expect(Number.isFinite(u.value)).toBe(true);
    rig.dispose();
  });
});
