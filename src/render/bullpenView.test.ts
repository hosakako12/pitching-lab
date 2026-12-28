import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { breakPreview, courseLabelJa, insideSign, TARGET_BOUNDS, throwBullpenPitch } from '../sim/bullpen';
import { BALL_RADIUS_M, STRIKE_ZONE, Y_PLATE } from '../sim/physics';
import { PITCH_RECIPES, toRelease } from '../sim/pitchModel';
import { MOUND, RUBBER_Z } from './bullpenField';
import { BATTER_STEP_M, placeBatter } from './bullpenPlayers';
import {
  captionOffset, fitBullpenShot, flightWarp, footerPx, headerPx, keepInView, pinToView, placeLabels, platePpm, screenFlight, traceArrow,
  viewBoxPx, type ArrowTrace, type BullpenShot, type LabelBox, type ScreenPoint,
} from './bullpenView';
import { DELIVERY, PITCHER_HEIGHT, pitcherOutline } from './pitcherRig';
import { resample, toThree } from './statcastScene';

/**
 * Size of the 3-D view (CSS px) in each layout, and the least width of the strike zone there (CSS px). In 投げる and 打つ
 * the ballpark fills the whole screen (100dvh): the view is the screen itself.
 */
const VIEWS: Array<[string, number, number, number]> = [
  ['320x568 portrait', 320, 568, 140],
  ['375x667 portrait', 375, 667, 175],
  ['390x844 portrait', 390, 844, 185],
  ['430x932 portrait', 430, 932, 205],
  ['844x390 landscape', 844, 390, 95],
  ['667x375 landscape', 667, 375, 90],
  ['1440x900 desktop', 1440, 900, 250],
  ['1280x800 desktop', 1280, 800, 215],
];
const SLOTS = [-20, 10, 40, 65, 75];

describe('the scene is life-size', () => {
  it('stands the pitcher on the rubber, 1.82 m tall, on both hands', () => {
    expect(RUBBER_Z).toBe(-18.44);
    for (const lefty of [false, true]) {
      const release = toThree(toRelease({ ...PITCH_RECIPES[0].input, lefty }).posWorld);
      const [top, , , , soleL, soleR] = pitcherOutline(0, release, 40, lefty);
      // a little under his height in the set: the knees are bent and the head is down
      expect(top.y - MOUND.top).toBeGreaterThan(PITCHER_HEIGHT - 0.12);
      expect(top.y - MOUND.top).toBeLessThanOrEqual(PITCHER_HEIGHT);
      for (const sole of [soleL, soleR]) {
        expect(Math.abs(sole.y - MOUND.top)).toBeLessThan(0.05);
        expect(Math.abs(sole.z - RUBBER_Z)).toBeLessThan(0.6);
      }
    }
  });

  it('stands the batter in the real box at scale 1, on the side of the pitcher, his toes behind the chalk', () => {
    const group = new THREE.Group();
    for (const lefty of [false, true]) {
      placeBatter(group, lefty);
      expect(group.scale.toArray().map(Math.abs)).toEqual([1, 1, 1]);
      group.updateMatrixWorld();
      // the tip of the front shoe in the model (scripts/make_batter.py)
      const toe = new THREE.Vector3(-0.66, 0.03, -0.4).applyMatrix4(group.matrixWorld);
      expect(Math.sign(toe.x)).toBe(insideSign(lefty));
      expect(Math.abs(toe.x)).toBeGreaterThan(STRIKE_ZONE.halfWidth + 0.1524 + 0.05);
    }
    expect(BATTER_STEP_M).toBeLessThan(0.25);
  });
});

