import React from 'react';
import { courseLabelJa } from '../sim/bullpen';
import { usePitchStore } from '../store/usePitchStore';
import { signed } from './format';

/** Where the glove is held. Inside and outside are named for a batter on the pitcher's own side. */
export const BullpenAim: React.FC = () => {
  const label = usePitchStore((s) => courseLabelJa(s.targetX, s.targetZ, s.input.lefty));
  const lefty = usePitchStore((s) => s.input.lefty);
  return (
    <div className="course">
      <span>{label}</span>
      <em>狙いコース（{lefty ? '左' : '右'}打者）</em>
    </div>
  );
};

/** The session at a glance: number, pitch, speed and break, newest first. */
export const BullpenLog: React.FC = () => {
  const throws = usePitchStore((s) => s.bullpenThrows);
  const lefty = usePitchStore((s) => s.input.lefty);
  if (!throws.length) return null;
  // on the side the ball does not come from
  return (
    <ol className={`log ${lefty ? 'right' : ''}`} aria-label="投球の記録">
      {throws.map(({ n, result: r }) => (
        <li key={n}>
          <i style={{ background: r.pitchColor }} />
          <b>{n}</b>
          <span>{r.pitchLabelJa}</span>
          <span>腕{r.input.alpha}°</span>
          <span>{Math.round(r.release.kmh)} km/h</span>
          <span className="brk">横{signed(r.hbCm)} 縦{signed(r.ivbCm)}</span>
        </li>
      ))}
    </ol>
  );
};

/** Result of the last pitch and the throw button. */
export const BullpenBar: React.FC = () => {
  const last = usePitchStore((s) => s.bullpenThrows[0]);
  const scatter = usePitchStore((s) => s.bullpenScatter);
  const setScatter = usePitchStore((s) => s.setBullpenScatter);
  const clear = usePitchStore((s) => s.clearBullpenThrows);
  const throwIt = usePitchStore((s) => s.throwBullpen);

  // "外角ボール" already says that it is one
  const call = last && (last.callJa === 'ストライク' ? `${last.courseJa} · ストライク` : last.courseJa);
  return (
    <section className="timeline bullpen">
      <div className="result">
        <p aria-live="polite">
          {last ? (
            <>
              <b>{call}</b>
              {last.missCm >= 1 && <span>狙いから {Math.round(last.missCm)} cm</span>}
              {last.deltaKmh !== null && last.deltaSpreadCm !== null ? (
                <span>前回比 {signed(last.deltaKmh)} km/h · 到達差 {Math.round(last.deltaSpreadCm)} cm</span>
              ) : (
                <span>{Math.round(last.result.release.kmh)} km/h · 横 {signed(last.result.hbCm)} 縦 {signed(last.result.ivbCm)} cm</span>
              )}
            </>
          ) : (
            <span>コースをドラッグして「投げる」</span>
          )}
        </p>
        <div className="tools">
          <button type="button" className={`quiet ${scatter ? 'on' : ''}`} aria-pressed={scatter} onClick={() => setScatter(!scatter)}>
            実戦ブレ {scatter ? '有' : '無'}
          </button>
          {last && <button type="button" className="quiet" onClick={clear}>クリア</button>}
        </div>
      </div>
      <button type="button" className="throw" onClick={throwIt}>投げる</button>
    </section>
  );
};
