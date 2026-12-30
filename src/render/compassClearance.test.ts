// @ts-expect-error the app is typed without node; the tests run in it
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { PITCH_RECIPES, simulateBreakingPitch } from '../sim/pitchModel';
import { handOnScreen } from './compassClearance';

/** Where the stylesheet puts the compass: upright phones, short phones, tablets and desktops. */
const css: string = readFileSync('src/index.css', 'utf8');
const places = [...css.matchAll(/\.compass \{ top: (\d+)px; right: (\d+)px; width: (\d+)px/g)].map((m) => m.slice(1).map(Number));

it('has a place for each kind of screen', () => expect(places).toHaveLength(3));

it.each<[string, number, number, number]>([
  ['390x844', 390, 454, 0], ['430x932', 430, 520, 0], ['375x667', 375, 350, 1], ['320x568', 320, 270, 1], ['1440x900', 830, 860, 2],
])('%s: the compass never covers the hand or the ball at release, from any seat, for either hand', (_, W, H, kind) => {
  const [top, right, size] = places[kind];
  const [cx, cy] = [W - right - size / 2, top + size / 2];
  const bad: string[] = [];
  for (const { id, input } of PITCH_RECIPES) for (const lefty of [false, true]) {
    const res = simulateBreakingPitch({ input: { ...input, lefty } });
    for (const view of ['behind', 'fingers', 'side'] as const) {
      const gap = Math.min(...handOnScreen(res, view, W, H).map((d) => Math.hypot(d.x - cx, d.y - cy) - d.r)) - size * 0.46;
      if (gap < 0) bad.push(`${id}${lefty ? 'L' : 'R'} ${view} ${gap.toFixed(1)}px`);
    }
  }
  expect(bad).toEqual([]);
}, 30000);
