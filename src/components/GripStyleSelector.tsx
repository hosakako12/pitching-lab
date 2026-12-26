import React, { useEffect, useRef } from 'react';
import { GRIP_STYLE_LIST, GRIP_STYLES, resolveGripStyle } from '../sim/pitchModel';
import { usePitchStore } from '../store/usePitchStore';
import { centreActive } from './centreActive';
import { HandIcon } from './gripDiagrams';

/** How the hand holds the ball. Combines freely with the seam placement of the next tab. */
export const GripStyleSelector: React.FC = () => {
  const style = usePitchStore((s) => resolveGripStyle(s.input));
  const lefty = usePitchStore((s) => s.input.lefty);
  const setGripStyle = usePitchStore((s) => s.setGripStyle);
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => centreActive(row.current), [style]);
  const spec = GRIP_STYLES[style];

  return (
    <div className="grips">
      <div className="grip-row" role="radiogroup" aria-label="握り方" ref={row}>
        {GRIP_STYLE_LIST.map((g) => (
          <button
            key={g.id}
            type="button"
            role="radio"
            aria-checked={g.id === style}
            aria-label={g.nameJa}
            className={`grip ${g.id === style ? 'on' : ''}`}
            onClick={() => setGripStyle(g.id)}
          >
            <HandIcon gripStyle={g.id} lefty={lefty} />
            <span>{g.shortJa}</span>
          </button>
        ))}
      </div>
      <div className="grip-note">
        <p>
          {spec.fingerNoteJa}
          <br />
          <b>{spec.effectJa}</b>
        </p>
      </div>
    </div>
  );
};
