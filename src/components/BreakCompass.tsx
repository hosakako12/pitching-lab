import React from 'react';
import { directionJa } from '../sim/compare';
import { selectBaseResult, usePitchStore } from '../store/usePitchStore';
import { useReach } from './breakScale';
import { signed } from './format';

const R = 46;
type P = [number, number];

/**
 * Where the pitch goes, as the pitcher sees it: what the spin does (red), what the seams add to it (blue), and the pitch
 * it is compared with (sand). During a drag the centre is the pitch the drag started from, close up, with the way it has
 * come since. A tap opens the full map.
 */
export const BreakCompass: React.FC = () => {
  const cur = usePitchStore((s) => s.currentResult);
  const base = usePitchStore(selectBaseResult);
  const lefty = usePitchStore((s) => s.input.lefty);
  const open = usePitchStore((s) => s.setShowMovementMap);
  const from = usePitchStore((s) => (s.isDragging ? s.dragFrom : null));
  const trail = usePitchStore((s) => s.dragTrail);

  const o: P = from ? [from.result.hbCm, from.result.ivbCm] : [0, 0];
  const far = (hb: number, ivb: number) => Math.hypot(hb - o[0], ivb - o[1]);
  const reach = useReach(
    from ? Math.max(0, ...trail.map(([x, y]) => far(x, y)), far(cur.hbCm, cur.ivbCm)) : Math.max(far(cur.hbCm, cur.ivbCm), base ? far(base.hbCm, base.ivbCm) : 0),
    from ? 'drag' : 'rest',
  );
  const k = R / reach;
  const at = (hb: number, ivb: number): P => [(lefty ? -1 : 1) * (hb - o[0]) * k, -(ivb - o[1]) * k];
  const line = (pts: P[]) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
  const inside = ([x, y]: P) => Math.hypot(x, y) <= R + 1;

  const tip = at(cur.hbCm, cur.ivbCm);
  const spin = at(cur.hbMagnusCm, cur.ivbMagnusCm);
  const ref = base && at(base.hbCm, base.ivbCm);
  const seams = Math.hypot(cur.hbSswCm, cur.ivbSswCm) > 0.3;
  const width = Math.round(Math.hypot(cur.hbCm, cur.ivbCm));
  const dir = directionJa(cur.hbCm, cur.ivbCm, lefty);
  return (
    <button
      type="button" className="compass" onClick={() => open(true)}
      aria-label={`変化量の図を開く（横${signed(cur.hbCm)} 縦${signed(cur.ivbCm)}センチ、幅${width}センチ${dir ? `、方向${dir}` : ''}）`}
    >
      <svg viewBox="-50 -50 100 100" aria-hidden="true">
        <circle r={R} className="rim" />
        <path d={`M0 ${-R}v5M0 ${R}v-5M${-R} 0h5M${R} 0h-5`} className="tick" />
        <circle r="1.2" className="hub" />
        {from ? (
          <path d={line([...trail.map(([x, y]) => at(x, y)), tip])} className="way" />
        ) : (
          <>
            <path d={line([[0, 0], spin])} className="mag" />
            {seams && <path d={line([spin, tip])} className="ssw" />}
          </>
        )}
        {ref && inside(ref) && <circle cx={ref[0]} cy={ref[1]} r="3.4" className="ref" />}
        <circle cx={tip[0]} cy={tip[1]} r="3" className="now" />
      </svg>
      <small aria-hidden="true">{from ? '±' : ''}{reach} cm</small>
    </button>
  );
};
