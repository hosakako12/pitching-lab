import type { HitOutcome } from './batting';
import type { DuelState } from './duel';
import { clamp } from './rng';

export type CareerStatKey = 'velocity' | 'spin' | 'command' | 'power' | 'meet';

export const CAREER_STAT_KEYS: readonly CareerStatKey[] = [
  'velocity',
  'spin',
  'command',
  'power',
  'meet',
];

export const CAREER_STAT_MAX = 10;
export const CAREER_MAX_LEVEL = 20;
export const SP_PER_LEVEL = 2;
/** Finite build budget across Lv.1 -> Lv.20 so players must specialize rather than maxing all 5 stats (5 x 10 = 50). */
export const CAREER_MAX_TOTAL_SP = (CAREER_MAX_LEVEL - 1) * SP_PER_LEVEL;

export type PerkId =
  | 'nobi'
  | 'kire'
  | 'strikeout'
  | 'command_ace'
  | 'power_hitter'
  | 'average_hitter'
  | 'eye'
  | 'clutch';

export const PITCHER_PERK_IDS: readonly PerkId[] = [
  'nobi',
  'kire',
  'strikeout',
  'command_ace',
];

export interface CareerCounters {
  bullpenPitches: number;
  bullpenStrikes: number;
  fourSeamStrikes: number;
  breakingPitches: number;
  battingSwings: number;
  hits: number;
  hrs: number;
  ballTakes: number;
  duelsPlayed: number;
  duelStrikeouts: number;
  duelClutchHits: number;
}

export interface PerkSpec {
  id: PerkId;
  side: 'pitcher' | 'batter';
  nameJa: string;
  tier: 'gold' | 'blue';
  descJa: string;
  effectJa: string;
  counterKey: keyof CareerCounters;
  target: number;
}

export const PERKS: Readonly<Record<PerkId, PerkSpec>> = {
  nobi: {
    id: 'nobi',
    side: 'pitcher',
    nameJa: 'ノビ◎',
    tier: 'blue',
    descJa: '4シームでストライク8球',
    effectJa: '4シーム回転 +70 rpm',
    counterKey: 'fourSeamStrikes',
    target: 8,
  },
  kire: {
    id: 'kire',
    side: 'pitcher',
    nameJa: 'キレ◎',
    tier: 'gold',
    descJa: '変化球を10球投げる',
    effectJa: '変化球回転 +80 rpm・変化量 +6%',
    counterKey: 'breakingPitches',
    target: 10,
  },
  strikeout: {
    id: 'strikeout',
    side: 'pitcher',
    nameJa: '奪三振',
    tier: 'gold',
    descJa: '真剣勝負で三振3回',
    effectJa: '2ストライク時 球速+2 km/h・ブレ軽減',
    counterKey: 'duelStrikeouts',
    target: 3,
  },
  command_ace: {
    id: 'command_ace',
    side: 'pitcher',
    nameJa: 'コントロール',
    tier: 'blue',
    descJa: 'ブルペンでストライク10球',
    effectJa: '実戦ブレ -15%',
    counterKey: 'bullpenStrikes',
    target: 10,
  },
  power_hitter: {
    id: 'power_hitter',
    side: 'batter',
    nameJa: 'パワーヒッター',
    tier: 'gold',
    descJa: '本塁打2本',
    effectJa: '打球初速 +4%',
    counterKey: 'hrs',
    target: 2,
  },
  average_hitter: {
    id: 'average_hitter',
    side: 'batter',
    nameJa: 'アベレージヒッター',
    tier: 'blue',
    descJa: '安打5本',
    effectJa: 'ミートカーソル +8%',
    counterKey: 'hits',
    target: 5,
  },
  eye: {
    id: 'eye',
    side: 'batter',
    nameJa: '選球眼',
    tier: 'blue',
    descJa: 'ボール球見逃し5球',
    effectJa: 'タイミング判定 +4ms 余裕',
    counterKey: 'ballTakes',
    target: 5,
  },
  clutch: {
    id: 'clutch',
    side: 'batter',
    nameJa: 'チャンス◎',
    tier: 'gold',
    descJa: '真剣勝負で得点打/決着安打2回',
    effectJa: '走者あり時 初速+4%・ミート+6%',
    counterKey: 'duelClutchHits',
    target: 2,
  },
};