describe.each(VIEWS)('%s', (_, W, H, least) => {
  const lensOf = (shot: BullpenShot) => {
    const cam = new THREE.PerspectiveCamera(shot.fov, W / H, 0.3, 400);
    cam.position.copy(shot.pos);
    cam.lookAt(shot.look);
    cam.updateMatrixWorld();
    return cam;
  };
  const usual = fitBullpenShot(W, H);
  const cam = lensOf(usual);
  const screen = (p: THREE.Vector3, lens: THREE.Camera = cam) => {
    const q = p.clone().project(lens);
    return { x: (q.x * W) / 2, y: (q.y * H) / 2 };
  };
  const px = (lens: THREE.Camera, x: number, z: number) => screen(new THREE.Vector3(x, z, -Y_PLATE), lens);
  const { halfWidth: hw, zBottom: z0, zTop: z1 } = STRIKE_ZONE;

  it('gives the real strike zone its ProSpi size', () => {
    const w = px(cam, hw, 0.78).x - px(cam, -hw, 0.78).x;
    const h = px(cam, 0, z1).y - px(cam, 0, z0).y;
    expect(w).toBeGreaterThanOrEqual(least);
    expect(w / W).toBeLessThanOrEqual(0.5);
    if (W === 390) expect(w / W).toBeGreaterThanOrEqual(0.42);
    // its true proportions
    expect(h / w).toBeCloseTo((z1 - z0) / (2 * hw), 1);
    // the size the sprites and the caption reckon with
    expect(platePpm(W, H) * 2 * hw).toBeGreaterThan(w * 0.97);
    expect(platePpm(W, H) * 2 * hw).toBeLessThan(w * 1.03);
  });

  it('keeps the zone centred, over the floating dock and the call-out that sits on it', () => {
    // the call-out stands on the dock (index.css .dock-read): one line on the shortest screens, two above
    const callout = footerPx(H) + 8 + (H < 600 ? 24 : 48);
    for (const x of [-hw, hw]) expect(px(cam, x, z0).y + H / 2).toBeGreaterThan(callout);
    expect(Math.abs(px(cam, 0, 0.78).x)).toBeLessThan(0.5);
  });

  it('keeps the whole reach of the glove clear of the dock, the title and the edges', () => {
    for (const x of TARGET_BOUNDS.x) {
      for (const z of TARGET_BOUNDS.z) {
        const p = px(cam, x, z);
        expect(p.y + H / 2).toBeGreaterThanOrEqual(footerPx(H) + 11);
        expect(H / 2 - p.y).toBeGreaterThan(headerPx(H));
      }
    }
  });

  it('lifts the zone over a taller dock (the 握り・調整 sheet) and keeps the scene whole under a taller title', () => {
    const tuning = { top: headerPx(H), bottom: Math.round(H * (H < 600 ? 0.2 : 0.42)) };
    const lifted = lensOf(fitBullpenShot(W, H, null, tuning));
    const low = px(lifted, 0, TARGET_BOUNDS.z[0]);
    expect(low.y + H / 2).toBeGreaterThanOrEqual(tuning.bottom + 11);
    // the zone stays in sight above the sheet: smaller, but still there to aim at
    const w = px(lifted, hw, 0.78).x - px(lifted, -hw, 0.78).x;
    expect(w).toBeGreaterThan(Math.min(least, 60) * 0.9);
    expect(px(lifted, 0, z1).y).toBeLessThan(H / 2 - tuning.top);
    // and the ring of a pitch is pinned inside the smaller frame
    const [, pz] = pinToView(0, 0, W, H, tuning);
    expect(pz).toBeGreaterThan(0);
    // a notch over the title: the cap stays under it
    const notched = { top: headerPx(H) + 40, bottom: footerPx(H) };
    const under = lensOf(fitBullpenShot(W, H, null, notched));
    const cap = screen(new THREE.Vector3(0, MOUND.top + 1.87, RUBBER_Z), under);
    expect(H / 2 - cap.y).toBeGreaterThanOrEqual(notched.top - 1);
  });

  it('shows the whole cursor everywhere it can be aimed', () => {
    for (const x of TARGET_BOUNDS.x) {
      for (const z of TARGET_BOUNDS.z) {
        const p = px(cam, x, z);
        expect(W / 2 - Math.abs(p.x)).toBeGreaterThanOrEqual(11);
        expect(H / 2 - Math.abs(p.y)).toBeGreaterThanOrEqual(11);
      }
    }
  });

  it('shows the whole pitcher between the header and the zone, cap to cleats, through the whole delivery', () => {
    const zoneTop = px(cam, 0, z1).y;
    let lowest = Infinity;
    let highest = -Infinity;
    for (const lefty of [false, true]) {
      for (const alpha of SLOTS) {
        const release = toThree(toRelease({ ...PITCH_RECIPES[0].input, alpha, lefty }).posWorld);
        for (let u = 0; u <= DELIVERY.finish + 1e-9; u += 0.05) {
          for (const p of pitcherOutline(u, release, alpha, lefty)) {
            const q = screen(p);
            highest = Math.max(highest, q.y);
            lowest = Math.min(lowest, q.y);
            expect(Math.abs(q.x)).toBeLessThan(W / 6);
          }
        }
      }
    }
    expect(lowest).toBeGreaterThan(zoneTop);
    expect(H / 2 - highest).toBeGreaterThanOrEqual(headerPx(H) - 1);
  });

  it('sees the pitcher at his true size against the zone: 1.82 m at the mound', () => {
    const at = (y: number) => screen(new THREE.Vector3(0, y, RUBBER_Z)).y;
    const tall = at(MOUND.top + PITCHER_HEIGHT) - at(MOUND.top);
    const w = px(cam, hw, 0.78).x - px(cam, -hw, 0.78).x;
    // real sizes over real distances
    const real = (PITCHER_HEIGHT / (usual.pos.z - RUBBER_Z)) / ((2 * hw) / (usual.pos.z + Y_PLATE));
    expect(tall / w).toBeCloseTo(real, 1);
    // fullscreen upright phone: as big as the width allows, ProSpi-like
    if (W === 390) {
      expect(tall).toBeGreaterThanOrEqual(90);
      expect(tall).toBeLessThanOrEqual(115);
    }
  });

  it('flies the ball along the simulated path itself, out of the hand on the mound and in view all the way', () => {
    for (const { input } of PITCH_RECIPES) {
      for (const lefty of [false, true]) {
        const { result } = throwBullpenPitch({ input: { ...input, lefty }, targetX: 0, targetZ: 0.78 });
        const path = resample(result.trajectory, 40);
        expect(path[0].distanceTo(toThree(result.release.posWorld))).toBeLessThan(1e-6);
        expect(path[0].z).toBeLessThan(-15.5);
        // the last step of the integration ends a few centimetres past the front of the plate
        expect(Math.abs(path[39].z + Y_PLATE)).toBeLessThan(0.1);
        for (const p of path) {
          const at = screen(p);
          expect(Math.abs(at.x), `${input.gripStyle} x`).toBeLessThan(W / 2);
          expect(Math.abs(at.y), `${input.gripStyle} y`).toBeLessThan(H / 2);
        }
      }
    }
  });

  it('shows the ball at its real size at the plate', () => {
    const d = px(cam, BALL_RADIUS_M, 0.78).x - px(cam, -BALL_RADIUS_M, 0.78).x;
    const w = px(cam, hw, 0.78).x - px(cam, -hw, 0.78).x;
    expect(d / w).toBeCloseTo(BALL_RADIUS_M / hw, 6);
    if (W === 390) {
      expect(d).toBeGreaterThanOrEqual(29);
      expect(d).toBeLessThanOrEqual(34);
    }
  });

  it("sees the batter beside the zone, never over it: his front elbow is the part nearest to it", () => {
    // elbow of the model (scripts/make_batter.py), its inner side
    const elbow = screen(new THREE.Vector3(-0.459 + 0.045 + BATTER_STEP_M, 1.172, 0.06));
    expect(elbow.x).toBeLessThan(px(cam, -hw, z1).x);
    expect(elbow.x).toBeGreaterThan(-W / 2);
  });

  it('opens up for a pitch caught outside the frame, never for one inside it, and marks it at the edge afterwards', () => {
    expect(fitBullpenShot(W, H, [0.1, 0.6])).toEqual(usual);
    const box = viewBoxPx(W, H, 0);
    for (const { input } of PITCH_RECIPES) {
      for (const targetX of TARGET_BOUNDS.x) {
        const t = throwBullpenPitch({ input: { ...input, lefty: false }, aimMode: 'same_launch', targetX, targetZ: 0.5 });
        const p = px(lensOf(fitBullpenShot(W, H, [t.arrivalX, t.arrivalZ])), t.arrivalX, t.arrivalZ);
        const pinned = px(cam, ...pinToView(t.arrivalX, t.arrivalZ, W, H));
        for (const at of [p, pinned]) {
          expect(Math.abs(at.x)).toBeLessThan(box.right);
          expect(Math.abs(at.y)).toBeLessThan(box.top);
        }
      }
    }
    expect(pinToView(0.1, 0.6, W, H)).toEqual([0.1, 0.6]);
  });

  it('keeps every preview arrow, its head and the caption at the cursor in view', () => {
    const band = viewBoxPx(W, H, 0);
    const shaft = new Float32Array(2 * 24);
    const trace: ArrowTrace = { visible: false, tipX: 0, tipZ: 0, dirX: 0, dirZ: 1, length: 0 };
    const inBand = (p: { x: number; y: number }, w = 0, h = 0) => {
      expect(p.x - w / 2).toBeGreaterThanOrEqual(band.left - 0.5);
      expect(p.x + w / 2).toBeLessThanOrEqual(band.right + 0.5);
      expect(p.y - h / 2).toBeGreaterThanOrEqual(band.bottom - 0.5);
      expect(p.y + h / 2).toBeLessThanOrEqual(band.top + 0.5);
    };
    for (const { input } of PITCH_RECIPES) {
      for (const lefty of [false, true]) {
        for (const aimMode of ['aim_zone', 'same_launch'] as const) {
          for (const [targetX, targetZ] of [[0, 0.78], [-0.38, 0.24], [0.38, 0.24], [-0.38, 1.3], [0.38, 1.3]]) {
            const p = breakPreview({ input: { ...input, lefty }, aimMode, targetX, targetZ });
            traceArrow(p.from, p.bend, p.to, { startGap: 0, endGap: 0, head: 0.03, least: 0.01 }, shaft, trace);
            for (let i = 0; i < 24; i++) inBand(px(cam, shaft[2 * i], shaft[2 * i + 1]));
            inBand(px(cam, trace.tipX, trace.tipZ));
            // the caption beside the cursor: the longest one, wherever the arrow leaves it
            const glove = px(cam, targetX, targetZ);
            const a = px(cam, p.bend[0], p.bend[1]);
            const b = px(cam, aimMode === 'aim_zone' ? p.to[0] : p.from[0], aimMode === 'aim_zone' ? p.to[1] : p.from[1]);
            const l = Math.hypot(a.x - b.x, a.y - b.y) || 1;
            const at = captionOffset(targetX, targetZ, (a.x - b.x) / l, (a.y - b.y) / l, 74, lefty ? -1 : 1);
            inBand({ x: glove.x + keepInView(at.x, glove.x, 74, W), y: glove.y + at.y }, 74, 13);
          }
        }
      }
    }
  });

  it("the catcher's right (+x) is on the right of the screen: inside to a right-hander on the left, to a left-hander on the right", () => {
    expect(px(cam, 0.3, 0.8).x).toBeGreaterThan(px(cam, -0.3, 0.8).x);
    for (const lefty of [false, true]) {
      const left = courseLabelJa(-0.16, 0.78, lefty);
      const right = courseLabelJa(0.16, 0.78, lefty);
      expect([left, right]).toEqual(lefty ? ['外角', '内角'] : ['内角', '外角']);
      expect(Math.sign(px(cam, insideSign(lefty) * 0.16, 0.78).x)).toBe(lefty ? 1 : -1);
    }
  });

  it('looks out at the mound from behind the plate, at the height of a catcher standing up', () => {
    expect(usual.pos.x).toBe(0);
    expect(usual.look.x).toBe(0);
    expect(usual.pos.z).toBeGreaterThanOrEqual(2);
    expect(usual.pos.z).toBeLessThanOrEqual(2.4);
    expect(usual.pos.y).toBeGreaterThanOrEqual(1.18);
    expect(usual.pos.y).toBeLessThanOrEqual(1.28);
    expect(usual.look.z).toBeLessThan(-Y_PLATE);
    expect(usual.fov).toBeGreaterThan(20);
    expect(usual.fov).toBeLessThan(40);
  });
});

