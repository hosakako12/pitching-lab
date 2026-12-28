import { describe, expect, it, vi } from 'vitest';
import type { SwingResult } from '../sim/batting';
import type { BattingOutcome } from '../store/usePitchStore';
import {
  battingCallOf, broadcastPitchName, buildBattingLine, buildBullpenLine, buildPitchStartLine, Commentary, PhrasePicker,
  pickJapaneseVoice, PRIORITY, speakable, type BullpenCall, type CallOutcome, type Chooser, type SpeechEnv,
} from './commentary';

/** Every phrase of a kind: the builder asked for each index in turn. */
const allOf = (build: (pick: Chooser) => { text: string } | null): string[] => {
  let n = 1;
  build((_, count) => ((n = count), 0));
  return Array.from({ length: n }, (_, i) => build(() => i)!.text);
};

describe('buildBattingLine', () => {
  it('home run: the biggest moment, fast and high, with the distance when it is known', () => {
    const line = buildBattingLine({ outcome: 'homerun', carryM: 128.4 });
    expect(line.priority).toBe('homerun');
    expect(line.rate).toBeCloseTo(1.18);
    expect(line.pitch).toBeCloseTo(1.12);
    const all = allOf((p) => buildBattingLine({ outcome: 'homerun', carryM: 128.4 }, p));
    expect(all).toContain('打ったーっ！大きいぞ！入ったーっ！ホームラン！');
    expect(all).toContain('完璧に捉えた！文句なしのホームラン！飛距離128メートル！');
    expect(all).toContain('スタンドへ一直線！特大ホームラン！');
    // no distance, no number made up
    for (const t of allOf((p) => buildBattingLine({ outcome: 'hr' }, p))) {
      expect(t).toContain('ホームラン');
      expect(t).not.toContain('メートル');
    }
  });

  it.each<[CallOutcome, string, string]>([
    ['triple', 'スリーベース', 'play'],
    ['double', 'ツーベース', 'play'],
    ['single', 'ヒット', 'play'],
    ['groundout', 'ゴロ', 'play'],
    ['flyout', 'フライ', 'play'],
    ['lineout', 'ライナー', 'play'],
    ['foul', 'ファウル', 'call'],
    ['called_strike', 'ストライ', 'call'],
  ])('%s: says %s', (outcome, word, priority) => {
    const all = allOf((p) => buildBattingLine({ outcome }, p));
    expect(all.length).toBeGreaterThanOrEqual(2);
    expect(all.some((t) => t.includes(word))).toBe(true);
    expect(buildBattingLine({ outcome }).priority).toBe(priority);
  });

  it('outs say アウト, hits never do', () => {
    for (const outcome of ['groundout', 'flyout', 'lineout'] as const) {
      for (const t of allOf((p) => buildBattingLine({ outcome }, p))) expect(t).toContain('アウト');
    }
    for (const outcome of ['single', 'double', 'triple', 'homerun'] as const) {
      for (const t of allOf((p) => buildBattingLine({ outcome, carryM: 120 }, p))) expect(t).not.toContain('アウト');
    }
  });

  it('a double is a long hit', () => {
    const all = allOf((p) => buildBattingLine({ outcome: 'double' }, p));
    expect(all).toContain('痛烈！外野の間を抜けていく！ツーベースヒット！');
    expect(all).toContain('強烈な当たり！長打になった！');
  });

  it('whiff: names the pitch that got him', () => {
    for (const t of allOf((p) => buildBattingLine({ outcome: 'whiff', pitchNameJa: 'スイーパー' }, p))) {
      expect(t).toContain('スイーパー');
      expect(t).toContain('空振り');
    }
    expect(buildBattingLine({ outcome: 'whiff', pitchNameJa: '4シーム' }).text).toContain('ストレート');
    expect(buildBattingLine({ outcome: 'whiff' }).text).toContain('変化球');
  });

  it('ball: and a ball in the dirt is called as one', () => {
    expect(allOf((p) => buildBattingLine({ outcome: 'ball' }, p))).toEqual(['外れました、ボール！', 'よく見ました、ボール！']);
    for (const t of allOf((p) => buildBattingLine({ outcome: 'ball', bounced: true }, p))) {
      expect(t).toContain('ワンバウンド');
      expect(t).toContain('ボール');
    }
    expect(buildBattingLine({ outcome: 'ball', bounced: true }).text).toBe('ワンバウンド、ボール！');
  });
});

