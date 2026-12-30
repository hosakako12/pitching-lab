import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TARGET_BOUNDS } from '../sim/bullpen';
import { STRIKE_ZONE, Y_PLATE } from '../sim/physics';
import {
  BAT, BATTER_HEIGHT, BATTER_PARTS, BATTER_SEG, BatterPoser, BatterRig, type BatterJoints, FOLLOW_MS, loadMoment,
  PRACTICE_LOAD_MS, PRACTICE_SWING_MS, practiceSwingMoment, SWING, swingMoment,
} from './batterRig';
import { fitBattingShot, fitBullpenShot, followLook, footerPx, headerPx } from './bullpenView';
import { trunkGap } from './playerVisuals';

const MOMENTS = Array.from({ length: 61 }, (_, i) => (i / 60) * SWING.finish);
/** A point in the frame of the chest: +x his left, +y up, +z ahead. */
const onChest = (j: BatterJoints, q: THREE.Vector3) => q.clone().sub(j.chest).applyQuaternion(j.chestQ.clone().invert());
/** Cursor spots over the whole of its reach. */
const AIMS = [TARGET_BOUNDS.x[0], -0.2, 0, 0.2, TARGET_BOUNDS.x[1]].flatMap((x) =>
  [TARGET_BOUNDS.z[0], 0.5, 0.78, 1.05, TARGET_BOUNDS.z[1]].map((z): [number, number] => [x, z]));