describe('placeLabels', () => {
  const size = () => ({ w: 18, h: 13 });
  const opts = { gap: 2, ring: 6 };
  const boxes = (marks: ScreenPoint[], offsets: ScreenPoint[]): LabelBox[] =>
    marks.map((m, i) => ({ x: m.x + offsets[i].x, y: m.y + offsets[i].y, w: 18, h: 13 }));
  const hits = (a: LabelBox, b: LabelBox) =>
    Math.abs(a.x - b.x) < (a.w + b.w) / 2 - 0.01 && Math.abs(a.y - b.y) < (a.h + b.h) / 2 - 0.01;

  it('never piles the numbers of a cluster on top of each other', () => {
    // 18, 19, 20 and 21 of the report: four arrivals within a few px
    const marks = [{ x: 0, y: 0 }, { x: 4, y: 3 }, { x: -3, y: 5 }, { x: 6, y: -4 }];
    const placed = boxes(marks, placeLabels(marks, size, opts));
    for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) expect(hits(placed[i], placed[j])).toBe(false);
  });

  it('keeps six numbers on one spot apart: every pitch of a session aimed and caught in the same glove', () => {
    const marks = Array.from({ length: 6 }, () => ({ x: 10, y: -20 }));
    const placed = boxes(marks, placeLabels(marks, size, opts));
    for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) expect(hits(placed[i], placed[j])).toBe(false);
  });

  it('keeps a number off the other rings and off what it is told to avoid', () => {
    const marks = [{ x: 0, y: 0 }, { x: 0, y: 16 }];
    const avoid = [{ x: 22, y: 0, w: 24, h: 14 }];
    const [a, b] = boxes(marks, placeLabels(marks, size, { ...opts, avoid }));
    const ring = (m: ScreenPoint) => ({ x: m.x, y: m.y, w: 12, h: 12 });
    expect(hits(a, ring(marks[1]))).toBe(false);
    expect(hits(b, ring(marks[0]))).toBe(false);
    for (const box of [a, b]) expect(hits(box, avoid[0])).toBe(false);
  });

  it('stays inside the bounds at the edge of the view', () => {
    const bounds = { left: -100, right: 100, bottom: -80, top: 80 };
    const marks = [{ x: 96, y: 76 }, { x: -96, y: -76 }];
    for (const box of boxes(marks, placeLabels(marks, size, { ...opts, bounds }))) {
      expect(box.x + box.w / 2).toBeLessThanOrEqual(bounds.right + 0.01);
      expect(box.x - box.w / 2).toBeGreaterThanOrEqual(bounds.left - 0.01);
      expect(box.y + box.h / 2).toBeLessThanOrEqual(bounds.top + 0.01);
      expect(box.y - box.h / 2).toBeGreaterThanOrEqual(bounds.bottom - 0.01);
    }
  });

  it('sits a lone number right next to its ring, never on it', () => {
    const [o] = placeLabels([{ x: 0, y: 0 }], size, opts);
    const d = Math.hypot(o.x, o.y);
    expect(d).toBeGreaterThan(opts.ring);
    expect(d).toBeLessThan(opts.ring + opts.gap + 18);
    expect(hits({ x: o.x, y: o.y, w: 18, h: 13 }, { x: 0, y: 0, w: 12, h: 12 })).toBe(false);
  });
});

