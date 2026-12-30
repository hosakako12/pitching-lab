import React from 'react';
import { directionJa } from '../sim/compare';
import { selectComparison, usePitchStore } from '../store/usePitchStore';
import { signed, signed1 } from './format';

/** While something is dragged, and a moment longer: how far the pitch moves, which way, and how that compares. */
export const MoveReadout: React.FC = () => {
  const { hbCm, ivbCm } = usePitchStore((s) => s.currentResult);
  const lefty = usePitchStore((s) => s.input.lefty);
  const d = usePitchStore(selectComparison);
  return (
    <>
      <div className="clock">
        <span>{Math.round(Math.hypot(hbCm, ivbCm))}<small>cm</small></span>
        <em>方向 {directionJa(hbCm, ivbCm, lefty) ?? '—'}</em>
      </div>
      <dl>
        <div>
          <dt>基準比</dt>
          <dd>
            {signed1(d?.deltaWidthCm ?? 0)}<small> cm</small>
            {d?.deltaDeg != null && <> {signed(d.deltaDeg)}°</>}
          </dd>
        </div>
      </dl>
    </>
  );
};
