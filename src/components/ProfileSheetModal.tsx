import React from 'react';
import { PROFILE_LIMITS } from '../sim/sanitize';
import { usePitchStore } from '../store/usePitchStore';
import { Sheet } from './Sheet';

const PRESETS = [
  { label: '高校エース', vmax: 136, rpm0: 2050 },
  { label: 'プロ', vmax: 150, rpm0: 2300 },
  { label: 'MLB 剛腕', vmax: 162, rpm0: 2600 },
];
const { vmax: V, rpm0: S } = PROFILE_LIMITS;
const fill = (v: number, [a, b]: [number, number]) => ({ '--p': `${((v - a) / (b - a)) * 100}%` }) as React.CSSProperties;

export const ProfileSheetModal: React.FC = () => {
  const show = usePitchStore((s) => s.showProfileSheet);
  const setShow = usePitchStore((s) => s.setShowProfileSheet);
  const profile = usePitchStore((s) => s.profile);
  const setProfile = usePitchStore((s) => s.setProfile);
  const mode = usePitchStore((s) => s.compareMode);
  const setMode = usePitchStore((s) => s.setCompareMode);
  const lefty = usePitchStore((s) => s.input.lefty);
  const toggleLefty = usePitchStore((s) => s.toggleLefty);
  const sound = usePitchStore((s) => s.soundEnabled);
  const toggleSound = usePitchStore((s) => s.toggleSound);
  const voice = usePitchStore((s) => s.commentaryEnabled);
  const toggleVoice = usePitchStore((s) => s.toggleCommentary);
  if (!show) return null;

  const seg = (label: string, items: Array<[string, boolean, () => void]>) => (
    <div className="field" role="group" aria-label={label}>
      <span>{label}</span>
      <div className="segment">
        {items.map(([t, on, go]) => (
          <button key={t} type="button" className={on ? 'on' : ''} aria-pressed={on} onClick={() => !on && go()}>
            {t}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <Sheet title="設定" onClose={() => setShow(false)}>
      {seg('投げる手', [['右', !lefty, toggleLefty], ['左', lefty, toggleLefty]])}
      {seg('投手のレベル', PRESETS.map((p) => [
        p.label,
        profile.vmax === p.vmax && profile.rpm0 === p.rpm0,
        () => setProfile({ vmax: p.vmax, rpm0: p.rpm0 }),
      ]))}
      <div className="power">
        <label>
          <span>直球の最速<b>{profile.vmax} km/h</b></span>
          <input
            type="range" min={V[0]} max={V[1]} value={profile.vmax} style={fill(profile.vmax, V)}
            onChange={(e) => setProfile({ vmax: Number(e.target.value) })}
          />
        </label>
        <label>
          <span>直球の回転数<b>{profile.rpm0} rpm</b></span>
          <input
            type="range" min={S[0]} max={S[1]} step={25} value={profile.rpm0} style={fill(profile.rpm0, S)}
            onChange={(e) => setProfile({ rpm0: Number(e.target.value) })}
          />
        </label>
      </div>
      {seg('弾道の比べ方', [
        ['同じ角度で投げ出す', mode === 'same_launch', () => setMode('same_launch')],
        ['ゾーンに集める', mode === 'aim_zone', () => setMode('aim_zone')],
      ])}
      {seg('音（効果音・歓声）', [['入', sound, toggleSound], ['切', !sound, toggleSound]])}
      {seg('実況ボイス', [['入', voice, toggleVoice], ['切', !voice, toggleVoice]])}
    </Sheet>
  );
};
