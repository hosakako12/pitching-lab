/**
 * Steering a cursor with a finger that is somewhere else on the glass: how far it goes for the finger, and where it was
 * when the finger let go. Screen distances in CSS px, times in ms on the clock of the pointer events.
 */

/** Cursor travel per finger travel: one thumb covers the whole reach without running out of screen. */
export const DRAG_GAIN = { bat: 1.4, mitt: 1.25 } as const;
/** A mouse pointer is seen next to the cursor it drags, so there the two stay together. */
export const dragGain = (pointerType: string, bat: boolean): number =>
  pointerType === 'mouse' ? 1 : bat ? DRAG_GAIN.bat : DRAG_GAIN.mitt;

/** Where the finger was, and the cursor with it. */
export interface DragSample {
  t: number;
  x: number;
  y: number;
  at: readonly [number, number];
}

/** A lift takes this long, and rolls the touch point no farther than this. */
export const LIFT_MS = 40;
export const LIFT_PX = 8;
/** The finger was at rest before it if it moved less than this (px) in so long (ms). */
const REST_MS = 60;
const REST_PX = 2.5;
/** Older samples are never asked for, except the newest of them: a finger at rest sends nothing. */
const KEEP_MS = LIFT_MS + REST_MS;

export function addSample(samples: DragSample[], next: DragSample): void {
  samples.push(next);
  while (samples.length > 1 && samples[1].t <= next.t - KEEP_MS) samples.shift();
}

/** The last sample at or before `t`. */
function sampleAt(samples: readonly DragSample[], t: number): DragSample | null {
  for (let i = samples.length - 1; i >= 0; i--) if (samples[i].t <= t) return samples[i];
  return null;
}

/**
 * Where the cursor was meant to be when the finger left the glass at `t`. A thumb rolls as it lifts: a small slip at the
 * very end of a rest is undone. A finger still on the move is following the ball, and keeps all of its way.
 */
export function liftSpot(samples: readonly DragSample[], t: number): readonly [number, number] | null {
  const end = samples.at(-1);
  if (!end) return null;
  const rest = sampleAt(samples, t - LIFT_MS);
  const before = sampleAt(samples, t - LIFT_MS - REST_MS);
  if (!rest || !before) return end.at;
  const gap = (a: DragSample, b: DragSample) => Math.hypot(a.x - b.x, a.y - b.y);
  const still = samples.every((s) => s.t < before.t || s.t > rest.t || gap(s, rest) <= REST_PX);
  return still && gap(end, rest) <= LIFT_PX ? rest.at : end.at;
}
