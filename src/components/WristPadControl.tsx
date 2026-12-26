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
  return { label, x: clamp(px(psi), 9, 92), y: clamp(py(tau), 27, 89) };
});

/** Two degrees of freedom of the wrist on one surface: cut (x) and tilt (y). */
export const WristPadControl: React.FC = () => {
  const psi = usePitchStore((s) => s.input.psi);
  const tau = usePitchStore((s) => s.input.tau);
  const release = usePitchStore((s) => s.currentResult.release);
  const setInputPartial = usePitchStore((s) => s.setInputPartial);
  const setDragging = usePitchStore((s) => s.setDragging);
  const throwCurrentPitch = usePitchStore((s) => s.throwCurrentPitch);
  const raf = useRef<number | null>(null);
  const pending = useRef<{ psi: number; tau: number } | null>(null);

  const update = (el: HTMLElement, x: number, y: number) => {
    const r = el.getBoundingClientRect();
    pending.current = {
      psi: Math.round(PSI[0] + clamp((x - r.left) / r.width, 0, 1) * (PSI[1] - PSI[0])),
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
      aria-label={`指と前腕の捻り${psi}度 手首の傾き${tau}度`}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
        update(e.currentTarget, e.clientX, e.clientY);
      }}
      onPointerMove={(e) => e.buttons > 0 && update(e.currentTarget, e.clientX, e.clientY)}
      onPointerUp={() => finish(true)}
      onPointerCancel={() => finish(false)}
    >
      <span className="pad-axis l">回内</span>
      <span className="pad-axis r">回外</span>
      <span className="pad-axis t">立てる</span>
      <span className="pad-axis b">寝かせる</span>
      {LANDMARKS.map((l) => (
        <span key={l.label} className="pad-mark" style={{ left: `${l.x}%`, top: `${l.y}%` }}>
          {l.label}
        </span>
      ))}
      <i className="pad-x" style={{ left: `${px(psi)}%` }} />
      <i className="pad-y" style={{ top: `${py(tau)}%` }} />
      <i className="pad-dot" style={{ left: `${px(psi)}%`, top: `${py(tau)}%` }} />
    </div>
    </div>
  );
};
