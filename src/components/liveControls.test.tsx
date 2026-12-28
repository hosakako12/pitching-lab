import type { SyntheticEvent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { PITCH_RECIPES } from '../sim/pitchModel';
import { usePitchStore } from '../store/usePitchStore';
import { OWN_SPACE_AT_BAT, stopDisabled } from './disabledGuard';

type State = ReturnType<typeof usePitchStore.getState>;

// a page rendered without a browser shows the store as it was at the start: that is what these change, and put back
const start = usePitchStore.getInitialState();
const untouched = { ...start };
afterEach(() => { Object.assign(start, untouched); });

const page = (patch: Partial<State>) => {
  Object.assign(start, patch);
  return renderToStaticMarkup(<App />);
};
/** Label → flags for every button of the page. */
const buttons = (patch: Partial<State>) => {
  const html = page(patch);
  return new Map([...html.matchAll(/<button([^>]*)>(.*?)<\/button>/gs)].map(([, attrs, inner]) => [
    /aria-label="([^"]*)"/.exec(attrs)?.[1] ?? inner.replace(/<[^>]*>/g, ''),
    {
      disabled: attrs.includes('aria-disabled="true"'),
      pressed: attrs.includes('aria-pressed="true"'),
    },
  ]));
};
const MODE_LABELS = ['手元', '弾道', '投げる', '打つ'] as const;
const TAB_LABELS = ['握り', '縫い目', '捻転', '腕', '力'] as const;
const PITCH = { cameraView: 'bullpen', bullpenRole: 'pitch' } as const;
const BAT = { cameraView: 'bullpen', bullpenRole: 'bat' } as const;
const FIRST_PITCH = PITCH_RECIPES[0].nameJa;
const tabs = (html: string) => [...html.matchAll(/role="tab"[^>]*>([^<]*)</g)].map(([, l]) => l);

describe('four modes, one tap away', () => {
  it.each([
    [{ cameraView: 'release' as const }, '手元'],
    [{ cameraView: 'pitcher' as const }, '弾道'],
  ])('the labs keep their deck with the mode bar: %j -> %s', (patch, active) => {
    const seen = buttons(patch);
    const pressed = MODE_LABELS.filter((label) => {
      expect(seen.has(label)).toBe(true);
      return seen.get(label)!.pressed;
    });
    expect(pressed).toEqual([active]);
    expect(page(patch)).toContain('class="deck"');
  });

  it.each([[PITCH, '投げる'], [BAT, '打つ']] as const)('the ballpark has them in ☰ メニュー: %j -> %s', (patch, active) => {
    const closed = buttons(patch);
    expect(closed.has('メニュー')).toBe(true);
    for (const label of MODE_LABELS) expect(closed.has(label)).toBe(false);
    const open = buttons({ ...patch, menuOpen: true });
    const pressed = MODE_LABELS.filter((label) => {
      expect(open.has(label)).toBe(true);
      return open.get(label)!.pressed;
    });
    expect(pressed).toEqual([active]);
    expect(page({ ...patch, menuOpen: true })).toContain('role="dialog"');
  });
});