describe('BatterPoser', () => {
  const p = new BatterPoser();

  it('is finite and keeps every limb and the bat their length, whatever the moment and the aim', () => {
    for (const [x, z] of AIMS) {
      for (const v of MOMENTS) {
        const j = p.pose(v, x, z, v * 3, 1);
        for (const o of Object.values(j)) for (const n of o.toArray()) expect(Number.isFinite(n)).toBe(true);
        for (const s of ['L', 'R'] as const) {
          expect(j[`hip${s}`].distanceTo(j[`knee${s}`])).toBeCloseTo(BATTER_SEG.thigh, 4);
          expect(j[`knee${s}`].distanceTo(j[`ankle${s}`])).toBeCloseTo(BATTER_SEG.shin, 4);
          expect(j[`shoulder${s}`].distanceTo(j[`elbow${s}`])).toBeCloseTo(BATTER_SEG.upper, 4);
          expect(j[`elbow${s}`].distanceTo(j[`hand${s}`])).toBeCloseTo(BATTER_SEG.fore, 4);
        }
        expect(j.knob.distanceTo(j.tip)).toBeCloseTo(BAT.length, 6);
      }
    }
  });

  it('holds the bat with both hands from the stance to the follow-through', () => {
    const grip = new THREE.Vector3();
    for (const [x, z] of AIMS) {
      for (const v of MOMENTS) {
        const j = p.pose(v, x, z, 0, 0);
        for (const [hand, at] of [[j.handL, BAT.handL], [j.handR, BAT.handR]] as const) {
          grip.lerpVectors(j.knob, j.tip, at / BAT.length);
          expect(hand.distanceTo(grip), `v ${v.toFixed(2)} aim ${x},${z}`).toBeLessThan(0.06);
        }
      }
    }
  });

  it('lays the bat through the meet cursor at the contact, on its barrel side, wherever the cursor is', () => {
    for (const [x, z] of AIMS) {
      const j = p.pose(SWING.contact, x, z, 0, 0);
      const spot = new THREE.Vector3(x, z, -Y_PLATE);
      const near = new THREE.Line3(j.knob, j.tip).closestPointToPoint(spot, true, new THREE.Vector3());
      expect(near.distanceTo(spot)).toBeLessThan(0.02);
      expect(near.distanceTo(j.knob)).toBeGreaterThan(0.45);
    }
  });

  it('sweeps the barrel through the front of the zone from back to front at the height of the cursor', () => {
    for (const z of [0.5, 0.78, 1.05]) {
      const barrel = (v: number) => {
        const j = p.pose(v, 0, z, 0, 0);
        return new THREE.Vector3().lerpVectors(j.knob, j.tip, BAT.sweet / BAT.length);
      };
      const before = barrel(1.85);
      const after = barrel(2.12);
      expect(before.z).toBeGreaterThan(-Y_PLATE + 0.05);
      expect(after.z).toBeLessThan(-Y_PLATE - 0.05);
      for (let v = 1.85; v <= 2.05; v += 0.02) expect(Math.abs(barrel(v).y - z)).toBeLessThan(0.14);
    }
  });

  it('stands in the stance at his height, both feet on the ground, behind the chalk of the box', () => {
    const j = p.pose(SWING.stance, 0, 0.78, 0, 0);
    expect(j.head.y + 0.135).toBeGreaterThan(BATTER_HEIGHT - 0.3); // bent at the hips and the knees
    expect(j.head.y + 0.135).toBeLessThan(BATTER_HEIGHT);
    for (const a of [j.ankleL, j.ankleR]) {
      expect(a.y).toBeCloseTo(0.08, 2);
      // the toes reach 23 cm past the ankle
      expect(a.x + 0.23).toBeLessThan(-(STRIKE_ZONE.halfWidth + 0.1524));
    }
    // sideways on, the front shoulder to the pitcher, the bat up over the rear one
    expect(j.shoulderL.z).toBeLessThan(j.shoulderR.z - 0.25);
    expect(j.tip.y).toBeGreaterThan(j.head.y + 0.3);
  });

  it('strides toward the pitcher, turns the hips before the shoulders and ends with the bat round his back', () => {
    const yaw = (q: THREE.Quaternion) => new THREE.Euler().setFromQuaternion(q, 'YXZ').y;
    const stance = p.pose(SWING.stance, 0, 0.78, 0, 0).ankleL.z;
    expect(p.pose(SWING.loaded, 0, 0.78, 0, 0).ankleL.z).toBeLessThan(stance - 0.1);
    const slot = p.pose(1.45, 0, 0.78, 0, 0);
    expect(yaw(slot.pelvisQ)).toBeGreaterThan(yaw(slot.chestQ) + 0.3);
    const end = p.pose(SWING.finish, 0, 0.78, 0, 0);
    // over the front shoulder and down behind the back
    expect(end.tip.z).toBeGreaterThan(end.chest.z + 0.25);
    expect(onChest(end, end.tip).z).toBeLessThan(-0.25);
  });

  const deg = THREE.MathUtils.radToDeg;
  const euler = (q: THREE.Quaternion) => new THREE.Euler().setFromQuaternion(q, 'YXZ');
  const bend = (a: THREE.Vector3, joint: THREE.Vector3, b: THREE.Vector3) => deg(joint.clone().sub(a).angleTo(b.clone().sub(joint)));

  it('stands tall and poised: the trunk nearly upright, the hands by the rear shoulder, the bat up and back over it', () => {
    const j = p.pose(SWING.stance, 0, 0.78, 0, 0);
    const pitch = deg(euler(j.chestQ).x);
    expect(pitch).toBeGreaterThan(15);
    expect(pitch).toBeLessThan(21);
    expect(j.handR.distanceTo(j.shoulderR)).toBeLessThan(0.34);
    // not poking out over the plate: both hands stay off it, behind the chalk of the box
    for (const h of [j.handL, j.handR]) expect(h.x).toBeLessThan(-(STRIKE_ZONE.halfWidth + 0.1));
    const bat = j.tip.clone().sub(j.knob).normalize();
    expect(deg(Math.asin(bat.y))).toBeGreaterThan(45);
    expect(deg(Math.asin(bat.y))).toBeLessThan(65);
    // tipped back toward the catcher
    expect(bat.z).toBeGreaterThan(0.2);
    // knees flexed, an athlete's, not a squat
    for (const s of ['L', 'R'] as const) {
      const b = bend(j[`hip${s}`], j[`knee${s}`], j[`ankle${s}`]);
      expect(b).toBeGreaterThan(25);
      expect(b).toBeLessThan(60);
    }
  });

  it('fires the hips first: 30 to 40 degrees ahead of the shoulders in the slot, still ahead at the contact', () => {
    for (const v of [1.45, SWING.contact]) {
      const j = p.pose(v, 0, 0.78, 0, 0);
      const lead = deg(euler(j.pelvisQ).y - euler(j.chestQ).y);
      expect(lead, `at ${v}`).toBeGreaterThan(v === SWING.contact ? 20 : 30);
      expect(lead, `at ${v}`).toBeLessThan(42);
    }
  });

  it('fires from the ground up: hips, then chest, then bat, the chest already braking as the bat gets there', () => {
    const c = 120;
    const yaw = (q: THREE.Quaternion) => euler(q).y;
    const at = (ms: number) => {
      const j = p.pose(swingMoment(ms, c), 0, 0.78, 0, 0);
      return { hips: yaw(j.pelvisQ), chest: yaw(j.chestQ), bat: j.tip.clone().sub(j.knob).normalize() };
    };
    const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
    const speed = (ms: number) => {
      const [a, b] = [at(ms - 1), at(ms + 1)];
      return [wrap(b.hips - a.hips), wrap(b.chest - a.chest), a.bat.angleTo(b.bat)].map((d) => deg(d) / 0.002);
    };
    const peak = [0, 1, 2].map(() => ({ v: 0, ms: 0 }));
    for (let ms = 2; ms <= c; ms++) speed(ms).forEach((v, i) => { if (v > peak[i].v) peak[i] = { v, ms }; });
    expect(peak[0].ms).toBeLessThan(peak[1].ms - 5);
    expect(peak[1].ms).toBeLessThan(peak[2].ms - 5);
    // the chest at its fastest some 20 to 45 ms before the ball, and well down from that as it is met
    expect(c - peak[1].ms).toBeGreaterThan(20);
    expect(c - peak[1].ms).toBeLessThan(45);
    expect(speed(c - 1)[1]).toBeLessThan(0.75 * peak[1].v);
  });

  it('meets the ball with the front arm long, the rear elbow in the slot, the front leg a wall and the back foot on its toe', () => {
    for (const [x, z] of [[0, 0.78], [-0.2, 0.5], [0.2, 1.05]]) {
      const j = p.pose(SWING.contact, x, z, 0, 0);
      // a high ball is hit with the hands up and nearer
      expect(bend(j.shoulderL, j.elbowL, j.handL), `${x},${z}`).toBeLessThan(z > 1 ? 80 : 55);
      const rear = bend(j.shoulderR, j.elbowR, j.handR);
      expect(rear, `${x},${z}`).toBeGreaterThan(z < 0.6 ? 35 : 55);
      expect(rear, `${x},${z}`).toBeLessThan(105);
      expect(bend(j.hipL, j.kneeL, j.ankleL), `${x},${z}`).toBeLessThan(40);
      // heel up, turned onto the toe
      expect(deg(euler(j.footRQ).x), `${x},${z}`).toBeGreaterThan(25);
    }
  });

  it('keeps the front foot planted from the stride to the finish, wherever the ball is', () => {
    for (const [x, z] of AIMS) {
      const down = p.pose(SWING.loaded, x, z, 0, 0).ankleL.clone();
      expect(down.y).toBeCloseTo(0.08, 3);
      for (let v = SWING.loaded; v <= SWING.finish; v += 0.05) {
        expect(p.pose(v, x, z, 0, 0).ankleL.distanceTo(down), `v ${v.toFixed(2)} aim ${x},${z}`).toBeLessThan(0.006);
      }
    }
  });

  it('finishes high: both hands up by the front shoulder, the bat down the back, smoothly out of the extension', () => {
    const end = p.pose(SWING.finish, 0, 0.78, 0, 0);
    expect(end.knob.y).toBeGreaterThan(end.shoulderL.y);
    for (const h of [end.handL, end.handR]) expect(h.y).toBeGreaterThan(end.chest.y + 0.3);
    expect(end.tip.y).toBeLessThan(end.knob.y);
    const dir = new THREE.Vector3();
    const was = new THREE.Vector3();
    const knob = new THREE.Vector3();
    for (let v = 2.35; v <= SWING.finish + 1e-9; v += 0.005) {
      const j = p.pose(v, 0, 0.78, 0, 0);
      dir.subVectors(j.tip, j.knob).normalize();
      if (v > 2.35) {
        expect(deg(dir.angleTo(was)), `at ${v.toFixed(3)}`).toBeLessThan(4);
        expect(j.knob.distanceTo(knob), `at ${v.toFixed(3)}`).toBeLessThan(0.02);
      }
      was.copy(dir);
      knob.copy(j.knob);
    }
  });

  it('keeps both arms outside the trunk and the bat clear of the head and the ground at every moment and every aim', () => {
    for (const [x, z] of AIMS) {
      for (const v of MOMENTS) {
        const j = p.pose(v, x, z, 0, 0);
        const what = `v ${v.toFixed(2)} aim ${x},${z}`;
        for (const s of ['L', 'R'] as const) {
          const [shoulder, elbow, hand] = [j[`shoulder${s}`], j[`elbow${s}`], j[`hand${s}`]].map((q) => onChest(j, q));
          // the upper arm may rest on the ribs, its bone never goes into them; the forearm stays off by its thickness
          for (let t = 0.5; t <= 1; t += 0.1) expect(trunkGap(shoulder.clone().lerp(elbow, t)), `upper ${s} ${what}`).toBeGreaterThan(-0.01);
          for (let t = 0; t <= 1; t += 0.1) expect(trunkGap(elbow.clone().lerp(hand, t)), `fore ${s} ${what}`).toBeGreaterThan(0.045);
        }
        const near = new THREE.Line3(j.knob, j.tip).closestPointToPoint(j.head, true, new THREE.Vector3());
        expect(near.distanceTo(j.head), `head ${what}`).toBeGreaterThan(0.2);
        expect(j.tip.y, `tip ${what}`).toBeGreaterThan(0.03);
      }
    }
  });

  it('lays the barrel back in the plane of the swing in the slot: tilted up behind the rear shoulder, never flat behind the hips', () => {
    const j = p.pose(1.45, 0, 0.78, 0, 0);
    const bat = j.tip.clone().sub(j.knob).normalize();
    const rise = deg(Math.asin(bat.y));
    expect(rise).toBeGreaterThan(25);
    expect(rise).toBeLessThan(45);
    expect(bat.z).toBeGreaterThan(0.7);
    expect(j.tip.y).toBeGreaterThan(j.shoulderR.y);
    // the knob leads, ahead of the rear shoulder toward the pitcher
    expect(j.knob.z).toBeLessThan(j.shoulderR.z);
  });

  it('runs both arms out long after the ball: hands far ahead of the chest toward the pitcher, the bat pointing at him', () => {
    for (const [x, z] of [[0, 0.78], [-0.2, 0.5], [0.2, 1.05]]) {
      const j = p.pose(2.24, x, z, 0, 0);
      for (const s of ['L', 'R'] as const) {
        expect(j.chest.z - j[`hand${s}`].z, `${x},${z}`).toBeGreaterThan(0.38);
        expect(j[`hand${s}`].distanceTo(j[`shoulder${s}`]), `${x},${z}`).toBeGreaterThan(0.5);
      }
      expect(j.tip.clone().sub(j.knob).normalize().z, `${x},${z}`).toBeLessThan(-0.8);
      // the front leg stays firm under it, the chest is turned to the field
      expect(bend(j.hipL, j.kneeL, j.ankleL), `${x},${z}`).toBeLessThan(45);
      expect(deg(euler(j.chestQ).y) % 360, `${x},${z}`).toSatisfy((yaw: number) => Math.abs(Math.abs(yaw) - 180) < 20);
    }
  });

  it('turns the bat round him in one sweep that never goes back', () => {
    for (const [x, z] of [[0, 0.78], [-0.2, 0.5], [0.2, 1.05]]) {
      const was = new THREE.Vector3();
      for (let v = SWING.loaded + 0.1; v <= SWING.finish; v += 0.01) {
        const j = p.pose(v, x, z, 0, 0);
        const bat = j.tip.clone().sub(j.knob).setY(0).normalize();
        if (v > SWING.loaded + 0.1) expect(was.z * bat.x - was.x * bat.z, `v ${v.toFixed(2)} aim ${x},${z}`).toBeGreaterThan(-1e-6);
        was.copy(bat);
      }
    }
  });

  it('moves without a jump in the stride and the follow-through', () => {
    const last = new THREE.Vector3();
    for (let i = 0; i <= 300; i++) {
      const tip = p.pose((i / 300) * SWING.finish, 0.1, 0.6, 0, 0).tip;
      if (i) expect(tip.distanceTo(last)).toBeLessThan(0.09);
      last.copy(tip);
    }
  });
});

