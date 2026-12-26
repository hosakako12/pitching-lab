import React, { useMemo, useRef } from 'react';
import { Pause, Play } from 'lucide-react';
import { describeRelease, ReleaseClip, T_MAX, T_MIN } from '../render/releaseClip';
import { FINGER_META } from '../sim/releaseKinematics';
import { usePitchStore } from '../store/usePitchStore';

const pct = (ms: number) => ((ms - T_MIN) / (T_MAX - T_MIN)) * 100;
/** Width of one finger label (12px glyph + padding) */
const LABEL_PX = 25;
const TICKS = Array.from({ length: T_MAX - T_MIN + 1 }, (_, i) => T_MIN + i);

/** Millisecond ruler: drag anywhere to scrub, tap a finger to jump to the instant it leaves the ball. */
export const ReleaseScrubberBar: React.FC = () => {
  const current = usePitchStore((s) => s.currentResult);
  const t = usePitchStore((s) => s.releaseTimeMs);
  const playing = usePitchStore((s) => s.releasePlaying);
  const setTime = usePitchStore((s) => s.setReleaseTimeMs);
  const setPlaying = usePitchStore((s) => s.setReleasePlaying);
  const track = useRef<HTMLDivElement>(null);

  const clip = useMemo(() => new ReleaseClip(current), [current]);
  const text = useMemo(() => describeRelease(clip, current), [clip, current]);
  const marks = clip.contacts.filter((c) => c.weight > 0);

  const seek = (x: number) => {
    const r = track.current!.getBoundingClientRect();
    setPlaying(false);
    setTime(T_MIN + Math.min(1, Math.max(0, (x - r.left) / r.width)) * (T_MAX - T_MIN));
  };
  const jump = (ms: number) => {
    setPlaying(false);
    setTime(ms);
  };

  return (
    <section className="timeline">
      <div className="timeline-row">
        <button
          type="button"
          className="play"
          onClick={() => setPlaying(!playing)}
          aria-label={playing ? '一時停止' : '再生'}
        >
          {playing ? <Pause size={15} fill="currentColor" strokeWidth={0} /> : <Play size={15} fill="currentColor" strokeWidth={0} />}
        </button>
        <div className="ruler">
          <div className="ruler-marks">
            {marks.map((c, i) => {
              // the hand lets go within 2 ms: labels sit side by side, ending on the last finger; ticks stay exact
              return (
                <button
                  key={c.id}
                  type="button"
                  className={`mark ${c.isLast ? 'last' : ''} ${t >= c.releaseMs ? 'gone' : ''}`}
                  style={{ left: `calc(${pct(0)}% - ${(marks.length - 1 - i) * LABEL_PX}px)` }}
                  onClick={() => jump(c.releaseMs)}
                  aria-label={`${FINGER_META[c.id].nameJa} ${c.releaseMs.toFixed(1)}ミリ秒で離れる`}
                >
                  {FINGER_META[c.id].shortJa}
                </button>
              );
            })}
          </div>
          <div
            ref={track}
            className="ruler-track"
            role="slider"
            tabIndex={0}
            aria-label="リリース時刻"
            aria-valuemin={T_MIN}
            aria-valuemax={T_MAX}
            aria-valuenow={t}
            aria-valuetext={`${t.toFixed(1)}ミリ秒`}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') jump(t - (e.shiftKey ? 1 : 0.2));
              if (e.key === 'ArrowRight') jump(t + (e.shiftKey ? 1 : 0.2));
              if (e.key === 'Home') jump(0);
            }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              seek(e.clientX);
            }}
            onPointerMove={(e) => e.buttons > 0 && seek(e.clientX)}
          >
            {TICKS.map((ms) => (
              <i key={ms} className={ms === 0 ? 'zero' : ms % 5 === 0 ? 'five' : ''} style={{ left: `${pct(ms)}%` }} />
            ))}
            {marks.map((c) => (
              <i key={c.id} className={`leave ${c.isLast ? 'last' : ''}`} style={{ left: `${pct(c.releaseMs)}%` }} />
            ))}
            <span className="playhead" style={{ left: `${pct(t)}%` }} />
          </div>
        </div>
      </div>
      <p className="cause">
        {text.cause}
        <b>{text.effect}</b>
      </p>
    </section>
  );
};