export const PERK_LIST: readonly PerkSpec[] = [
  PERKS.nobi,
  PERKS.kire,
  PERKS.strikeout,
  PERKS.command_ace,
  PERKS.power_hitter,
  PERKS.average_hitter,
  PERKS.eye,
  PERKS.clutch,
];

export interface DailyMission {
  id: string;
  titleJa: string;
  target: number;
  progress: number;
  rewardXp: number;
  rewardSp: number;
  claimed: boolean;
}

export interface CareerState {
  v: 1;
  level: number;
  xp: number;
  totalXp: number;
  sp: number;
  stats: Record<CareerStatKey, number>;
  perks: PerkId[];
  counters: CareerCounters;
  pitchMastery: Record<string, number>;
  dailyDate: string;
  dailyMissions: DailyMission[];
}

export interface CareerGrant {
  xpGained: number;
  leveledUp: boolean;
  prevLevel: number;
  newLevel: number;
  spGained: number;
  newPerks: PerkId[];
  completedMissions: string[];
}

export interface CareerRank {
  id: 'sandlot' | 'koshien' | 'college' | 'draft1' | 'pro' | 'legend';
  nameJa: string;
  color: string;
}

export interface PitcherCareerModifiers {
  vmaxBonusKmh: number;
  rpmBonus: number;
  scatterScale: number;
  /** Movement multiplier: 0.58 at Lv.1 rookie -> ~0.82 at Lv.20 base -> 1.06..1.12 at maxed spin + キレ◎. */
  breakScale: number;
}

export interface BatterCareerModifiers {
  meetScale: number;
  exitScale: number;
  timingGraceMs: number;
}

export type StatGrade = 'E' | 'D' | 'C' | 'B' | 'A' | 'S';
export type MasteryRank = 'D' | 'C' | 'B' | 'A' | 'S' | '極';

const COUNTER_KEYS: ReadonlyArray<keyof CareerCounters> = [
  'bullpenPitches',
  'bullpenStrikes',
  'fourSeamStrikes',
  'breakingPitches',
  'battingSwings',
  'hits',
  'hrs',
  'ballTakes',
  'duelsPlayed',
  'duelStrikeouts',
  'duelClutchHits',
];

const DAILY_MISSION_TEMPLATES: ReadonlyArray<Omit<DailyMission, 'progress' | 'claimed'>> = [
  { id: 'daily_bullpen', titleJa: 'ブルペンで5球投げる', target: 5, rewardXp: 45, rewardSp: 1 },
  { id: 'daily_hits', titleJa: '打席で安打を2本打つ', target: 2, rewardXp: 60, rewardSp: 1 },
  { id: 'daily_duel', titleJa: '真剣勝負を1試合完走する', target: 1, rewardXp: 70, rewardSp: 1 },
];

