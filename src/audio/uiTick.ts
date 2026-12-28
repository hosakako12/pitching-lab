import { usePitchStore } from '../store/usePitchStore';
import { stadiumAudio, type UiTickKind } from './pitchAudio';

/**
 * A quiet tick for a control the player just used, when the sound is on. Clicks are gestures: the audio is woken up
 * here as well, so the very first tap of a session already counts toward unlocking it.
 */
export function uiTick(kind: UiTickKind): void {
  if (!usePitchStore.getState().soundEnabled) return;
  stadiumAudio.unlock();
  stadiumAudio.playUiTick(kind);
}
