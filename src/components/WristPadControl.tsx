import React, { useRef } from 'react';
import { INPUT_LIMITS, PITCH_RECIPES } from '../sim/pitchModel';
import { clamp } from '../sim/rng';
import { usePitchStore } from '../store/usePitchStore';

const { psi: PSI, tau: TAU } = INPUT_LIMITS;
const px = (v: number) => ((v - PSI[0]) / (PSI[1] - PSI[0])) * 100;
const py = (v: number) => ((v - TAU[0]) / (TAU[1] - TAU[0])) * 100;

/** Where the hand of each pitch sits on the pad; names near the rim are pulled in so they stay readable. */
const LANDMARKS = ([
  ['シンカー', 'sinker'], ['直球', 'fourSeam'], ['カット', 'cutter'],
  ['ジャイロ', 'gyroSlider'], ['スイーパー', 'sweeper'], ['カーブ', 'curveball'],
] as const).map(([label, id]) => {
  const { psi, tau } = PITCH_RECIPES.find((r) => r.id === id)!.input;
  return { label, x: clamp(px(psi), 9, 91), y: clamp(py(tau), 27, 89) };
});

const KEYS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/**
 * Two degrees of freedom of the wrist on one surface: cut (x) and tilt (y). A left hand turns the other way round, so
 * its pad is mirrored: dragging sideways always turns the hand on screen the way the finger moves.
 */
export const WristPadControl: React.FC = () => {
  const psi = usePitchStore((s) => s.input.psi);
  const tau = usePitchStore((s) => s.input.tau);
  const lefty = usePitchStore((s) => s.input.lefty);
  const release = usePitchStore((s) => s.currentResult.release);
  const setInputPartial = usePitchStore((s) => s.setInputPartial);
  const setDragging = usePitchStore((s) => s.setDragging);
  const throwCurrentPitch = usePitchStore((s) => s.throwCurrentPitch);
  const raf = useRef<number | null>(null);
  const pending = useRef<{ psi: number; tau: number } | null>(null);
  const flip = (x: number) => (lefty ? 100 - x : x);

  const update = (el: HTMLElement, x: number, y: number) => {
    const r = el.getBoundingClientRect();
    const across = flip(clamp((x - r.left) / r.width, 0, 1) * 100) / 100;
    pending.current = {
      psi: Math.round(PSI[0] + across * (PSI[1] - PSI[0])),
      tau: Math.round(TAU[0] + clamp((y - r.top) / r.height, 0, 1) * (TAU[1] - TAU[0])),
    };
    raf.current ??= requestAnimationFrame(() => {
      raf.current = null;
      if (pending.current) setInputPartial(pending.current, false);
    });
  };
  const finish = (commit: boolean) => {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    raf.current = null;
    if (commit && pending.current) setInputPartial(pending.current, false);
    pending.current = null;
    setDragging(false);
    if (commit) throwCurrentPitch(true);
  };

  return (
    <div className="twist">
      <p className="twist-read">
        <span>{psi < 0 ? '回内' : '回外'}<b>{Math.abs(psi)}°</b></span>
        <span>回転軸<b>{release.clockText}</b><i>·</i>効率<b>{Math.round(release.eff * 100)}%</b></span>
      </p>
      <div
        className="pad"
        role="group"
        tabIndex={0}
        aria-label={`指と前腕の捻り${psi}度 手首の傾き${tau}度。矢印キーで動かせます`}
        onKeyDown={(e) => {
          const d = KEYS[e.key];
          if (!d) return;
          e.preventDefault();
          const k = e.shiftKey ? 10 : 2;
          setInputPartial({ psi: psi + d[0] * k * (lefty ? -1 : 1), tau: tau + d[1] * k }, false);
        }}
        onPointerDown={(e) => {
          if (!e.isPrimary) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragging(true);
          update(e.currentTarget, e.clientX, e.clientY);
        }}
        onPointerMove={(e) => e.isPrimary && e.buttons > 0 && update(e.currentTarget, e.clientX, e.clientY)}
        onPointerUp={(e) => e.isPrimary && finish(true)}
        onPointerCancel={(e) => e.isPrimary && finish(false)}
      >
        <span className="pad-axis l">{lefty ? '回外' : '回内'}</span>
        <span className="pad-axis r">{lefty ? '回内' : '回外'}</span>
        <span className="pad-axis t">立てる</span>
        <span className="pad-axis b">寝かせる</span>
        {LANDMARKS.map((l) => (
          <span key={l.label} className="pad-mark" style={{ left: `${flip(l.x)}%`, top: `${l.y}%` }}>
            {l.label}
          </span>
        ))}
        <i className="pad-x" style={{ left: `${flip(px(psi))}%` }} />
        <i className="pad-y" style={{ top: `${py(tau)}%` }} />
        <i className="pad-dot" style={{ left: `${flip(px(psi))}%`, top: `${py(tau)}%` }} />
      </div>
    </div>
  );
};
