import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { breakPreview, TARGET_BOUNDS, throwBullpenPitch } from '../sim/bullpen';
import { MOUND_RUBBER_Y, STRIKE_ZONE, Y_PLATE } from '../sim/physics';
import { PITCH_RECIPES, toRelease } from '../sim/pitchModel';
import {
  batterStage, captionOffset, fitBullpenShot, flightWarp, hudPx, keepInView, onStage, pinToView, pitcherStage, placeLabels, screenFlight,
  stageFlight, traceArrow, viewBoxPx, type ArrowTrace, type BullpenShot, type LabelBox, type ScreenPoint,
} from './bullpenView';
import { DELIVERY, pitcherOutline } from './pitcherRig';
import { resample, toThree } from './statcastScene';

/** Size of the 3-D view (CSS px) in each layout, and the least share of its width the strike zone may take. */
const VIEWS: Array<[string, number, number, number]> = [
  ['320x568 portrait', 320, 352, 0.36],
  ['375x667 portrait', 375, 413, 0.36],
  ['390x844 portrait', 390, 520, 0.44],
  ['430x932 portrait', 430, 577, 0.44],
  ['844x390 landscape', 473, 390, 0.27],
  ['1440x900 desktop', 830, 860, 0.35],
];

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
  const stage = pitcherStage(usual, W, H);
  const screen = (p: THREE.Vector3, lens: THREE.Camera = cam) => {
    const q = p.clone().project(lens);
    return { x: (q.x * W) / 2, y: (q.y * H) / 2 };
  };
  const px = (lens: THREE.Camera, x: number, z: number) => screen(new THREE.Vector3(x, z, -Y_PLATE), lens);
  const { halfWidth: hw, zBottom: z0, zTop: z1 } = STRIKE_ZONE;

  it('gives the strike zone its ProSpi size: never a stamp again', () => {
    const w = px(cam, -hw, 0.78).x - px(cam, hw, 0.78).x;
    const h = px(cam, 0, z1).y - px(cam, 0, z0).y;
    expect(w / W).toBeGreaterThanOrEqual(least);
    expect(w / W).toBeLessThanOrEqual(0.56);
    // its true proportions
    expect(h / w).toBeCloseTo((z1 - z0) / (2 * hw), 1);
    if (W === 390) {
      expect(w).toBeGreaterThanOrEqual(185);
      expect(h).toBeGreaterThanOrEqual(240);
      expect(h).toBeLessThanOrEqual(285);
    }
  });

  it('keeps all nine zones and their corners clear of the read-outs, centred', () => {
    const hud = hudPx(H);
    for (const x of [-hw, -hw / 3, hw / 3, hw]) {
      for (const z of [z0, z0 + 0.2, z0 + 0.4, z1]) {
        const p = px(cam, x, z);
        expect(Math.abs(p.x)).toBeLessThan(W / 2 - 40);
        expect(H / 2 - p.y).toBeGreaterThan(hud.top);
        expect(p.y + H / 2).toBeGreaterThan(hud.bottom);
      }
    }
    expect(Math.abs(px(cam, 0, 0.78).x)).toBeLessThan(0.5);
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

  it('never lets the pitcher hide the zone: cap and shoulders stay under it through the whole delivery', () => {
    const bottom = px(cam, 0, z0).y;
    let highest = -Infinity;
    for (const lefty of [false, true]) {
      for (const alpha of [-20, 10, 40, 65, 75]) {
        const release = toThree(toRelease({ ...PITCH_RECIPES[0].input, alpha, lefty }).posWorld);
        for (let u = 0; u <= DELIVERY.finish + 1e-9; u += 0.05) {
          for (const p of pitcherOutline(u, release, alpha, lefty)) {
            const q = screen(onStage(stage, p));
            highest = Math.max(highest, q.y);
            expect(Math.abs(q.x)).toBeLessThan(W / 4);
          }
        }
      }
    }
    expect(highest).toBeLessThan(bottom);
  });

  it('stands the pitcher in the lower third of the view, in the middle, his head no balloon', () => {
    const release = toThree(toRelease({ ...PITCH_RECIPES[0].input, lefty: false }).posWorld);
    const [top, head, left, right] = pitcherOutline(0, release, 40, false).map((p) => screen(onStage(stage, p)));
    const share = (top.y + H / 2) / H;
    expect(share).toBeGreaterThan(0.22);
    expect(share).toBeLessThan(0.38);
    expect(Math.abs(top.x)).toBeLessThan(W / 8);
    // shoulders narrower than the strike zone
    expect(Math.abs(left.x - right.x)).toBeLessThan(px(cam, -hw, 1).x - px(cam, hw, 1).x);
    expect(top.y - head.y).toBeLessThan(0.1 * H);
  });

  it('carries the ball from the staged hand to where it really arrives, in view all the way', () => {
    for (const { input } of PITCH_RECIPES) {
      for (const lefty of [false, true]) {
        const { result } = throwBullpenPitch({ input: { ...input, lefty }, targetX: 0, targetZ: 0.78 });
        const release = toThree(result.release.posWorld);
        const hand = onStage(stage, release);
        const real = resample(result.trajectory, 40);
        const path = real.map((p) => stageFlight(p.clone(), release, hand));
        expect(path[0].distanceTo(hand)).toBeLessThan(1e-6);
        expect(path[39].distanceTo(real[39])).toBeLessThan(1e-3);
        for (let i = 1; i < 40; i++) expect(path[i].z).toBeGreaterThan(path[i - 1].z);
        for (const p of path) {
          const at = screen(p);
          expect(Math.abs(at.x), `${input.gripStyle} x`).toBeLessThan(W / 2);
          expect(Math.abs(at.y), `${input.gripStyle} y`).toBeLessThan(H / 2);
        }
      }
    }
  });

  it("keeps the batter's head in the frame, beside the zone and under the header", () => {
    const { scale, shift } = batterStage(W, H);
    // the model's helmet: 0.66 m off the plate, its top at 1.7 m
    const head = px(cam, -0.66 * scale + shift, 1.7 * scale);
    expect(head.x).toBeLessThan(W / 2 - 20);
    expect(head.x).toBeGreaterThan(px(cam, -hw, 1).x);
    expect(H / 2 - head.y).toBeGreaterThan(40);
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
            const at = captionOffset(targetX, targetZ, (a.x - b.x) / l, (a.y - b.y) / l, 74, lefty ? 1 : -1);
            inBand({ x: glove.x + keepInView(at.x, glove.x, 74, W), y: glove.y + at.y }, 74, 13);
          }
        }
      }
    }
  });

  it("the pitcher's right is on the right of the screen", () => {
    expect(px(cam, -0.3, 0.8).x).toBeGreaterThan(px(cam, 0.3, 0.8).x);
  });

  it('looks through a long lens from straight behind the mound: 6-7.2 m behind the rubber, above the cap', () => {
    expect(usual.pos.x).toBe(0);
    expect(usual.look.x).toBe(0);
    expect(-MOUND_RUBBER_Y - usual.pos.z).toBeGreaterThanOrEqual(6);
    expect(-MOUND_RUBBER_Y - usual.pos.z).toBeLessThanOrEqual(7.2);
    expect(usual.pos.y).toBeGreaterThanOrEqual(2.65);
    expect(usual.pos.y).toBeLessThanOrEqual(2.95);
    expect(usual.look.z).toBe(-Y_PLATE);
    expect(usual.fov).toBeGreaterThan(1);
    expect(usual.fov).toBeLessThan(8);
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
    // at the right edge of the screen (world -x) a side caption goes left, and the other way round
    expect(captionOffset(-0.42, 1.3, 0, -1, 60, 1).x).toBeLessThan(0);
    expect(captionOffset(0.42, 1.3, 0, -1, 60, -1).x).toBeGreaterThan(0);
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
