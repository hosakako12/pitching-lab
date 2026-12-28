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

/** Label → whether it is marked as disabled, for every button of the page. */
const buttons = (patch: Partial<State>) => {
  Object.assign(start, patch);
  const html = renderToStaticMarkup(<App />);
  return new Map([...html.matchAll(/<button([^>]*)>(.*?)<\/button>/gs)].map(([, attrs, inner]) => [
    /aria-label="([^"]*)"/.exec(attrs)?.[1] ?? inner.replace(/<[^>]*>/g, ''),
    attrs.includes('aria-disabled="true"'),
  ]));
};
const OVER_THE_VIEW = ['変化量', '設定', '投げる', '打つ', '球種固定', 'ランダム', '手元', '弾道'];

describe('the switches over the view', () => {
  it.each(['delivery', 'flight'] as const)('say that they do nothing while a pitch is on its way to the batter: %s', (bullpenPhase) => {
    const seen = buttons({ cameraView: 'bullpen', bullpenRole: 'bat', bullpenPhase });
    for (const label of OVER_THE_VIEW) expect([label, seen.get(label)]).toEqual([label, true]);
    // the deck below the view is out of the thumb's way
    expect(seen.get('打ち方: 強振')).toBe(false);
  });

  it.each(['aim', 'result'] as const)('work again between two pitches: %s', (bullpenPhase) => {
    const seen = buttons({ cameraView: 'bullpen', bullpenRole: 'bat', bullpenPhase });
    for (const label of OVER_THE_VIEW) expect([label, seen.get(label)]).toEqual([label, false]);
  });

  it('stay in use on the mound, where nothing is steered', () => {
    const seen = buttons({ cameraView: 'bullpen', bullpenRole: 'pitch', bullpenPhase: 'flight' });
    for (const label of ['変化量', '設定', '打つ', '手元', '弾道']) expect([label, seen.get(label)]).toEqual([label, false]);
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

  it('leaves the space bar to the swing on a disabled button', () => {
    expect(OWN_SPACE_AT_BAT).toContain(':not([aria-disabled="true"])');
  });
});
