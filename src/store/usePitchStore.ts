import { create } from 'zustand';
import { quantizeMs } from '../render/flightTrack';
import { T_MIN } from '../render/releaseClip';
import {
  DEFAULT_PROFILE,
  matchingVariant,
  PITCH_RECIPES,
  simulateBreakingPitch,
  variantsForRecipe,
  type CompareMode,
  type GripStyleId,
  type PitchSimulationResult,
  type PitcherBaseProfile,
  type PitcherInput,
  type SeamGripId,
} from '../sim/pitchModel';
import { comparePitches, sameSetup, type PitchComparison } from '../sim/compare';
import {
  addThrow, breakPreview, differsFromRecipe, findRecipe, matchingRecipeId, recipeDelta, recipeInput, TARGET_BOUNDS, TARGET_HOME,
  throwBullpenPitch, WINDUP_MS, type BreakPreview, type BullpenThrow, type RecipeDelta,
} from '../sim/bullpen';
import { screenFlight } from '../render/bullpenView';
import {
  addToStats, battingFlight, evaluateSwing, evaluateTake, isHit, NO_STATS, pickBattingCourse, pickRandomBattingPitch, SWING_LEAD_MS,
  type BattingStats, type SwingResult, type SwingStyle,
} from '../sim/batting';
import {
  careerBatterModifiers, careerPitcherModifiers, createCareerState, mergeCareerGrants, pitcherModifiersFrom,
  recordBattingPlay, recordBullpenThrow, recordDuelFinished, resetCareerStats as resetCareerStatsPure,
  sanitizeCareerState, spendCareerPoint as spendCareerPointPure,
  type CareerGrant, type CareerState, type CareerStatKey, type PerkId,
} from '../sim/career';
import {
  ARSENAL_MAX, ARSENAL_MIN, CHALLENGE_NAME_MAX, defaultArsenal, pickChallengePitch, sanitizeChallenge,
  type ArsenalPitch, type ChallengeArsenal,
} from '../sim/challenge';
import { advanceDuel, createDuelState, type DuelFormat, type DuelState } from '../sim/duel';
import { fieldingPlayOf, playDurationS, playRevealS, PLAY_MAX_S } from '../sim/fielding';
import { sampleAtY, Y_DECISION } from '../sim/physics';
import { SeededRng } from '../sim/rng';
import { bounded, mergeInput, mergeProfile, TARGET_LIMITS } from '../sim/sanitize';

export type CameraView = 'pitcher' | 'release' | 'bullpen' | 'catcher' | 'side' | 'batter';
/**
 * One bullpen pitch: aim, then a single tap runs the delivery, the ball in the air, and the result held for a moment
 * before the next one. At bat, a ball that was hit is first in `play`: the fielders make their play on it with nothing
 * told, and only once it has decided itself (caught, thrown out, over the fence, back in) does the result come up.
 */
export type BullpenPhase = 'aim' | 'delivery' | 'flight' | 'play' | 'result';

/** Milliseconds the result stays up before the pitcher sets again. */
export const RESULT_HOLD_MS = 1300;

/** Which side of the bullpen the player is on: the mound, or the batter's box. */
export type BullpenRole = 'pitch' | 'bat';
/** Batting practice: fixed pitch, full random mix, blind A/B test, or a crafted 2-4 pitch challenge arsenal. */
export type BattingPitchMode = 'fixed' | 'random' | 'ab' | 'challenge';
/** Batting match rules: free practice, single at-bat serious duel, or 1-inning (3 outs) serious match. */
export type BattingMatchMode = 'free' | DuelFormat;
/** A/B対決: A is the pitch compared with (pinned, or the recipe), B the one on hand. */
export type AbSide = 'A' | 'B';
export const AB_NAMES: Record<AbSide, string> = { A: '基準', B: '作った球' };

/** Milliseconds the result of a pitch at bat stays up; one hit in the air is followed that much longer. */
export const BATTING_HOLD_MS = 2400;
/**
 * The space bar or a drag this soon after the result (ms) belongs to the swing before it: it neither starts the next
 * pitch nor cuts the result short. The button only appears with the result, so a tap on it always counts.
 */
export const BATTING_GUARD_MS = 450;
/** A batted ball and the play the fielders make on it are shown at this pace, for no longer than so many ms. */
export const BATTED_PACE = 1.7;
export const BATTED_MAX_MS = (PLAY_MAX_S * 1000) / BATTED_PACE;
/** Milliseconds a batted ball stays on screen: until the fielders are done with it. */
export const battedShowMs = (r: SwingResult): number => {
  const play = fieldingPlayOf(r);
  return play ? Math.min(BATTED_MAX_MS, (playDurationS(play) * 1000) / BATTED_PACE) : 0;
};
/**
 * Milliseconds after the bat meets the ball at which the play has decided itself on screen and its outcome is told;
 * 0 without a ball in play. Never later than the ball is shown.
 */
export const battedRevealMs = (r: SwingResult): number => {
  const play = fieldingPlayOf(r);
  return play ? Math.min(battedShowMs(r), (playRevealS(play) * 1000) / BATTED_PACE) : 0;
};

/** How fast a pitch really is as it gets to the plate (km/h): the end of its flight, not the pace it is shown at. */
const plateKmh = (r: PitchSimulationResult) => Math.hypot(...r.trajectory[r.trajectory.length - 1].v) * 3.6;

/** A swing under way: judged when it starts, told when the bat gets there. */
export interface BattingSwing {
  /** bullpenClock() at the tap, and when the bat crosses the plate on its own time */
  at: number;
  contactAt: number;
  /** where the meet cursor stood */
  cursor: [number, number];
  style: SwingStyle;
  result: SwingResult;
}

/** A practice swing (素振り) made by lifting the finger outside live pitch flight: visual and audio only, never counted. */
export interface PracticeSwing {
  at: number;
  cursor: [number, number];
}

/** One pitch at bat, over. */
export interface BattingOutcome {
  /** number within the session, from 1 */
  n: number;
  pitch: BullpenThrow;
  /** null when the batter let it go */
  swing: BattingSwing | null;
  result: SwingResult;
  /** A/B対決: which of the two it was */
  ab?: AbSide | null;
}

/** Non-blocking HUD toast shown briefly after XP, level-up, perk unlock or daily mission completion. */
export interface CareerToast {
  id: number;
  xp: number;
  leveledUp: boolean;
  level: number;
  newPerks: PerkId[];
  missions: string[];
}

/** What the delivery throws: fixed when it starts, whatever the hand does with the sliders meanwhile. */
interface BullpenLock {
  input: PitcherInput;
  profile: PitcherBaseProfile;
  aimMode: CompareMode;
  targetX: number;
  targetZ: number;
  disableSsw: boolean;
  scatter: boolean;
  scatterScale?: number;
  seed: number;
  baseRecipeId: string;
}

/** Wall clock of the bullpen (ms). The 3-D view reads the same one to stay in step with the delivery. */
export const bullpenClock = () => Date.now();

let bullpenTimer: ReturnType<typeof setTimeout> | undefined;
const schedule = (ms: number, fn: () => void) => {
  clearTimeout(bullpenTimer);
  bullpenTimer = setTimeout(fn, Math.max(0, ms));
};
/** Drops whatever the bullpen was waiting for. */
export const cancelBullpenTimer = () => {
  clearTimeout(bullpenTimer);
  bullpenTimer = undefined;
};

/**
 * ProSpi A rhythm at bat: the pitcher sets and throws again by himself. A beat to get the thumb ready on entering 打つ,
 * a breath (or a 素振り) between two pitches, and a short beat after a menu or sheet closes.
 */
export const BATTING_FIRST_MS = 1100;
export const BATTING_NEXT_MS = 1500;
export const BATTING_RESUME_MS = 1000;

/** The next pitch the pitcher throws by himself: a timer of its own, so the timers of the pitch never cancel it. */
let autoTimer: ReturnType<typeof setTimeout> | undefined;
/** Drops the pitch the pitcher was about to throw by himself (the store is told by `cancelAutoPitch`). */
export const cancelAutoPitchTimer = () => {
  clearTimeout(autoTimer);
  autoTimer = undefined;
};

export const CAREER_TOAST_MS = 2400;
let careerToastTimer: ReturnType<typeof setTimeout> | undefined;
let careerToastSeq = 0;
export const cancelCareerToastTimer = () => {
  clearTimeout(careerToastTimer);
  careerToastTimer = undefined;
};

/** Milliseconds the movement read-out stays up after the finger has gone. */
export const READ_HOLD_MS = 1600;
let readTimer: ReturnType<typeof setTimeout> | undefined;
/** Steps of a drag the compass keeps. */
const TRAIL_MAX = 160;

export interface DragStart {
  input: PitcherInput;
  baseRecipeId: string;
  result: PitchSimulationResult;
}

export type ReleaseCameraAngle = 'fingers' | 'behind' | 'side';
export type ControlTab = 'grip' | 'seam' | 'wrist' | 'arm' | 'power';