describe('battingCallOf', () => {
  const contact = (launchDeg: number, carryM = 60) => ({
    quality: 0.7, sweet: false, exitKmh: 140, launchDeg, sprayDeg: 0,
    ball: { path: [], durationS: 3, hangS: 2, carryM, apexM: 10, overWall: false },
  });
  const outcomeOf = (result: SwingResult, bounced = false): BattingOutcome => ({
    n: 1,
    swing: null,
    result,
    pitch: { bounced, result: { pitchLabelJa: 'カーブ' } } as unknown as BattingOutcome['pitch'],
  });
  const swing = (outcome: SwingResult['outcome'], c: ReturnType<typeof contact> | null): SwingResult => ({
    outcome, timing: 'just', timingDeltaMs: 0, missX: 0, missZ: 0, contact: c,
  });

  it('takes the pitch, the distance and the bounce from the play', () => {
    const call = battingCallOf(outcomeOf(swing('hr', contact(28, 131.6))));
    expect(call).toMatchObject({ outcome: 'hr', pitchNameJa: 'カーブ', carryM: 131.6, exitKmh: 140 });
    expect(buildBattingLine(call, () => 1).text).toContain('飛距離132メートル');
    expect(battingCallOf(outcomeOf(swing('ball', null), true)).bounced).toBe(true);
  });

  it('calls a flat, hard fly ball a ライナー', () => {
    expect(battingCallOf(outcomeOf(swing('flyout', contact(14)))).outcome).toBe('lineout');
    expect(battingCallOf(outcomeOf(swing('flyout', contact(40)))).outcome).toBe('flyout');
  });
});

describe('buildBullpenLine', () => {
  const thrown = (callJa: BullpenCall['callJa'], courseJa: string, kmh = 150.4, pitchLabelJa = 'スイーパー'): BullpenCall => ({
    callJa, courseJa, bounced: callJa === 'ワンバウンド', result: { release: { kmh }, pitchLabelJa },
  });

  it('strike: speed, pitch and course', () => {
    const all = allOf((p) => buildBullpenLine(thrown('ストライク', 'ど真ん中'), p));
    expect(all).toContain('150キロ！ど真ん中、ストライク！');
    expect(all).toContain('キレのあるスイーパー！ど真ん中、ストライク！');
    for (const t of all) expect(t).toContain('ストライク');
    expect(buildBullpenLine(thrown('ストライク', '外角低め')).priority).toBe('call');
  });

  it('ball: the course already says ボール, and is not said twice', () => {
    const all = allOf((p) => buildBullpenLine(thrown('ボール', '外角ボール', 148.2), p));
    expect(all).toContain('148キロ、外角ボール！');
    for (const t of all) expect(t.match(/ボール/g)).toHaveLength(1);
    expect(buildBullpenLine(thrown('ボール', '高めのボール')).text).toBe('150キロ、高めのボール！');
  });

  it('a ball in the dirt', () => {
    const all = allOf((p) => buildBullpenLine(thrown('ワンバウンド', '低めワンバウンド'), p));
    expect(all).toContain('低めワンバウンド、ボール！');
    for (const t of all) expect(t).toContain('ワンバウンド');
  });
});

describe('buildPitchStartLine', () => {
  it('speaks up on every second or third pitch only', () => {
    const spoken = Array.from({ length: 15 }, (_, i) => i + 1).filter((n) => buildPitchStartLine(n));
    expect(spoken).toEqual([1, 3, 5, 8, 10, 13, 15]);
    const gaps = spoken.slice(1).map((n, i) => n - spoken[i]);
    for (const g of gaps) expect([2, 3]).toContain(g);
    expect(buildPitchStartLine(0)).toBeNull();
    expect(buildPitchStartLine(Number.NaN)).toBeNull();
  });

  it('is a brief cue of the lowest priority', () => {
    const all = allOf((p) => buildPitchStartLine(3, p));
    expect(all).toContain('投げました！');
    expect(all).toContain('第3球、投げました！');
    expect(buildPitchStartLine(1)!.priority).toBe('pitch_start');
  });
});