describe('traceArrow', () => {
  const trace = (): ArrowTrace => ({ visible: false, tipX: 0, tipZ: 0, dirX: 0, dirZ: 0, length: 0 });
  const gaps = { startGap: 0, endGap: 0, head: 0.02, least: 0.005 };

  it('runs a straight arrow from tail to tip, its head pointing on', () => {
    const out = new Float32Array(20);
    const t = traceArrow([0, 0], [0.1, 0], [0.4, 0], gaps, out, trace());
    expect(t.visible).toBe(true);
    expect(t.length).toBeCloseTo(0.4, 6);
    expect([t.tipX, t.tipZ]).toEqual([expect.closeTo(0.4, 6), expect.closeTo(0, 9)]);
    expect([t.dirX, t.dirZ]).toEqual([expect.closeTo(1, 6), expect.closeTo(0, 6)]);
    expect(out[0]).toBeCloseTo(0, 9);
    // the shaft stops short of the tip, where the head begins
    expect(out[18]).toBeCloseTo(0.4 - 0.02 * 0.8, 6);
    for (let i = 1; i < 10; i++) expect(out[2 * i] - out[2 * i - 2]).toBeCloseTo(out[2] - out[0], 6);
  });

  it('stops at the rings it starts and ends at', () => {
    const out = new Float32Array(20);
    const t = traceArrow([0, 0], [0, 0.1], [0, 0.5], { ...gaps, startGap: 0.05, endGap: 0.06 }, out, trace());
    expect(out[1]).toBeCloseTo(0.05, 6);
    expect(t.tipZ).toBeCloseTo(0.44, 6);
    expect(t.dirZ).toBeCloseTo(1, 6);
  });

  it('follows the curve into the tip along its last stretch', () => {
    const out = new Float32Array(40);
    const t = traceArrow([0, 1], [0.2, 1.1], [0.3, 0.6], gaps, out, trace());
    // the last tangent of the curve runs from the bend to the tip
    const ex = 0.3 - 0.2;
    const ez = 0.6 - 1.1;
    const el = Math.hypot(ex, ez);
    expect(t.dirX * (ex / el) + t.dirZ * (ez / el)).toBeGreaterThan(0.98);
    for (const v of out) expect(Number.isFinite(v)).toBe(true);
  });

  it('hides an arrow too short to read, and repeats itself exactly', () => {
    const out = new Float32Array(20);
    expect(traceArrow([0, 0], [0, 0.005], [0, 0.01], { ...gaps, endGap: 0.006 }, out, trace()).visible).toBe(false);
    expect(traceArrow([0, 0], [0, 0], [0, 0], gaps, out, trace()).visible).toBe(false);
    const a = traceArrow([0, 1], [0.2, 1.1], [0.3, 0.6], gaps, new Float32Array(20), trace());
    const again = new Float32Array(20);
    const b = traceArrow([0, 1], [0.2, 1.1], [0.3, 0.6], gaps, again, trace());
    expect(b).toEqual(a);
  });
});

