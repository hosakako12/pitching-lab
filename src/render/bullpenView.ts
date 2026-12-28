import * as THREE from 'three';
import { TARGET_BOUNDS } from '../sim/bullpen';
import { STRIKE_ZONE, Y_PLATE } from '../sim/physics';
import { MOUND, RUBBER_Z } from './bullpenField';

/** Seen from behind the mound, looking at the catcher: the pitcher's right (-x) is on the right of the screen. */
export interface BullpenShot {
  pos: THREE.Vector3;
  look: THREE.Vector3;
  fov: number;
}

/** The ProSpi pitching camera: a long lens high behind the mound, looking down the line to the plate. */
export const CAMERA_POS = Object.freeze(new THREE.Vector3(0, 2.8, RUBBER_Z - 6.6));
export const CAMERA_FROM_PLATE_M = -Y_PLATE - CAMERA_POS.z;

const { halfWidth: HW, zBottom: Z0, zTop: Z1 } = STRIKE_ZONE;
/** Share of the view, at its bottom, that belongs to the pitcher: the strike zone ends above it. */
const PITCHER_SHARE = 0.29;
/** Widest the strike zone gets, as a share of the view's width: the rest is ball zone on both sides. */
const ZONE_MAX_SHARE = 0.52;
/** Room the cursor needs at the edge of the view (CSS px). */
const EDGE_PX = 12;
/** Room the glove needs around a pitch caught out of the usual frame (m), and the farthest the lens opens for it. */
const CATCH_M = 0.1;
const OPEN_MAX = 0.4;

/** Heights (CSS px) taken by the read-outs over the view: title and speed above, course, break and mode switch below. */
export function hudPx(viewHeight: number): { top: number; bottom: number } {
  return viewHeight >= 600 ? { top: 96, bottom: 120 } : { top: viewHeight < 480 ? 62 : 78, bottom: 96 };
}

/** The view less a small margin, in CSS px from its centre, y up: where numbers, arrows and the caption may go. */
export function viewBoxPx(viewWidth: number, viewHeight: number, margin = 4) {
  return { left: margin - viewWidth / 2, right: viewWidth / 2 - margin, bottom: margin - viewHeight / 2, top: viewHeight / 2 - margin };
}

/**
 * Where the strike zone stands on screen: CSS px per metre at the plate, and from the top of the view to the top of the
 * zone. It is as large as it can be with every spot of the reach still on screen and the pitcher's share below it.
 */
export function zoneLayout(viewWidth: number, viewHeight: number): { ppm: number; top: number } {
  const above = TARGET_BOUNDS.z[1] - Z1;
  const free = viewHeight * (1 - PITCHER_SHARE) - EDGE_PX;
  const ppm = Math.min(
    free / (Z1 - Z0 + above),
    (ZONE_MAX_SHARE * viewWidth) / (2 * HW),
    (viewWidth / 2 - EDGE_PX) / TARGET_BOUNDS.x[1],
  );
  // a view limited by its width has height to spare: shared above and below the zone
  const spare = free - ppm * (Z1 - Z0 + above);
  return { ppm, top: EDGE_PX + ppm * above + spare / 2 };
}

/** The spot on the plate's plane nearest to an arrival that the usual framing shows: a wild pitch is marked at the edge. */
export function pinToView(x: number, z: number, viewWidth: number, viewHeight: number): [number, number] {
  const { ppm, top } = zoneLayout(viewWidth, viewHeight);
  const wide = (viewWidth / 2 - EDGE_PX) / ppm;
  return [
    THREE.MathUtils.clamp(x, -wide, wide),
    THREE.MathUtils.clamp(z, Z1 - (viewHeight - top - EDGE_PX) / ppm, Z1 + (top - EDGE_PX) / ppm),
  ];
}

const probe = new THREE.PerspectiveCamera(10, 1, 0.1, 200);
const q = new THREE.Vector3();
/** Height of a point of the plate's plane on screen (CSS px from the centre, y up). */
const plateY = (z: number, viewHeight: number) => (q.set(0, z, -Y_PLATE).project(probe).y * viewHeight) / 2;

/**
 * Frames the strike zone from the ProSpi camera. The framing stays the same from pitch to pitch, so aiming never has to
 * be learned again; only for a pitch caught outside it (`arrival`) does the lens open, as long as that pitch is live.
 */
export function fitBullpenShot(viewWidth: number, viewHeight: number, arrival?: readonly [number, number]): BullpenShot {
  const { ppm: full, top } = zoneLayout(viewWidth, viewHeight);
  let ppm = full;
  if (arrival) {
    const [x, z] = arrival;
    ppm = Math.min(ppm, viewWidth / 2 / (Math.abs(x) + CATCH_M));
    if (z < Z1) ppm = Math.min(ppm, (viewHeight - top) / (Z1 - z + CATCH_M));
    else ppm = Math.min(ppm, top / (z - Z1 + CATCH_M));
    ppm = Math.max(ppm, full * OPEN_MAX);
  }
  const shot = { pos: CAMERA_POS.clone(), look: new THREE.Vector3(0, (Z0 + Z1) / 2, -Y_PLATE), fov: 3 };
  const wantTop = viewHeight / 2 - top;
  probe.aspect = viewWidth / viewHeight;
  let tan = viewHeight / 2 / ppm / CAMERA_FROM_PLATE_M;
  for (let i = 0; i < 8; i++) {
    probe.fov = (Math.atan(tan) * 360) / Math.PI;
    probe.position.copy(shot.pos);
    probe.lookAt(shot.look);
    probe.updateProjectionMatrix();
    probe.updateMatrixWorld();
    const y1 = plateY(Z1, viewHeight);
    const y0 = plateY(Z0, viewHeight);
    // the lens stays where it is; it only tilts and zooms
    shot.look.y += (y1 - wantTop) / ppm;
    tan *= (y1 - y0) / (ppm * (Z1 - Z0));
  }
  shot.fov = (Math.atan(tan) * 360) / Math.PI;
  return shot;
}

