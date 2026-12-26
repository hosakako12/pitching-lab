import React, { useEffect } from 'react';
import { resolveGripStyle, resolveSeam, SEAM_GRIPS, SEAM_ORIENTATION_LIST } from '../sim/pitchModel';
import { usePitchStore } from '../store/usePitchStore';
import { SeamDiagram } from './gripDiagrams';

/** Where the seams run under the fingers of the current grip. */
export const SeamGripSelector: React.FC = () => {
  const seam = usePitchStore((s) => resolveSeam(s.input.seam));
  const style = usePitchStore((s) => resolveGripStyle(s.input));
  const lefty = usePitchStore((s) => s.input.lefty);
  const ssw = usePitchStore((s) => s.currentResult.release.ssw);
  const off = usePitchStore((s) => s.disableSswPreview);
  const setSeam = usePitchStore((s) => s.setSeam);
  const setOff = usePitchStore((s) => s.setDisableSswPreview);
  const spec = SEAM_GRIPS[seam];
  const hold = ssw >= 0.03;
  // the effect must come back even when the button vanishes while it is held
  useEffect(() => () => setOff(false), [setOff, hold]);

  return (
    <div className="grips">
      <div className="grip-row five" role="radiogroup" aria-label="縫い目のかけ方">
        {SEAM_ORIENTATION_LIST.map((g) => (
          <button
            key={g.id}
            type="button"
            role="radio"
            aria-checked={g.id === seam}
            className={`grip ${g.id === seam ? 'on' : ''}`}
            onClick={() => setSeam(g.id)}
          >
            <SeamDiagram seam={g.id} gripStyle={style} lefty={lefty} />
            <span>{g.shortJa}</span>
          </button>
        ))}
      </div>
      <div className="grip-note">
        <p>{spec.fingerNoteJa}</p>
        {hold && (
          <button
            type="button"
            className={`quiet ${off ? 'on' : ''}`}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              setOff(true);
            }}
            onPointerUp={() => setOff(false)}
            onPointerCancel={() => setOff(false)}
            onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && setOff(true)}
            onKeyUp={() => setOff(false)}
            onBlur={() => setOff(false)}
            onContextMenu={(e) => e.preventDefault()}
          >
            長押しで縫い目効果を消す
          </button>
        )}
      </div>
    </div>
  );
};