describe('fullscreen ballpark', () => {
  it.each([PITCH, BAT])('fills the whole screen with no deck under it: %j', (patch) => {
    const html = page(patch);
    expect(html).toContain('device pen full');
    expect(html).not.toContain('class="deck"');
    // the floating band the 3-D view frames the zone above
    expect(html).toContain('data-reserve');
  });

  it('投げる: the pitch strip and 投球 float over the foot of the ballpark, the tuning sheet opens on demand', () => {
    const seen = buttons({ ...PITCH, bullpenPhase: 'aim' });
    for (const { nameJa } of PITCH_RECIPES) expect(seen.has(nameJa)).toBe(true);
    expect(seen.get(FIRST_PITCH)!.pressed).toBe(true);
    for (const label of ['投球', '握り・調整', 'コース狙い', '同じ投げ出し']) expect(seen.has(label)).toBe(true);
    expect(seen.get('握り・調整')!.pressed).toBe(false);
    // closed: no tabs anywhere; open: all five, and the zone is still on screen above it
    expect(tabs(page({ ...PITCH }))).toEqual([]);
    const tuning = page({ ...PITCH, tuneOpen: true });
    expect(tabs(tuning)).toEqual([...TAB_LABELS]);
    expect(tuning).toContain('aria-label="握り・調整"');
    expect(tuning).toContain('class="view tuning"');
  });

  it('投げる: a customised pitch is marked 改 in the floating strip', () => {
    const recipe = PITCH_RECIPES[1];
    const seen = buttons({ ...PITCH, baseRecipeId: recipe.id, input: { ...recipe.input, lefty: false, effort: recipe.input.effort - 0.1 } });
    expect(seen.has(`${recipe.nameJa}（変更あり）`)).toBe(true);
  });

  it('打つ: nothing but the ballpark, ☰ and the swing badge: no pitch strip, no tabs', () => {
    const html = page({ ...BAT, bullpenPhase: 'aim' });
    const seen = buttons({ ...BAT, bullpenPhase: 'aim' });
    expect(seen.has(FIRST_PITCH)).toBe(false);
    expect(seen.has('投球')).toBe(false);
    expect(tabs(html)).toEqual([]);
    expect([...seen.keys()].sort()).toEqual(['メニュー', '打ち方: 強振']);
  });

  it('打つ: 次の球 only shows when 自動投球 is off', () => {
    expect(buttons({ ...BAT, bullpenPhase: 'aim', battingAutoPitch: true }).has('投球開始')).toBe(false);
    expect(buttons({ ...BAT, bullpenPhase: 'result', battingAutoPitch: true, battingCount: 2 }).has('次の球')).toBe(false);
    expect(buttons({ ...BAT, bullpenPhase: 'aim', battingAutoPitch: false, battingCount: 0 }).has('投球開始')).toBe(true);
    expect(buttons({ ...BAT, bullpenPhase: 'aim', battingAutoPitch: false, battingCount: 2 }).has('次の球')).toBe(true);
    expect(buttons({ ...BAT, bullpenPhase: 'flight', battingAutoPitch: false, battingCount: 2 }).has('次の球')).toBe(false);
  });
});

