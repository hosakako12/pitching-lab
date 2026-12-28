import { describe, expect, it } from 'vitest';
import { PixelBudget } from './pixelBudget';

const run = (b: PixelBudget, frames: number, ms: number, may = true) => {
  let changes = 0;
  for (let i = 0; i < frames; i++) if (b.frame(ms, may)) changes++;
  return changes;
};

describe('PixelBudget', () => {
  it('leaves a phone that keeps up alone, a single long frame included', () => {
    const b = new PixelBudget(2, 1.5);
    run(b, 200, 16.7);
    b.frame(5000);
    expect(run(b, 200, 16.7)).toBe(0);
    expect(b.dpr).toBe(2);
  });

  it('steps down while frames stay long, and stops at its floor', () => {
    const b = new PixelBudget(2, 1.5);
    expect(run(b, 95, 40)).toBe(1);
    expect(b.dpr).toBe(1.75);
    expect(run(b, 1000, 40)).toBe(1);
    expect(b.dpr).toBe(1.5);
  });

  it('waits for a moment when it may', () => {
    const b = new PixelBudget(2, 1.5);
    expect(run(b, 300, 40, false)).toBe(0);
    expect(b.frame(40)).toBe(true);
  });

  it('never raises a screen that starts below the floor', () => {
    const b = new PixelBudget(1, 1.5);
    expect(run(b, 300, 60)).toBe(0);
    expect(b.dpr).toBe(1);
  });
});
