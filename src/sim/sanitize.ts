import { GRIP_STYLES, INPUT_LIMITS, SEAM_GRIPS, type PitcherBaseProfile, type PitcherInput } from './pitchModel';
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

/** Merge a patch into a valid input: numbers are clamped, unknown grips and malformed values are ignored. */
export function mergeInput(prev: PitcherInput, patch: Partial<PitcherInput>): PitcherInput {
  const next = { ...prev };
  for (const k of ['alpha', 'psi', 'tau', 'effort', 'grip'] as const) {
    next[k] = bounded(patch[k], INPUT_LIMITS[k], prev[k]);
  }
  if (known(SEAM_GRIPS, patch.seam)) next.seam = patch.seam;
  if (known(GRIP_STYLES, patch.gripStyle)) next.gripStyle = patch.gripStyle;
  if (typeof patch.lefty === 'boolean') next.lefty = patch.lefty;
  return next;
}

export function mergeProfile(prev: PitcherBaseProfile, patch: Partial<PitcherBaseProfile>): PitcherBaseProfile {
  return {
    vmax: bounded(patch.vmax, PROFILE_LIMITS.vmax, prev.vmax),
    rpm0: bounded(patch.rpm0, PROFILE_LIMITS.rpm0, prev.rpm0),
  };
}
