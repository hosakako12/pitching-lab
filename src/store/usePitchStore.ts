import { create } from 'zustand';
import { quantizeMs } from '../render/flightTrack';
import { T_MIN } from '../render/releaseClip';
import {
  DEFAULT_PROFILE,
  PITCH_RECIPES,
  simulateBreakingPitch,
  type CompareMode,
  type GripStyleId,
  type PitchSimulationResult,
  type PitcherBaseProfile,
  type PitcherInput,
  type SeamGripId,
} from '../sim/pitchModel';
import { addThrow, TARGET_BOUNDS, TARGET_HOME, throwBullpenPitch, type BullpenThrow } from '../sim/bullpen';
import { bounded, mergeInput, mergeProfile, TARGET_LIMITS } from '../sim/sanitize';

export type CameraView = 'pitcher' | 'release' | 'bullpen' | 'catcher' | 'side' | 'batter';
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
  insetExpanded: boolean;
  showMovementMap: boolean;
  showProfileSheet: boolean;
  hasInteractedWrist: boolean;

  currentResult: PitchSimulationResult;
  referencePitch: PitchSimulationResult | null;
  referenceLocked: boolean;
  history: PitchSimulationResult[];
  throwId: number;
  isDragging: boolean;

  /** Bullpen: 'aim_zone' bends the pitch into the cursor, 'same_launch' throws it where a four-seam would hit the cursor */
  bullpenAimMode: CompareMode;
  /** Human command error on every bullpen pitch */
  bullpenScatter: boolean;
  /** Pitches of the running session, newest first */
  bullpenThrows: BullpenThrow[];
  /** The target of the views not on screen: aiming in the bullpen leaves the framing of the other views alone */
  parkedTarget: [number, number];

  // Actions
  setInputPartial: (patch: Partial<PitcherInput>, triggerThrow?: boolean) => void;
  applyRecipe: (recipeId: string) => void;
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
  setInsetExpanded: (expanded: boolean) => void;
  setShowMovementMap: (show: boolean) => void;
  setShowProfileSheet: (show: boolean) => void;
  setDragging: (dragging: boolean) => void;
  throwCurrentPitch: (saveToHistory?: boolean) => void;
  toggleLockReference: () => void;
  clearHistory: () => void;
  setBullpenAimMode: (mode: CompareMode) => void;
  setBullpenScatter: (on: boolean) => void;
  throwBullpen: () => void;
  clearBullpenThrows: () => void;
}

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
  referencePitch: PitchSimulationResult | null,
): PitchSimulationResult {
  return simulateBreakingPitch({
    input,
    profile,
    compareMode,
    targetX,
    targetZ,
    disableSsw,
    referencePitch: referencePitch ?? undefined,
  });
}

/** Launch rule of the view on screen. */
const launchMode = (s: Pick<PitchStoreState, 'cameraView' | 'compareMode' | 'bullpenAimMode'>): CompareMode =>
  s.cameraView === 'bullpen' ? s.bullpenAimMode : s.compareMode;

