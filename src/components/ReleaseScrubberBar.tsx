import React, { useMemo, useRef } from 'react';
import { Pause, Play } from 'lucide-react';
import { fracToMs, msToFrac } from '../render/flightTrack';
import { describeRelease, ReleaseClip, T_MAX, T_MIN } from '../render/releaseClip';
import { FINGER_META } from '../sim/releaseKinematics';
import { usePitchStore } from '../store/usePitchStore';

/** Width of one finger label (12px glyph + padding); a five-finger grip closes up to stay clear of the play button */
const LABEL_PX = 25;
const LABEL_TIGHT_PX = 19;
const TICKS = Array.from({ length: T_MAX - T_MIN + 1 }, (_, i) => T_MIN + i);

/**
 * One ruler from the layback to the mitt: the 30 ms of the release keep their fine scale on the left, the flight
 * is compressed on the right. Drag anywhere to scrub, tap a finger or the mitt to jump there.
 */
export const ReleaseScrubberBar: React.FC = () => {
  const current = usePitchStore((s) => s.currentResult);
  const flight = current.flightTimeMs;
  const t = Math.min(usePitchStore((s) => s.releaseTimeMs), flight);
  const pct = (ms: number) => msToFrac(ms, flight) * 100;
  const playing = usePitchStore((s) => s.releasePlaying);
  const setTime = usePitchStore((s) => s.setReleaseTimeMs);
  const setPlaying = usePitchStore((s) => s.setReleasePlaying);
  const track = useRef<HTMLDivElement>(null);

  const clip = useMemo(() => new ReleaseClip(current), [current]);
  const text = useMemo(() => describeRelease(clip, current), [clip, current]);
  const marks = clip.contacts.filter((c) => c.weight > 0);
  const label = marks.length > 4 ? LABEL_TIGHT_PX : LABEL_PX;
  const flightTicks = Array.from({ length: Math.floor(flight / 50) }, (_, i) => (i + 1) * 50).filter((ms) => ms < flight - 8);

  const seek = (x: number) => {
    const r = track.current!.getBoundingClientRect();
    setPlaying(false);
    setTime(fracToMs((x - r.left) / r.width, flight));
  };
  const jump = (ms: number) => {
    setPlaying(false);
    setTime(ms);
  };
  const step = (dir: number, big: boolean) =>
    jump(t + dir * (t > T_MAX || (dir > 0 && t >= T_MAX) ? (big ? 20 : 4) : big ? 1 : 0.2));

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
                  style={{
                    left: `calc(${pct(0)}% - ${(marks.length - 1 - i) * label}px)`,
                    paddingInline: (label - 13) / 2,
                  }}
                  onClick={() => jump(c.releaseMs)}
                  aria-label={`${FINGER_META[c.id].nameJa} ${c.releaseMs.toFixed(1)}ミリ秒で離れる`}
                >
                  {FINGER_META[c.id].shortJa}
                </button>
              );
            })}
            <button
              type="button"
              className={`mark ${t >= flight ? 'last' : ''}`}
              style={{ left: '100%' }}
              onClick={() => jump(flight)}
              aria-label="捕手のミットに届く瞬間"
            >
              捕手
            </button>
          </div>
          <div
            ref={track}
            className="ruler-track"
            role="slider"
            tabIndex={0}
            aria-label="リリースから捕球までの時刻"
            aria-valuemin={T_MIN}
            aria-valuemax={Math.round(flight)}
            aria-valuenow={t}
            aria-valuetext={`${t.toFixed(t > T_MAX ? 0 : 1)}ミリ秒`}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') step(-1, e.shiftKey);
              if (e.key === 'ArrowRight') step(1, e.shiftKey);
              if (e.key === 'Home') jump(0);
              if (e.key === 'End') jump(flight);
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
            <i className="split" style={{ left: `${pct(T_MAX)}%` }} />
            {flightTicks.map((ms) => (
              <i key={`f${ms}`} className={ms % 100 === 0 ? 'five' : ''} style={{ left: `${pct(ms)}%` }} />
            ))}
            <i className="five" style={{ left: '100%' }} />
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
