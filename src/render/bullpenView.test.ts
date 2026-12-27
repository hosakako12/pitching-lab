import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { breakPreview, TARGET_BOUNDS, throwBullpenPitch } from '../sim/bullpen';
import { TIMING } from '../sim/bullpen';
import { MOUND_RUBBER_Y, STRIKE_ZONE, Y_PLATE } from '../sim/physics';
import { PITCH_RECIPES, toRelease } from '../sim/pitchModel';
import {
  bullpenBand, bullpenBandPx, bullpenLandmarks, captionOffset, fitBullpenShot, flightWarp, placeLabels, RING_PX, RING_SPAN,
  ringRadius, screenFlight, traceArrow, type ArrowTrace, type LabelBox, type ScreenPoint,
} from './bullpenView';
import { DELIVERY, pitcherOutline } from './pitcherRig';
import { toThree } from './statcastScene';

/**
 * Size of the 3-D view (CSS px) in each layout, and the least height of the zone a finger can aim in. From behind the
 * pitcher the zone is 22 m away: smaller than a lens on the plate would make it, aimed with a tap or a relative drag.
 */
const VIEWS: Array<[string, number, number, number]> = [
  ['320x568 portrait', 320, 262, 26],
  ['375x667 portrait', 375, 350, 30],
  ['390x844 portrait', 390, 500, 45],
  ['430x932 portrait', 430, 560, 55],
  ['844x390 landscape', 473, 390, 32],
  ['1440x900 desktop', 830, 860, 90],
];

