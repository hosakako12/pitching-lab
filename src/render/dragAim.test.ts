import { describe, expect, it } from 'vitest';
import { TARGET_BOUNDS, TARGET_HOME } from '../sim/bullpen';
import { platePpm } from './bullpenView';
import { addSample, dragGain, LIFT_MS, liftSpot, type DragSample } from './dragAim';

/** A drag from (t, x) pairs; the cursor is at [x / 100, 0]. */
const drag = (...points: Array<[number, number]>) => {
  const samples: DragSample[] = [];
  for (const [t, x] of points) addSample(samples, { t, x, y: 0, at: [x / 100, 0] });
  return samples;
};

describe('the gain of a drag', () => {
  it('carries the cursor farther than a finger, and exactly with a mouse', () => {
    expect(dragGain('touch', true)).toBeGreaterThanOrEqual(1.35);
    expect(dragGain('touch', true)).toBeLessThanOrEqual(1.45);
    expect(dragGain('touch', false)).toBeGreaterThan(1);
    expect(dragGain('mouse', true)).toBe(1);
    expect(dragGain('mouse', false)).toBe(1);
  });

  it('reaches every corner from the middle with a thumb that moves less than half the width of a phone', () => {
    const ppm = platePpm(390, 523);
    const farthest = TARGET_BOUNDS.x[1] - TARGET_HOME[0];
    expect((farthest * ppm) / dragGain('touch', true)).toBeLessThan(390 / 2 - 40);
  });
});

describe('letting go', () => {
  it('undoes the roll of a thumb that was resting', () => {
    const s = drag([0, 0], [100, 50], [280, 52], [290, 56]);
    expect(liftSpot(s, 300)).toEqual([0.5, 0]);
  });

  it('keeps every bit of a drag that is still under way', () => {
    const s = drag(...Array.from({ length: 20 }, (_, i): [number, number] => [i * 16, i * 3]));
    expect(liftSpot(s, 19 * 16 + 2)).toEqual([0.57, 0]);
  });

  it('keeps a quick correction at the end: that is no roll', () => {
    expect(liftSpot(drag([0, 0], [100, 50], [290, 70]), 300)).toEqual([0.7, 0]);
  });

  it('keeps a small move the finger then rested on', () => {
    expect(liftSpot(drag([0, 0], [100, 50], [200, 54]), 200 + LIFT_MS + 1)).toEqual([0.54, 0]);
  });

  it('leaves the cursor of a mere tap, or of a drag just begun, where it is', () => {
    expect(liftSpot(drag([0, 10]), 5)).toEqual([0.1, 0]);
    expect(liftSpot(drag([0, 10], [20, 14]), 30)).toEqual([0.14, 0]);
    expect(liftSpot([], 5)).toBeNull();
  });

  it('remembers no more than it needs, however long the drag', () => {
    const s = drag(...Array.from({ length: 1000 }, (_, i): [number, number] => [i * 8, i]));
    expect(s.length).toBeLessThan(20);
  });
});
