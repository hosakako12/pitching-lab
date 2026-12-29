import * as THREE from 'three';
import { PREVIEW_BOX, TARGET_BOUNDS } from '../sim/bullpen';
import { STRIKE_ZONE, Y_PLATE } from '../sim/physics';
import { MOUND, RUBBER_Z } from './bullpenField';

/**
 * Seen from behind home plate, looking out at the mound: the catcher's right (+x) is on the right of the screen.
 * Everything in front of this lens stands at its real size in its real place; only the lens is fitted to the view.
 */
export interface BullpenShot {
  pos: THREE.Vector3;
  look: THREE.Vector3;
  fov: number;
}

/** The ProSpi pitching camera: over the catcher, at a height where the whole pitcher stands clear above the zone. */
export const CAMERA_POS = Object.freeze(new THREE.Vector3(0, 1.25, 2.2));
export const CAMERA_FROM_PLATE_M = CAMERA_POS.z + Y_PLATE;

const { halfWidth: HW } = STRIKE_ZONE;
/** Widest the strike zone gets, as a share of the view's width: the rest is ball zone on both sides. */
const ZONE_MAX_SHARE = 0.5;
/** Room the cursor needs at the edge of the view (CSS px). */
const EDGE_PX = 12;
/** Room the glove needs around a pitch caught out of the usual frame (m), and the farthest the lens opens for it. */
const CATCH_M = 0.1;
const OPEN_MAX = 0.4;
/** Highest the cap gets during the delivery (scene y, m). */
const CAP_Y = MOUND.top + 1.87;

/** Height (CSS px) of the title and speed over the view: the pitcher's cap stays below them. */
export function headerPx(viewHeight: number): number {
  return viewHeight >= 700 ? 88 : viewHeight >= 500 ? 74 : 64;
}

/**
 * Height (CSS px) of the floating controls over the bottom of the fullscreen ballpark, before the ones on screen have
 * been measured: on the mound the pitch strip and 投球, at bat the one thin row of the swing switch. The read-out and the
 * call-out sit just over this band, under the strike zone, in the reach of the glove below it.
 */
export function footerPx(viewHeight: number, role: 'pitch' | 'bat' = 'pitch'): number {
  if (role === 'bat') return viewHeight >= 700 ? 64 : viewHeight >= 500 ? 56 : 48;
  return viewHeight >= 700 ? 118 : viewHeight >= 500 ? 104 : 58;
}

/** CSS px over the top (the title) and the foot (the floating controls) of the view that the scene keeps clear of. */
export interface ViewInsets {
  top: number;
  bottom: number;
}

/** The insets of a view of this height before the ones on screen have been measured. */
export const viewInsets = (viewHeight: number, role: 'pitch' | 'bat' = 'pitch'): ViewInsets =>
  ({ top: headerPx(viewHeight), bottom: footerPx(viewHeight, role) });

/** The view less a small margin, in CSS px from its centre, y up: where numbers, arrows and the caption may go. */
export function viewBoxPx(viewWidth: number, viewHeight: number, margin = 4) {
  return { left: margin - viewWidth / 2, right: viewWidth / 2 - margin, bottom: margin - viewHeight / 2, top: viewHeight / 2 - margin };
}

/** Focal length (CSS px) and downward tilt (rad) of the lens. */
interface Lens {
  f: number;
  tilt: number;
}

/** Angle above the horizon at which the lens sees a height at a distance. */
const rise = (y: number, distance: number) => Math.atan((y - CAMERA_POS.y) / distance);
const CAP_RISE = rise(CAP_Y, CAMERA_POS.z - RUBBER_Z);