interface PitchStoreState {
  input: PitcherInput;
  profile: PitcherBaseProfile;
  compareMode: CompareMode;
  targetX: number;
  targetZ: number;
  cameraView: CameraView;
  releaseCamAngle: ReleaseCameraAngle;
  /** ms from release: -15 (layback) .. flightTimeMs (in the mitt) */
  releaseTimeMs: number;
  releasePlaying: boolean;
  activeTab: ControlTab;
  slowMo: boolean;
  disableSswPreview: boolean;
  soundEnabled: boolean;
  /** Japanese play-by-play (実況) in the ballpark, independent of the sound effects and the crowd */
  commentaryEnabled: boolean;
  showMovementMap: boolean;
  showProfileSheet: boolean;
  showChallengeSheet: boolean;
  showCareerSheet: boolean;
  career: CareerState;
  careerToast: CareerToast | null;
  lastDuelGrant: CareerGrant | null;

  currentResult: PitchSimulationResult;
  /** この球を基準に: what every view compares the pitch on hand with. Null = the recipe it was built from */
  pinnedInput: PitcherInput | null;
  /** The recipe the pinned pitch was built from */
  pinnedRecipeId: string;
  history: PitchSimulationResult[];
  throwId: number;
  isDragging: boolean;
  /** Setup at the start of the last drag: what a cancelled one goes back to, and the centre of the compass meanwhile */
  dragFrom: DragStart | null;
  /** Movement at every step of the last drag [横, 縦] (cm) */
  dragTrail: Array<[number, number]>;
  /** The read-out shows width and direction: during a drag and for READ_HOLD_MS after it */
  moveReadout: boolean;

  /** Bullpen: 'aim_zone' bends the pitch into the cursor, 'same_launch' throws it where a four-seam would hit the cursor */
  bullpenAimMode: CompareMode;
  /** Human command error on every bullpen pitch */
  bullpenScatter: boolean;
  /** Pitches of the running session, newest first */
  bullpenThrows: BullpenThrow[];
  /** The target of the views not on screen: aiming in the bullpen leaves the framing of the other views alone */
  parkedTarget: [number, number];
  /** The recipe the current setup was built from: what grip, seam, twist and power are compared against */
  baseRecipeId: string;
  /** Where the bullpen pitch stands: aiming, delivering, in the air, or showing its result */
  bullpenPhase: BullpenPhase;
  /** bullpenClock() when the delivery started, and when its ball left the hand */
  bullpenWindupAt: number;
  bullpenLaunchAt: number;
  bullpenLock: BullpenLock | null;

  /** Batting practice shares the phases and the clock of the bullpen; everything it adds starts with `batting` */
  bullpenRole: BullpenRole;
  battingPitchMode: BattingPitchMode;
  /** With a fixed pitch: a new course every time, or the spot the glove is set up at in 投げる */
  battingCourseRandom: boolean;
  /** Centre of the meet cursor on the front of the plate (x, z) */
  battingCursor: [number, number];
  /** 強振 or ミート, for the next swing */
  battingStyle: SwingStyle;
  /** The pitch in the air or just over: a secret until `battingLast` tells it */
  battingPitch: BullpenThrow | null;
  /** bullpenClock() when that pitch crosses the plate */
  battingArriveAt: number;
  /** The batter was not told where the pitch under way goes: settled when its delivery starts */
  battingSecret: boolean;
  battingSwing: BattingSwing | null;
  /** Practice swing (素振り) when lifting the finger before pitch flight */
  battingPracticeSwing: PracticeSwing | null;
  /** The pitch before, told in full; null again once the next delivery starts */
  battingLast: BattingOutcome | null;
  battingStats: BattingStats;
  /** A/B対決: the pitch under way, kept from the batter until `battingLast` tells it */
  battingAb: AbSide | null;
  /** The session of each of the two, and the pair it was thrown with: another pair starts over */
  abStats: Record<AbSide, BattingStats>;
  abKey: string;
  /** Pitches seen in the session */
  battingCount: number;
  /** bullpenClock() when the last result came up */
  battingResultAt: number;
  /** ProSpi A rhythm: the next pitch comes by itself a moment after the last one is over */
  battingAutoPitch: boolean;
  /** bullpenClock() when the pitcher throws by himself, 0 when he is not about to */
  battingAutoAt: number;
  /** Serious match rule (free practice / 1打席勝負 / 1イニング勝負), orthogonal to battingPitchMode */
  battingMatchMode: BattingMatchMode;
  /** Active serious match state (non-null whenever battingMatchMode !== 'free') */
  duelState: DuelState | null;
  /** Previous resolved pitch in the current duel for Y_DECISION tunneling telemetry */
  duelPrevPitch: PitchSimulationResult | null;
  /** Last pitch index thrown by the challenge AI to improve sequencing variety */
  challengePrevIndex: number | null;
  /** User's crafted 2-4 pitch arsenal for self-testing & URL challenge sharing */
  myArsenal: ChallengeArsenal;
  /** Currently active challenge pitcher being faced (from URL or self-test) */
  activeChallenge: ChallengeArsenal | null;
  /** Pending challenge received via ?challenge=... URL, waiting for user acceptance */
  incomingChallenge: ChallengeArsenal | null;

  /** ☰ the menu drawer over 投げる / 打つ */
  menuOpen: boolean;
  /** 握り・調整: the translucent tuning sheet over the bottom of 投げる */
  tuneOpen: boolean;
  /** The page is in a background tab */
  pageHidden: boolean;

  // Actions
  setInputPartial: (patch: Partial<PitcherInput>, triggerThrow?: boolean) => void;
  applyRecipe: (recipeId: string) => void;
  /** Applies one of a pitch type's curated grip variations, keeping arm slot, handedness and baseRecipeId */
  applyVariant: (recipeId: string, variantId: string) => void;
  /** Back to the recipe the setup was built from, keeping the arm slot and the hand */
  resetToBaseRecipe: () => void;
  setSeam: (seam: SeamGripId) => void;
  setGripStyle: (gripStyle: GripStyleId) => void;
  toggleLefty: () => void;
  setCompareMode: (mode: CompareMode) => void;
  setTarget: (x: number, z: number) => void;
  setProfile: (patch: Partial<PitcherBaseProfile>) => void;
  setCameraView: (view: CameraView) => void;
  setReleaseCamAngle: (angle: ReleaseCameraAngle) => void;
  setReleaseTimeMs: (tMs: number) => void;
  setReleasePlaying: (playing: boolean) => void;
  setActiveTab: (tab: ControlTab) => void;
  toggleSlowMo: () => void;
  setDisableSswPreview: (disabled: boolean) => void;
  toggleSound: () => void;
  setSoundEnabled: (enabled: boolean) => void;
  toggleCommentary: () => void;
  setCommentaryEnabled: (enabled: boolean) => void;
  setShowMovementMap: (show: boolean) => void;
  setShowProfileSheet: (show: boolean) => void;
  setShowChallengeSheet: (show: boolean) => void;
  setShowCareerSheet: (show: boolean) => void;
  spendCareerPoint: (stat: CareerStatKey) => void;
  resetCareerStats: () => void;
  resetCareerAll: () => void;
  clearCareerToast: () => void;
  setDragging: (dragging: boolean) => void;
  /** The drag was taken away from the finger (a scroll, a call): the setup it started from comes back */
  cancelDrag: () => void;
  /** Puts the ordinary read-out back at once */
  endMoveReadout: () => void;
  throwCurrentPitch: (saveToHistory?: boolean) => void;
  /** この球を基準に: pins the pitch on hand; `unpin` compares with the recipe again */
  pinCurrent: () => void;
  unpin: () => void;
  clearHistory: () => void;
  setBullpenAimMode: (mode: CompareMode) => void;
  setBullpenScatter: (on: boolean) => void;
  /** 投げる: starts the delivery when aiming or showing a result; the ball leaves the hand at the end of it by itself */
  throwBullpen: () => void;
  /** The ball leaves the hand: called by the clock at the end of the delivery */
  bullpenLaunch: () => void;
  /** Back to aiming at once (the result is skipped) */
  bullpenReady: () => void;
  clearBullpenThrows: () => void;
  /** 投げる / 打つ. Whatever is under way is called off. */
  setBullpenRole: (role: BullpenRole) => void;
  /** Enters the bullpen directly on either side (投げる or 打つ) in one atomic transition. */
  enterBullpen: (role: BullpenRole) => void;
  setBattingPitchMode: (mode: BattingPitchMode) => void;
  setBattingCourseRandom: (on: boolean) => void;
  setBattingStyle: (style: SwingStyle) => void;
  /**
   * Aiming again while a result is up cuts it short: the batter is ready, his cursor back in the middle. False while the
   * result is too fresh for that; true whenever the cursor is free to move.
   */
  battingReaim: () => boolean;
  /** Moves the meet cursor, at any time before the swing */
  setBattingCursor: (x: number, z: number) => void;
  /** 投球: the pitcher starts his delivery. `seed` makes the pitch and its course repeatable */
  startBattingPitch: (seed?: number) => void;
  /** The ball leaves the hand: called by the clock at the end of the delivery */
  battingLaunch: () => void;
  /**
   * スイング: once per pitch, while the ball is in the air. `at` = bullpenClock() when the finger left the glass, which
   * is a little before a busy page hears of it.
   */
  triggerBattingSwing: (at?: number) => void;
  /** 素振り: practice swing when lifting the finger while waiting or during windup (never affects stats or live pitch). */
  triggerPracticeSwing: (at?: number) => void;
  /** The space bar in batting practice: the next pitch, or the swing at the one in the air */
  battingAction: () => void;
  resetBattingStats: () => void;
  /** 自動投球 ON / OFF. Off, the batter asks for every pitch with 次の球 (or the space bar). */
  setBattingAutoPitch: (on: boolean) => void;
  setBattingMatchMode: (mode: BattingMatchMode) => void;
  restartDuel: () => void;
  addCurrentPitchToArsenal: () => void;
  removeArsenalPitch: (index: number) => void;
  updateArsenalMeta: (patch: Partial<Pick<ChallengeArsenal, 'name' | 'format'>>) => void;
  resetMyArsenal: () => void;
  startChallengeDuel: (arsenal: ChallengeArsenal, fromIncoming?: boolean) => void;
  receiveIncomingChallenge: (arsenal: ChallengeArsenal) => void;
  dismissIncomingChallenge: () => void;
  exitChallengeToFree: () => void;
  setMenuOpen: (open: boolean) => void;
  setTuneOpen: (open: boolean) => void;
  setPageHidden: (hidden: boolean) => void;
}

