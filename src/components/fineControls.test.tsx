import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import App from '../App';
import { NO_STATS } from '../sim/batting';
import { throwBullpenPitch } from '../sim/bullpen';
import { PITCH_RECIPES, simulateBreakingPitch, type PitcherInput } from '../sim/pitchModel';
import { usePitchStore, type AbSide, type BattingOutcome } from '../store/usePitchStore';

type State = ReturnType<typeof usePitchStore.getState>;
const start = usePitchStore.getInitialState();
const untouched = { ...start };
afterEach(() => { Object.assign(start, untouched); });
const page = (patch: Partial<State>) => {
  Object.assign(start, patch);
  return renderToStaticMarkup(<App />);
};
const recipe = (id: string, patch: Partial<PitcherInput> = {}): PitcherInput =>
  ({ ...PITCH_RECIPES.find((r) => r.id === id)!.input, lefty: false, ...patch });
const held = (input: PitcherInput, id: string): Partial<State> =>
  ({ input, baseRecipeId: id, currentResult: simulateBreakingPitch({ input }) });

describe('手元 / 弾道', () => {
  it('the compass and the pin are over both views; the pin turns into its own release', () => {
    for (const cameraView of ['release', 'pitcher'] as const) {
      const html = page({ cameraView, ...held(recipe('sweeper'), 'sweeper') });
      expect(html).toContain('class="compass"');
      expect(html).toContain('この球を基準に');
    }
    const pinned = page({ pinnedInput: recipe('sweeper', { seamMm: 2 }), pinnedRecipeId: 'sweeper' });
    expect(pinned).toContain('aria-label="基準のスイーパー改を解除"');
    expect(pinned).not.toContain('この球を基準に');
  });

  it('during a drag the read-out is the movement', () => {
    const html = page({ ...held(recipe('sweeper', { seamMm: 2 }), 'sweeper'), moveReadout: true });
    expect(html).toContain('方向 8:');
    expect(html).toContain('基準比');
    expect(html).not.toContain('リリース</em>');
  });

  it('弾道 tells how far the two pitches are apart, only when there are two', () => {
    const off = page({ cameraView: 'pitcher', ...held(recipe('sweeper'), 'sweeper') });
    expect(off).not.toContain('打者が決める地点');
    const on = page({ cameraView: 'pitcher', ...held(recipe('sweeper', { seamMm: -5 }), 'sweeper') });
    expect(on).toMatch(/打者が決める地点で\d+cm<\/span><span>→ ホームで\d+cm/);
    expect(on).toContain('A/Bで打つ');
  });

  it('the levers are sliders, named and valued for a screen reader', () => {
    expect(page({ activeTab: 'grip', ...held(recipe('fourSeam', { press: 0.5 }), 'fourSeam') })).toContain('aria-valuetext="人差し指40、中指60"');
    expect(page({ activeTab: 'grip', ...held(recipe('changeup'), 'changeup') })).toContain('aria-valuetext="中指50、薬指50"');
    expect(page({ activeTab: 'grip', ...held(recipe('knuckleCurve'), 'knuckleCurve') })).not.toContain('aria-label="指圧の配分"');
    expect(page({ activeTab: 'seam', ...held(recipe('sinker', { seamMm: -1.2 }), 'sinker') })).toContain('aria-valuetext="人差し指側へ 1.2mm"');
  });
});

describe('A/B対決 keeps its secret', () => {
  const input = recipe('sweeper', { seamMm: -4 });
  const bat: Partial<State> = { cameraView: 'bullpen', bullpenRole: 'bat', battingPitchMode: 'ab', ...held(input, 'sweeper') };
  const pitch = throwBullpenPitch({ input, targetX: 0, targetZ: 0.7, baseRecipeId: 'sweeper' });
  const last = (ab: AbSide): BattingOutcome => ({
    n: 1, pitch, swing: null, ab,
    result: { outcome: 'called_strike', timing: null, timingDeltaMs: null, missX: null, missZ: null, contact: null } as BattingOutcome['result'],
  });

  it.each(['aim', 'delivery', 'flight', 'play'] as const)('nothing in %s names the pitch, its speed or its difference', (bullpenPhase) => {
    for (const battingAb of ['A', 'B'] as const) {
      const html = page({ ...bat, bullpenPhase, battingAb, battingPitch: bullpenPhase === 'flight' ? pitch : null });
      expect(html).toContain('どちらかは打ったあとに');
      for (const told of [pitch.result.pitchLabelJa, 'km/h', 'class="vs"', 'callout']) expect(html).not.toContain(told);
    }
    // whichever it is, the page is the same page
    const [a, b] = (['A', 'B'] as const).map((battingAb) => page({ ...bat, bullpenPhase, battingAb }));
    expect(a).toBe(b);
  });

  it('is told with the result, and counted by side', () => {
    const html = page({
      ...bat, bullpenPhase: 'result', battingAb: 'B', battingLast: last('B'),
      abStats: { A: { ...NO_STATS, ab: 4, hits: 1 }, B: { ...NO_STATS, ab: 2, hits: 1 } },
    });
    expect(html).toContain('B 作った球');
    expect(html).toContain('.250');
    expect(html).toContain('.500');
  });

  it('says what is missing when both would be the same pitch, and hides nothing', () => {
    // also right after a pitch of a pair that is no more
    expect(page({ ...bat, ...held(recipe('sweeper'), 'sweeper'), bullpenPhase: 'aim', battingAb: 'B', battingLast: last('B') }))
      .toContain('ピン留めか握りを調整するとA/B対戦できます');
    Object.assign(start, untouched);
    const html = page({ ...bat, ...held(recipe('sweeper'), 'sweeper') });
    expect(html).toContain('ピン留めか握りを調整するとA/B対戦できます');
    expect(html).not.toContain('どちらかは打ったあとに');
  });
});
