import React from 'react';
import { X } from 'lucide-react';
import { usePitchStore } from '../store/usePitchStore';

const PRESETS = [
  { label: '高校エース', vmax: 136, rpm0: 2050 },
  { label: 'プロ', vmax: 150, rpm0: 2300 },
  { label: 'MLB 剛腕', vmax: 162, rpm0: 2600 },
];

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
  if (!show) return null;

  const seg = (label: string, items: Array<[string, boolean, () => void]>) => (
    <div className="field">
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
    <div className="sheet-back" onClick={() => setShow(false)}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label="設定" onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>設定</h2>
          <button type="button" className="icon" onClick={() => setShow(false)} aria-label="閉じる">
            <X size={18} strokeWidth={1.6} />
          </button>
        </header>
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
              type="range" min={120} max={168} value={profile.vmax}
              style={{ '--p': `${((profile.vmax - 120) / 48) * 100}%` } as React.CSSProperties}
              onChange={(e) => setProfile({ vmax: Number(e.target.value) })}
            />
          </label>
          <label>
            <span>直球の回転数<b>{profile.rpm0} rpm</b></span>
            <input
              type="range" min={1700} max={2900} step={25} value={profile.rpm0}
              style={{ '--p': `${((profile.rpm0 - 1700) / 1200) * 100}%` } as React.CSSProperties}
              onChange={(e) => setProfile({ rpm0: Number(e.target.value) })}
            />
          </label>
        </div>
        {seg('弾道の比べ方', [
          ['同じ角度で投げ出す', mode === 'same_launch', () => setMode('same_launch')],
          ['ゾーンに集める', mode === 'aim_zone', () => setMode('aim_zone')],
        ])}
        {seg('音', [['入', sound, toggleSound], ['切', !sound, toggleSound]])}
      </div>
    </div>
  );
};