const NO_AB_STATS: Record<AbSide, BattingStats> = { A: NO_STATS, B: NO_STATS };

/** Nothing pitched yet. */
const NO_PITCH = { battingPitch: null, battingAb: null, battingSwing: null, battingPracticeSwing: null, battingLast: null };

const initialInput: PitcherInput = {
  ...PITCH_RECIPES[0].input,
  lefty: false,
};

function computeResult(
  input: PitcherInput,
  profile: PitcherBaseProfile,
  compareMode: CompareMode,
  targetX: number,
  targetZ: number,
  disableSsw: boolean,
): PitchSimulationResult {
  return simulateBreakingPitch({
    input,
    profile,
    compareMode,
    targetX,
    targetZ,
    disableSsw,
  });
}

const ARSENAL_STORAGE_KEY = 'pitching-lab:arsenal:v1';
const CAREER_STORAGE_KEY = 'pitching-lab:career:v1';

function loadMyArsenal(): ChallengeArsenal {
  try {
    if (typeof localStorage === 'undefined') return defaultArsenal();
    const raw = localStorage.getItem(ARSENAL_STORAGE_KEY);
    if (!raw) return defaultArsenal();
    return sanitizeChallenge(JSON.parse(raw)) ?? defaultArsenal();
  } catch {
    return defaultArsenal();
  }
}

function saveMyArsenal(arsenal: ChallengeArsenal) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(ARSENAL_STORAGE_KEY, JSON.stringify(arsenal));
  } catch {
    // ignore storage quota / private-browsing failures
  }
}

function loadCareer(): CareerState {
  try {
    if (typeof localStorage === 'undefined') return createCareerState();
    const raw = localStorage.getItem(CAREER_STORAGE_KEY);
    if (!raw) return createCareerState();
    return sanitizeCareerState(JSON.parse(raw));
  } catch {
    return createCareerState();
  }
}

function saveCareer(career: CareerState) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(CAREER_STORAGE_KEY, JSON.stringify(career));
  } catch {
    // ignore storage quota / private-browsing failures
  }
}

/** Whether a pitch started now goes where the batter is not told. */
const hidesCourse = (s: Pick<PitchStoreState, 'battingPitchMode' | 'battingCourseRandom'>): boolean =>
  s.battingPitchMode === 'random' || s.battingPitchMode === 'challenge' || s.battingCourseRandom;

/** Launch rule of the view on screen. At bat, the pitcher always hits his spot. */
const launchMode = (s: Pick<PitchStoreState, 'cameraView' | 'compareMode' | 'bullpenAimMode' | 'bullpenRole'>): CompareMode =>
  s.cameraView !== 'bullpen' ? s.compareMode : s.bullpenRole === 'bat' ? 'aim_zone' : s.bullpenAimMode;

/** The current pitch, computed again after something around it has changed. */
const recompute = (s: PitchStoreState): PitchSimulationResult =>
  computeResult(s.input, s.profile, launchMode(s), s.targetX, s.targetZ, s.disableSswPreview);

/**
 * Where the replay stands after another pitch is chosen. Running: the one-take shot starts over from the layback.
 * Paused: the inspected moment stays, and a pitch held in the mitt stays in the mitt whatever its flight time.
 */
function retime(
  s: Pick<PitchStoreState, 'releasePlaying' | 'releaseTimeMs' | 'currentResult'>,
  next: PitchSimulationResult,
): { releaseTimeMs: number } {
  if (s.releasePlaying) return { releaseTimeMs: T_MIN };
  const caught = s.releaseTimeMs >= s.currentResult.flightTimeMs;
  return { releaseTimeMs: caught ? next.flightTimeMs : quantizeMs(s.releaseTimeMs, next.flightTimeMs) };
}

const initialResult = computeResult(
  initialInput,
  DEFAULT_PROFILE,
  'same_launch',
  0,
  0.78,
  false,
);