describe('captionOffset', () => {
  it('sits above the cursor, or below it at the top of the reach', () => {
    expect(captionOffset(0, 0.78, 0, 0, 60)).toEqual({ x: 0, y: 34 });
    expect(captionOffset(0, 1.2, 0, 0, 60)).toEqual({ x: 0, y: -34 });
  });

  it('steps off the arrow where it meets the cursor', () => {
    // a drop into the mitt comes from above: the caption goes below
    expect(captionOffset(0, 0.78, 0, 1, 60)).toEqual({ x: 0, y: -34 });
    expect(captionOffset(0, 0.78, 0.6, 0.8, 60).y).toBeLessThan(0);
    // a hop comes from below: above stays
    expect(captionOffset(0, 0.78, 0, -1, 60)).toEqual({ x: 0, y: 34 });
    // at the top of the reach with the arrow below: to the side, away from the log
    const side = captionOffset(0, 1.3, 0, -1, 60, -1);
    expect(side.y).toBe(0);
    expect(side.x).toBeGreaterThan(30);
    expect(captionOffset(0, 1.3, 0, -1, 60, 1).x).toBeLessThan(-30);
  });

  it('never goes below the bottom of the reach, nor outward at the edge of the zone', () => {
    // a drop into a low mitt: the caption moves to the side instead of under the plate
    expect(captionOffset(0, 0.22, 0, 1, 60).y).toBe(0);
    // at the right edge of the screen (+x) a side caption goes left, and the other way round, whatever side the log is on
    expect(captionOffset(0.38, 1.3, 0, -1, 60, -1).x).toBeLessThan(0);
    expect(captionOffset(-0.38, 1.3, 0, -1, 60, 1).x).toBeGreaterThan(0);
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
