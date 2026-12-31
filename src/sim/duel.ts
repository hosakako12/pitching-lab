import type { HitOutcome } from './batting';

export type DuelFormat = 'atbat' | 'inning';
/** Runners on base: [1B, 2B, 3B]. */
export type DuelBases = readonly [boolean, boolean, boolean];

/** Per-pitch human reaction telemetry collected during a serious match. */
export interface PitchReactionSample {
  n: number;
  pitchLabelJa: string;
  recipeId: string | null;
  kmh: number;
  rpm: number;
  hbCm: number;
  ivbCm: number;
  sswCm: number;
  /** Distance (cm) vs previous pitch at Y_DECISION, or null on the first pitch. */
  tunnelDecisionCm: number | null;
  /** [balls, strikes] before this pitch was thrown. */
  countBefore: readonly [number, number];
  swung: boolean;
  timingDeltaMs: number | null;
  missCm: number | null;
  outcome: HitOutcome;
}

export interface DuelState {
  format: DuelFormat;
  balls: number;
  strikes: number;
  outs: number;
  bases: DuelBases;
  runs: number;
  plateAppearances: number;
  hits: number;
  hrs: number;
  strikeouts: number;
  walks: number;
  whiffs: number;
  pitches: number;
  over: boolean;
  lastEventJa: string | null;
  samples: readonly PitchReactionSample[];
}

export const DUEL_FORMAT_JA: Record<DuelFormat, string> = {
  atbat: '1打席勝負',
  inning: '1イニング勝負',
};

const EMPTY_BASES: DuelBases = [false, false, false];

export function createDuelState(format: DuelFormat): DuelState {
  return {
    format,
    balls: 0,
    strikes: 0,
    outs: 0,
    bases: EMPTY_BASES,
    runs: 0,
    plateAppearances: 0,
    hits: 0,
    hrs: 0,
    strikeouts: 0,
    walks: 0,
    whiffs: 0,
    pitches: 0,
    over: false,
    lastEventJa: null,
    samples: [],
  };
}

/** Force-advance runners on a walk. */
function advanceWalk(bases: DuelBases): { bases: DuelBases; scored: number } {
  const [b1, b2, b3] = bases;
  if (!b1) return { bases: [true, b2, b3], scored: 0 };
  if (!b2) return { bases: [true, true, b3], scored: 0 };
  if (!b3) return { bases: [true, true, true], scored: 0 };
  return { bases: [true, true, true], scored: 1 };
}

/** Advance runners on a single (2B & 3B score, 1B -> 2B, batter -> 1B). */
function advanceSingle(bases: DuelBases): { bases: DuelBases; scored: number } {
  const [b1, b2, b3] = bases;
  return {
    bases: [true, b1, false],
    scored: (b2 ? 1 : 0) + (b3 ? 1 : 0),
  };
}

/** Advance runners on a double (2B & 3B score, 1B -> 3B, batter -> 2B). */
function advanceDouble(bases: DuelBases): { bases: DuelBases; scored: number } {
  const [b1, b2, b3] = bases;
  return {
    bases: [false, true, b1],
    scored: (b2 ? 1 : 0) + (b3 ? 1 : 0),
  };
}

/** Advance a serious match by one resolved pitch outcome. Pure and immutable. */
export function advanceDuel(
  state: DuelState,
  outcome: HitOutcome,
  sample: Omit<PitchReactionSample, 'n' | 'countBefore'>,
): DuelState {
  if (state.over) return state;

  const fullSample: PitchReactionSample = {
    ...sample,
    n: state.pitches + 1,
    countBefore: [state.balls, state.strikes],
  };
  const samples = [...state.samples, fullSample];
  const pitches = state.pitches + 1;
  const atBatOnly = state.format === 'atbat';

  switch (outcome) {
    case 'ball': {
      const nextBalls = state.balls + 1;
      if (nextBalls >= 4) {
        const { bases, scored } = advanceWalk(state.bases);
        return {
          ...state,
          balls: 0,
          strikes: 0,
          bases,
          runs: state.runs + scored,
          plateAppearances: state.plateAppearances + 1,
          walks: state.walks + 1,
          pitches,
          over: atBatOnly,
          lastEventJa: scored > 0 ? '押し出し四球！' : '四球',
          samples,
        };
      }
      return {
        ...state,
        balls: nextBalls,
        pitches,
        lastEventJa: null,
        samples,
      };
    }

    case 'called_strike':
    case 'whiff': {
      const whiffs = state.whiffs + (outcome === 'whiff' ? 1 : 0);
      const nextStrikes = state.strikes + 1;
      if (nextStrikes >= 3) {
        const outs = state.outs + 1;
        const over = atBatOnly || outs >= 3;
        const kLabel = outcome === 'whiff' ? '空振り三振！' : '見逃し三振！';
        return {
          ...state,
          balls: 0,
          strikes: 0,
          outs,
          plateAppearances: state.plateAppearances + 1,
          strikeouts: state.strikeouts + 1,
          whiffs,
          pitches,
          over,
          lastEventJa: !atBatOnly && outs >= 3 ? `${kLabel} 3アウトチェンジ` : kLabel,
          samples,
        };
      }
      return {
        ...state,
        strikes: nextStrikes,
        whiffs,
        pitches,
        lastEventJa: null,
        samples,
      };
    }

    case 'foul': {
      return {
        ...state,
        strikes: state.strikes < 2 ? state.strikes + 1 : 2,
        pitches,
        lastEventJa: null,
        samples,
      };
    }

    case 'groundout':
    case 'flyout': {
      const outs = state.outs + 1;
      const over = atBatOnly || outs >= 3;
      return {
        ...state,
        balls: 0,
        strikes: 0,
        outs,
        plateAppearances: state.plateAppearances + 1,
        pitches,
        over,
        lastEventJa: !atBatOnly && outs >= 3 ? '3アウトチェンジ' : outcome === 'groundout' ? 'ゴロアウト' : 'フライアウト',
        samples,
      };
    }

    case 'single': {
      const { bases, scored } = advanceSingle(state.bases);
      return {
        ...state,
        balls: 0,
        strikes: 0,
        bases,
        runs: state.runs + scored,
        plateAppearances: state.plateAppearances + 1,
        hits: state.hits + 1,
        pitches,
        over: atBatOnly,
        lastEventJa: scored > 0 ? `タイムリーヒット！（+${scored}点）` : 'ヒット！',
        samples,
      };
    }

    case 'double': {
      const { bases, scored } = advanceDouble(state.bases);
      return {
        ...state,
        balls: 0,
        strikes: 0,
        bases,
        runs: state.runs + scored,
        plateAppearances: state.plateAppearances + 1,
        hits: state.hits + 1,
        pitches,
        over: atBatOnly,
        lastEventJa: scored > 0 ? `タイムリー二塁打！（+${scored}点）` : '二塁打！',
        samples,
      };
    }

    case 'hr': {
      const [b1, b2, b3] = state.bases;
      const scored = 1 + (b1 ? 1 : 0) + (b2 ? 1 : 0) + (b3 ? 1 : 0);
      return {
        ...state,
        balls: 0,
        strikes: 0,
        bases: EMPTY_BASES,
        runs: state.runs + scored,
        plateAppearances: state.plateAppearances + 1,
        hits: state.hits + 1,
        hrs: state.hrs + 1,
        pitches,
        over: atBatOnly,
        lastEventJa: scored === 4 ? '満塁ホームラン!!' : scored > 1 ? `${scored}ランホームラン!!` : 'ホームラン!!',
        samples,
      };
    }
  }
}