export const usePitchStore = create<PitchStoreState>((set, get) => ({
  input: initialInput,
  profile: DEFAULT_PROFILE,
  compareMode: 'same_launch',
  targetX: 0,
  targetZ: 0.78,
  cameraView: 'release',
  releaseCamAngle: 'behind',
  releaseTimeMs: 0.0,
  releasePlaying: true,
  activeTab: 'grip',
  slowMo: false,
  disableSswPreview: false,
  soundEnabled: true,
  commentaryEnabled: true,
  showMovementMap: false,
  showProfileSheet: false,
  showChallengeSheet: false,
  showCareerSheet: false,
  career: loadCareer(),
  careerToast: null,
  lastDuelGrant: null,

  currentResult: initialResult,
  pinnedInput: null,
  pinnedRecipeId: PITCH_RECIPES[0].id,
  history: [initialResult],
  throwId: 1,
  isDragging: false,
  dragFrom: null,
  dragTrail: [],
  moveReadout: false,

  bullpenAimMode: 'aim_zone',
  bullpenScatter: false,
  bullpenThrows: [],
  parkedTarget: TARGET_HOME,
  baseRecipeId: PITCH_RECIPES[0].id,
  bullpenPhase: 'aim',
  bullpenWindupAt: 0,
  bullpenLaunchAt: 0,
  bullpenLock: null,

  bullpenRole: 'pitch',
  battingPitchMode: 'fixed',
  battingCourseRandom: true,
  battingCursor: TARGET_HOME,
  battingStyle: 'power',
  ...NO_PITCH,
  battingArriveAt: 0,
  battingSecret: false,
  battingStats: NO_STATS,
  battingAb: null,
  abStats: NO_AB_STATS,
  abKey: '',
  battingCount: 0,
  battingResultAt: 0,
  battingAutoPitch: true,
  battingAutoAt: 0,
  battingMatchMode: 'free',
  duelState: null,
  duelPrevPitch: null,
  challengePrevIndex: null,
  myArsenal: loadMyArsenal(),
  activeChallenge: null,
  incomingChallenge: null,
  menuOpen: false,
  tuneOpen: false,
  pageHidden: false,

  setInputPartial: (patch, triggerThrow = false) => {
    const s = get();
    const nextInput = mergeInput(s.input, patch);
    // a hand that lands exactly on another recipe has built that pitch: compare with it from now on
    const baseRecipeId = differsFromRecipe(nextInput, s.baseRecipeId) ? matchingRecipeId(nextInput) ?? s.baseRecipeId : s.baseRecipeId;
    const nextRes = computeResult(
      nextInput,
      s.profile,
      launchMode(s),
      s.targetX,
      s.targetZ,
      s.disableSswPreview,
    );

    set({
      input: nextInput,
      currentResult: nextRes,
      baseRecipeId,
      ...(s.isDragging ? { dragTrail: [...s.dragTrail, [nextRes.hbCm, nextRes.ivbCm] as [number, number]].slice(-TRAIL_MAX) } : {}),
      // in the bullpen a new setup waits for the throw button
      ...(triggerThrow && s.cameraView !== 'bullpen'
        ? {
            throwId: s.throwId + 1,
            history: [nextRes, ...s.history].slice(0, 24),
            ...retime(s, nextRes),
          }
        : s.releasePlaying
          ? {}
          : retime(s, nextRes)),
    });
  },

  applyRecipe: (recipeId) => {
    const recipe = PITCH_RECIPES.find((r) => r.id === recipeId);
    if (!recipe) return;
    const s = get();
    const nextInput: PitcherInput = {
      ...recipe.input,
      alpha: s.input.alpha, // the pitcher keeps the arm slot and the throwing hand
      lefty: s.input.lefty,
    };
    const nextRes = computeResult(
      nextInput,
      s.profile,
      launchMode(s),
      s.targetX,
      s.targetZ,
      s.disableSswPreview,
    );
    set({
      input: nextInput,
      currentResult: nextRes,
      baseRecipeId: recipe.id,
      ...(s.cameraView === 'bullpen'
        ? {}
        : { throwId: s.throwId + 1, history: [nextRes, ...s.history].slice(0, 24) }),
      ...retime(s, nextRes),
    });
  },

  applyVariant: (recipeId, variantId) => {
    const variant = variantsForRecipe(recipeId).find((v) => v.id === variantId);
    if (!variant) return;
    const s = get();
    const nextInput: PitcherInput = {
      ...variant.input,
      alpha: s.input.alpha,
      lefty: s.input.lefty,
    };
    const nextRes = computeResult(
      nextInput,
      s.profile,
      launchMode(s),
      s.targetX,
      s.targetZ,
      s.disableSswPreview,
    );
    const inLab = s.cameraView !== 'bullpen';
    if (inLab) clearTimeout(readTimer);
    set({
      input: nextInput,
      currentResult: nextRes,
      baseRecipeId: recipeId,
      ...(inLab
        ? {
            throwId: s.throwId + 1,
            history: [nextRes, ...s.history].slice(0, 24),
            moveReadout: true,
          }
        : {}),
      ...retime(s, nextRes),
    });
    if (inLab) {
      readTimer = setTimeout(() => set({ moveReadout: false }), READ_HOLD_MS);
    }
  },

  resetToBaseRecipe: () => {
    const s = get();
    if (differsFromRecipe(s.input, s.baseRecipeId)) s.applyRecipe(s.baseRecipeId);
  },

  setSeam: (seam) => {
    get().setInputPartial({ seam }, true);
  },

  setGripStyle: (gripStyle) => {
    get().setInputPartial({ gripStyle }, true);
  },

  toggleLefty: () => {
    const s = get();
    const nextLefty = !s.input.lefty;
    const nextInput = { ...s.input, lefty: nextLefty };
    const nextRes = computeResult(
      nextInput,
      s.profile,
      launchMode(s),
      s.targetX,
      s.targetZ,
      s.disableSswPreview,
    );
    set({
      input: nextInput,
      currentResult: nextRes,
      throwId: s.throwId + 1,
      ...retime(s, nextRes),
    });
  },

  setCompareMode: (mode) => {
    const s = get();
    const nextRes = computeResult(
      s.input,
      s.profile,
      launchMode({ ...s, compareMode: mode }),
      s.targetX,
      s.targetZ,
      s.disableSswPreview,
    );
    set({
      compareMode: mode,
      currentResult: nextRes,
      throwId: s.throwId + 1,
      ...retime(s, nextRes),
    });
  },

  setTarget: (x, z) => {
    const s = get();
    const bullpen = s.cameraView === 'bullpen';
    // the course is locked once the delivery starts; aiming again cuts a result short
    // (nor while a ball that was hit is still in play: it is told first)
    if (bullpen && (s.bullpenPhase === 'delivery' || s.bullpenPhase === 'play')) return;
    if (bullpen && s.bullpenPhase === 'result') s.bullpenReady();
    const limits = bullpen ? TARGET_BOUNDS : TARGET_LIMITS;
    const targetX = bounded(x, limits.x, s.targetX);
    const targetZ = bounded(z, limits.z, s.targetZ);
    const nextRes = computeResult(
      s.input,
      s.profile,
      launchMode(s),
      targetX,
      targetZ,
      s.disableSswPreview,
    );
    set({ targetX, targetZ, currentResult: nextRes, ...(s.releasePlaying ? {} : retime(s, nextRes)) });
  },

  setProfile: (patch) => {
    const s = get();
    const nextProfile = mergeProfile(s.profile, patch);
    const nextRes = computeResult(
      s.input,
      nextProfile,
      launchMode(s),
      s.targetX,
      s.targetZ,
      s.disableSswPreview,
    );
    set({ profile: nextProfile, currentResult: nextRes, ...(s.releasePlaying ? {} : retime(s, nextRes)) });
  },

  setCameraView: (cameraView) => {
    const s = get();
    if ((cameraView === 'bullpen') === (s.cameraView === 'bullpen')) {
      set({ cameraView });
      return;
    }
    const [targetX, targetZ] = s.parkedTarget;
    const parkedTarget: [number, number] = [s.targetX, s.targetZ];
    // a delivery under way is called off with the view
    cancelBullpenTimer();
    const next = {
      cameraView, targetX, targetZ, parkedTarget, isDragging: false, moveReadout: false,
      bullpenPhase: 'aim' as const, bullpenLock: null, battingCursor: TARGET_HOME, ...NO_PITCH,
    };
    const nextRes = recompute({ ...s, ...next });
    set({ ...next, currentResult: nextRes, ...(s.releasePlaying ? {} : retime(s, nextRes)) });
    syncAutoPitch(BATTING_FIRST_MS);
  },
  setReleaseCamAngle: (releaseCamAngle) => set({ releaseCamAngle }),
  setReleaseTimeMs: (releaseTimeMs) =>
    set((s) => (Number.isFinite(releaseTimeMs)
      ? { releaseTimeMs: quantizeMs(releaseTimeMs, s.currentResult.flightTimeMs) }
      : {})),
  // pressing play on a caught ball starts the next replay at once
  setReleasePlaying: (releasePlaying) =>
    set((s) => ({
      releasePlaying,
      ...(releasePlaying && !s.releasePlaying && s.releaseTimeMs >= s.currentResult.flightTimeMs
        ? { releaseTimeMs: T_MIN }
        : {}),
    })),
  // a control that disappears under the finger never gets its pointerup
  setActiveTab: (activeTab) => set({ activeTab, isDragging: false, moveReadout: false }),
  toggleSlowMo: () => set((s) => ({ slowMo: !s.slowMo, throwId: s.throwId + 1 })),

  setDisableSswPreview: (disableSswPreview) => {
    const s = get();
    if (s.disableSswPreview === disableSswPreview) return;
    const nextRes = computeResult(
      s.input,
      s.profile,
      launchMode(s),
      s.targetX,
      s.targetZ,
      disableSswPreview,
    );
    set({ disableSswPreview, currentResult: nextRes, ...(s.releasePlaying ? {} : retime(s, nextRes)) });
  },

  toggleSound: () => set((s) => ({ soundEnabled: !s.soundEnabled })),
  setSoundEnabled: (soundEnabled) => set({ soundEnabled }),
  toggleCommentary: () => set((s) => ({ commentaryEnabled: !s.commentaryEnabled })),
  setCommentaryEnabled: (commentaryEnabled) => set({ commentaryEnabled }),
  setShowMovementMap: (showMovementMap) => pausing(() => set({ showMovementMap })),
  setShowProfileSheet: (showProfileSheet) => pausing(() => set({ showProfileSheet })),
  setShowChallengeSheet: (showChallengeSheet) => pausing(() => set({ showChallengeSheet })),
  setShowCareerSheet: (showCareerSheet) => pausing(() => set({ showCareerSheet })),
  spendCareerPoint: (stat) => {
    const s = get();
    const next = spendCareerPointPure(s.career, stat);
    if (next === s.career) return;
    saveCareer(next);
    set({ career: next });
  },
  resetCareerStats: () => {
    const s = get();
    const next = resetCareerStatsPure(s.career);
    if (next === s.career) return;
    saveCareer(next);
    set({ career: next });
  },
  resetCareerAll: () => {
    cancelCareerToastTimer();
    const next = createCareerState();
    saveCareer(next);
    set({ career: next, careerToast: null, lastDuelGrant: null });
  },
  clearCareerToast: () => {
    cancelCareerToastTimer();
    set({ careerToast: null });
  },
  setDragging: (isDragging) => {
    const s = get();
    if (isDragging === s.isDragging) return;
    clearTimeout(readTimer);
    if (isDragging) {
      set({
        isDragging, moveReadout: true,
        dragFrom: { input: s.input, baseRecipeId: s.baseRecipeId, result: s.currentResult },
        dragTrail: [[s.currentResult.hbCm, s.currentResult.ivbCm]],
      });
      return;
    }
    set({ isDragging });
    readTimer = setTimeout(() => set({ moveReadout: false }), READ_HOLD_MS);
  },

  cancelDrag: () => {
    const s = get();
    if (!s.isDragging || !s.dragFrom) return;
    clearTimeout(readTimer);
    const { input, baseRecipeId } = s.dragFrom;
    const nextRes = recompute({ ...s, input });
    set({
      input, baseRecipeId, currentResult: nextRes, isDragging: false, moveReadout: false,
      ...(s.releasePlaying ? {} : retime(s, nextRes)),
    });
  },

  endMoveReadout: () => {
    clearTimeout(readTimer);
    if (get().moveReadout) set({ moveReadout: false });
  },

  throwCurrentPitch: (saveToHistory = true) => {
    const s = get();
    if (s.cameraView === 'bullpen') return; // letting go of a slider is not a throw there
    const nextRes = computeResult(
      s.input,
      s.profile,
      launchMode(s),
      s.targetX,
      s.targetZ,
      s.disableSswPreview,
    );
    set({
      currentResult: nextRes,
      throwId: s.throwId + 1,
      ...(s.cameraView === 'release' ? retime(s, nextRes) : {}),
      ...(saveToHistory ? { history: [nextRes, ...s.history].slice(0, 24) } : {}),
    });
  },

  pinCurrent: () => set((s) => ({ pinnedInput: s.input, pinnedRecipeId: s.baseRecipeId })),
  unpin: () => set({ pinnedInput: null }),

  // in the bullpen the pitch on hand has not been thrown yet: it is no part of the record
  clearHistory: () => set((s) => ({ history: s.cameraView === 'bullpen' ? [] : [s.currentResult] })),

  setBullpenAimMode: (bullpenAimMode) =>
    set((s) => ({ bullpenAimMode, currentResult: recompute({ ...s, bullpenAimMode }) })),
  setBullpenScatter: (bullpenScatter) => set({ bullpenScatter }),

  throwBullpen: () => {
    const s = get();
    if (s.cameraView !== 'bullpen' || s.bullpenRole !== 'pitch') return;
    if (s.bullpenPhase === 'delivery' || s.bullpenPhase === 'flight') return;
    set({ bullpenPhase: 'delivery', bullpenWindupAt: bullpenClock(), bullpenLock: lockOf(s) });
    schedule(WINDUP_MS, () => get().bullpenLaunch());
  },

  bullpenLaunch: () => {
    const s = get();
    const lock = s.bullpenLock;
    if (s.bullpenPhase !== 'delivery' || !lock || s.bullpenRole !== 'pitch') return;
    const mods = careerPitcherModifiers(s.career, { recipeId: lock.baseRecipeId, twoStrikes: false });
    const profile =
      mods.vmaxBonusKmh === 0 && mods.rpmBonus === 0
        ? lock.profile
        : { vmax: lock.profile.vmax + mods.vmaxBonusKmh, rpm0: lock.profile.rpm0 + mods.rpmBonus };
    const thrown = throwBullpenPitch({ ...lock, profile, scatterScale: mods.scatterScale, prev: s.bullpenThrows[0] });
    const prog = recordBullpenThrow(s.career, {
      recipeId: lock.baseRecipeId,
      isStrike: thrown.callJa === 'ストライク',
    });
    saveCareer(prog.state);
    const launchAt = s.bullpenWindupAt + WINDUP_MS;
    set({
      bullpenThrows: addThrow(s.bullpenThrows, thrown),
      history: [thrown.result, ...s.history].slice(0, 24),
      bullpenPhase: 'flight',
      bullpenLaunchAt: launchAt,
      bullpenLock: null,
      career: prog.state,
    });
    pushCareerToast(prog.grant);
    const caughtAt = launchAt + screenFlight(thrown.result.flightTimeMs) * 1000;
    schedule(caughtAt - bullpenClock(), () => {
      if (get().bullpenPhase !== 'flight') return;
      set({ bullpenPhase: 'result' });
      schedule(RESULT_HOLD_MS, () => {
        if (get().bullpenPhase === 'result') get().bullpenReady();
      });
    });
  },

  bullpenReady: () => {
    const { bullpenPhase, bullpenRole } = get();
    if (bullpenPhase === 'delivery') return;
    cancelBullpenTimer();
    set({
      bullpenPhase: 'aim',
      bullpenLock: null,
      battingSwing: null,
      ...(bullpenPhase !== 'aim' ? { battingPracticeSwing: null } : {}),
      // every pitch is met from the middle of the zone; a cursor moved while waiting for the next one stays
      ...(bullpenRole === 'bat' && bullpenPhase !== 'aim' ? { battingCursor: TARGET_HOME } : {}),
    });
    // ProSpi A: a breath (or a 素振り), and the pitcher throws the next one by himself
    if (bullpenRole === 'bat' && bullpenPhase !== 'aim') syncAutoPitch(BATTING_NEXT_MS);
  },

  clearBullpenThrows: () => {
    const s = get();
    if (s.bullpenPhase !== 'delivery') cancelBullpenTimer();
    set({ bullpenThrows: [], ...(s.bullpenPhase === 'delivery' ? {} : { bullpenPhase: 'aim' as const }) });
  },

  setBullpenRole: (bullpenRole) => {
    const s = get();
    if (bullpenRole === s.bullpenRole) return;
    cancelBullpenTimer();
    const next = { bullpenRole, bullpenPhase: 'aim' as const, bullpenLock: null, isDragging: false, moveReadout: false, battingCursor: TARGET_HOME, ...NO_PITCH };
    // the launch rule may change with the side
    const nextRes = recompute({ ...s, ...next });
    set({ ...next, currentResult: nextRes, ...(s.releasePlaying ? {} : retime(s, nextRes)) });
    syncAutoPitch(BATTING_FIRST_MS);
  },

  enterBullpen: (bullpenRole) => {
    const s = get();
    const inBullpen = s.cameraView === 'bullpen';
    if (inBullpen && s.bullpenRole === bullpenRole) return;
    cancelBullpenTimer();
    const [targetX, targetZ] = inBullpen ? [s.targetX, s.targetZ] : s.parkedTarget;
    const parkedTarget: [number, number] = inBullpen ? s.parkedTarget : [s.targetX, s.targetZ];
    const next = {
      cameraView: 'bullpen' as const,
      bullpenRole,
      targetX,
      targetZ,
      parkedTarget,
      isDragging: false, moveReadout: false,
      bullpenPhase: 'aim' as const,
      bullpenLock: null,
      battingCursor: TARGET_HOME,
      ...NO_PITCH,
    };
    const nextRes = recompute({ ...s, ...next });
    set({ ...next, currentResult: nextRes, ...(s.releasePlaying ? {} : retime(s, nextRes)) });
    // into the box: a beat to see the pitcher set and get the thumb ready, then the first pitch comes by itself
    syncAutoPitch(BATTING_FIRST_MS);
  },

  // the pitch under way was chosen before: a change counts from the next one on
  setBattingPitchMode: (battingPitchMode) => set({ battingPitchMode }),
  setBattingCourseRandom: (battingCourseRandom) => set({ battingCourseRandom }),

  setBattingStyle: (battingStyle) => set({ battingStyle }),

  battingReaim: () => {
    const s = get();
    if (s.duelState?.over || s.incomingChallenge !== null) return false;
    // the ball that was hit is still in play: the play is watched out, and told, before anything else
    if (s.bullpenRole === 'bat' && s.bullpenPhase === 'play') return false;
    if (s.bullpenRole !== 'bat' || s.bullpenPhase !== 'result') return true;
    if (bullpenClock() - s.battingResultAt < BATTING_GUARD_MS) return false;
    s.bullpenReady();
    return true;
  },

  setBattingCursor: (x, z) => {
    const { battingCursor: [cx, cz] } = get();
    const next: [number, number] = [bounded(x, TARGET_BOUNDS.x, cx), bounded(z, TARGET_BOUNDS.z, cz)];
    if (next[0] !== cx || next[1] !== cz) set({ battingCursor: next });
  },

  startBattingPitch: (seed = Math.floor(Math.random() * 2 ** 32)) => {
    const s = get();
    if (s.cameraView !== 'bullpen' || s.bullpenRole !== 'bat') return;
    if (s.duelState?.over || s.incomingChallenge !== null) return;
    if (s.bullpenPhase === 'delivery' || s.bullpenPhase === 'flight' || s.bullpenPhase === 'play') return;
    const now = bullpenClock();
    const setup = { ...lockOf(s), aimMode: 'aim_zone' as const, scatter: false, seed };
    const pair = s.battingPitchMode === 'ab' ? selectAbPair(s) : null;
    // the same seed always throws the same side; its own draw leaves the course untouched
    const ab: AbSide | null = pair && (new SeededRng(seed ^ AB_SALT).next() < 0.5 ? 'A' : 'B');
    let lock: BullpenLock;
    let nextChallengeIndex = s.challengePrevIndex;
    if (s.battingPitchMode === 'challenge') {
      const arsenal = s.activeChallenge ?? s.myArsenal;
      const duelForPick = s.duelState ?? createDuelState(arsenal.format);
      const picked = pickChallengePitch(arsenal, duelForPick, s.challengePrevIndex, new SeededRng(seed));
      nextChallengeIndex = picked.index;
      const challengerPerks = arsenal.creatorPerks ?? [];
      const challengerMods =
        challengerPerks.length > 0
          ? pitcherModifiersFrom(
              challengerPerks,
              { velocity: 0, spin: 0, command: 0 },
              { recipeId: picked.pitch.recipeId, twoStrikes: duelForPick.strikes === 2 },
            )
          : null;
      const challengeProfile =
        challengerMods && (challengerMods.vmaxBonusKmh !== 0 || challengerMods.rpmBonus !== 0)
          ? {
              vmax: arsenal.profile.vmax + challengerMods.vmaxBonusKmh,
              rpm0: arsenal.profile.rpm0 + challengerMods.rpmBonus,
            }
          : arsenal.profile;
      lock = {
        ...setup,
        input: picked.input,
        profile: challengeProfile,
        targetX: picked.targetX,
        targetZ: picked.targetZ,
        disableSsw: false,
        scatterScale: challengerMods?.scatterScale ?? 1,
        baseRecipeId: picked.pitch.recipeId,
      };
    } else if (s.battingPitchMode === 'random') {
      const { recipeId, input, targetX, targetZ } = pickRandomBattingPitch(seed, s.input);
      lock = { ...setup, input, targetX, targetZ, disableSsw: false, baseRecipeId: recipeId };
    } else if (s.battingCourseRandom) {
      const [targetX, targetZ] = pickBattingCourse(new SeededRng(seed), s.baseRecipeId);
      lock = { ...setup, targetX, targetZ };
    } else lock = setup;
    // both sides get the course drawn for the pitch on hand: where it goes gives nothing away
    if (pair && ab === 'A') lock = { ...lock, input: pair.A, baseRecipeId: s.pinnedInput ? s.pinnedRecipeId : s.baseRecipeId };
    const abKey = pair ? abPairKey(s, pair) : s.abKey;
    cancelAutoPitchTimer();
    set({
      battingAutoAt: 0,
      bullpenPhase: 'delivery',
      bullpenWindupAt: now,
      bullpenLock: lock,
      battingSecret: hidesCourse(s),
      ...NO_PITCH,
      battingAb: ab,
      challengePrevIndex: nextChallengeIndex,
      ...(abKey === s.abKey ? {} : { abKey, abStats: NO_AB_STATS }),
      // straight from the result: the cursor is still where the last pitch was met
      ...(s.bullpenPhase === 'result' ? { battingCursor: TARGET_HOME } : {}),
    });
    schedule(WINDUP_MS, () => get().battingLaunch());
  },

  battingLaunch: () => {
    const s = get();
    const lock = s.bullpenLock;
    if (s.bullpenPhase !== 'delivery' || !lock || s.bullpenRole !== 'bat') return;
    const pitch = throwBullpenPitch(lock);
    const bullpenLaunchAt = s.bullpenWindupAt + WINDUP_MS;
    const battingArriveAt = bullpenLaunchAt + battingFlight(pitch.result.flightTimeMs) * 1000;
    set({
      battingPitch: { ...pitch, n: s.battingCount + 1 },
      battingCount: s.battingCount + 1,
      bullpenPhase: 'flight',
      bullpenLaunchAt,
      battingArriveAt,
      bullpenLock: null,
    });
    schedule(battingArriveAt - bullpenClock(), settleBatting);
  },

  triggerBattingSwing: (liftedAt) => {
    const s = get();
    const pitch = s.battingPitch;
    if (s.bullpenRole !== 'bat' || s.bullpenPhase !== 'flight' || !pitch || s.battingSwing) return;
    const now = bullpenClock();
    const at = liftedAt !== undefined && Number.isFinite(liftedAt) ? Math.min(now, liftedAt) : now;
    // let go before the ball was out of the hand, or once it was past: no swing, however late the page heard of either
    if (at < s.bullpenLaunchAt || at >= s.battingArriveAt) return;
    const contactAt = at + SWING_LEAD_MS;
    const runnersOn = s.duelState ? s.duelState.bases.some(Boolean) : false;
    const batterBonus = careerBatterModifiers(s.career, { runnersOn });
    const result = evaluateSwing({
      cursor: s.battingCursor,
      ballAtSwing: [pitch.arrivalX, pitch.arrivalZ],
      timingDeltaMs: contactAt - s.battingArriveAt,
      batterLefty: pitch.result.input.lefty,
      style: s.battingStyle,
      pitchKmh: plateKmh(pitch.result),
      batterBonus,
    });
    set({
      battingSwing: { at, contactAt, cursor: s.battingCursor, style: s.battingStyle, result },
      battingPracticeSwing: null,
    });
    // a ball met goes into play when it meets the bat, a miss is told when both have crossed the plate
    const over = result.contact ? s.battingArriveAt : Math.max(contactAt, s.battingArriveAt);
    schedule(over - now, settleBatting);
  },

  triggerPracticeSwing: (liftedAt) => {
    const s = get();
    if (s.cameraView !== 'bullpen' || s.bullpenRole !== 'bat') return;
    if (s.duelState?.over || s.incomingChallenge !== null) return;
    if (s.bullpenPhase === 'flight' || s.bullpenPhase === 'play') return;
    const now = bullpenClock();
    if (s.bullpenPhase === 'result' && now - s.battingResultAt < BATTING_GUARD_MS) return;
    const at = liftedAt !== undefined && Number.isFinite(liftedAt) ? Math.min(now, liftedAt) : now;
    set({ battingPracticeSwing: { at, cursor: [...s.battingCursor] } });
  },

  battingAction: () => {
    const s = get();
    if (s.duelState?.over || s.incomingChallenge !== null) return;
    if (s.bullpenPhase === 'flight') s.triggerBattingSwing();
    // the ball that was hit is watched out
    else if (s.bullpenPhase === 'play') return;
    else if (s.bullpenPhase !== 'result' || bullpenClock() - s.battingResultAt >= BATTING_GUARD_MS) s.startBattingPitch();
  },

  resetBattingStats: () => {
    // the pitch under way still counts, as the first of the new session
    const { bullpenPhase: phase, battingMatchMode } = get();
    set({
      battingStats: NO_STATS,
      abStats: NO_AB_STATS,
      battingCount: phase === 'flight' || phase === 'play' ? 1 : 0,
      ...(phase === 'aim' ? { battingLast: null } : {}),
      ...(battingMatchMode !== 'free'
        ? { duelState: createDuelState(battingMatchMode), duelPrevPitch: null, challengePrevIndex: null, lastDuelGrant: null }
        : {}),
    });
  },

  setBattingAutoPitch: (battingAutoPitch) => {
    if (battingAutoPitch === get().battingAutoPitch) return;
    set({ battingAutoPitch });
    syncAutoPitch(BATTING_RESUME_MS);
  },

  setBattingMatchMode: (battingMatchMode) => {
    const s = get();
    cancelBullpenTimer();
    cancelAutoPitch();
    set({
      battingMatchMode,
      duelState: battingMatchMode === 'free' ? null : createDuelState(battingMatchMode),
      duelPrevPitch: null,
      challengePrevIndex: null,
      lastDuelGrant: null,
      bullpenPhase: 'aim',
      bullpenLock: null,
      battingCursor: TARGET_HOME,
      ...NO_PITCH,
    });
    if (s.cameraView === 'bullpen' && s.bullpenRole === 'bat') syncAutoPitch(BATTING_FIRST_MS);
  },

  restartDuel: () => {
    const s = get();
    const format: DuelFormat = s.battingMatchMode === 'free' ? (s.activeChallenge?.format ?? 'inning') : s.battingMatchMode;
    cancelBullpenTimer();
    cancelAutoPitch();
    set({
      battingMatchMode: format,
      duelState: createDuelState(format),
      duelPrevPitch: null,
      challengePrevIndex: null,
      lastDuelGrant: null,
      bullpenPhase: 'aim',
      bullpenLock: null,
      battingCursor: TARGET_HOME,
      ...NO_PITCH,
    });
    syncAutoPitch(BATTING_FIRST_MS);
  },

  addCurrentPitchToArsenal: () => {
    const s = get();
    if (s.myArsenal.pitches.length >= ARSENAL_MAX) return;
    const { lefty: _, ...inputNoLefty } = s.input;
    const nextPitch: ArsenalPitch = {
      recipeId: s.baseRecipeId,
      labelJa: s.currentResult.pitchLabelJa,
      input: inputNoLefty,
    };
    const nextArsenal: ChallengeArsenal = {
      ...s.myArsenal,
      lefty: s.input.lefty,
      profile: { ...s.profile },
      pitches: [...s.myArsenal.pitches, nextPitch],
    };
    saveMyArsenal(nextArsenal);
    set({ myArsenal: nextArsenal });
  },

  removeArsenalPitch: (index) => {
    const s = get();
    if (s.myArsenal.pitches.length <= ARSENAL_MIN) return;
    if (index < 0 || index >= s.myArsenal.pitches.length) return;
    const nextPitches = s.myArsenal.pitches.filter((_, i) => i !== index);
    const nextArsenal: ChallengeArsenal = { ...s.myArsenal, pitches: nextPitches };
    saveMyArsenal(nextArsenal);
    set({ myArsenal: nextArsenal });
  },

  updateArsenalMeta: (patch) => {
    const s = get();
    const nextName = patch.name !== undefined ? patch.name.slice(0, CHALLENGE_NAME_MAX) : s.myArsenal.name;
    const nextFormat = patch.format ?? s.myArsenal.format;
    const nextArsenal: ChallengeArsenal = {
      ...s.myArsenal,
      name: nextName,
      format: nextFormat,
      lefty: s.input.lefty,
      profile: { ...s.profile },
    };
    saveMyArsenal(nextArsenal);
    set({ myArsenal: nextArsenal });
  },

  resetMyArsenal: () => {
    const s = get();
    const nextArsenal = defaultArsenal(s.profile, s.input.lefty);
    saveMyArsenal(nextArsenal);
    set({ myArsenal: nextArsenal });
  },

  startChallengeDuel: (arsenal, _fromIncoming = false) => {
    const s = get();
    const inBullpen = s.cameraView === 'bullpen';
    cancelBullpenTimer();
    cancelAutoPitch();
    const [targetX, targetZ] = inBullpen ? [s.targetX, s.targetZ] : s.parkedTarget;
    const parkedTarget: [number, number] = inBullpen ? s.parkedTarget : [s.targetX, s.targetZ];
    const next = {
      cameraView: 'bullpen' as const,
      bullpenRole: 'bat' as const,
      targetX,
      targetZ,
      parkedTarget,
      isDragging: false,
      moveReadout: false,
      bullpenPhase: 'aim' as const,
      bullpenLock: null,
      battingCursor: TARGET_HOME,
      ...NO_PITCH,
      battingPitchMode: 'challenge' as const,
      battingMatchMode: arsenal.format,
      duelState: createDuelState(arsenal.format),
      duelPrevPitch: null,
      challengePrevIndex: null,
      lastDuelGrant: null,
      activeChallenge: arsenal,
      incomingChallenge: null,
      showChallengeSheet: false,
      menuOpen: false,
    };
    const nextRes = recompute({ ...s, ...next });
    set({ ...next, currentResult: nextRes, ...(s.releasePlaying ? {} : retime(s, nextRes)) });
    syncAutoPitch(BATTING_FIRST_MS);
  },

  receiveIncomingChallenge: (arsenal) => {
    const s = get();
    const inBullpen = s.cameraView === 'bullpen';
    cancelBullpenTimer();
    cancelAutoPitch();
    const [targetX, targetZ] = inBullpen ? [s.targetX, s.targetZ] : s.parkedTarget;
    const parkedTarget: [number, number] = inBullpen ? s.parkedTarget : [s.targetX, s.targetZ];
    const next = {
      cameraView: 'bullpen' as const,
      bullpenRole: 'bat' as const,
      targetX,
      targetZ,
      parkedTarget,
      isDragging: false,
      moveReadout: false,
      bullpenPhase: 'aim' as const,
      bullpenLock: null,
      battingCursor: TARGET_HOME,
      ...NO_PITCH,
      lastDuelGrant: null,
      activeChallenge: arsenal,
      incomingChallenge: arsenal,
      showChallengeSheet: false,
      menuOpen: false,
    };
    const nextRes = recompute({ ...s, ...next });
    set({ ...next, currentResult: nextRes, ...(s.releasePlaying ? {} : retime(s, nextRes)) });
  },

  dismissIncomingChallenge: () => {
    const s = get();
    set({
      incomingChallenge: null,
      activeChallenge: null,
      battingPitchMode: s.battingPitchMode === 'challenge' ? 'fixed' : s.battingPitchMode,
      battingMatchMode: 'free',
      duelState: null,
      duelPrevPitch: null,
      challengePrevIndex: null,
      lastDuelGrant: null,
    });
    syncAutoPitch(BATTING_FIRST_MS);
  },

  exitChallengeToFree: () => {
    const s = get();
    cancelBullpenTimer();
    cancelAutoPitch();
    set({
      battingMatchMode: 'free',
      duelState: null,
      duelPrevPitch: null,
      challengePrevIndex: null,
      lastDuelGrant: null,
      activeChallenge: null,
      incomingChallenge: null,
      battingPitchMode: s.battingPitchMode === 'challenge' ? 'fixed' : s.battingPitchMode,
      bullpenPhase: 'aim',
      bullpenLock: null,
      battingCursor: TARGET_HOME,
      ...NO_PITCH,
    });
    syncAutoPitch(BATTING_FIRST_MS);
  },
  // a control that disappears under the finger never gets its pointerup
  setMenuOpen: (menuOpen) => pausing(() => set({ menuOpen, isDragging: false, moveReadout: false })),
  setTuneOpen: (tuneOpen) => set({ tuneOpen, isDragging: false, moveReadout: false }),
  setPageHidden: (pageHidden) => pausing(() => set({ pageHidden })),
}));

