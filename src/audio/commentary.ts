/**
 * Japanese play-by-play (実況) over the ballpark, ProSpi style, spoken by the browser's own `speechSynthesis`
 * (no audio files, no network). The lines themselves are built by pure functions, so every call can be tested without
 * a voice; the engine around them only decides whether, and when, a line is worth saying:
 * - one line at a time: a newer line of the same or higher priority cuts the old one off, a lesser one is dropped
 * - never the same phrase twice in a row for the same kind of play
 * - silent while switched off, while the tab is hidden, and wherever `speechSynthesis` does not exist
 */
import type { BullpenThrow } from '../sim/bullpen';
import type { BattingOutcome } from '../store/usePitchStore';

/** Priority of a line: a line only ever interrupts one of the same or a lower priority. */
export const PRIORITY = { pitch_start: 1, call: 2, play: 3, homerun: 4 } as const;
export type Priority = keyof typeof PRIORITY;

/** What the announcer calls: the simulation's outcomes, and the broadcast's own words for some of them. */
export type CallOutcome =
  | 'homerun' | 'hr' | 'triple' | 'double' | 'single' | 'foul' | 'groundout' | 'flyout' | 'lineout'
  | 'whiff' | 'called_strike' | 'ball';

export interface CommentaryLine {
  text: string;
  priority: Priority;
  /** speech rate and pitch: the bigger the moment, the faster and higher the voice */
  rate: number;
  pitch: number;
  /** the kind of phrase it was picked from */
  category: string;
}

/** Chooses one of `n` phrases of a kind. */
export type Chooser = (category: string, n: number) => number;

/**
 * Picks phrases at random, but never the one picked last time for the same kind: a run of ground-outs does not get the
 * very same words each time.
 */
export class PhrasePicker {
  private last = new Map<string, number>();
  private random: () => number;

  constructor(random: () => number = Math.random) {
    this.random = random;
  }

  pick: Chooser = (category, n) => {
    if (n <= 1) {
      this.last.set(category, 0);
      return 0;
    }
    const prev = this.last.get(category);
    let i = Math.min(n - 1, Math.floor(this.random() * n));
    if (i === prev) i = (i + 1 + Math.min(n - 2, Math.floor(this.random() * (n - 1)))) % n;
    this.last.set(category, i);
    return i;
  };

  reset(): void {
    this.last.clear();
  }
}

const firstPick: Chooser =() => 0;

/** The pitch as a broadcaster names it. */
export function broadcastPitchName(labelJa: string | null | undefined): string {
  const name = (labelJa ?? '').split('/')[0].trim();
  if (!name || name === 'カスタム変化球') return '変化球';
  if (name === '4シーム') return 'ストレート';
  return name;
}

/** Text as a Japanese voice should read it: 4シーム is フォーシーム, not よんシーム. */
export function speakable(text: string): string {
  return text
    .replace(/4シーム/g, 'フォーシーム')
    .replace(/2シーム/g, 'ツーシーム')
    .replace(/km\/h/g, 'キロ')
    .replace(/SL/g, 'スライダー');
}

// ---------------------------------------------------------------------------------------------------------------- lines

export interface BattingCall {
  outcome: CallOutcome;
  /** name of the pitch as shown, e.g. スイーパー */
  pitchNameJa?: string | null;
  /** distance the ball carried (m) */
  carryM?: number | null;
  exitKmh?: number | null;
  /** the pitch bounced before the plate */
  bounced?: boolean;
}

type Phrases = ReadonlyArray<string>;

const choose = (category: string, phrases: Phrases, pick: Chooser): [string, string] => {
  const i = pick(category, phrases.length);
  return [phrases[Math.max(0, Math.min(phrases.length - 1, i))], category];
};

/** The broadcast name of an outcome: the simulation's `hr` is a ホームラン like any other. */
export const normalOutcome = (o: CallOutcome): Exclude<CallOutcome, 'hr'> => (o === 'hr' ? 'homerun' : o);

