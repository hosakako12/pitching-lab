import React, { useRef } from 'react';
import { clamp } from '../sim/rng';
import { usePitchStore } from '../store/usePitchStore';

const PSI: [number, number] = [-60, 150];
const TAU: [number, number] = [-50, 60];

const LANDMARKS = [
  { label: 'シンカー', psi: -15, tau: 25 },
  { label: '直球', psi: 10, tau: 0 },
  { label: 'カット', psi: 68, tau: -45 },
  { label: 'ジャイロ', psi: 95, tau: 28 },
  { label: 'スイーパー', psi: 115, tau: 48 },
  { label: 'カーブ', psi: 132, tau: -10 },
];

const px = (v: number) => ((v - PSI[0]) / (PSI[1] - PSI[0])) * 100;
const py = (v: number) => ((v - TAU[0]) / (TAU[1] - TAU[0])) * 100;

/** Two degrees of freedom of the wrist on one surface: cut (x) and tilt (y). */
export const WristPadControl: React.FC = () => {
  const psi = usePitchStore((s) => s.input.psi);
  const tau = usePitchStore((s) => s.input.tau);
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
    <div
      className="pad"
      role="group"
      aria-label={`手首の向き 切り角${psi}度 傾き${tau}度`}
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
        <span key={l.label} className="pad-mark" style={{ left: `${px(l.psi)}%`, top: `${py(l.tau)}%` }}>
          {l.label}
        </span>
      ))}
      <i className="pad-x" style={{ left: `${px(psi)}%` }} />
      <i className="pad-y" style={{ top: `${py(tau)}%` }} />
      <i className="pad-dot" style={{ left: `${px(psi)}%`, top: `${py(tau)}%` }} />
    </div>
  );
};
