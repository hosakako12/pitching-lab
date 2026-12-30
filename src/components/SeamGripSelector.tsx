import React from 'react';
import { resolveGripStyle, resolveSeam, SEAM_GRIPS, SEAM_ORIENTATION_LIST } from '../sim/pitchModel';
import { usePitchStore } from '../store/usePitchStore';
import { SeamDiagram } from './gripDiagrams';
import { SeamLoupe } from './SeamLoupe';

/** Where the seams run under the fingers of the current grip. */
export const SeamGripSelector: React.FC = () => {
  const seam = usePitchStore((s) => resolveSeam(s.input.seam));
  const style = usePitchStore((s) => resolveGripStyle(s.input));
  const lefty = usePitchStore((s) => s.input.lefty);
  const setSeam = usePitchStore((s) => s.setSeam);
  const spec = SEAM_GRIPS[seam];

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
      <SeamLoupe hint={spec.fingerNoteJa} />
    </div>
  );
};