/** The line for a pitch at bat that is over. */
export function buildBattingLine(call: BattingCall, pick: Chooser = firstPick): CommentaryLine {
  const outcome = normalOutcome(call.outcome);
  const pitch = broadcastPitchName(call.pitchNameJa);
  const say = (category: string, phrases: Phrases, priority: Priority, rate: number, tone: number): CommentaryLine => {
    const [text, cat] = choose(category, phrases, pick);
    return { text, category: cat, priority, rate, pitch: tone };
  };
  switch (outcome) {
    case 'homerun': {
      const m = call.carryM != null && Number.isFinite(call.carryM) && call.carryM > 0 ? Math.round(call.carryM) : null;
      return say('homerun', [
        '打ったーっ！大きいぞ！入ったーっ！ホームラン！',
        m ? `完璧に捉えた！文句なしのホームラン！飛距離${m}メートル！` : '完璧に捉えた！文句なしのホームラン！',
        'スタンドへ一直線！特大ホームラン！',
      ], 'homerun', 1.18, 1.12);
    }
    case 'triple':
      return say('triple', [
        '痛烈！外野の間を抜けていく！スリーベースヒット！',
        '強烈な当たり！一気に三塁へ、スリーベース！',
      ], 'play', 1.14, 1.08);
    case 'double':
      return say('double', [
        '痛烈！外野の間を抜けていく！ツーベースヒット！',
        '強烈な当たり！長打になった！',
      ], 'play', 1.14, 1.08);
    case 'single':
      return say('single', [
        'うまく合わせた！クリーンヒット！',
        '鋭い当たり！抜けていった、ヒット！',
        'はじき返した！ヒット！',
      ], 'play', 1.1, 1.05);
    case 'foul':
      return say('foul', ['ファウル！', 'きわどい当たり、ファウル！', '切れていった、ファウルボール！'], 'call', 1.12, 1.02);
    case 'groundout':
      return say('groundout', ['詰まらせた、内野ゴロ！アウト！', '打ち取った、ゴロアウト！'], 'play', 1.06, 1);
    case 'flyout':
      return say('flyout', ['打ち上げた！外野フライ、アウト！', '高く上がったフライ、アウト！'], 'play', 1.06, 1);
    case 'lineout':
      return say('lineout', ['いい当たりでしたが正面！ライナーアウト！', '鋭いライナー！しかし野手の正面、アウト！'], 'play', 1.08, 1.02);
    case 'whiff':
      return say('whiff', [
        `空振り！${pitch}にバットが空を切る！`,
        `キレのある${pitch}で空振り！`,
        `${pitch}にタイミングが合わない、空振り！`,
      ], 'call', 1.12, 1.04);
    case 'called_strike':
      return say('called_strike', ['ストライーク！見逃し！', 'ズバッと決まった、ストライク！', '手が出ない！見逃しのストライク！'], 'call', 1.1, 1.03);
    case 'ball':
      return call.bounced
        ? say('ball_bounce', ['ワンバウンド、ボール！', '低めワンバウンド、よく見ました、ボール！'], 'call', 1.08, 1)
        : say('ball', ['外れました、ボール！', 'よく見ました、ボール！'], 'call', 1.08, 1);
  }
}

/** What the announcer makes of a pitch at bat: a fly ball hit flat and hard is a ライナー. */
export function battingCallOf(o: BattingOutcome): BattingCall {
  const contact = o.result.contact;
  let outcome: CallOutcome = o.result.outcome;
  if (outcome === 'flyout' && contact && contact.launchDeg < 20) outcome = 'lineout';
  return {
    outcome,
    pitchNameJa: o.pitch.result.pitchLabelJa,
    carryM: contact?.ball.carryM ?? null,
    exitKmh: contact?.exitKmh ?? null,
    bounced: o.pitch.bounced,
  };
}

/** The parts of a bullpen pitch the call is made from. */
export type BullpenCall = Pick<BullpenThrow, 'callJa' | 'courseJa' | 'bounced'> & {
  result: { release: { kmh: number }; pitchLabelJa: string };
};

