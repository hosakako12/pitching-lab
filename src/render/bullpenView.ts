import * as THREE from 'three';
import { TARGET_BOUNDS, TIMING } from '../sim/bullpen';
import { MOUND_RUBBER_Y, Y_PLATE } from '../sim/physics';

/** Seen from behind the mound, looking at the catcher: the pitcher's right (-x) is on the right of the screen. */
export interface BullpenShot {
  pos: THREE.Vector3;
  look: THREE.Vector3;
  fov: number;
}

/** Room the glove needs around the spot it is held at (m). */
const MITT_M = 0.13;
/**
 * The ProSpi pitching camera: a little over 4 m behind the rubber and above the pitcher's cap, looking down the line
 * to the plate. From up here the whole figure stays under the zone: the top of the cap sits below the plate on screen.
 */
export const CAMERA_POS = Object.freeze(new THREE.Vector3(0, 2.62, -MOUND_RUBBER_Y - 4.26));
export const CAMERA_FROM_PLATE_M = -Y_PLATE - CAMERA_POS.z;
/** Gap (CSS px) between the top of the reach and the top of the free band. */
const TOP_GAP_PX = 6;
/**
 * Share of the free band the aimable reach fills from top to bottom; the rest, below it, shows the pitcher. A tall
 * phone view gives the zone more of its height, a wide one keeps more of the pitcher, and a short band (a phone on its
 * side, a small screen) gives the zone what it needs to stay aimable.
 */
export function reachShare(aspect: number, bandPx: number): number {
  return THREE.MathUtils.clamp(0.5 - 0.12 * aspect, 0.34, 0.44) + THREE.MathUtils.clamp((260 - bandPx) / 300, 0, 0.3);
}

/**
 * Part of the frame the read-outs leave free (normalised device coordinates): the title and legend above, the aimed
 * course, the break and the mode switch below.
 */
export function bullpenBand(viewHeight: number): { top: number; bottom: number; side: number } {
  const low = viewHeight < 330;
  const tall = viewHeight >= 600;
  return {
    top: 1 - (2 * (low ? 56 : tall ? 96 : 78)) / viewHeight,
    bottom: -1 + (2 * (low ? 84 : tall ? 136 : 120)) / viewHeight,
    side: 0.9,
  };
}

/** The free band in CSS px from the centre of the view, y up. */
export function bullpenBandPx(viewWidth: number, viewHeight: number) {
  const b = bullpenBand(viewHeight);
  return { left: (-b.side * viewWidth) / 2, right: (b.side * viewWidth) / 2, bottom: (b.bottom * viewHeight) / 2, top: (b.top * viewHeight) / 2 };
}

/**
 * What stays in the frame: the plate, the glove anywhere it can be aimed and where the pitches of the session arrived.
 * The release points are left out on purpose: they would push the zone into a corner and shrink it to a stamp.
 */
export function bullpenLandmarks(arrivals: Array<[number, number]> = []): THREE.Vector3[] {
  const { x, z } = TARGET_BOUNDS;
  const at = (px: number, pz: number) => new THREE.Vector3(px, pz, -Y_PLATE);
  return [
    at(x[0] - MITT_M, 0), at(x[1] + MITT_M, 0), at(x[0] - MITT_M, z[1] + MITT_M), at(x[1] + MITT_M, z[1] + MITT_M),
    ...arrivals.flatMap(([ax, az]) => [at(ax - MITT_M, az - MITT_M), at(ax + MITT_M, az + MITT_M)]),
  ];
}

const probe = new THREE.PerspectiveCamera(10, 1, 0.1, 200);
const q = new THREE.Vector3();

/**
 * Frames the landmarks from the ProSpi camera behind the pitcher, straight down the line to the plate: the reach fills
 * its share of the free band just under its top, and the pitcher stands in the rest, below the zone.
 */
export function fitBullpenShot(landmarks: THREE.Vector3[], aspect: number, viewHeight: number): BullpenShot {
  const band = bullpenBand(viewHeight);
  const hi = band.top - (2 * TOP_GAP_PX) / viewHeight;
  const lo = hi - reachShare(aspect, ((band.top - band.bottom) * viewHeight) / 2) * (band.top - band.bottom);
  const mid = (hi + lo) / 2;
  const shot = { pos: CAMERA_POS.clone(), look: new THREE.Vector3(0, 1.1, -Y_PLATE), fov: 20 };
  const reach = shot.look.z - shot.pos.z;
  probe.aspect = aspect;
  let tan = 0.15;
  for (let i = 0; i < 16; i++) {
    probe.fov = (Math.atan(tan) * 360) / Math.PI;
    probe.position.copy(shot.pos);
    probe.lookAt(shot.look);
    probe.updateProjectionMatrix();
    probe.updateMatrixWorld();
    let x = 0;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const p of landmarks) {
      q.copy(p).project(probe);
      x = Math.max(x, Math.abs(q.x));
      y0 = Math.min(y0, q.y);
      y1 = Math.max(y1, q.y);
    }
    // the lens stays on the line from the rubber to the plate; it only tilts and zooms
    shot.look.y += ((y0 + y1) / 2 - mid) * reach * tan;
    tan *= Math.max(x / band.side, (y1 - y0) / (hi - lo));
  }
  tan *= 1.004; // the last step of the fit is still a hair short
  shot.fov = (Math.atan(tan) * 360) / Math.PI;
  return shot;
}