describe('timing', () => {
  it('loads with the delivery and waits', () => {
    expect(loadMoment(-1000)).toBe(SWING.stance);
    expect(loadMoment(200)).toBe(SWING.loaded);
    expect(loadMoment(-150)).toBeGreaterThan(0.2);
  });
  it('is on the ball exactly when it should be, and runs out to the finish without going back', () => {
    for (const contact of [28, 120, 212]) {
      expect(swingMoment(contact, contact)).toBeCloseTo(SWING.contact, 9);
      expect(swingMoment(contact + FOLLOW_MS, contact)).toBe(SWING.finish);
      let last = 0;
      for (let ms = 0; ms < 800; ms += 4) {
        const v = swingMoment(ms, contact);
        expect(v).toBeGreaterThanOrEqual(last);
        last = v;
      }
    }
  });
  it('carries the speed of the barrel through the ball instead of braking on it', () => {
    const p = new BatterPoser();
    const barrel = (ms: number) => {
      const j = p.pose(swingMoment(ms, 130), 0, 0.78, 0, 0);
      return new THREE.Vector3().lerpVectors(j.knob, j.tip, BAT.sweet / BAT.length);
    };
    const speed = (ms: number) => barrel(ms + 5).distanceTo(barrel(ms - 5)) / 0.01;
    expect(speed(122)).toBeGreaterThan(28);
    for (const ms of [138, 150, 165, 180]) expect(speed(ms), `${ms} ms`).toBeGreaterThan(0.7 * speed(122));
  });
  it('practice swing starts smoothly from stance (0), strides to loaded, hits contact, and finishes monotonically', () => {
    expect(practiceSwingMoment(0)).toBe(SWING.stance);
    expect(practiceSwingMoment(PRACTICE_LOAD_MS)).toBeCloseTo(SWING.loaded, 9);
    expect(practiceSwingMoment(PRACTICE_LOAD_MS + PRACTICE_SWING_MS)).toBeCloseTo(SWING.contact, 9);
    expect(practiceSwingMoment(PRACTICE_LOAD_MS + PRACTICE_SWING_MS + FOLLOW_MS)).toBe(SWING.finish);
    let last = 0;
    for (let ms = 0; ms <= PRACTICE_LOAD_MS + PRACTICE_SWING_MS + FOLLOW_MS; ms += 5) {
      const v = practiceSwingMoment(ms);
      expect(v).toBeGreaterThanOrEqual(last);
      last = v;
    }
  });
});