describe('PhrasePicker', () => {
  it('never picks the same phrase of a kind twice in a row', () => {
    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const picker = new PhrasePicker(random);
    let prev = -1;
    for (let i = 0; i < 300; i++) {
      const k = picker.pick('groundout', 3);
      expect(k).not.toBe(prev);
      expect(k).toBeGreaterThanOrEqual(0);
      expect(k).toBeLessThan(3);
      prev = k;
    }
  });

  it('even when chance would repeat it, and keeps kinds apart', () => {
    const picker = new PhrasePicker(() => 0);
    expect([picker.pick('a', 2), picker.pick('a', 2), picker.pick('a', 2)]).toEqual([0, 1, 0]);
    expect(picker.pick('b', 2)).toBe(0);
    expect(picker.pick('c', 1)).toBe(0);
    expect(picker.pick('c', 1)).toBe(0);
  });

  it('back-to-back outcomes of the same kind are never word for word', () => {
    const picker = new PhrasePicker(() => 0.4);
    const a = buildBattingLine({ outcome: 'flyout' }, picker.pick).text;
    const b = buildBattingLine({ outcome: 'flyout' }, picker.pick).text;
    expect(a).not.toBe(b);
  });
});

describe('voices and reading', () => {
  const voice = (name: string, lang: string, localService = true) => ({ name, lang, localService, default: false, voiceURI: name }) as SpeechSynthesisVoice;

  it('picks the most natural Japanese voice there is', () => {
    expect(pickJapaneseVoice([voice('Samantha', 'en-US'), voice('Kyoko', 'ja-JP'), voice('Otoya', 'ja-JP')])?.name).toBe('Otoya');
    expect(pickJapaneseVoice([voice('Google 日本語', 'ja-JP', false), voice('Something', 'ja_JP')])?.name).toBe('Google 日本語');
    expect(pickJapaneseVoice([voice('Kyoko', 'ja-JP'), voice('Kyoko (Enhanced)', 'ja-JP')])?.name).toBe('Kyoko (Enhanced)');
    expect(pickJapaneseVoice([voice('Unknown', 'ja')])?.name).toBe('Unknown');
    expect(pickJapaneseVoice([voice('Samantha', 'en-US')])).toBeNull();
    expect(pickJapaneseVoice([])).toBeNull();
  });

  it('reads the names of pitches as a broadcaster does', () => {
    expect(broadcastPitchName('シンカー / 2シーム')).toBe('シンカー');
    expect(broadcastPitchName('カスタム変化球')).toBe('変化球');
    expect(speakable('2シームと4シーム、150km/h')).toBe('ツーシームとフォーシーム、150キロ');
  });
});

// ------------------------------------------------------------------------------------------------------- the engine
class FakeUtterance {
  text: string;
  lang = '';
  rate = 1;
  pitch = 1;
  volume = 1;
  voice: SpeechSynthesisVoice | null = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(text: string) {
    this.text = text;
  }
}

const booth = (opts: { hidden?: boolean; voices?: SpeechSynthesisVoice[] } = {}) => {
  const spoken: FakeUtterance[] = [];
  let hidden = opts.hidden ?? false;
  const synth = {
    speaking: false,
    pending: false,
    speak: vi.fn((u: FakeUtterance) => {
      spoken.push(u);
      if (u.text) synth.speaking = true;
    }),
    cancel: vi.fn(() => {
      synth.speaking = false;
    }),
    getVoices: vi.fn(() => opts.voices ?? []),
    addEventListener: vi.fn(),
  };
  const env = (): SpeechEnv => ({
    synth: synth as unknown as SpeechSynthesis,
    Utterance: FakeUtterance as unknown as SpeechEnv['Utterance'],
    hidden: () => hidden,
  });
  const c = new Commentary(env, () => 0);
  /** the line on air ends by itself */
  const finish = () => {
    synth.speaking = false;
    spoken.at(-1)?.onend?.();
  };
  return { c, synth, spoken, finish, hide: (h: boolean) => (hidden = h) };
};

const take: BattingOutcome = {
  n: 1, swing: null,
  result: { outcome: 'called_strike', timing: null, timingDeltaMs: null, missX: null, missZ: null, contact: null },
  pitch: { bounced: false, result: { pitchLabelJa: 'カーブ' } } as unknown as BattingOutcome['pitch'],
};
const homer: BattingOutcome = {
  ...take,
  result: {
    outcome: 'hr', timing: 'just', timingDeltaMs: 0, missX: 0, missZ: 0,
    contact: { quality: 1, sweet: true, exitKmh: 168, launchDeg: 28, sprayDeg: 0, ball: { path: [], durationS: 5, hangS: 4.5, carryM: 135, apexM: 35, overWall: true } },
  },
};
const ground: BattingOutcome = { ...take, result: { ...homer.result, outcome: 'groundout' } };

