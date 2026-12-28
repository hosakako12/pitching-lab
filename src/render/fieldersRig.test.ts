import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { evaluateSwing, type HitOutcome } from '../sim/batting';
import { BASES, FIELDER_HOME, FIELDER_IDS, fielderStateAt, fieldingPlayOf, playBallAt, type FieldingPlay } from '../sim/fielding';
import { fitBattingShot, fitBullpenShot, playShot, PLAY_LIFT, type BullpenShot } from './bullpenView';
import { FielderPoser, FieldersRig, type FieldersFrame } from './fieldersRig';
import { SEG } from './pitcherRig';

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
        expect(gap(play.fielder, play.throwStartT - 1e-4, 'handR'), `${play.outcome} throw`).toBeLessThan(0.3);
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

  it('shows the ring under a fly until it is caught, and the line of the throw while it flies', () => {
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
    expect(rig.streak.mesh.visible).toBe(false);

    const out = PLAYS.groundout!.find((p) => p.receiver)!;
    rig.update(frame(out, out.pickupT));
    expect(rig.ring.visible || rig.streak.mesh.visible).toBe(false);
    rig.update(frame(out, (out.throwStartT + out.throwEndT) / 2));
    expect(rig.streak.mesh.visible).toBe(true);
    const line = rig.streak.mesh.geometry.attributes.position;
    const end = new THREE.Vector3().fromBufferAttribute(line, line.count - 1);
    expect(end.distanceTo(new THREE.Vector3(BASES.first[0], 1.35, -BASES.first[1]))).toBeLessThan(1.2);
    rig.update(frame(out, out.throwEndT + 1));
    expect(rig.streak.mesh.visible).toBe(false);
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