describe('BatterRig', () => {
  beforeAll(() => {
    // the lettering is painted on a canvas, which node does not have
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
  });
  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it('puts the bat on the cursor in the scene for both hands, a left-hander across the plate', () => {
    const rig = new BatterRig();
    const knob = new THREE.Vector3();
    const tip = new THREE.Vector3();
    for (const lefty of [false, true]) {
      for (const [x, z] of AIMS) {
        rig.update(SWING.contact, x, z, lefty, 0, 0, 0);
        rig.batLine(knob, tip);
        const spot = new THREE.Vector3(x, z, -Y_PLATE);
        expect(new THREE.Line3(knob, tip).closestPointToPoint(spot, true, new THREE.Vector3()).distanceTo(spot)).toBeLessThan(0.02);
        expect(Math.sign(knob.x)).toBe(lefty ? 1 : -1);
      }
      expect(rig.root.scale.toArray().map(Math.abs)).toEqual([1, 1, 1]);
    }
    rig.dispose();
  });

  it('eases from one pose into another and arrives', () => {
    const rig = new BatterRig();
    const tip = new THREE.Vector3();
    const knob = new THREE.Vector3();
    const at = (v: number, dt: number) => {
      rig.update(v, 0, 0.78, false, dt, 0, 0);
      rig.batLine(knob, tip);
      return tip.clone();
    };
    const stance = at(SWING.stance, 0);
    const finish = at(SWING.finish, 0);
    rig.crossfade(0.4);
    expect(at(SWING.stance, 0.001).distanceTo(finish)).toBeLessThan(0.02);
    for (let i = 0; i < 30; i++) at(SWING.stance, 1 / 60);
    expect(at(SWING.stance, 1 / 60).distanceTo(stance)).toBeLessThan(1e-6);
    rig.dispose();
  });
});

