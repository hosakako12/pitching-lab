import { describe, expect, it, vi } from 'vitest';
import { pickReach } from './breakScale';
import { inSteps, loupeScale, RelativeDrag, SLOP_PX, twistDrag, type DragHandlers } from './relativeDrag';

const watch = () => ({ begin: vi.fn(), move: vi.fn(), end: vi.fn(), cancel: vi.fn(), tap: vi.fn() }) satisfies DragHandlers;

describe('RelativeDrag', () => {
  it('changes nothing on touch, nor within six pixels', () => {
    const d = new RelativeDrag('both');
    const h = watch();
    d.press(1, 100, 100);
    d.move(1, 100 + SLOP_PX - 1, 100, h);
    expect(h.begin).not.toHaveBeenCalled();
    expect(h.move).not.toHaveBeenCalled();
    d.release(1, h);
    expect(h.tap).toHaveBeenCalledExactlyOnceWith(100, 100);
    expect(h.end).not.toHaveBeenCalled();
  });

  it('starts from nothing: the slop never shows up as a jump, then it follows pixel for pixel', () => {
    const d = new RelativeDrag('x');
    const h = watch();
    d.press(1, 100, 100);
    d.move(1, 106, 100, h);
    expect(h.begin).toHaveBeenCalledExactlyOnceWith(100, 100);
    expect(h.move).toHaveBeenLastCalledWith(0, 0);
    d.move(1, 130, 100, h);
    expect(h.move).toHaveBeenLastCalledWith(24, 0);
    d.move(1, 82, 100, h);
    expect(h.move).toHaveBeenLastCalledWith(-24, 0);
    d.release(1, h);
    expect(h.end).toHaveBeenCalledOnce();
    expect(h.tap).not.toHaveBeenCalled();
  });

  it('leaves a scroll alone on a sideways control, and tells a drag that is taken away from one that ends', () => {
    const d = new RelativeDrag('x');
    const h = watch();
    d.press(1, 100, 100);
    d.move(1, 101, 160, h);
    expect(h.begin).not.toHaveBeenCalled();
    d.cancel(1, h);
    expect(h.cancel).not.toHaveBeenCalled();
    d.press(1, 100, 100);
    d.move(1, 120, 100, h);
    d.cancel(1, h);
    expect(h.cancel).toHaveBeenCalledOnce();
    expect(h.end).not.toHaveBeenCalled();
    expect(h.tap).not.toHaveBeenCalled();
  });

  it('ignores a second finger', () => {
    const d = new RelativeDrag('both');
    const h = watch();
    d.press(1, 0, 0);
    d.press(2, 50, 50);
    d.move(2, 90, 90, h);
    d.release(2, h);
    expect(h.begin).not.toHaveBeenCalled();
    expect(h.tap).not.toHaveBeenCalled();
  });
});

it('the twist pad works at a third of the pace, in half degrees, on the dot', () => {
  expect(twistDrag(true)).toEqual({ speed: 1 / 3, step: 0.5 });
  expect(twistDrag(false)).toEqual({ speed: 1, step: 1 });
  expect(inSteps(108.7, 0.5)).toBe(108.5);
});

it('the loupe shows 24 px to the millimetre, and keeps the whole range inside a narrow strip', () => {
  expect(loupeScale(340)).toBe(24);
  for (const w of [180, 230, 290, 340]) expect(6 * loupeScale(w)).toBeLessThan(w / 2);
});

it('the compass opens at once and closes only with room to spare', () => {
  expect(pickReach(5, 0)).toBe(12);
  expect(pickReach(13, 12)).toBe(30);
  expect(pickReach(11, 30)).toBe(30);
  expect(pickReach(8, 30)).toBe(12);
  expect(pickReach(500, 12)).toBe(60);
});