/** Something is over the view, or the page is out of sight: the pitcher must not throw by himself meanwhile. */
const autoPaused = (s: PitchStoreState): boolean =>
  s.menuOpen || s.showMovementMap || s.showProfileSheet || s.showChallengeSheet || s.showCareerSheet || s.incomingChallenge !== null || s.pageHidden;

function pushCareerToast(grant: CareerGrant) {
  if (grant.xpGained <= 0 && !grant.leveledUp && grant.newPerks.length === 0 && grant.completedMissions.length === 0) return;
  const id = ++careerToastSeq;
  usePitchStore.setState({
    careerToast: {
      id,
      xp: grant.xpGained,
      leveledUp: grant.leveledUp,
      level: grant.newLevel,
      newPerks: grant.newPerks,
      missions: grant.completedMissions,
    },
  });
  cancelCareerToastTimer();
  careerToastTimer = setTimeout(() => {
    careerToastTimer = undefined;
    if (usePitchStore.getState().careerToast?.id === id) {
      usePitchStore.setState({ careerToast: null });
    }
  }, CAREER_TOAST_MS);
}

/** Whether the pitcher may throw by himself now. */
const autoReady = (s: PitchStoreState): boolean =>
  s.cameraView === 'bullpen' && s.bullpenRole === 'bat' && s.battingAutoPitch && s.bullpenPhase === 'aim'
  && !s.duelState?.over && !autoPaused(s);

