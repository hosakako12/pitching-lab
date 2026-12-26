import { create } from 'zustand';
import { quantizeMs } from '../render/flightTrack';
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

export type CameraView = 'pitcher' | 'release' | 'catcher' | 'side' | 'batter';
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

  setInputPartial: (patch, triggerThrow = false) => {
    const s = get();
    const nextInput = { ...s.input, ...patch };
    const nextRes = computeResult(
      nextInput,
      s.profile,
      s.compareMode,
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
      ...(triggerThrow
        ? {
            throwId: s.throwId + 1,
            history: [nextRes, ...s.history].slice(0, 24),
          }
        : {}),
    });
  },

  applyRecipe: (recipeId) => {
    const recipe = PITCH_RECIPES.find((r) => r.id === recipeId);
    if (!recipe) return;
    const s = get();
    const nextInput: PitcherInput = {
      ...recipe.input,
      alpha: s.input.alpha, // Keep current arm slot when trying a pitch recipe? Wait: keep recipe defaults EXCEPT lefty so it matches table cleanly, or preserve arm slot? Preserving lefty + setting recipe's alpha/psi/tau/seam/effort/grip ensures authentic recipe!
      lefty: s.input.lefty,
    };
    const nextRef = s.referenceLocked ? s.referencePitch : s.currentResult;
    const nextRes = computeResult(
      nextInput,
      s.profile,
      s.compareMode,
      s.targetX,
      s.targetZ,
      s.disableSswPreview,
      nextRef,
    );
    set({
      input: nextInput,
      currentResult: nextRes,
      referencePitch: nextRef,
      throwId: s.throwId + 1,
      history: [nextRes, ...s.history].slice(0, 24),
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
          s.compareMode,
          s.targetX,
          s.targetZ,
          false,
          null,
        )
      : null;
    const nextRes = computeResult(
      nextInput,
      s.profile,
      s.compareMode,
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
      mode,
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
    });
  },

  setTarget: (targetX, targetZ) => {
    const s = get();
    const nextRes = computeResult(
      s.input,
      s.profile,
      s.compareMode,
      targetX,
      targetZ,
      s.disableSswPreview,
      s.referencePitch,
    );
    set({ targetX, targetZ, currentResult: nextRes });
  },

  setProfile: (patch) => {
    const s = get();
    const nextProfile = { ...s.profile, ...patch };
    const nextRes = computeResult(
      s.input,
      nextProfile,
      s.compareMode,
      s.targetX,
      s.targetZ,
      s.disableSswPreview,
      s.referencePitch,
    );
    set({ profile: nextProfile, currentResult: nextRes });
  },

  setCameraView: (cameraView) => set({ cameraView }),
  setReleaseCamAngle: (releaseCamAngle) => set({ releaseCamAngle }),
  setReleaseTimeMs: (releaseTimeMs) =>
    set((s) => ({ releaseTimeMs: quantizeMs(releaseTimeMs, s.currentResult.flightTimeMs) })),
  setReleasePlaying: (releasePlaying) => set({ releasePlaying }),
  setActiveTab: (activeTab) => set({ activeTab }),
  toggleSlowMo: () => set((s) => ({ slowMo: !s.slowMo, throwId: s.throwId + 1 })),

  setDisableSswPreview: (disableSswPreview) => {
    const s = get();
    if (s.disableSswPreview === disableSswPreview) return;
    const nextRes = computeResult(
      s.input,
      s.profile,
      s.compareMode,
      s.targetX,
      s.targetZ,
      disableSswPreview,
      s.referencePitch,
    );
    set({ disableSswPreview, currentResult: nextRes });
  },

  toggleSound: () => set((s) => ({ soundEnabled: !s.soundEnabled })),
  setInsetExpanded: (insetExpanded) => set({ insetExpanded }),
  setShowMovementMap: (showMovementMap) => set({ showMovementMap }),
  setShowProfileSheet: (showProfileSheet) => set({ showProfileSheet }),
  setDragging: (isDragging) => set({ isDragging }),

  throwCurrentPitch: (saveToHistory = true) => {
    const s = get();
    // When unlocked, compare against the previously thrown pitch (history[0]), not the currently dragged preview!
    const nextRef = s.referenceLocked ? s.referencePitch : (s.history[0] ?? s.currentResult);
    const nextRes = computeResult(
      s.input,
      s.profile,
      s.compareMode,
      s.targetX,
      s.targetZ,
      s.disableSswPreview,
      nextRef,
    );
    set({
      currentResult: nextRes,
      referencePitch: nextRef,
      throwId: s.throwId + 1,
      ...(s.cameraView === 'release' ? { releaseTimeMs: -15, releasePlaying: true } : {}),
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
          s.compareMode,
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
}));