export interface DuelSummary {
  /** Whiff rate across all swings (0..100, integer), or 0 when no swings were made. */
  whiffRatePct: number;
  /** Mean absolute timing error (ms) across swung pitches, or null when no swings. */
  avgTimingErrMs: number | null;
  /** Pitch type that gave the batter the hardest time, or null when no pitches. */
  toughestPitchJa: string | null;
  /** Maximum pitch velocity seen (whole km/h), or null when no pitches. */
  maxKmh: number | null;
  /** Ready-to-share Japanese result card text. */
  shareTextJa: (challengeName?: string) => string;
}

const DIFFICULTY_WEIGHT: Record<HitOutcome, number> = {
  whiff: 3.5,
  called_strike: 2.2,
  groundout: 1.6,
  flyout: 1.4,
  foul: 1.0,
  ball: 0.2,
  single: -1.5,
  double: -2.2,
  hr: -3.5,
};

export function summarizeDuel(state: DuelState): DuelSummary {
  const { samples } = state;
  let swings = 0;
  let whiffSwings = 0;
  let timingSum = 0;
  let timingCount = 0;
  let maxKmhRaw = -Infinity;

  const byPitch = new Map<string, { score: number; count: number; maxMiss: number }>();

  for (const s of samples) {
    if (s.kmh > maxKmhRaw) maxKmhRaw = s.kmh;
    if (s.swung) {
      swings++;
      if (s.outcome === 'whiff') whiffSwings++;
      if (s.timingDeltaMs !== null && Number.isFinite(s.timingDeltaMs)) {
        timingSum += Math.abs(s.timingDeltaMs);
        timingCount++;
      }
    }
    const prev = byPitch.get(s.pitchLabelJa) ?? { score: 0, count: 0, maxMiss: 0 };
    const missBonus = s.missCm !== null ? Math.min(1.5, s.missCm / 20) : 0;
    byPitch.set(s.pitchLabelJa, {
      score: prev.score + DIFFICULTY_WEIGHT[s.outcome] + missBonus,
      count: prev.count + 1,
      maxMiss: Math.max(prev.maxMiss, s.missCm ?? 0),
    });
  }

  let toughestPitchJa: string | null = null;
  let bestScore = -Infinity;
  for (const [label, agg] of byPitch) {
    const avg = agg.score / agg.count + agg.maxMiss * 0.01;
    if (avg > bestScore) {
      bestScore = avg;
      toughestPitchJa = label;
    }
  }

  const whiffRatePct = swings > 0 ? Math.round((whiffSwings / swings) * 100) : 0;
  const avgTimingErrMs = timingCount > 0 ? Math.round(timingSum / timingCount) : null;
  const maxKmh = Number.isFinite(maxKmhRaw) ? Math.round(maxKmhRaw) : null;

  const shareTextJa = (challengeName?: string): string => {
    const title = challengeName ? `【${challengeName}】に挑戦！` : `Pitching Lab ${DUEL_FORMAT_JA[state.format]}`;
    const line1 = state.format === 'atbat'
      ? `結果: ${state.lastEventJa ?? (state.hits > 0 ? '安打' : '凡退')}（${state.pitches}球）`
      : `結果: ${state.runs}得点 ${state.hits}安打${state.hrs > 0 ? `(${state.hrs}HR)` : ''} / ${state.strikeouts}三振 ${state.walks}四球（${state.pitches}球）`;
    const metrics: string[] = [`空振り率${whiffRatePct}%`];
    if (avgTimingErrMs !== null) metrics.push(`平均タイミング誤差${avgTimingErrMs}ms`);
    if (toughestPitchJa) metrics.push(`最難関: ${toughestPitchJa}`);
    return `${title}\n${line1}\n${metrics.join(' · ')}\n#PitchingLab`;
  };

  return { whiffRatePct, avgTimingErrMs, toughestPitchJa, maxKmh, shareTextJa };
}