/** Stops the pitch the pitcher was about to throw by himself. */
function cancelAutoPitch() {
  cancelAutoPitchTimer();
  if (usePitchStore.getState().battingAutoAt !== 0) usePitchStore.setState({ battingAutoAt: 0 });
}

/** The pitcher throws by himself in `ms` if he may, and does not if he may not. */
function syncAutoPitch(ms: number) {
  cancelAutoPitchTimer();
  const s = usePitchStore.getState();
  if (!autoReady(s)) {
    if (s.battingAutoAt !== 0) usePitchStore.setState({ battingAutoAt: 0 });
    return;
  }
  usePitchStore.setState({ battingAutoAt: bullpenClock() + ms });
  autoTimer = setTimeout(() => {
    autoTimer = undefined;
    const st = usePitchStore.getState();
    if (st.battingAutoAt !== 0) usePitchStore.setState({ battingAutoAt: 0 });
    if (autoReady(st)) st.startBattingPitch();
  }, Math.max(0, ms));
}

/** Runs a change that may open or close something over the view: pauses the pitcher, or lets him go on a beat later. */
function pausing(change: () => void) {
  const was = autoPaused(usePitchStore.getState());
  change();
  const now = autoPaused(usePitchStore.getState());
  if (now) cancelAutoPitch();
  else if (was) syncAutoPitch(BATTING_RESUME_MS);
}

