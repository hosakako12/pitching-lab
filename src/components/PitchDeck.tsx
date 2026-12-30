import React, { useEffect, useRef } from 'react';
import { uiTick } from '../audio/uiTick';
import { matchingRecipeId } from '../sim/bullpen';
import { PITCH_RECIPES } from '../sim/pitchModel';
import { usePitchStore, type ControlTab } from '../store/usePitchStore';
import { ArmAngleControl } from './ArmAngleControl';
import { centreActive } from './centreActive';
import { GripStyleSelector } from './GripStyleSelector';
import { PinButton } from './PinButton';
import { PowerGripControl } from './PowerGripControl';
import { SeamGripSelector } from './SeamGripSelector';
import { WristPadControl } from './WristPadControl';

const TABS: Array<[ControlTab, string]> = [['grip', '握り'], ['seam', '縫い目'], ['wrist', '捻転'], ['arm', '腕'], ['power', '力']];

/** The recipe the hand holds exactly, if any. */
const useActiveRecipe = () =>
  usePitchStore((s) => matchingRecipeId(s.input));

/**
 * 4シーム〜スプリット: one tap sets the pitch up. With no recipe held exactly, the one the setup was built from is marked
 * 改 (changed).
 */
export const PitchStrip: React.FC<{ className?: string; disabled?: boolean }> = ({ className = '', disabled = false }) => {
  const active = useActiveRecipe();
  const base = usePitchStore((s) => s.baseRecipeId);
  const apply = usePitchStore((s) => s.applyRecipe);
  // keep the active pitch in view inside the strip
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => centreActive(strip.current), [active, base]);
  return (
    <div className={`pitches ${className}`} ref={strip} role="group" aria-label="球種">
      {PITCH_RECIPES.map((r) => (
        <button
          key={r.id}
          type="button"
          className={r.id === active ? 'on' : !active && r.id === base ? 'base' : ''}
          aria-pressed={r.id === active}
          aria-label={!active && r.id === base ? `${r.nameJa}（変更あり）` : undefined}
          aria-disabled={disabled || undefined}
          onClick={() => {
            if (disabled) return;
            if (r.id !== active) uiTick('pitch');
            apply(r.id);
          }}
        >
          {r.nameJa}
        </button>
      ))}
    </div>
  );
};

/**
 * 握り・縫い目・捻転・腕・力: the five ways to change the pitch on hand. While the pitcher chooses the pitch himself
 * (打つ, ランダム) only his arm is left to set. `pin` adds この球を基準に below, where the view has no place for it.
 */
export const TunePanel: React.FC<{ random?: boolean; className?: string; pin?: boolean }> = ({
  random = false, className = '', pin = false,
}) => {
  const tab = usePitchStore((s) => s.activeTab);
  const setTab = usePitchStore((s) => s.setActiveTab);
  if (random) {
    return (
      <section className={`controls random ${className}`}>
        <p className="mix">球種とコースは投手まかせ。腕の角度だけ変えられます</p>
        <div className="panel"><ArmAngleControl /></div>
      </section>
    );
  }
  return (
    <section className={`controls ${className}`}>
      <div className="tabs" role="tablist" aria-label="調整">
        {TABS.map(([id, l]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
            {l}
          </button>
        ))}
      </div>
      <div className="panel" role="tabpanel">
        {tab === 'grip' && <GripStyleSelector />}
        {tab === 'seam' && <SeamGripSelector />}
        {tab === 'wrist' && <WristPadControl />}
        {tab === 'arm' && <ArmAngleControl />}
        {tab === 'power' && <PowerGripControl />}
      </div>
      {pin && <div className="pin-row"><PinButton /></div>}
    </section>
  );
};
