import React from 'react';
import { resolveGripStyle } from '../sim/pitchModel';
import { FINGER_META, pressPair } from '../sim/releaseKinematics';
import { usePitchStore } from '../store/usePitchStore';
import { useRelativeDrag } from './useRelativeDrag';

/** 指圧: how the two leading fingers share the load, 70:30 to 30:70. One pixel is one percent. */
export const PressBar: React.FC<{ hint: React.ReactNode }> = ({ hint }) => {
  const press = usePitchStore((s) => s.input.press ?? 0);
  const lefty = usePitchStore((s) => s.input.lefty);
  const pair = usePitchStore((s) => pressPair(resolveGripStyle(s.input)));
  const set = usePitchStore((s) => s.setInputPartial);
  // the fingers sit on screen as they do on the ball: a left hand has the index finger on the right
  const flip = lefty ? -1 : 1;
  const on = useRelativeDrag({ axis: 'x', value: (from, dx) => ({ press: (from.press ?? 0) + (dx * flip) / 20 }) });
  if (!pair) {
    return (
      <div className="lever off">
        <p>{hint}</p>
        <p>人差し指を立てているので、指圧は中指だけに掛かる</p>
      </div>
    );
  }
  const [a, b] = pair.map((id) => FINGER_META[id].nameJa);
  const share = Math.round(50 + 20 * press);
  const [l, r] = lefty ? [b, a] : [a, b];
  const left = lefty ? share : 100 - share;
  return (
    <div
      className="lever" role="slider" tabIndex={0} aria-label="指圧の配分"
      aria-valuemin={30} aria-valuemax={70} aria-valuenow={share} aria-valuetext={`${a}${100 - share}、${b}${share}`}
      onKeyDown={(e) => {
        const d = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
        if (d) set({ press: press + (d * flip * (e.shiftKey ? 5 : 1)) / 20 }, false);
        else if (e.key === 'Home') set({ press: 0 }, false);
        else return;
        e.preventDefault();
      }}
      {...on}
    >
      <p>{press ? <>指圧 <b>{press > 0 ? b : a}で強く押す</b></> : hint}</p>
      <div className="press">
        <span className={left > 50 ? 'more' : ''}>{l}<b>{left}</b></span>
        <div className="press-bar"><i style={{ width: `${left}%` }} /></div>
        <span className={left < 50 ? 'more' : ''}><b>{100 - left}</b>{r}</span>
      </div>
    </div>
  );
};
