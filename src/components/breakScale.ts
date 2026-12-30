import { useState } from 'react';

/** Reach of the compass (cm from its centre to its rim). */
const REACH = [12, 30, 60] as const;

/** The smallest reach that holds `r`. It opens at once, and closes only when there is clearly room to spare. */
export function pickReach(r: number, now: number): number {
  const need = REACH.find((x) => r <= x * 0.94) ?? 60;
  if (need >= now) return need;
  return REACH.find((x) => r <= x * 0.75) ?? 60;
}

/** Reach of the compass for a movement of `r` cm; starts over when `key` changes. */
export function useReach(r: number, key: string): number {
  const [last, setLast] = useState({ key, reach: pickReach(r, 0) });
  const reach = Math.min(pickReach(r, last.key === key ? last.reach : 0), 60);
  if (last.key !== key || last.reach !== reach) setLast({ key, reach });
  return reach;
}