export function todayDateKey(nowMs: number = Date.now()): string {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function createDailyMissions(): DailyMission[] {
  return DAILY_MISSION_TEMPLATES.map((t) => ({ ...t, progress: 0, claimed: false }));
}

export function careerRankOf(level: number): CareerRank {
  if (level >= 18) return { id: 'legend', nameJa: '球界のレジェンド', color: '#fb7185' };
  if (level >= 14) return { id: 'pro', nameJa: 'プロ一軍', color: '#f59e0b' };
  if (level >= 10) return { id: 'draft1', nameJa: 'ドラフト1位', color: '#a78bfa' };
  if (level >= 6) return { id: 'college', nameJa: '大学代表', color: '#34d399' };
  if (level >= 3) return { id: 'koshien', nameJa: '甲子園', color: '#38bdf8' };
  return { id: 'sandlot', nameJa: '草野球', color: '#94a3b8' };
}

/** Total SP currently held (unspent + allocated across all 5 stats). */
export function totalSpOf(state: Pick<CareerState, 'sp' | 'stats'>): number {
  let spent = 0;
  for (const k of CAREER_STAT_KEYS) spent += state.stats[k];
  return state.sp + spent;
}

/** Pitch movement scale from level (1..20), spin stat (0..10), and キレ◎ perk. */
export function breakScaleFrom(level: number, spinStat: number, perks: readonly PerkId[] = []): number {
  const lv = clamp(level, 1, CAREER_MAX_LEVEL);
  const spin = clamp(spinStat, 0, CAREER_STAT_MAX);
  const levelTerm = ((lv - 1) / (CAREER_MAX_LEVEL - 1)) * 0.24;
  const spinTerm = (spin / CAREER_STAT_MAX) * 0.24;
  const kireBonus = perks.includes('kire') ? 0.06 : 0;
  return 0.58 + levelTerm + spinTerm + kireBonus;
}

export function careerBreakScale(state: Pick<CareerState, 'level' | 'stats' | 'perks'>): number {
  return breakScaleFrom(state.level, state.stats.spin, state.perks);
}

export function xpForNextLevel(level: number): number {
  const lv = Math.max(1, Math.floor(level));
  return Math.round(60 + (lv - 1) * 35 + Math.pow(lv - 1, 1.45) * 10);
}

export function masteryRankOf(count: number): MasteryRank {
  if (count >= 50) return '極';
  if (count >= 30) return 'S';
  if (count >= 16) return 'A';
  if (count >= 8) return 'B';
  if (count >= 3) return 'C';
  return 'D';
}

export function statGradeOf(points: number): StatGrade {
  if (points >= 9) return 'S';
  if (points >= 7) return 'A';
  if (points >= 5) return 'B';
  if (points >= 3) return 'C';
  if (points >= 1) return 'D';
  return 'E';
}

function emptyStats(): Record<CareerStatKey, number> {
  return { velocity: 0, spin: 0, command: 0, power: 0, meet: 0 };
}

function emptyCounters(): CareerCounters {
  return {
    bullpenPitches: 0,
    bullpenStrikes: 0,
    fourSeamStrikes: 0,
    breakingPitches: 0,
    battingSwings: 0,
    hits: 0,
    hrs: 0,
    ballTakes: 0,
    duelsPlayed: 0,
    duelStrikeouts: 0,
    duelClutchHits: 0,
  };
}

export function createCareerState(today: string = todayDateKey()): CareerState {
  return {
    v: 1,
    level: 1,
    xp: 0,
    totalXp: 0,
    sp: 0,
    stats: emptyStats(),
    perks: [],
    counters: emptyCounters(),
    pitchMastery: {},
    dailyDate: today,
    dailyMissions: createDailyMissions(),
  };
}

function nonNegInt(v: unknown, max = 1_000_000): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  return Math.floor(clamp(v, 0, max));
}