describe('the way back to the stance', () => {
  it('brings the bat back over the top, clear of the head, the hands in front of the chest', () => {
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
    const rig = new BatterRig();
    rig.update(SWING.finish, 0, 0.78, false, 0, 0, 0);
    rig.crossfade(0.65, true);
    const shown = (rig as unknown as { shown: BatterJoints }).shown;
    for (let i = 0; i < 40; i++) {
      rig.update(SWING.stance, 0, 0.78, false, 1 / 60, 0, 0);
      const near = new THREE.Line3(shown.knob, shown.tip).closestPointToPoint(shown.head, true, new THREE.Vector3());
      expect(near.distanceTo(shown.head), `frame ${i}`).toBeGreaterThan(0.18);
      for (const h of [shown.handL, shown.handR]) expect(trunkGap(onChest(shown, h)), `frame ${i}`).toBeGreaterThan(0.06);
    }
    rig.dispose();
    vi.unstubAllGlobals();
  });
});

/** 打つ fills the whole screen (100dvh): the view is the screen itself. */
const VIEWS: Array<[string, number, number]> = [
  ['320x568', 320, 568], ['375x667', 375, 667], ['390x844', 390, 844], ['430x932', 430, 932], ['844x390', 844, 390],
  ['1440x900', 1440, 900],
];
describe.each(VIEWS)('at bat, %s', (_, W, H) => {
  const cam = (lefty: boolean, shot = fitBattingShot(W, H, lefty)) => {
    const c = new THREE.PerspectiveCamera(shot.fov, W / H, 0.3, 400);
    c.position.copy(shot.pos);
    c.lookAt(shot.look);
    c.updateMatrixWorld();
    return c;
  };
  const px = (c: THREE.Camera, p: THREE.Vector3) => {
    const q = p.clone().project(c);
    return { x: (q.x * W) / 2, y: (q.y * H) / 2 };
  };
  const { halfWidth: hw, zBottom: z0, zTop: z1 } = STRIKE_ZONE;
  const right = cam(false);
  const plate = (x: number, z: number) => px(right, new THREE.Vector3(x, z, -Y_PLATE));

  it('looks from the very spot of the pitching view', () => {
    expect(fitBattingShot(W, H).pos).toEqual(fitBullpenShot(W, H).pos);
  });

  it('keeps the zone and the whole reach of the cursor in view, over the call-out', () => {
    const zone = plate(hw, 0.78).x - plate(-hw, 0.78).x;
    // a quarter of an upright phone; on a wide screen the height is what limits it
    expect(zone).toBeGreaterThan(Math.min(0.25 * W, 0.24 * H));
    for (const x of TARGET_BOUNDS.x) {
      for (const z of TARGET_BOUNDS.z) {
        const p = plate(x, z);
        expect(W / 2 - Math.abs(p.x)).toBeGreaterThan(11);
        expect(H / 2 - Math.abs(p.y)).toBeGreaterThan(11);
        // nothing of the reach under the thin row of the swing switch
        expect(p.y + H / 2).toBeGreaterThanOrEqual(footerPx(H, 'bat') + 11);
      }
    }
    // (index.css .dock-read .callout.bat) on the dock: one line on the shortest screens, two above
    const callout = footerPx(H, 'bat') + 8 + (H < 600 ? 28 : 48);
    expect(plate(0, z0).y + H / 2).toBeGreaterThan(callout);
  });

  it('shows the head, the hands and the trunk of the batter beside the zone, never over it while he waits', () => {
    const p = new BatterPoser();
    const left = plate(-hw, z1).x;
    for (const v of [0, 0.25, 0.5, 0.75, 1]) {
      const j = p.pose(v, 0, 0.78, 0, 0);
      for (const [part, r] of BATTER_PARTS) {
        const at = px(right, j[part]);
        const thick = (r * H) / 2 / Math.tan((right.fov * Math.PI) / 360) / (right.position.z - j[part].z);
        // the tip of the bat is over the zone, not beside it
        if (at.y - thick < plate(0, z1).y) expect(at.x + thick, `${part} at ${v}`).toBeLessThan(left);
      }
      for (const part of ['head', 'handL', 'handR', 'elbowL', 'chest'] as const) {
        const at = px(right, j[part]);
        expect(at.x, `${part} at ${v}`).toBeGreaterThan(-W / 2);
        expect(at.y, `${part} at ${v}`).toBeLessThan(H / 2);
      }
    }
  });

  it('mirrors the view for a left-hander', () => {
    const l = px(cam(true), new THREE.Vector3(0.3, 0.8, -Y_PLATE));
    const r = plate(-0.3, 0.8);
    expect(l.x).toBeCloseTo(-r.x, 6);
    expect(l.y).toBeCloseTo(r.y, 6);
  });

  it('keeps the pitcher under the header', () => {
    expect(H / 2 - px(right, new THREE.Vector3(0, 0.254 + 1.87, -18.44)).y).toBeGreaterThanOrEqual(headerPx(H) - 1);
  });

  it('turns after a ball in the air and keeps it in the frame', () => {
    const usual = fitBattingShot(W, H);
    for (const ball of [[0, 25, -60], [-40, 20, -70], [40, 8, -90], [0, 0.04, -30]]) {
      const at = new THREE.Vector3(...(ball as [number, number, number]));
      const look = followLook(at, usual, new THREE.Vector3());
      const q = px(cam(false, { ...usual, look }), at);
      expect(Math.abs(q.x)).toBeLessThan(W / 2);
      expect(Math.abs(q.y)).toBeLessThan(H / 2);
    }
  });
});
