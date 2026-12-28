import { usePitchStore, type CameraView } from '../store/usePitchStore';

/** The four modes of the app: 手元 and 弾道 are labs, 投げる and 打つ the fullscreen ballpark. */
export type AppMode = 'release' | 'flight' | 'pitch' | 'bat';

type ModeOf = { cameraView: CameraView; bullpenRole: 'pitch' | 'bat' };

/** The mode a state of the store is in. */
export const appModeOf = (s: ModeOf): AppMode =>
  s.cameraView === 'release' ? 'release' : s.cameraView === 'bullpen' ? (s.bullpenRole === 'bat' ? 'bat' : 'pitch') : 'flight';

/** Into another mode, in one step: whatever was under way in the bullpen is called off with it. */
export function goToMode(next: AppMode) {
  const s = usePitchStore.getState();
  if (next === appModeOf(s)) return;
  if (next === 'pitch' || next === 'bat') {
    s.enterBullpen(next);
    return;
  }
  const view: CameraView = next === 'release' ? 'release' : 'pitcher';
  s.setCameraView(view);
  if (view === 'release') s.setReleasePlaying(true);
  s.throwCurrentPitch(false);
}

/** The mode on screen, and the way to another one. */
export function useAppMode(): { mode: AppMode; go: (next: AppMode) => void } {
  const mode = usePitchStore(appModeOf);
  return { mode, go: goToMode };
}