/** A point on screen in CSS px, y up. */
export interface ScreenPoint {
  x: number;
  y: number;
}
export interface LabelBox {
  /** centre of the label, CSS px, y up */
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Directions tried around a marker, best first: up and to the sides read before below. */
const DIRS = [60, 120, 0, 180, 30, 150, 90, -30, -150, -60, -120, -90, 45, 135, 15, 165, 75, 105, -15, -165, -45, -135, -75, -105]
  .map((d) => (d * Math.PI) / 180);

const overlap = (a: LabelBox, b: LabelBox) =>
  Math.max(0, Math.min(a.x + a.w / 2, b.x + b.w / 2) - Math.max(a.x - a.w / 2, b.x - b.w / 2)) *
  Math.max(0, Math.min(a.y + a.h / 2, b.y + b.h / 2) - Math.max(a.y - a.h / 2, b.y - b.h / 2));

/**
 * Places the number of each marker next to it so that no two numbers cover each other, nor a marker, nor anything in
 * `avoid`. Markers come in order of importance (newest first): the first one gets the best spot. Returns the centre of
 * every label as an offset from its marker (CSS px, y up).
 */
export function placeLabels(
  marks: ScreenPoint[],
  size: (i: number) => { w: number; h: number },
  opts: { gap: number; ring: number; avoid?: LabelBox[]; bounds?: { left: number; right: number; bottom: number; top: number } },
): ScreenPoint[] {
  const placed: LabelBox[] = [];
  const rings: LabelBox[] = marks.map((m) => ({ x: m.x, y: m.y, w: 2 * opts.ring, h: 2 * opts.ring }));
  const avoid = opts.avoid ?? [];
  return marks.map((m, i) => {
    const { w, h } = size(i);
    let best: { box: LabelBox; cost: number } | null = null;
    for (const step of [1, 2, 3.5, 5, 7]) {
      for (const a of DIRS) {
        // a box just clear of the ring in this direction
        const r = opts.ring + opts.gap * step;
        const box = { x: m.x + Math.cos(a) * (r + w / 2), y: m.y + Math.sin(a) * (r + h / 2), w, h };
        let cost = 0;
        for (const p of placed) cost += overlap(box, p) * 4;
        rings.forEach((g, j) => {
          if (j !== i) cost += overlap(box, g) * 2;
        });
        for (const v of avoid) cost += overlap(box, v);
        if (opts.bounds) {
          const { left, right, bottom, top } = opts.bounds;
          const out =
            Math.max(0, left - (box.x - w / 2)) + Math.max(0, box.x + w / 2 - right) +
            Math.max(0, bottom - (box.y - h / 2)) + Math.max(0, box.y + h / 2 - top);
          cost += out * (w + h);
        }
        // a little for distance, so the nearest free spot wins
        cost += step * 0.01;
        if (!best || cost < best.cost) best = { box, cost };
      }
      if (best && best.cost < 1) break;
    }
    placed.push(best!.box);
    return { x: best!.box.x - m.x, y: best!.box.y - m.y };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Break-preview arrow
// ---------------------------------------------------------------------------------------------------------------------

/** Samples of the curve used to measure it along its length. */
const LUT_N = 48;
const lutS = new Float32Array(LUT_N);
const lutX = new Float32Array(LUT_N);
const lutZ = new Float32Array(LUT_N);

/** Where an arrow ends up on the plate (Statcast m): its tip, the way it points there, and whether there is one. */
export interface ArrowTrace {
  visible: boolean;
  tipX: number;
  tipZ: number;
  dirX: number;
  dirZ: number;
  /** length of the curve from tail to tip (m) */
  length: number;
}

/** Point at arc length `s` of the sampled curve, into `out[2i], out[2i+1]`. */
function along(s: number, out: Float32Array, i: number) {
  let j = 1;
  while (j < LUT_N - 1 && lutS[j] < s) j++;
  const span = lutS[j] - lutS[j - 1];
  const f = span > 1e-12 ? THREE.MathUtils.clamp((s - lutS[j - 1]) / span, 0, 1) : 0;
  out[2 * i] = lutX[j - 1] + (lutX[j] - lutX[j - 1]) * f;
  out[2 * i + 1] = lutZ[j - 1] + (lutZ[j] - lutZ[j - 1]) * f;
}

/**
 * The quadratic curve from `from` through the pull of `bend` to `to`, cut back by `startGap` at the tail and `endGap`
 * at the tip (the rings it starts and ends at), with `head` left for the arrowhead. Writes `out.length / 2` evenly
 * spaced points of the shaft (x, z pairs) and returns the tip. Allocates nothing: it runs every frame.
 */
export function traceArrow(
  from: readonly [number, number], bend: readonly [number, number], to: readonly [number, number],
  gaps: { startGap: number; endGap: number; head: number; least: number },
  out: Float32Array,
  trace: ArrowTrace,
): ArrowTrace {
  let s = 0;
  for (let i = 0; i < LUT_N; i++) {
    const t = i / (LUT_N - 1);
    const a = (1 - t) * (1 - t);
    const b = 2 * t * (1 - t);
    const c = t * t;
    lutX[i] = a * from[0] + b * bend[0] + c * to[0];
    lutZ[i] = a * from[1] + b * bend[1] + c * to[1];
    if (i > 0) s += Math.hypot(lutX[i] - lutX[i - 1], lutZ[i] - lutZ[i - 1]);
    lutS[i] = s;
  }
  const n = out.length / 2;
  const tipS = s - gaps.endGap;
  const s1 = tipS - gaps.head * 0.8;
  trace.length = s;
  trace.visible = s1 - gaps.startGap >= gaps.least;
  // the tip, and the way the curve runs into it
  along(tipS, out, 0);
  trace.tipX = out[0];
  trace.tipZ = out[1];
  along(Math.max(0, tipS - Math.max(gaps.head, 1e-4)), out, 0);
  const dx = trace.tipX - out[0];
  const dz = trace.tipZ - out[1];
  const d = Math.hypot(dx, dz) || 1;
  trace.dirX = dx / d;
  trace.dirZ = dz / d;
  for (let i = 0; i < n; i++) along(gaps.startGap + ((s1 - gaps.startGap) * i) / (n - 1), out, i);
  return trace;
}

/**
 * Where the caption of the cursor at (`x`, `z`) on the plate goes (CSS px from it, y up): above, unless the top of the
 * reach or the arrow at the cursor is there; never below the bottom of the reach nor out past the edge of the zone.
 * `armX`, `armY` = the way the arrow leaves the cursor on screen (unit, y up), or 0, 0 without one.
 * `crowded` = the side of the screen (-1 left, 1 right) the pitch log sits on: a caption to the side keeps off it.
 */
export function captionOffset(
  x: number, z: number, armX: number, armY: number, width: number, crowded: -1 | 1 = -1,
): ScreenPoint {
  const side = width / 2 + 20;
  const spots: Array<[number, number, number]> = [
    // x, y, preference: above reads first
    [0, 34, 0],
    [0, -34, 0.35],
    [side, 0, 0.6],
    [-side, 0, 0.6],
  ];
  let best = spots[0];
  let cost = Infinity;
  for (const spot of spots) {
    const [sx, sy, pref] = spot;
    const l = Math.hypot(sx, sy);
    let c = pref + 2 * Math.max(0, (sx * armX + sy * armY) / l) + (sx * crowded > 0 ? 0.2 : 0);
    if (sy > 0 && z > 1.12) c += 10; // no room above the top of the reach
    if (sy < 0 && z < 0.4) c += 10; // nor below the bottom: the plate and its labels are there
    if (sx * -x > 0 && Math.abs(x) > 0.25) c += 10; // nor outward at the edge (screen right is the world's -x)
    if (c < cost) {
      cost = c;
      best = spot;
    }
  }
  return { x: best[0], y: best[1] };
}

/** Timing ring (CSS px): radius of the fixed target ring, and how many of it the outer ring starts wider. */
export const RING_PX = 22;
export const RING_SPAN = 3.2;

/**
 * Radius (CSS px) of the shrinking ring at moment `u` of the delivery: RING_SPAN rings wider when it appears at
 * TIMING.open, on the target ring at TIMING.perfect, and still closing in during the grace up to the release.
 */
export const ringRadius = (u: number) =>
  Math.max(0, RING_PX * (1 + (RING_SPAN * (TIMING.perfect - u)) / (TIMING.perfect - TIMING.open)));

/** Seconds on screen from hand to glove: slower pitches really take longer to arrive. */
export const screenFlight = (flightMs: number) => THREE.MathUtils.clamp((flightMs / 1000) * 1.32, 0.55, 0.75);

/** Screen time (0..1) -> flight time (0..1): the ball hangs for a beat where it breaks, then slams into the glove. */
export function flightWarp(u: number): number {
  const x = THREE.MathUtils.clamp(u, 0, 1);
  return x + (0.3 * Math.sin(2 * Math.PI * x ** 1.6)) / (2 * Math.PI);
}
