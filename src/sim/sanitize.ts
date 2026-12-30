import { FINE_LIMITS, GRIP_STYLES, INPUT_LIMITS, SEAM_GRIPS, type PitcherBaseProfile, type PitcherInput } from './pitchModel';
import { clamp } from './rng';

export const PROFILE_LIMITS: Record<keyof PitcherBaseProfile, [number, number]> = {
  vmax: [120, 168],
  rpm0: [1700, 2900],
};
/** Where the catcher may set up at the plate (m). */
export const TARGET_LIMITS: Record<'x' | 'z', [number, number]> = { x: [-0.6, 0.6], z: [0.2, 1.4] };

/** `v` inside its limits; anything that is not a finite number keeps the previous value. */
export function bounded(v: unknown, limits: [number, number], previous: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? clamp(v, ...limits) : previous;
}

const known = <K extends string>(table: Record<K, unknown>, v: unknown): v is K =>
  typeof v === 'string' && Object.prototype.hasOwnProperty.call(table, v);

/** Steps a fine lever stops at, per unit: 0.1 mm of seam, 1% of finger load. */
const FINE_STEPS = { seamMm: 10, press: 20 } as const;

/**
 * Merge a patch into a valid input: numbers are clamped, unknown grips and malformed values are ignored. A fine lever
 * at rest is left out, so a plain grip is the same input whether or not the lever was ever touched. Another seam
 * placement puts the fingers back on it: the offset belongs to the old one, the finger pressure to the hand.
 */
export function mergeInput(prev: PitcherInput, patch: Partial<PitcherInput>): PitcherInput {
  const next = { ...prev };
  for (const k of ['alpha', 'psi', 'tau', 'effort', 'grip'] as const) {
    next[k] = bounded(patch[k], INPUT_LIMITS[k], prev[k]);
  }
  if (known(SEAM_GRIPS, patch.seam)) next.seam = patch.seam;
  if (known(GRIP_STYLES, patch.gripStyle)) next.gripStyle = patch.gripStyle;
  if (typeof patch.lefty === 'boolean') next.lefty = patch.lefty;
  if (next.seam !== prev.seam) delete next.seamMm;
  for (const k of ['seamMm', 'press'] as const) {
    const v = Math.round(bounded(patch[k], FINE_LIMITS[k], next[k] ?? 0) * FINE_STEPS[k]) / FINE_STEPS[k];
    if (v) next[k] = v;
    else delete next[k];
  }
  return next;
}

export function mergeProfile(prev: PitcherBaseProfile, patch: Partial<PitcherBaseProfile>): PitcherBaseProfile {
  return {
    vmax: bounded(patch.vmax, PROFILE_LIMITS.vmax, prev.vmax),
    rpm0: bounded(patch.rpm0, PROFILE_LIMITS.rpm0, prev.rpm0),
  };
}