describe('Commentary', () => {
  it('speaks Japanese, in the best voice, at the pace of the moment', () => {
    const kyoko = { name: 'Kyoko', lang: 'ja-JP', localService: true } as SpeechSynthesisVoice;
    const { c, spoken } = booth({ voices: [kyoko] });
    expect(c.announceBattingOutcome(homer)).toBe(true);
    const u = spoken.at(-1)!;
    expect(u.lang).toBe('ja-JP');
    expect(u.voice).toBe(kyoko);
    expect(u.rate).toBeCloseTo(1.18);
    expect(u.pitch).toBeCloseTo(1.12);
    expect(u.text).toContain('ホームラン');
  });

  it('a bigger moment cuts a lesser one off, never the other way round', () => {
    const { c, synth, spoken } = booth();
    expect(c.announcePitchStart(1)).toBe(true);
    expect(c.announceBattingOutcome(take)).toBe(true);
    expect(synth.cancel).toHaveBeenCalledTimes(1);
    expect(c.announceBattingOutcome(homer)).toBe(true);
    expect(synth.cancel).toHaveBeenCalledTimes(2);
    // the home run call keeps the air
    expect(c.announceBattingOutcome(ground)).toBe(false);
    expect(c.announcePitchStart(3)).toBe(false);
    expect(spoken).toHaveLength(3);
    expect(PRIORITY.homerun).toBeGreaterThan(PRIORITY.play);
  });

  it('a new play of the same priority replaces the stale one: nothing ever piles up', () => {
    const { c, synth, spoken } = booth();
    c.announceBattingOutcome(ground);
    c.announceBattingOutcome(ground);
    expect(synth.cancel).toHaveBeenCalledTimes(1);
    expect(spoken).toHaveLength(2);
    expect(spoken[0].text).not.toBe(spoken[1].text);
  });

  it('once a line is over, anything may follow', () => {
    const { c, finish } = booth();
    c.announceBattingOutcome(homer);
    finish();
    expect(c.speaking).toBe(false);
    expect(c.announcePitchStart(1)).toBe(true);
  });

  it('stays silent when switched off, and stops at once when switched off mid-line', () => {
    const { c, synth, spoken } = booth();
    c.announceBattingOutcome(homer);
    c.setEnabled(false);
    expect(synth.cancel).toHaveBeenCalled();
    expect(c.speaking).toBe(false);
    expect(c.announceBattingOutcome(homer)).toBe(false);
    c.unlock();
    expect(spoken).toHaveLength(1);
    c.setEnabled(true);
    expect(c.announceBattingOutcome(homer)).toBe(true);
  });

  it('never talks to a hidden tab', () => {
    const { c, synth, spoken, hide } = booth({ hidden: true });
    expect(c.announceBattingOutcome(homer)).toBe(false);
    expect(spoken).toHaveLength(0);
    expect(synth.cancel).toHaveBeenCalled();
    hide(false);
    expect(c.announceBattingOutcome(homer)).toBe(true);
  });

  it('skips the pitch cue on the pitches it leaves alone', () => {
    const { c, spoken } = booth();
    expect(c.announcePitchStart(2)).toBe(false);
    expect(spoken).toHaveLength(0);
  });

  it('calls a bullpen pitch', () => {
    const { c, spoken } = booth();
    c.announceBullpenPitch({ callJa: 'ストライク', courseJa: '外角低め', bounced: false, result: { release: { kmh: 151 }, pitchLabelJa: '4シーム' } });
    expect(spoken.at(-1)!.text).toBe('151キロ！外角低め、ストライク！');
  });

  it('unlocks once, silently, inside a gesture', () => {
    const { c, synth, spoken } = booth();
    c.unlock();
    c.unlock();
    expect(spoken).toHaveLength(1);
    expect(spoken[0].text).toBe('');
    expect(spoken[0].volume).toBe(0);
    expect(synth.addEventListener).toHaveBeenCalledWith('voiceschanged', expect.any(Function));
  });

  it('does nothing at all where speechSynthesis does not exist', () => {
    const c = new Commentary(() => ({ synth: null, Utterance: null, hidden: () => false }));
    expect(() => {
      c.unlock();
      expect(c.announceBattingOutcome(homer)).toBe(false);
      expect(c.announcePitchStart(1)).toBe(false);
      expect(c.announceBullpenPitch({ callJa: 'ボール', courseJa: '内角ボール', bounced: false, result: { release: { kmh: 140 }, pitchLabelJa: 'カーブ' } })).toBe(false);
      c.cancel();
      c.setEnabled(false);
    }).not.toThrow();
  });

  it('the shared booth is safe without a browser', async () => {
    const { commentary } = await import('./commentary');
    expect(() => {
      commentary.unlock();
      commentary.announceBattingOutcome(homer);
      commentary.cancel();
    }).not.toThrow();
  });
});