export function sanitizeCareerState(raw: unknown, today: string = todayDateKey()): CareerState {
  const base = createCareerState(today);
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Record<string, unknown>;
  if (obj.v !== 1) return base;

  const level = Math.floor(clamp(typeof obj.level === 'number' && Number.isFinite(obj.level) ? obj.level : 1, 1, CAREER_MAX_LEVEL));
  const nextReq = xpForNextLevel(level);
  const xp = level >= CAREER_MAX_LEVEL ? 0 : nonNegInt(obj.xp, nextReq - 1);
  const totalXp = nonNegInt(obj.totalXp, 100_000_000);

  const rawStats = obj.stats && typeof obj.stats === 'object' ? (obj.stats as Record<string, unknown>) : {};
  const stats = emptyStats();
  let spentSp = 0;
  for (const k of CAREER_STAT_KEYS) {
    const remainingBudget = Math.max(0, CAREER_MAX_TOTAL_SP - spentSp);
    stats[k] = nonNegInt(rawStats[k], Math.min(CAREER_STAT_MAX, remainingBudget));
    spentSp += stats[k];
  }
  const sp = nonNegInt(obj.sp, Math.max(0, CAREER_MAX_TOTAL_SP - spentSp));

  const rawCounters = obj.counters && typeof obj.counters === 'object' ? (obj.counters as Record<string, unknown>) : {};
  const counters = emptyCounters();
  for (const k of COUNTER_KEYS) {
    counters[k] = nonNegInt(rawCounters[k]);
  }

  const perks: PerkId[] = [];
  if (Array.isArray(obj.perks)) {
    for (const id of obj.perks) {
      if (typeof id === 'string' && Object.prototype.hasOwnProperty.call(PERKS, id) && !perks.includes(id as PerkId)) {
        perks.push(id as PerkId);
      }
    }
  }

  const pitchMastery: Record<string, number> = {};
  if (obj.pitchMastery && typeof obj.pitchMastery === 'object' && !Array.isArray(obj.pitchMastery)) {
    for (const [k, v] of Object.entries(obj.pitchMastery as Record<string, unknown>)) {
      if (typeof k === 'string' && k.length > 0 && k.length <= 32) {
        const n = nonNegInt(v);
        if (n > 0) pitchMastery[k] = n;
      }
    }
  }

  const sameDay = typeof obj.dailyDate === 'string' && obj.dailyDate === today;
  let dailyMissions = createDailyMissions();
  if (sameDay && Array.isArray(obj.dailyMissions)) {
    const byId = new Map<string, Record<string, unknown>>();
    for (const item of obj.dailyMissions) {
      if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).id === 'string') {
        byId.set((item as Record<string, unknown>).id as string, item as Record<string, unknown>);
      }
    }
    dailyMissions = DAILY_MISSION_TEMPLATES.map((tpl) => {
      const saved = byId.get(tpl.id);
      if (!saved) return { ...tpl, progress: 0, claimed: false };
      const progress = nonNegInt(saved.progress, tpl.target);
      const claimed = saved.claimed === true || progress >= tpl.target;
      return { ...tpl, progress: claimed ? tpl.target : progress, claimed };
    });
  }

  return {
    v: 1,
    level,
    xp,
    totalXp,
    sp,
    stats,
    perks,
    counters,
    pitchMastery,
    dailyDate: today,
    dailyMissions,
  };
}

/** Pure pitcher modifiers from an arbitrary perk list + stat allocation (used for both My Player and Challenge pitchers). */
export function pitcherModifiersFrom(
  perks: readonly PerkId[],
  stats: Pick<Record<CareerStatKey, number>, 'velocity' | 'spin' | 'command'>,
  opts: { recipeId?: string; twoStrikes?: boolean; level?: number } = {},
): PitcherCareerModifiers {
  const has = (id: PerkId) => perks.includes(id);
  const { recipeId, twoStrikes = false, level } = opts;
  const vmaxBonusKmh = stats.velocity * 1.2 + (twoStrikes && has('strikeout') ? 2 : 0);
  const rpmBonus =
    stats.spin * 40 +
    (recipeId === 'fourSeam' && has('nobi') ? 70 : 0) +
    (recipeId && recipeId !== 'fourSeam' && has('kire') ? 80 : 0);
  const scatterScale = Math.max(
    0.45,
    1 -
      stats.command * 0.045 -
      (has('command_ace') ? 0.15 : 0) -
      (twoStrikes && has('strikeout') ? 0.12 : 0),
  );
  const breakScale = level !== undefined ? breakScaleFrom(level, stats.spin, perks) : 1;
  return { vmaxBonusKmh, rpmBonus, scatterScale, breakScale };
}

export function careerPitcherModifiers(
  state: CareerState,
  opts: { recipeId?: string; twoStrikes?: boolean } = {},
): PitcherCareerModifiers {
  return pitcherModifiersFrom(state.perks, state.stats, { ...opts, level: state.level });
}

export function careerBatterModifiers(
  state: CareerState,
  opts: { runnersOn?: boolean } = {},
): BatterCareerModifiers {
  const has = (id: PerkId) => state.perks.includes(id);
  const { runnersOn = false } = opts;
  const meetScale =
    1 +
    state.stats.meet * 0.02 +
    (has('average_hitter') ? 0.08 : 0) +
    (runnersOn && has('clutch') ? 0.06 : 0);
  const exitScale =
    1 +
    state.stats.power * 0.012 +
    (has('power_hitter') ? 0.04 : 0) +
    (runnersOn && has('clutch') ? 0.04 : 0);
  const timingGraceMs = has('eye') ? 4 : 0;
  return { meetScale, exitScale, timingGraceMs };
}