describe('☰ メニュー', () => {
  it('打つ: every batting setting, the pitch and the five adjustments, and the rest', () => {
    const seen = buttons({ ...BAT, menuOpen: true });
    for (const label of ['球種固定', 'ランダム', 'コース固定', 'コースランダム', '強振', 'ミート', 'ON', 'OFF', '成績リセット', '変化量マップ', '投手・アプリ設定', '閉じる']) {
      expect([label, seen.has(label)]).toEqual([label, true]);
    }
    expect(seen.get('ON')!.pressed).toBe(true);
    expect(seen.get(FIRST_PITCH)!.pressed).toBe(true);
    expect(tabs(page({ ...BAT, menuOpen: true }))).toEqual([...TAB_LABELS]);
    // nothing to reset yet
    expect(seen.get('成績リセット')!.disabled).toBe(true);
  });

  it('打つ, ランダム: only the arm, as before', () => {
    const html = page({ ...BAT, menuOpen: true, battingPitchMode: 'random' });
    expect(tabs(html)).toEqual([]);
    expect(html).toContain('腕の角度だけ変えられます');
    expect(buttons({ ...BAT, menuOpen: true, battingPitchMode: 'random' }).has(FIRST_PITCH)).toBe(false);
    // and no course switch: the pitcher chooses that too
    expect(buttons({ ...BAT, menuOpen: true, battingPitchMode: 'random' }).has('コース固定')).toBe(false);
  });

  it('投げる: the pitching settings', () => {
    const seen = buttons({ ...PITCH, menuOpen: true });
    for (const label of ['コース狙い', '同じ投げ出し', '有', '無', '履歴クリア', '変化量マップ', '投手・アプリ設定']) {
      expect([label, seen.has(label)]).toEqual([label, true]);
    }
    expect(seen.has('成績リセット')).toBe(false);
  });

  it.each([PITCH, BAT])('サウンド: 効果音・歓声 and 実況ボイス, each ON / OFF: %j', (patch) => {
    const html = page({ ...patch, menuOpen: true });
    expect(html).toContain('aria-label="サウンド"');
    const seen = buttons({ ...patch, menuOpen: true });
    for (const label of ['効果音・歓声 ON', '効果音・歓声 OFF', '実況ボイス ON', '実況ボイス OFF']) {
      expect([label, seen.has(label)]).toEqual([label, true]);
    }
    expect(seen.get('効果音・歓声 ON')!.pressed).toBe(true);
    expect(seen.get('実況ボイス ON')!.pressed).toBe(true);
    expect(seen.get('実況ボイス OFF')!.pressed).toBe(false);
  });

  it('サウンド: each switch shows its own state', () => {
    const quiet = buttons({ ...BAT, menuOpen: true, commentaryEnabled: false });
    expect(quiet.get('実況ボイス OFF')!.pressed).toBe(true);
    expect(quiet.get('効果音・歓声 ON')!.pressed).toBe(true);
    const mute = buttons({ ...PITCH, menuOpen: true, soundEnabled: false, commentaryEnabled: true });
    expect(mute.get('効果音・歓声 OFF')!.pressed).toBe(true);
    expect(mute.get('実況ボイス ON')!.pressed).toBe(true);
  });

  it('設定 sheet: 実況ボイス right below 音', () => {
    // the sheet remembers what had the focus before it opened
    vi.stubGlobal('document', { activeElement: null });
    let html: string;
    try {
      html = page({ ...PITCH, showProfileSheet: true, commentaryEnabled: false });
    } finally {
      vi.unstubAllGlobals();
    }
    const sound = html.indexOf('aria-label="音（効果音・歓声）"');
    const voice = html.indexOf('aria-label="実況ボイス"');
    expect(sound).toBeGreaterThan(-1);
    expect(voice).toBeGreaterThan(sound);
    const row = html.slice(voice);
    expect(row).toMatch(/<button[^>]*aria-pressed="false"[^>]*>入<\/button><button[^>]*aria-pressed="true"[^>]*>切<\/button>/);
  });

  it('makes the page behind it inert, like a sheet', () => {
    expect(page({ ...BAT, menuOpen: true })).toMatch(/<main[^>]*inert/);
    expect(page({ ...BAT, menuOpen: false })).not.toMatch(/<main[^>]*inert/);
  });
});

describe('a thumb steering the meet cursor', () => {
  const OVER_THE_VIEW = ['メニュー', '打ち方: 強振'];

  it.each(['delivery', 'flight'] as const)('goes through everything over the ballpark while a pitch is live: %s', (bullpenPhase) => {
    const seen = buttons({ ...BAT, bullpenPhase });
    for (const label of OVER_THE_VIEW) expect([label, seen.get(label)?.disabled]).toEqual([label, true]);
    expect(page({ ...BAT, bullpenPhase })).toContain('class="view steering"');
  });

  it.each(['aim', 'result'] as const)('finds them working again between two pitches: %s', (bullpenPhase) => {
    const seen = buttons({ ...BAT, bullpenPhase });
    for (const label of OVER_THE_VIEW) expect([label, seen.get(label)?.disabled]).toEqual([label, false]);
  });

  it('is no concern on the mound, where nothing is steered', () => {
    const seen = buttons({ ...PITCH, bullpenPhase: 'flight' });
    expect(seen.get('メニュー')?.disabled).toBe(false);
    // only the throw waits for the ball
    expect(seen.get('投球')?.disabled).toBe(true);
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