/** The call of a pitch in the bullpen: speed, pitch and where it went, in a breath. */
export function buildBullpenLine(t: BullpenCall, pick: Chooser = firstPick): CommentaryLine {
  const kmh = Math.round(t.result.release.kmh);
  const pitch = broadcastPitchName(t.result.pitchLabelJa);
  const course = t.courseJa;
  const line = (category: string, phrases: Phrases, rate: number, tone: number): CommentaryLine => {
    const [text, cat] = choose(category, phrases, pick);
    return { text, category: cat, priority: 'call', rate, pitch: tone };
  };
  if (t.bounced || t.callJa === 'ワンバウンド') {
    return line('bullpen_bounce', [
      `${course.includes('ワンバウンド') ? course : `${course}、ワンバウンド`}、ボール！`,
      `${kmh}キロ、ワンバウンド、ボール！`,
    ], 1.08, 1);
  }
  if (t.callJa === 'ストライク') {
    return line('bullpen_strike', [
      `${kmh}キロ！${course}、ストライク！`,
      `キレのある${pitch}！${course}、ストライク！`,
      `${pitch}、${kmh}キロ！${course}に決まった、ストライク！`,
    ], 1.12, 1.05);
  }
  const ball = course.includes('ボール') ? course : `${course}、ボール`;
  return line('bullpen_ball', [`${kmh}キロ、${ball}！`, `${pitch}、${ball}！`], 1.06, 1);
}

/**
 * A word as the pitcher lets go, now and then only (the 1st, 3rd, 5th, 8th, 10th, 13th … pitch: every second or third),
 * so the broadcast never talks over every pitch.
 */
export function buildPitchStartLine(pitchCount: number, pick: Chooser = firstPick): CommentaryLine | null {
  const n = Math.floor(pitchCount);
  if (!(n >= 1)) return null;
  if (n !== 1 && n % 5 !== 3 && n % 5 !== 0) return null;
  const [text, category] = choose('pitch_start', [
    '投げました！',
    `第${n}球、投げました！`,
    'ピッチャー、投げた！',
    `第${n}球！`,
  ], pick);
  return { text, category, priority: 'pitch_start', rate: 1.05, pitch: 1 };
}

// --------------------------------------------------------------------------------------------------------------- voice

/** Natural Japanese voices of macOS / iOS, Chrome, Edge and Windows, the best first. */
const PREFERRED = [
  'otoya', 'hattori', 'kyoko', 'o-ren', 'google 日本語', 'nanami', 'keita', 'ichiro', 'haruka', 'ayumi', 'sayaka',
];

/** The best Japanese voice there is, or null when the device has none. */
export function pickJapaneseVoice(voices: ReadonlyArray<SpeechSynthesisVoice>): SpeechSynthesisVoice | null {
  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -Infinity;
  for (const v of voices) {
    const lang = (v.lang ?? '').toLowerCase().replace('_', '-');
    if (lang !== 'ja-jp' && lang !== 'ja' && !lang.startsWith('ja-')) continue;
    const name = (v.name ?? '').toLowerCase();
    const rank = PREFERRED.findIndex((p) => name.includes(p));
    let score = rank >= 0 ? 100 - rank * 5 : 10;
    if (/premium|enhanced|natural|neural|拡張|高品質/.test(name)) score += 30;
    if (lang === 'ja-jp') score += 3;
    if (v.localService) score += 1;
    if (score > bestScore) {
      best = v;
      bestScore = score;
    }
  }
  return best;
}

// -------------------------------------------------------------------------------------------------------------- engine

export interface SpeechEnv {
  synth: SpeechSynthesis | null;
  Utterance: (new (text: string) => SpeechSynthesisUtterance) | null;
  /** whether the page is out of sight */
  hidden: () => boolean;
}

const browserEnv = (): SpeechEnv => {
  const w = typeof window === 'undefined' ? null : window;
  const synth = w && 'speechSynthesis' in w ? w.speechSynthesis : null;
  const Utterance = w && typeof w.SpeechSynthesisUtterance === 'function' ? w.SpeechSynthesisUtterance : null;
  return { synth, Utterance, hidden: () => typeof document !== 'undefined' && document.hidden };
};

