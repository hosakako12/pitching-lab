import React, { useRef } from 'react';
import { playSweetSpotTick } from '../audio/sound';
import { usePitchStore } from '../store/usePitchStore';

export const PowerGripControl: React.FC = () => {
  const effort = usePitchStore((s) => s.input.effort);
  const grip = usePitchStore((s) => s.input.grip);
  const release = usePitchStore((s) => s.currentResult.release);
  const sound = usePitchStore((s) => s.soundEnabled);
  const setInputPartial = usePitchStore((s) => s.setInputPartial);
  const setDragging = usePitchStore((s) => s.setDragging);
  const throwCurrentPitch = usePitchStore((s) => s.throwCurrentPitch);
  const zone = useRef(release.gripZone);

  const commit = {
    onPointerDown: () => setDragging(true),
    onPointerUp: () => {
      setDragging(false);
      throwCurrentPitch(true);
    },
    onPointerCancel: () => setDragging(false),
  };
  const loss = Math.round((1 - release.hr) * 100);
  const note =
    release.gripZone === 'optimal' ? '指に最も掛かる' : `${release.gripZone === 'loose' ? '抜ける' : '力む'}  回転 −${loss}%`;

  return (
    <div className="power">
      <label>
        <span>
          腕の振り<b>{Math.round(effort * 100)}%</b>
        </span>
        <input
          type="range"
          min={60}
          max={100}
          value={Math.round(effort * 100)}
          style={{ '--p': `${(effort - 0.6) * 250}%` } as React.CSSProperties}
          onChange={(e) => setInputPartial({ effort: Number(e.target.value) / 100 }, false)}
          {...commit}
        />
      </label>
      <label>
        <span>
          握力<b>{Math.round(grip * 100)}%</b>
          <em>{note}</em>
        </span>
        <input
          type="range"
          min={0}
          max={100}
          value={Math.round(grip * 100)}
          className="banded"
          style={{ '--p': `${grip * 100}%` } as React.CSSProperties}
          onChange={(e) => {
            const v = Number(e.target.value) / 100;
            const z = v < 0.65 ? 'loose' : v > 0.75 ? 'tight' : 'optimal';
            if (z === 'optimal' && zone.current !== 'optimal' && sound) playSweetSpotTick();
            zone.current = z;
            setInputPartial({ grip: v }, false);
          }}
          {...commit}
        />
      </label>
    </div>
  );
};