/**
 * The pitch at bat has reached the plate. A miss, or a pitch taken, is over at the mitt and told at once. A ball that
 * was hit goes into play with nothing told (no call, no count, no pitch named) until the play has decided itself.
 */
function settleBatting() {
  const s = usePitchStore.getState();
  if (s.bullpenRole !== 'bat' || s.bullpenPhase !== 'flight' || !s.battingPitch) return;
  const swing = s.battingSwing;
  if (swing?.result.contact) {
    usePitchStore.setState({ bullpenPhase: 'play', battingPracticeSwing: null });
    schedule(battedRevealMs(swing.result), revealBatting);
    return;
  }
  tellBatting();
}

/** The ball that was hit has been caught, thrown out, put over the fence or brought back in: now it is told. */
function revealBatting() {
  const s = usePitchStore.getState();
  if (s.bullpenRole !== 'bat' || s.bullpenPhase !== 'play') return;
  tellBatting();
}

/** Tells what the pitch at bat was and what became of it, and holds it up for a moment before the next one. */
function tellBatting() {
  const s = usePitchStore.getState();
  const pitch = s.battingPitch;
  if (!pitch) return;
  const swing = s.battingSwing;
  const result = swing ? swing.result : evaluateTake(pitch.result);

  let nextDuel: DuelState | null = s.duelState;
  let duelPatch: Partial<PitchStoreState> = {};
  if (s.duelState && !s.duelState.over) {
    let tunnelDecisionCm: number | null = null;
    if (s.duelPrevPitch) {
      const a = sampleAtY(pitch.result.trajectory, Y_DECISION).p;
      const b = sampleAtY(s.duelPrevPitch.trajectory, Y_DECISION).p;
      tunnelDecisionCm = Math.hypot(a[0] - b[0], a[2] - b[2]) * 100;
    }
    const sswCm = Math.hypot(pitch.result.hbSswCm, pitch.result.ivbSswCm);
    const missCm = result.missX !== null && result.missZ !== null
      ? Math.hypot(result.missX, result.missZ) * 100
      : null;
    nextDuel = advanceDuel(s.duelState, result.outcome, {
      pitchLabelJa: pitch.result.pitchLabelJa,
      recipeId: pitch.baseRecipeId,
      kmh: pitch.result.release.kmh,
      rpm: pitch.result.release.rpm,
      hbCm: pitch.result.hbCm,
      ivbCm: pitch.result.ivbCm,
      sswCm,
      tunnelDecisionCm,
      swung: swing !== null,
      timingDeltaMs: result.timingDeltaMs,
      missCm,
      outcome: result.outcome,
    });
    duelPatch = { duelState: nextDuel, duelPrevPitch: pitch.result };
  }

  const prevDuel = s.duelState;
  const inDuel = prevDuel !== null && !prevDuel.over;
  const runsScored = nextDuel && prevDuel ? Math.max(0, nextDuel.runs - prevDuel.runs) : 0;
  const duelStrikeout = nextDuel !== null && prevDuel !== null && nextDuel.strikeouts > prevDuel.strikeouts;
  const decidingHit = nextDuel !== null && nextDuel.over && isHit(result.outcome);
  const afterPlay = recordBattingPlay(s.career, {
    outcome: result.outcome,
    sweet: result.contact?.sweet ?? false,
    inDuel,
    runsScored,
    duelStrikeout,
    decidingHit,
  });
  let nextCareer = afterPlay.state;
  let totalGrant = afterPlay.grant;
  let duelGrantPatch: Partial<PitchStoreState> = {};
  if (nextDuel && prevDuel && !prevDuel.over && nextDuel.over) {
    const afterDuel = recordDuelFinished(nextCareer, nextDuel);
    nextCareer = afterDuel.state;
    totalGrant = mergeCareerGrants(afterPlay.grant, afterDuel.grant);
    duelGrantPatch = { lastDuelGrant: totalGrant };
  }
  saveCareer(nextCareer);

  usePitchStore.setState({
    bullpenPhase: 'result',
    battingResultAt: bullpenClock(),
    battingPracticeSwing: null,
    battingLast: { n: s.battingCount, pitch, swing, result, ab: s.battingAb },
    battingStats: addToStats(s.battingStats, result.outcome),
    ...(s.battingAb ? { abStats: { ...s.abStats, [s.battingAb]: addToStats(s.abStats[s.battingAb], result.outcome) } } : {}),
    career: nextCareer,
    ...duelPatch,
    ...duelGrantPatch,
  });
  pushCareerToast(totalGrant);
  if (nextDuel?.over) cancelAutoPitch();
  // whatever of the play is still to be seen after it was told is seen out too
  const tail = Math.max(0, battedShowMs(result) - battedRevealMs(result));
  schedule(BATTING_HOLD_MS + tail, () => {
    if (usePitchStore.getState().bullpenPhase === 'result') usePitchStore.getState().bullpenReady();
  });
}