/** The announcer's booth. */
export class Commentary {
  private env: () => SpeechEnv;
  private enabled = true;
  private voice: SpeechSynthesisVoice | null = null;
  private voicesHooked = false;
  private visibilityHooked = false;
  private unlocked = false;
  /** the line being spoken, until it ends */
  private current: { priority: number; utterance: SpeechSynthesisUtterance } | null = null;
  readonly picker: PhrasePicker;

  constructor(env: () => SpeechEnv = browserEnv, random?: () => number) {
    this.env = env;
    this.picker = new PhrasePicker(random);
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  /** Whether a line is on air right now. */
  get speaking(): boolean {
    return this.current !== null;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.cancel();
  }

  /** Stops whatever is being said and drops anything waiting. */
  cancel(): void {
    this.current = null;
    try {
      this.env().synth?.cancel();
    } catch {
      // nothing to stop
    }
  }

  /**
   * Call from a user gesture: iOS Safari only lets a page speak once it has spoken inside one. Says nothing, loads the
   * voices.
   */
  unlock(): void {
    const { synth, Utterance } = this.env();
    if (!synth || !Utterance || !this.enabled) return;
    this.hook(synth);
    if (this.unlocked) return;
    this.unlocked = true;
    try {
      const u = new Utterance('');
      u.volume = 0;
      u.lang = 'ja-JP';
      synth.speak(u);
    } catch {
      this.unlocked = false;
    }
  }

  /** Listens for the voices arriving late (Chrome) and for the tab being hidden. */
  private hook(synth: SpeechSynthesis): void {
    if (!this.voicesHooked) {
      this.voicesHooked = true;
      this.refreshVoice(synth);
      try {
        synth.addEventListener?.('voiceschanged', () => this.refreshVoice(synth));
      } catch {
        // older engines: the voices are there from the start
      }
    }
    if (!this.visibilityHooked && typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      this.visibilityHooked = true;
      document.addEventListener('visibilitychange', () => {
        if (this.env().hidden()) this.cancel();
      });
    }
  }

  private refreshVoice(synth: SpeechSynthesis): void {
    try {
      this.voice = pickJapaneseVoice(synth.getVoices?.() ?? []);
    } catch {
      this.voice = null;
    }
  }

  /** Puts a line on air if it is worth it now. Returns whether it was spoken. */
  say(line: CommentaryLine | null): boolean {
    if (!line || !this.enabled) return false;
    const { synth, Utterance, hidden } = this.env();
    if (!synth || !Utterance) return false;
    if (hidden()) {
      this.cancel();
      return false;
    }
    this.hook(synth);
    const priority = PRIORITY[line.priority];
    // a bigger moment still on air keeps it
    if (this.current && this.current.priority > priority) return false;
    // never a queue: whatever was said or waiting goes before the new line
    try {
      if (this.current || synth.speaking || synth.pending) synth.cancel();
    } catch {
      // keep going
    }
    let u: SpeechSynthesisUtterance;
    try {
      u = new Utterance(speakable(line.text));
      u.lang = 'ja-JP';
      if (this.voice) u.voice = this.voice;
      u.rate = line.rate;
      u.pitch = line.pitch;
      u.volume = 1;
    } catch {
      return false;
    }
    const entry = { priority, utterance: u };
    const done = () => {
      if (this.current === entry) this.current = null;
    };
    u.onend = done;
    u.onerror = done;
    this.current = entry;
    try {
      synth.speak(u);
    } catch {
      this.current = null;
      return false;
    }
    return true;
  }

  /** Now and then, a word as the pitcher lets go at bat. */
  announcePitchStart(pitchCount: number): boolean {
    return this.say(buildPitchStartLine(pitchCount, this.picker.pick));
  }

  /** The call of a pitch at bat once it is over. */
  announceBattingOutcome(outcome: BattingOutcome): boolean {
    return this.say(buildBattingLine(battingCallOf(outcome), this.picker.pick));
  }

  /** The call of a pitch in the bullpen as it reaches the glove. */
  announceBullpenPitch(thrown: BullpenCall): boolean {
    return this.say(buildBullpenLine(thrown, this.picker.pick));
  }
}

export const commentary = new Commentary();