describe.each(VIEWS)('%s', (_, W, H, least) => {
  const lensFor = (marks: THREE.Vector3[]) => {
    const shot = fitBullpenShot(marks, W / H, H);
    const cam = new THREE.PerspectiveCamera(shot.fov, W / H, 0.5, 140);
    cam.position.copy(shot.pos);
    cam.lookAt(shot.look);
    cam.updateMatrixWorld();
    return cam;
  };
  const expectInside = (marks: THREE.Vector3[]) => {
    const cam = lensFor(marks);
    const band = bullpenBand(H);
    for (const m of marks) {
      const q = m.clone().project(cam);
      expect(Math.abs(q.x)).toBeLessThanOrEqual(band.side + 0.002);
      expect(q.y).toBeLessThanOrEqual(band.top + 0.002);
      expect(q.y).toBeGreaterThanOrEqual(band.bottom - 0.002);
      expect(q.z).toBeLessThan(1);
    }
    return cam;
  };
  const px = (cam: THREE.Camera, x: number, z: number) => {
    const q = new THREE.Vector3(x, z, -Y_PLATE).project(cam);
    return { x: (q.x * W) / 2, y: (q.y * H) / 2 };
  };

  it('shows the glove everywhere it can go, with a zone large enough to aim in', () => {
    const cam = expectInside(bullpenLandmarks());
    expect(px(cam, 0, STRIKE_ZONE.zTop).y - px(cam, 0, STRIKE_ZONE.zBottom).y).toBeGreaterThan(least);
  });

  it('keeps the zone centred and in the upper part of the free band, clear of the read-outs, the pitcher below', () => {
    const cam = lensFor(bullpenLandmarks());
    const band = bullpenBandPx(W, H);
    const plate = px(cam, 0, 0);
    const top = px(cam, 0, STRIKE_ZONE.zTop);
    // centred left to right, the top of the zone under the header and the plate above the read-outs at the bottom
    expect(Math.abs(plate.x)).toBeLessThan(1);
    expect(plate.y).toBeGreaterThan(band.bottom);
    expect(top.y).toBeLessThan(band.top);
    // the zone sits in the upper half of the band: the lower part is the pitcher's
    const midZone = (px(cam, 0, STRIKE_ZONE.zTop).y + px(cam, 0, STRIKE_ZONE.zBottom).y) / 2;
    expect(midZone).toBeGreaterThan((band.top + band.bottom) / 2);
  });

  it('does not shrink the zone to make room for the release points', () => {
    const zoneH = (cam: THREE.Camera) => px(cam, 0, STRIKE_ZONE.zTop).y - px(cam, 0, STRIKE_ZONE.zBottom).y;
    // only the plate's plane is framed: no arm slot, no release point
    for (const p of bullpenLandmarks([[0.1, 0.5]])) expect(p.z).toBe(-Y_PLATE);
    // the zone keeps a fair share of the free band
    const band = bullpenBandPx(W, H);
    expect(zoneH(lensFor(bullpenLandmarks())) / (band.top - band.bottom)).toBeGreaterThan(0.13);
  });

  it('never lets the pitcher hide the zone: cap and shoulders stay under the plate through the whole delivery', () => {
    const cam = lensFor(bullpenLandmarks());
    const plate = px(cam, 0, 0).y;
    let highest = -Infinity;
    for (const lefty of [false, true]) {
      for (const alpha of [-20, 10, 40, 65, 75]) {
        const release = toThree(toRelease({ ...PITCH_RECIPES[0].input, alpha, lefty }).posWorld);
        for (let u = 0; u <= DELIVERY.finish + 1e-9; u += 0.05) {
          for (const p of pitcherOutline(u, release, alpha, lefty)) {
            const q = p.clone().project(cam);
            highest = Math.max(highest, (q.y * H) / 2);
            // and the pitcher is in front of the lens, in the frame
            expect(q.z).toBeLessThan(1);
            expect(Math.abs(q.x)).toBeLessThan(1);
          }
        }
      }
    }
    expect(highest).toBeLessThan(plate - 4);
  });

  it('shows the pitcher in the foreground, low and in the middle of the frame', () => {
    const cam = lensFor(bullpenLandmarks());
    const release = toThree(toRelease({ ...PITCH_RECIPES[0].input, lefty: false }).posWorld);
    const [top] = pitcherOutline(0, release, 40, false);
    const q = top.clone().project(cam);
    expect(q.y).toBeLessThan(0.3);
    expect(q.y).toBeGreaterThan(-1);
    expect(Math.abs(q.x)).toBeLessThan(0.25);
  });

  it('opens up for a pitch that breaks out of the frame', () => {
    const thrown = PITCH_RECIPES.flatMap(({ input }) => TARGET_BOUNDS.x.map((targetX) => {
      const t = throwBullpenPitch({ input: { ...input, lefty: false }, aimMode: 'same_launch', targetX, targetZ: 0.5 });
      return [t.arrivalX, t.arrivalZ] as [number, number];
    }));
    expectInside(bullpenLandmarks(thrown));
  });

  it('keeps every preview arrow, its head and the caption at the cursor inside the free band', () => {
    const cam = lensFor(bullpenLandmarks());
    const band = bullpenBandPx(W, H);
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
          for (const [targetX, targetZ] of [[0, 0.78], [-0.42, 0.22], [0.42, 0.22], [-0.42, 1.32], [0.42, 1.32]]) {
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
            inBand({ x: glove.x + at.x, y: glove.y + at.y }, 74, 13);
          }
        }
      }
    }
  });

  it("the pitcher's right is on the right of the screen", () => {
    const cam = lensFor(bullpenLandmarks());
    expect(px(cam, -0.3, 0.8).x).toBeGreaterThan(px(cam, 0.3, 0.8).x);
  });

  it('looks from straight behind the mound: 4-6 m behind the rubber, above the cap, down the line to the plate', () => {
    const shot = fitBullpenShot(bullpenLandmarks(), W / H, H);
    const release = toThree(toRelease({ ...PITCH_RECIPES[0].input, lefty: false }).posWorld);
    expect(shot.pos.x).toBe(0);
    expect(shot.look.x).toBe(0);
    expect(shot.pos.z).toBeLessThan(release.z - 5);
    expect(-MOUND_RUBBER_Y - shot.pos.z).toBeGreaterThanOrEqual(4);
    expect(-MOUND_RUBBER_Y - shot.pos.z).toBeLessThanOrEqual(6);
    expect(shot.pos.y).toBeGreaterThanOrEqual(2.25);
    expect(shot.pos.y).toBeLessThanOrEqual(2.65);
    // the plate is ahead and below
    expect(shot.look.z).toBe(-Y_PLATE);
    expect(shot.fov).toBeGreaterThan(8);
    expect(shot.fov).toBeLessThan(34);
  });
});

describe('bullpenBand', () => {
  it('leaves more room for the read-outs on a tall view, and always a band in the middle', () => {
    for (const h of [262, 350, 500, 860]) {
      const b = bullpenBand(h);
      expect(b.top).toBeGreaterThan(b.bottom + 0.3);
      // the bottom read-outs (course, break, mode switch) need at least 84 px
      expect(((b.bottom + 1) * h) / 2).toBeGreaterThanOrEqual(84);
    }
    expect(((bullpenBand(860).bottom + 1) * 860) / 2).toBeGreaterThan(((bullpenBand(500).bottom + 1) * 500) / 2);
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

describe('ringRadius', () => {
  it('appears wide with the stride, closes onto the target ring at the perfect moment and keeps closing after', () => {
    expect(ringRadius(TIMING.open)).toBeCloseTo(RING_PX * (1 + RING_SPAN), 9);
    expect(ringRadius(TIMING.perfect)).toBeCloseTo(RING_PX, 9);
    expect(ringRadius(TIMING.close)).toBeLessThan(RING_PX);
    expect(ringRadius(TIMING.close)).toBeGreaterThanOrEqual(0);
    for (let u = TIMING.open; u < TIMING.close; u += 0.02) expect(ringRadius(u + 0.02)).toBeLessThan(ringRadius(u));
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