/** The bullpen pitch as set up right now: what a delivery started now would throw. */
function lockOf(s: PitchStoreState): BullpenLock {
  return {
    input: s.input,
    profile: s.profile,
    aimMode: s.bullpenAimMode,
    targetX: s.targetX,
    targetZ: s.targetZ,
    disableSsw: s.disableSswPreview,
    scatter: s.bullpenScatter,
    seed: Math.floor(Math.random() * 2 ** 32),
    baseRecipeId: s.baseRecipeId,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Derived views of the store. Each keeps its last answer, so a React selector gets the same object back until
// something it depends on changes, and the 3-D view can ask every frame for free.
// ---------------------------------------------------------------------------------------------------------------------

/** A pitch at bat is under way: nothing over the view may take the finger, or a key, away from it. */
export const selectAtBatLive = (s: Pick<PitchStoreState, 'cameraView' | 'bullpenRole' | 'bullpenPhase'>): boolean =>
  s.cameraView === 'bullpen' && s.bullpenRole === 'bat' && (s.bullpenPhase === 'delivery' || s.bullpenPhase === 'flight');

/**
 * Whether the glove keeps the course to itself at bat. For a pitch under way that was settled when it started: switching
 * to コース固定 meanwhile must not show where it is going.
 */
export const selectCourseSecret = (
  s: Pick<PitchStoreState, 'bullpenPhase' | 'battingSecret' | 'battingPitchMode' | 'battingCourseRandom'>,
): boolean => (s.bullpenPhase === 'delivery' || s.bullpenPhase === 'flight' || s.bullpenPhase === 'play' ? s.battingSecret : hidesCourse(s));

type Derived = Pick<
  PitchStoreState,
  'input' | 'profile' | 'cameraView' | 'compareMode' | 'bullpenAimMode' | 'bullpenRole' | 'targetX' | 'targetZ' | 'disableSswPreview' |
  'baseRecipeId' | 'currentResult' | 'pinnedInput' | 'pinnedRecipeId'
>;

/** One remembered answer per question. */
function memo<T>(): (key: string, make: () => T) => T {
  let last: { key: string; value: T } | null = null;
  return (key, make) => {
    if (last?.key !== key) last = { key, value: make() };
    return last.value;
  };
}

/**
 * What the pitch on hand is compared with: the pinned pitch, thrown with today's hand, or else the recipe it was built
 * from as this pitcher throws it (same arm slot and hand). Null when the hand holds just that.
 */
const baseInput = (s: Pick<PitchStoreState, 'input' | 'baseRecipeId' | 'pinnedInput'>): PitcherInput | null => {
  if (!s.pinnedInput) return differsFromRecipe(s.input, s.baseRecipeId) ? recipeInput(s.baseRecipeId, s.input) : null;
  const pin = s.pinnedInput.lefty === s.input.lefty ? s.pinnedInput : { ...s.pinnedInput, lefty: s.input.lefty };
  return sameSetup(pin, s.input) ? null : pin;
};

/** Name of the pinned pitch, e.g. スイーパー, スプリット・高速SFF, or スイーパー改 once custom-tweaked. */
export const selectPinName = (s: Pick<PitchStoreState, 'pinnedInput' | 'pinnedRecipeId'>): string | null => {
  if (!s.pinnedInput) return null;
  const short = findRecipe(s.pinnedRecipeId)?.shortJa ?? '';
  if (!differsFromRecipe(s.pinnedInput, s.pinnedRecipeId)) return short;
  const v = matchingVariant(s.pinnedRecipeId, s.pinnedInput);
  return v ? `${short}・${v.nameJa}` : `${short}改`;
};

const baseMemo = memo<PitchSimulationResult | null>();
/** The pitch to compare with, thrown in the same mode at the same spot; null when it is the one on hand. */
export function selectBaseResult(s: Derived): PitchSimulationResult | null {
  const input = baseInput(s);
  const mode = launchMode(s);
  return baseMemo(JSON.stringify([input, s.profile, mode, s.targetX, s.targetZ, s.disableSswPreview]), () =>
    input && computeResult(input, s.profile, mode, s.targetX, s.targetZ, s.disableSswPreview));
}

let lastComparison: { cur: PitchSimulationResult; base: PitchSimulationResult | null; value: PitchComparison | null } | null = null;
/** How the pitch on hand differs from the one it is compared with; null when it does not. */
export function selectComparison(s: Derived): PitchComparison | null {
  const base = selectBaseResult(s);
  if (lastComparison?.cur !== s.currentResult || lastComparison.base !== base) {
    lastComparison = { cur: s.currentResult, base, value: base && comparePitches(s.currentResult, base) };
  }
  return lastComparison.value;
}

let lastDelta: { cur: PitchSimulationResult; base: PitchSimulationResult | null; name: string | null; value: RecipeDelta | null } | null = null;
/** Speed, spin and break of the pitch on hand against the pinned one or its recipe; null when it is that pitch. */
export function selectRecipeDelta(s: Derived): RecipeDelta | null {
  const base = selectBaseResult(s);
  const name = selectPinName(s);
  if (lastDelta?.cur !== s.currentResult || lastDelta.base !== base || lastDelta.name !== name) {
    const value = base && recipeDelta(s.currentResult, base, name === null ? s.baseRecipeId : s.pinnedRecipeId);
    lastDelta = { cur: s.currentResult, base, name, value: value && name !== null ? { ...value, baseShortJa: name } : value };
  }
  return lastDelta.value;
}

/** Keeps the draw of the side apart from the draw of the course. */
const AB_SALT = 0x5ab0;
/** The two pitches of A/B対決, or null when there is no difference to feel. */
export function selectAbPair(s: Pick<PitchStoreState, 'input' | 'baseRecipeId' | 'pinnedInput'>): Record<AbSide, PitcherInput> | null {
  const A = baseInput(s);
  return A && { A, B: s.input };
}
const abPairKey = (s: Pick<PitchStoreState, 'profile'>, pair: Record<AbSide, PitcherInput>) => JSON.stringify([pair.A, pair.B, s.profile]);

/** The record of each side with the pair on hand: nothing yet when either pitch has been changed since. */
export function selectAbStats(s: PitchStoreState): Record<AbSide, BattingStats> {
  const live = s.bullpenPhase === 'delivery' || s.bullpenPhase === 'flight' || s.bullpenPhase === 'play' || s.bullpenPhase === 'result';
  if (live) return s.abStats;
  const pair = selectAbPair(s);
  return pair && abPairKey(s, pair) === s.abKey ? s.abStats : NO_AB_STATS;
}

const previewMemo = memo<BreakPreview>();
const ghostMemo = memo<BreakPreview | null>();
const previewKey = (s: Derived, input: PitcherInput) =>
  JSON.stringify([input, s.profile, s.bullpenAimMode, s.targetX, s.targetZ, s.disableSswPreview]);
const previewOf = (s: Derived, input: PitcherInput) =>
  breakPreview({
    input, profile: s.profile, aimMode: s.bullpenAimMode, targetX: s.targetX, targetZ: s.targetZ, disableSsw: s.disableSswPreview,
  });

/** The break-preview arrow of the pitch on hand in the bullpen. */
export const selectBreakPreview = (s: Derived): BreakPreview =>
  previewMemo(previewKey(s, s.input), () => previewOf(s, s.input));

/** The same arrow for the pitch it is compared with, drawn faintly beside it; null when there is no difference. */
export function selectGhostPreview(s: Derived): BreakPreview | null {
  const input = baseInput(s);
  return ghostMemo(input ? previewKey(s, input) : '', () => input && previewOf(s, input));
}