export function spendCareerPoint(state: CareerState, stat: CareerStatKey): CareerState {
  if (state.sp <= 0 || state.stats[stat] >= CAREER_STAT_MAX) return state;
  return {
    ...state,
    sp: state.sp - 1,
    stats: {
      ...state.stats,
      [stat]: state.stats[stat] + 1,
    },
  };
}

export function resetCareerStats(state: CareerState): CareerState {
  let refunded = 0;
  for (const k of CAREER_STAT_KEYS) refunded += state.stats[k];
  if (refunded === 0) return state;
  return {
    ...state,
    sp: state.sp + refunded,
    stats: emptyStats(),
  };
}

function ensureDaily(state: CareerState, today: string): CareerState {
  if (state.dailyDate === today) return state;
  return {
    ...state,
    dailyDate: today,
    dailyMissions: createDailyMissions(),
  };
}

function applyProgress(
  baseState: CareerState,
  opts: {
    baseXp: number;
    counters: CareerCounters;
    pitchMastery?: Record<string, number>;
    missionDeltas?: Partial<Record<string, number>>;
    today: string;
  },
): { state: CareerState; grant: CareerGrant } {
  const s = ensureDaily(baseState, opts.today);
  let bonusXp = 0;
  let bonusSp = 0;
  const completedMissions: string[] = [];

  const dailyMissions = s.dailyMissions.map((m) => {
    const delta = opts.missionDeltas?.[m.id] ?? 0;
    if (m.claimed || delta <= 0) return m;
    const progress = Math.min(m.target, m.progress + delta);
    if (progress >= m.target) {
      bonusXp += m.rewardXp;
      bonusSp += m.rewardSp;
      completedMissions.push(m.titleJa);
      return { ...m, progress: m.target, claimed: true };
    }
    return { ...m, progress };
  });

  const atMaxLevel = s.level >= CAREER_MAX_LEVEL;
  const rawXpGained = Math.max(0, Math.round(opts.baseXp + bonusXp));
  const xpGained = atMaxLevel ? 0 : rawXpGained;
  const prevLevel = s.level;
  let level = s.level;
  let xp = atMaxLevel ? 0 : s.xp + xpGained;
  let rawSpGained = atMaxLevel ? 0 : bonusSp;

  while (level < CAREER_MAX_LEVEL) {
    const req = xpForNextLevel(level);
    if (xp < req) break;
    xp -= req;
    level += 1;
    rawSpGained += SP_PER_LEVEL;
  }
  if (level >= CAREER_MAX_LEVEL) xp = 0;

  const spHeadroom = Math.max(0, CAREER_MAX_TOTAL_SP - totalSpOf(s));
  const spGained = Math.min(rawSpGained, spHeadroom);

  const newPerks: PerkId[] = [];
  const perks = [...s.perks];
  for (const spec of PERK_LIST) {
    if (!perks.includes(spec.id) && opts.counters[spec.counterKey] >= spec.target) {
      perks.push(spec.id);
      newPerks.push(spec.id);
    }
  }

  const nextState: CareerState = {
    ...s,
    level,
    xp,
    totalXp: s.totalXp + xpGained,
    sp: s.sp + spGained,
    perks,
    counters: opts.counters,
    pitchMastery: opts.pitchMastery ?? s.pitchMastery,
    dailyMissions,
  };

  return {
    state: nextState,
    grant: {
      xpGained,
      leveledUp: level > prevLevel,
      prevLevel,
      newLevel: level,
      spGained,
      newPerks,
      completedMissions,
    },
  };
}

