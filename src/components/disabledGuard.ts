import type { SyntheticEvent } from 'react';

/**
 * Calls off a click on a button that is marked `aria-disabled`. Such a button keeps the focus, so that somebody on the
 * keyboard does not lose his place with every pitch, but then it has to be told to do nothing. For `onClickCapture`.
 */
export function stopDisabled(e: SyntheticEvent) {
  if (!(e.target as Element).closest('button[aria-disabled="true"]')) return;
  e.preventDefault();
  e.stopPropagation();
}

/**
 * What keeps its own meaning of the space bar at bat. The big button does not: its click would only come when the key is
 * let go, too late for a swing. Nor does a disabled button, or the already-active mode tab (re-selecting it is a no-op).
 */
export const OWN_SPACE_AT_BAT = 'button:not(.at-bat):not([aria-disabled="true"]):not(.mode.on), a';
