import type { SyntheticEvent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { usePitchStore } from '../store/usePitchStore';
import { OWN_SPACE_AT_BAT, stopDisabled } from './disabledGuard';

type State = ReturnType<typeof usePitchStore.getState>;

// a page rendered without a browser shows the store as it was at the start: that is what these change, and put back
const start = usePitchStore.getInitialState();
const untouched = { ...start };
afterEach(() => { Object.assign(start, untouched); });

/** Label → flags for every button of the page. */
const buttons = (patch: Partial<State>) => {
  Object.assign(start, patch);
  const html = renderToStaticMarkup(<App />);
  return new Map([...html.matchAll(/<button([^>]*)>(.*?)<\/button>/gs)].map(([, attrs, inner]) => [
    /aria-label="([^"]*)"/.exec(attrs)?.[1] ?? inner.replace(/<[^>]*>/g, ''),
    {
      disabled: attrs.includes('aria-disabled="true"'),
      pressed: attrs.includes('aria-pressed="true"'),
    },
  ]));
};
const MODE_LABELS = ['手元', '弾道', '投げる', '打つ'] as const;
const LOCKED_AT_BAT = ['変化量', '設定', '球種固定', 'ランダム', ...MODE_LABELS];

describe('the unified mode bar', () => {
  it.each([
    [{ cameraView: 'release' as const }, '手元'],
    [{ cameraView: 'pitcher' as const }, '弾道'],
    [{ cameraView: 'bullpen' as const, bullpenRole: 'pitch' as const }, '投げる'],
    [{ cameraView: 'bullpen' as const, bullpenRole: 'bat' as const }, '打つ'],
  ])('shows all four modes with exactly one active: %j -> %s', (patch, active) => {
    const seen = buttons(patch);
    const pressed = MODE_LABELS.filter((label) => {
      expect(seen.has(label)).toBe(true);
      return seen.get(label)!.pressed;
    });
    expect(pressed).toEqual([active]);
  });

  it('uses distinct action button copy so 投げる/打つ modes do not collide with the throw button', () => {
    const pitchSeen = buttons({ cameraView: 'bullpen', bullpenRole: 'pitch', bullpenPhase: 'aim' });
    expect(pitchSeen.has('投球')).toBe(true);
    const batFirst = buttons({ cameraView: 'bullpen', bullpenRole: 'bat', bullpenPhase: 'aim', battingCount: 0 });
    expect(batFirst.has('投球開始')).toBe(true);
    const batNext = buttons({ cameraView: 'bullpen', bullpenRole: 'bat', bullpenPhase: 'aim', battingCount: 2, battingLast: null });
    expect(batNext.has('次の球')).toBe(true);
  });
});

describe('the switches over the view and mode bar', () => {
  it.each(['delivery', 'flight'] as const)('say that they do nothing while a pitch is on its way to the batter: %s', (bullpenPhase) => {
    const seen = buttons({ cameraView: 'bullpen', bullpenRole: 'bat', bullpenPhase });
    for (const label of LOCKED_AT_BAT) expect([label, seen.get(label)?.disabled]).toEqual([label, true]);
    // the batting controls below the mode bar are out of the thumb's way
    expect(seen.get('打ち方: 強振')?.disabled).toBe(false);
  });

  it.each(['aim', 'result'] as const)('work again between two pitches: %s', (bullpenPhase) => {
    const seen = buttons({ cameraView: 'bullpen', bullpenRole: 'bat', bullpenPhase });
    for (const label of LOCKED_AT_BAT) expect([label, seen.get(label)?.disabled]).toEqual([label, false]);
  });

  it('stay in use on the mound, where nothing is steered', () => {
    const seen = buttons({ cameraView: 'bullpen', bullpenRole: 'pitch', bullpenPhase: 'flight' });
    for (const label of ['変化量', '設定', ...MODE_LABELS]) expect([label, seen.get(label)?.disabled]).toEqual([label, false]);
  });
});

describe('stopDisabled', () => {
  const click = (disabled: boolean) => {
    const e = {
      target: { closest: (q: string) => (disabled && q === 'button[aria-disabled="true"]' ? {} : null) },
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    stopDisabled(e as unknown as SyntheticEvent);
    return e;
  };

  it('calls off a click on a disabled button, also one made with the keyboard, and no other', () => {
    expect(click(true).stopPropagation).toHaveBeenCalledOnce();
    expect(click(true).preventDefault).toHaveBeenCalledOnce();
    expect(click(false).stopPropagation).not.toHaveBeenCalled();
  });

  it('leaves the space bar to the swing on disabled buttons and the active mode tab', () => {
    expect(OWN_SPACE_AT_BAT).toContain(':not([aria-disabled="true"])');
    expect(OWN_SPACE_AT_BAT).toContain(':not(.mode.on)');
  });
});
