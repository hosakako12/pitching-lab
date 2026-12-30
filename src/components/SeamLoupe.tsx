import React from 'react';
import { FINE_LIMITS } from '../sim/pitchModel';
import { usePitchStore } from '../store/usePitchStore';
import { seamMmJa } from './format';
import { SeamCloseUp } from './gripDiagrams';
import { LOUPE_PX, LOUPE_SHARE, loupeScale } from './relativeDrag';
import { useRelativeDrag } from './useRelativeDrag';

const [MIN, MAX] = FINE_LIMITS.seamMm;
const TICKS = Array.from({ length: MAX - MIN + 1 }, (_, i) => MIN + i);

/** 縫い目ルーペ: slides the fingers across the seam in tenths of a millimetre. The mark goes exactly as far as the finger. */
export const SeamLoupe: React.FC<{ hint: string }> = ({ hint }) => {
  const mm = usePitchStore((s) => s.input.seamMm ?? 0);
  const lefty = usePitchStore((s) => s.input.lefty);
  const wake = usePitchStore((s) => Math.round(Math.hypot(s.currentResult.hbSswCm, s.currentResult.ivbSswCm)));
  const set = usePitchStore((s) => s.setInputPartial);
  const flip = lefty ? -1 : 1;
  const on = useRelativeDrag({
    axis: 'x',
    value: (from, dx, _, { box }) => ({ seamMm: (from.seamMm ?? 0) + (dx * flip) / loupeScale(box.width) }),
  });
  const left = (v: number) => `calc(50% + ${(v * flip).toFixed(1)} * min(${LOUPE_PX}px, ${LOUPE_SHARE * 100}%))`;
  return (
    <div className="loupe">
      <SeamCloseUp />
      <div
        className="lever" role="slider" tabIndex={0} aria-label="縫い目に対する指の位置"
        aria-valuemin={MIN} aria-valuemax={MAX} aria-valuenow={mm} aria-valuetext={seamMmJa(mm) || '標準の位置'}
        onKeyDown={(e) => {
          const d = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
          if (d) set({ seamMm: mm + d * flip * (e.shiftKey ? 1 : 0.1) }, false);
          else if (e.key === 'Home') set({ seamMm: 0 }, false);
          else return;
          e.preventDefault();
        }}
        {...on}
      >
        <p>{mm ? <><b>{seamMmJa(mm)}</b>効果 {wake}cm</> : hint}</p>
        <div className="mm">
          {TICKS.map((v) => <i key={v} className={v === 0 ? 'home' : ''} style={{ left: left(v) }} />)}
          <span style={{ left: left(mm) }} />
        </div>
      </div>
    </div>
  );
};