/** Root of an increasing function on [lo, hi]. */
function bisect(fn: (x: number) => number, lo: number, hi: number): number {
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2;
    if (fn(mid) < 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * The longest lens that shows, on the plate's plane, everything down to `low` and out to `wide` (m) and, above the
 * horizon, everything up to `high` (rad) below the header. Height to spare is shared above and below.
 */
function fitLens(
  viewWidth: number, viewHeight: number, insets: ViewInsets, low: number, wide: number, high: number, least = 0,
  /** longest lens allowed, and the share of the height to spare that goes above */
  most = Infinity, above = 0.5,
): Lens {
  const yTop = viewHeight / 2 - insets.top;
  const yLow = insets.bottom + EDGE_PX - viewHeight / 2;
  const lowRise = rise(low, CAMERA_FROM_PLATE_M);
  const tiltFor = (f: number) =>
    bisect((t) => (1 - above) * (f * Math.tan(high + t) - yTop) + above * (f * Math.tan(lowRise + t) - yLow), -0.6, 0.9);
  const tall = bisect((f) => f * Math.tan(high + tiltFor(f)) - yTop, 20, 20000);
  let f = Math.max(least, Math.min(
    tall,
    most,
    (ZONE_MAX_SHARE * viewWidth * CAMERA_FROM_PLATE_M) / (2 * HW),
    // tilted, the lens is a touch nearer to the plate's plane than its distance on the ground
    ((viewWidth / 2 - EDGE_PX) * CAMERA_FROM_PLATE_M * 0.97) / wide,
  ));
  let tilt = tiltFor(f);
  // a tall fullscreen view tilts the lens down a lot, and the top of the plate's plane comes nearer and wider: the box
  // the preview arrows are kept in must still fit across the view at its top corners
  for (let i = 0; i < 4 && f > least; i++) {
    const widest = Math.max(...PREVIEW_BOX.z.map((z) =>
      (f * PREVIEW_BOX.x[1]) / (CAMERA_FROM_PLATE_M * Math.cos(tilt) + (CAMERA_POS.y - z) * Math.sin(tilt))));
    const room = viewWidth / 2 - 1;
    if (widest <= room) break;
    f = Math.max(least, f * (room / widest) * 0.998);
    tilt = tiltFor(f);
  }
  return { f, tilt };
}

const usualLens = (viewWidth: number, viewHeight: number, insets: ViewInsets) =>
  fitLens(viewWidth, viewHeight, insets, TARGET_BOUNDS.z[0], TARGET_BOUNDS.x[1], CAP_RISE);

/** CSS px per metre at the plate in the usual framing. */
export const platePpm = (viewWidth: number, viewHeight: number, insets = viewInsets(viewHeight)): number =>
  usualLens(viewWidth, viewHeight, insets).f / CAMERA_FROM_PLATE_M;

/** The spot on the plate's plane nearest to an arrival that the usual framing shows: a wild pitch is marked at the edge. */
export function pinToView(
  x: number, z: number, viewWidth: number, viewHeight: number, insets = viewInsets(viewHeight),
): [number, number] {
  const { f, tilt } = usualLens(viewWidth, viewHeight, insets);
  /** height on the plate's plane seen at `y` CSS px above the centre of the view */
  const heightAt = (y: number) => CAMERA_POS.y + CAMERA_FROM_PLATE_M * Math.tan(Math.atan(y / f) - tilt);
  const pz = THREE.MathUtils.clamp(
    z, heightAt(insets.bottom + EDGE_PX - viewHeight / 2), heightAt(viewHeight / 2 - insets.top),
  );
  const depth = CAMERA_FROM_PLATE_M * Math.cos(tilt) + (CAMERA_POS.y - pz) * Math.sin(tilt);
  const wide = ((viewWidth / 2 - EDGE_PX) * depth) / f;
  return [THREE.MathUtils.clamp(x, -wide, wide), pz];
}

/**
 * Frames the whole pitcher above the strike zone, and the zone as large as that allows. The framing stays the same from
 * pitch to pitch, so aiming never has to be learned again; only for a pitch caught outside it (`arrival`) does the lens
 * open, as long as that pitch is live.
 */
export function fitBullpenShot(
  viewWidth: number, viewHeight: number, arrival?: readonly [number, number] | null, insets = viewInsets(viewHeight),
): BullpenShot {
  let lens = usualLens(viewWidth, viewHeight, insets);
  if (arrival) {
    const [x, z] = arrival;
    lens = fitLens(
      viewWidth, viewHeight, insets,
      Math.min(TARGET_BOUNDS.z[0], z - CATCH_M),
      Math.max(TARGET_BOUNDS.x[1], Math.abs(x) + CATCH_M),
      Math.max(CAP_RISE, rise(z + CATCH_M, CAMERA_FROM_PLATE_M)),
      lens.f * OPEN_MAX,
    );
  }
  return shotOf(lens, viewHeight);
}

const shotOf = (lens: Lens, viewHeight: number): BullpenShot => ({
  pos: CAMERA_POS.clone(),
  // a point over (or under) the mound, straight down the lens
  look: new THREE.Vector3(0, CAMERA_POS.y - Math.tan(lens.tilt) * (CAMERA_POS.z - RUBBER_Z), RUBBER_Z),
  fov: (Math.atan(viewHeight / 2 / lens.f) * 360) / Math.PI,
});

/** Half the width at the plate that batting practice shows at least (m), and how far out on the batter's side. */
const BATTER_HALF_M = 0.7;
const BATTER_SIDE_M = 0.92;
/** The top of the helmet of the batter standing in his box (scene y, z), and the room it keeps to the edge (CSS px). */
const HELMET = { y: 1.6, z: 0 } as const;
const HELMET_PX = 4;

/**
 * Batting practice from the same spot behind the plate with everything at its real size: on a narrow view the lens is a
 * little shorter and turned a touch to the batter's side, so that he stands in it beside the zone, his helmet under the
 * top edge. Most of the height to spare is over him.
 */
export function fitBattingShot(
  viewWidth: number, viewHeight: number, batterLefty = false, insets = viewInsets(viewHeight, 'bat'),
): BullpenShot {
  const most = ((viewWidth / 2) * CAMERA_FROM_PLATE_M) / BATTER_HALF_M;
  const fit = (longest: number) =>
    fitLens(viewWidth, viewHeight, insets, TARGET_BOUNDS.z[0], TARGET_BOUNDS.x[1], CAP_RISE, 0, longest, 0.62);
  let lens = fit(most);
  const helmet = rise(HELMET.y, CAMERA_POS.z - HELMET.z);
  for (let i = 0; i < 40 && lens.f * Math.tan(helmet + lens.tilt) > viewHeight / 2 - HELMET_PX; i++) lens = fit(lens.f * 0.985);
  const shot = shotOf(lens, viewHeight);
  const missing = Math.max(0, BATTER_SIDE_M * (lens.f / CAMERA_FROM_PLATE_M) - viewWidth / 2);
  shot.look.x = (batterLefty ? 1 : -1) * (missing / lens.f) * (shot.pos.z - shot.look.z);
  return shot;
}

/** Where the lens may turn after a batted ball: as far as the ballpark reaches (rad). */
const FOLLOW_YAW = 0.62;
const FOLLOW_PITCH = { down: -0.06, up: 0.5 } as const;

/** The point to look at to follow a batted ball from the plate, as far away as the usual one. */
export function followLook(ball: THREE.Vector3, usual: BullpenShot, out: THREE.Vector3): THREE.Vector3 {
  const { pos, look } = usual;
  const depth = pos.z - look.z;
  const ahead = Math.max(0.5, pos.z - ball.z);
  const yaw = THREE.MathUtils.clamp(Math.atan2(ball.x - pos.x, ahead), -FOLLOW_YAW, FOLLOW_YAW);
  const flat = Math.hypot(ball.x - pos.x, ahead);
  const level = Math.atan2(look.y - pos.y, depth);
  // the ground in front stays in view: the lens only climbs with a ball that climbs
  const pitch = THREE.MathUtils.clamp(Math.atan2(ball.y - pos.y, flat), Math.min(level, FOLLOW_PITCH.down), FOLLOW_PITCH.up);
  return out.set(pos.x + depth * Math.sin(yaw), pos.y + depth * Math.tan(pitch), pos.z - depth * Math.cos(yaw));
}

/** How far the lens lifts and backs off behind the plate for a ball in play (m). */
export const PLAY_LIFT = { up: 3.4, back: 2.4 } as const;
/** Where it may look from up there, and how low and high it follows the ball (rad). */
const PLAY_YAW = 0.8;
const PLAY_PITCH = { down: -0.3, up: 0.9 } as const;
/** Half the view against the usual one: closed in on a catch far out, opened for a throw across the diamond. */
const PLAY_ZOOM = { in: 0.34, out: 1.48 } as const;
/** Share of half the view that the ball and the man may use. */
const PLAY_FILL = 0.72;

/**
 * The broadcast camera of a ball in play: from over the plate, turned and zoomed so that the ball and `focus` (the
 * fielder after it, or the man the throw goes to) are both in the view. When they are too far apart the ball counts.
 */
export function playShot(ball: THREE.Vector3, focus: THREE.Vector3, usual: BullpenShot, aspect: number, out: BullpenShot): BullpenShot {
  const { clamp } = THREE.MathUtils;
  const pos = out.pos.set(usual.pos.x, usual.pos.y + PLAY_LIFT.up, usual.pos.z + PLAY_LIFT.back);
  const yawOf = (p: THREE.Vector3) => clamp(Math.atan2(p.x - pos.x, Math.max(0.5, pos.z - p.z)), -PLAY_YAW, PLAY_YAW);
  const pitchOf = (p: THREE.Vector3) =>
    clamp(Math.atan2(p.y - pos.y, Math.max(0.5, Math.hypot(p.x - pos.x, pos.z - p.z))), PLAY_PITCH.down, PLAY_PITCH.up);
  const ballYaw = yawOf(ball);
  const ballPitch = pitchOf(ball);
  const dYaw = yawOf(focus) - ballYaw;
  const dPitch = pitchOf(focus) - ballPitch;
  const half = (usual.fov * Math.PI) / 360;
  const need = Math.max(
    Math.atan(Math.tan(Math.min(1.2, Math.abs(dYaw) / 2 / PLAY_FILL)) / aspect),
    Math.abs(dPitch) / 2 / PLAY_FILL,
  );
  const v = clamp(need, half * PLAY_ZOOM.in, half * PLAY_ZOOM.out);
  const h = Math.atan(Math.tan(v) * aspect);
  // keep the pursuing fielder and landing ring clear of the bottom call-out while keeping the ball inside the top
  const yaw = ballYaw + clamp(dYaw / 2, -h * PLAY_FILL, h * PLAY_FILL);
  const pitch = ballPitch + clamp(dPitch * 0.58, -v * PLAY_FILL, v * 0.65);
  const depth = usual.pos.z - usual.look.z;
  out.look.set(pos.x + depth * Math.sin(yaw), pos.y + depth * Math.tan(pitch), pos.z - depth * Math.cos(yaw));
  out.fov = (v * 360) / Math.PI;
  return out;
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
  x: number, z: number, armX: number, armY: number, width: number, crowded: -1 | 1 = 1,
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
    if (sy < 0 && z < 0.4) c += 10; // nor below the bottom: the read-outs are there
    if (sx * x > 0 && Math.abs(x) > 0.25) c += 10; // nor outward at the edge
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