export function recordBullpenThrow(
  state: CareerState,
  opts: { recipeId: string; isStrike: boolean; today?: string },
): { state: CareerState; grant: CareerGrant } {
  const today = opts.today ?? todayDateKey();
  const { recipeId, isStrike } = opts;
  const isFourSeam = recipeId === 'fourSeam';
  const counters: CareerCounters = {
    ...state.counters,
    bullpenPitches: state.counters.bullpenPitches + 1,
    bullpenStrikes: state.counters.bullpenStrikes + (isStrike ? 1 : 0),
    fourSeamStrikes: state.counters.fourSeamStrikes + (isFourSeam && isStrike ? 1 : 0),
    breakingPitches: state.counters.breakingPitches + (!isFourSeam ? 1 : 0),
  };
  const pitchMastery = recipeId
    ? { ...state.pitchMastery, [recipeId]: (state.pitchMastery[recipeId] ?? 0) + 1 }
    : state.pitchMastery;

  return applyProgress(state, {
    baseXp: isStrike ? 12 : 6,
    counters,
    pitchMastery,
    missionDeltas: { daily_bullpen: 1 },
    today,
  });
}

const HIT_OUTCOMES: ReadonlySet<HitOutcome> = new Set<HitOutcome>(['hr', 'double', 'single']);

const BATTING_XP: Record<HitOutcome, number> = {
  hr: 35,
  double: 24,
  single: 18,
  ball: 8,
  groundout: 7,
  flyout: 7,
  foul: 5,
  whiff: 4,
  called_strike: 4,
};

export function recordBattingPlay(
  state: CareerState,
  opts: {
    outcome: HitOutcome;
    sweet?: boolean;
    inDuel?: boolean;
    runsScored?: number;
    duelStrikeout?: boolean;
    decidingHit?: boolean;
    today?: string;
  },
): { state: CareerState; grant: CareerGrant } {
  const today = opts.today ?? todayDateKey();
  const { outcome, sweet = false, inDuel = false, runsScored = 0, duelStrikeout = false, decidingHit = false } = opts;
  const swung = outcome !== 'ball' && outcome !== 'called_strike';
  const gotHit = HIT_OUTCOMES.has(outcome);
  const clutchHit = inDuel && gotHit && (runsScored > 0 || decidingHit);

  const counters: CareerCounters = {
    ...state.counters,
    battingSwings: state.counters.battingSwings + (swung ? 1 : 0),
    hits: state.counters.hits + (gotHit ? 1 : 0),
    hrs: state.counters.hrs + (outcome === 'hr' ? 1 : 0),
    ballTakes: state.counters.ballTakes + (outcome === 'ball' ? 1 : 0),
    duelStrikeouts: state.counters.duelStrikeouts + (duelStrikeout ? 1 : 0),
    duelClutchHits: state.counters.duelClutchHits + (clutchHit ? 1 : 0),
  };

  const baseXp = BATTING_XP[outcome] + (sweet ? 5 : 0);

  return applyProgress(state, {
    baseXp,
    counters,
    missionDeltas: gotHit ? { daily_hits: 1 } : undefined,
    today,
  });
}

export function recordDuelFinished(
  state: CareerState,
  duel: DuelState,
  today: string = todayDateKey(),
): { state: CareerState; grant: CareerGrant } {
  const counters: CareerCounters = {
    ...state.counters,
    duelsPlayed: state.counters.duelsPlayed + 1,
  };
  const baseXp = (duel.format === 'inning' ? 45 : 25) + duel.hits * 8 + duel.runs * 10 + duel.hrs * 12;

  return applyProgress(state, {
    baseXp,
    counters,
    missionDeltas: { daily_duel: 1 },
    today,
  });
}

export function mergeCareerGrants(a: CareerGrant, b: CareerGrant): CareerGrant {
  return {
    xpGained: a.xpGained + b.xpGained,
    leveledUp: a.leveledUp || b.leveledUp,
    prevLevel: a.prevLevel,
    newLevel: b.newLevel,
    spGained: a.spGained + b.spGained,
    newPerks: [...a.newPerks, ...b.newPerks.filter((p) => !a.newPerks.includes(p))],
    completedMissions: [...a.completedMissions, ...b.completedMissions],
  };
}
