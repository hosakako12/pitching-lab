import { GRIP_STYLE_LIST, PITCH_RECIPES, SEAM_ORIENTATION_LIST, simulateBreakingPitch, type PitcherInput } from './pitchModel';

/**
 * The model as it was before the fine levers (seamMm, press) were added: the nine pitches for both hands and both launch
 * rules, and every grip on every seam at four twists. With both levers at rest nothing here may move.
 */
export function goldenRows(extra: Partial<PitcherInput> = {}): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  const add = (key: string, input: PitcherInput, compareMode: 'same_launch' | 'aim_zone') => {
    const r = simulateBreakingPitch({ input: { ...input, ...extra }, compareMode });
    out[key] = [
      r.release.kmh, r.release.rpm, ...r.release.axisLocal, r.release.ssw, ...r.release.sswDirLocal,
      r.ivbCm, r.hbCm, r.ivbSswCm, r.hbSswCm, r.plateX, r.plateZ, r.flightTimeMs,
    ].map((v) => Math.round(v * 1e9) / 1e9 + 0);
  };
  for (const p of PITCH_RECIPES) for (const lefty of [false, true]) for (const mode of ['same_launch', 'aim_zone'] as const) {
    add(`${p.id}/${lefty ? 'L' : 'R'}/${mode}`, { ...p.input, lefty }, mode);
  }
  for (const { id: gripStyle } of GRIP_STYLE_LIST) for (const { id: seam } of SEAM_ORIENTATION_LIST) for (const psi of [-20, 5, 92, 130]) {
    add(`${gripStyle}/${seam}/${psi}`, { alpha: 40, psi, tau: 8, gripStyle, seam, effort: 0.95, grip: 0.6, lefty: false }, 'same_launch');
  }
  return out;
}