/** The current pitch, computed again after something around it has changed. */
const recompute = (s: PitchStoreState): PitchSimulationResult =>
  computeResult(s.input, s.profile, launchMode(s), s.targetX, s.targetZ, s.disableSswPreview, s.referencePitch);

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
  null,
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
  insetExpanded: false,
  showMovementMap: false,
  showProfileSheet: false,
  hasInteractedWrist: false,

  currentResult: initialResult,
  referencePitch: initialResult, // Start with 4-seam as initial comparison reference!
  referenceLocked: true,
  history: [initialResult],
  throwId: 1,
  isDragging: false,

  bullpenAimMode: 'aim_zone',
  bullpenScatter: false,
  bullpenThrows: [],
  parkedTarget: TARGET_HOME,

  setInputPartial: (patch, triggerThrow = false) => {
    const s = get();
    const nextInput = mergeInput(s.input, patch);
    const nextRes = computeResult(
      nextInput,
      s.profile,
      launchMode(s),
      s.targetX,
      s.targetZ,
      s.disableSswPreview,
      s.referencePitch,
    );
    const hasInteractedWrist =
      s.hasInteractedWrist || patch.psi !== undefined || patch.tau !== undefined;

    set({
      input: nextInput,
      currentResult: nextRes,
      hasInteractedWrist,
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
    const nextRef = s.referenceLocked ? s.referencePitch : s.currentResult;
    const nextRes = computeResult(
      nextInput,
      s.profile,
      launchMode(s),
      s.targetX,
      s.targetZ,
      s.disableSswPreview,
      nextRef,
    );
    set({
      input: nextInput,
      currentResult: nextRes,
      referencePitch: nextRef,
      ...(s.cameraView === 'bullpen'
        ? {}
        : { throwId: s.throwId + 1, history: [nextRes, ...s.history].slice(0, 24) }),
      ...retime(s, nextRes),
    });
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
    // Re-mirror locked reference if it exists
    const nextRef = s.referencePitch
      ? computeResult(
          { ...s.referencePitch.input, lefty: nextLefty },
          s.profile,
          launchMode(s),
          s.targetX,
          s.targetZ,
          false,
          null,
        )
      : null;
    const nextRes = computeResult(
      nextInput,
      s.profile,
      launchMode(s),
      s.targetX,
      s.targetZ,
      s.disableSswPreview,
      nextRef,
    );
    set({
      input: nextInput,
      referencePitch: nextRef,
      currentResult: nextRes,
      throwId: s.throwId + 1,
      ...retime(s, nextRes),
    });
  },

  setCompareMode: (mode) => {
    const s = get();
    const nextRef = s.referencePitch
      ? computeResult(
          s.referencePitch.input,
          s.profile,
          mode,
          s.targetX,
          s.targetZ,
          false,
          null,
        )
      : null;
    const nextRes = computeResult(
      s.input,
      s.profile,
      launchMode({ ...s, compareMode: mode }),
      s.targetX,
      s.targetZ,
      s.disableSswPreview,
      nextRef,
    );
    set({
      compareMode: mode,
      referencePitch: nextRef,
      currentResult: nextRes,
      throwId: s.throwId + 1,
      ...retime(s, nextRes),
    });
  },

  setTarget: (x, z) => {
    const s = get();
    const limits = s.cameraView === 'bullpen' ? TARGET_BOUNDS : TARGET_LIMITS;
    const targetX = bounded(x, limits.x, s.targetX);
    const targetZ = bounded(z, limits.z, s.targetZ);
    const nextRes = computeResult(
      s.input,
      s.profile,
      launchMode(s),
      targetX,
      targetZ,
      s.disableSswPreview,
      s.referencePitch,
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
      s.referencePitch,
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
    const next = { cameraView, targetX, targetZ, parkedTarget, isDragging: false };
    const nextRes = recompute({ ...s, ...next });
    set({ ...next, currentResult: nextRes, ...(s.releasePlaying ? {} : retime(s, nextRes)) });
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
  setActiveTab: (activeTab) => set({ activeTab, isDragging: false }),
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
      s.referencePitch,
    );
    set({ disableSswPreview, currentResult: nextRes, ...(s.releasePlaying ? {} : retime(s, nextRes)) });
  },

  toggleSound: () => set((s) => ({ soundEnabled: !s.soundEnabled })),
  setInsetExpanded: (insetExpanded) => set({ insetExpanded }),
  setShowMovementMap: (showMovementMap) => set({ showMovementMap }),
  setShowProfileSheet: (showProfileSheet) => set({ showProfileSheet }),
  setDragging: (isDragging) => set({ isDragging }),

  throwCurrentPitch: (saveToHistory = true) => {
    const s = get();
    if (s.cameraView === 'bullpen') return; // letting go of a slider is not a throw there
    // When unlocked, compare against the previously thrown pitch (history[0]), not the currently dragged preview!
    const nextRef = s.referenceLocked ? s.referencePitch : (s.history[0] ?? s.currentResult);
    const nextRes = computeResult(
      s.input,
      s.profile,
      launchMode(s),
      s.targetX,
      s.targetZ,
      s.disableSswPreview,
      nextRef,
    );
    set({
      currentResult: nextRes,
      referencePitch: nextRef,
      throwId: s.throwId + 1,
      ...(s.cameraView === 'release' ? retime(s, nextRes) : {}),
      ...(saveToHistory ? { history: [nextRes, ...s.history].slice(0, 24) } : {}),
    });
  },

  toggleLockReference: () => {
    const s = get();
    if (s.referenceLocked) {
      // Lock current pitch as new reference! If already locked to current, unlock.
      const sameAsCurrent =
        s.referencePitch &&
        JSON.stringify(s.referencePitch.input) === JSON.stringify(s.input);
      if (sameAsCurrent) {
        set({ referenceLocked: false, referencePitch: null });
      } else {
        const nextRes = computeResult(
          s.input,
          s.profile,
          launchMode(s),
          s.targetX,
          s.targetZ,
          s.disableSswPreview,
          s.currentResult,
        );
        set({
          referenceLocked: true,
          referencePitch: s.currentResult,
          currentResult: nextRes,
        });
      }
    } else {
      set({ referenceLocked: true, referencePitch: s.currentResult });
    }
  },

  clearHistory: () => set((s) => ({ history: [s.currentResult] })),

  setBullpenAimMode: (bullpenAimMode) =>
    set((s) => ({ bullpenAimMode, currentResult: recompute({ ...s, bullpenAimMode }) })),
  setBullpenScatter: (bullpenScatter) => set({ bullpenScatter }),

  throwBullpen: () => {
    const s = get();
    const thrown = throwBullpenPitch({
      input: s.input,
      profile: s.profile,
      aimMode: s.bullpenAimMode,
      targetX: s.targetX,
      targetZ: s.targetZ,
      disableSsw: s.disableSswPreview,
      scatter: s.bullpenScatter,
      seed: Math.floor(Math.random() * 2 ** 32),
      prev: s.bullpenThrows[0],
    });
    set({
      bullpenThrows: addThrow(s.bullpenThrows, thrown),
      history: [thrown.result, ...s.history].slice(0, 24),
    });
  },
  clearBullpenThrows: () => set({ bullpenThrows: [] }),
}));