// ---------------------------------------------------------------------------------------------------------------------
// The pitcher's stage. Through a lens long enough for a zone half the screen wide, a man 7 m away would fill the whole
// view with the back of his cap. So he is staged at a scale of his own, below the zone, and the ball leaves his hand
// there: its path is carried over from the staged release to the real arrival, with its break untouched.
// ---------------------------------------------------------------------------------------------------------------------

/** Height of the standing pitcher as a share of the view's height: he is in view from the cap down to the thighs. */
const FIGURE_SHARE = 0.52;
const FIGURE_M = 1.82;
/** How far from the lens the stage stands (m): far enough that the hump of a curveball stays in the frame. */
const STAGE_M = 14;
/** Gap between the bottom of the zone and the cap (CSS px). */
const CAP_GAP_PX = 8;
const FEET = Object.freeze(new THREE.Vector3(0, MOUND.top, RUBBER_Z));

export interface PitcherStage {
  /** Where the rubber stands on the stage (scene frame), and the scale of everything around it */
  origin: THREE.Vector3;
  scale: number;
}

/** `shot` = the usual framing of the view (without an arrival). */
export function pitcherStage(shot: BullpenShot, viewWidth: number, viewHeight: number): PitcherStage {
  const { ppm, top } = zoneLayout(viewWidth, viewHeight);
  const capY = viewHeight / 2 - (top + ppm * (Z1 - Z0) + CAP_GAP_PX);
  // straight below the zone
  const dir = shot.look.clone().sub(shot.pos).normalize();
  const up = new THREE.Vector3(0, 1, 0).addScaledVector(dir, -dir.y).normalize();
  const mPerPx = (2 * STAGE_M * Math.tan((shot.fov * Math.PI) / 360)) / viewHeight;
  const scale = (FIGURE_SHARE * viewHeight * mPerPx) / FIGURE_M;
  const origin = shot.pos.clone().addScaledVector(dir, STAGE_M).addScaledVector(up, capY * mPerPx);
  origin.y -= FIGURE_M * scale;
  return { origin, scale };
}

/** The batter's model: distance of his head from the middle of the plate, and what it needs beside it (m). */
const BATTER_HEAD_X = 0.66;
const BATTER_HEAD_ROOM = 0.09;
const BATTER_SCALE = 0.68;

/**
 * The same for the batter: at full size beside a zone this big he would be cut off at the neck, or out of the frame
 * altogether on a phone. `shift` = how far he steps in toward the plate to keep his head and hands in view (m).
 */
export function batterStage(viewWidth: number, viewHeight: number): { scale: number; shift: number } {
  const wide = viewWidth / 2 / zoneLayout(viewWidth, viewHeight).ppm;
  return { scale: BATTER_SCALE, shift: Math.max(0, BATTER_HEAD_X * BATTER_SCALE - (wide - BATTER_HEAD_ROOM)) };
}

/** A point around the pitcher, on his stage. */
export const onStage = (stage: PitcherStage, p: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 =>
  out.copy(p).sub(FEET).multiplyScalar(stage.scale).add(stage.origin);

/** Share of the way still to go from the release to the plate, 1..0. */
export const toGo = (z: number, releaseZ: number) => THREE.MathUtils.clamp((-Y_PLATE - z) / (-Y_PLATE - releaseZ), 0, 1);

/** Carries a point of the flight (in place) over to the path from the staged release; the arrival stays where it is. */
export function stageFlight(p: THREE.Vector3, release: THREE.Vector3, staged: THREE.Vector3): THREE.Vector3 {
  const k = toGo(p.z, release.z);
  return p.set(p.x + (staged.x - release.x) * k, p.y + (staged.y - release.y) * k, p.z + (staged.z - release.z) * k);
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

/** Moves a caption `offset` px beside a cursor at `cursorX` (CSS px from the centre) back inside the sides of the view. */
export function keepInView(offset: number, cursorX: number, width: number, viewWidth: number): number {
  const most = Math.max(0, viewWidth / 2 - 4 - width / 2);
  return THREE.MathUtils.clamp(cursorX + offset, -most, most) - cursorX;
}

/** Seconds on screen from hand to glove: slower pitches really take longer to arrive. */
export const screenFlight = (flightMs: number) => THREE.MathUtils.clamp((flightMs / 1000) * 1.32, 0.55, 0.75);

/** Screen time (0..1) -> flight time (0..1): the ball hangs for a beat where it breaks, then slams into the glove. */
export function flightWarp(u: number): number {
  const x = THREE.MathUtils.clamp(u, 0, 1);
  return x + (0.3 * Math.sin(2 * Math.PI * x ** 1.6)) / (2 * Math.PI);
}
