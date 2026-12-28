import React, { useRef } from 'react';
import { INPUT_LIMITS } from '../sim/pitchModel';
import { clamp } from '../sim/rng';
import { usePitchStore } from '../store/usePitchStore';

const SLOTS = [
  { label: 'オーバー', alpha: 72 },
  { label: 'スリークォーター', alpha: 40 },
  { label: 'サイド', alpha: 0 },
  { label: 'アンダー', alpha: -22 },
];
const A = INPUT_LIMITS.alpha;
const CX = 26;
const CY = 82;
const R = 72;
const at = (deg: number, r = R) => {
  const a = (deg * Math.PI) / 180;
  return [CX + r * Math.cos(a), CY - r * Math.sin(a)] as const;
};

/** Protractor seen from behind the pitcher. Drag the hand along the arc. */
export const ArmAngleControl: React.FC = () => {
  const alpha = usePitchStore((s) => s.input.alpha);
  const lefty = usePitchStore((s) => s.input.lefty);
  const height = usePitchStore((s) => s.currentResult.release.posWorld[2]);
  const setInputPartial = usePitchStore((s) => s.setInputPartial);
  const setDragging = usePitchStore((s) => s.setDragging);
  const throwCurrentPitch = usePitchStore((s) => s.throwCurrentPitch);
  const svg = useRef<SVGSVGElement>(null);
  const moved = useRef(false);

  const update = (x: number, y: number) => {
    const m = svg.current?.getScreenCTM();
    if (!m) return;
    const p = new DOMPoint(x, y).matrixTransform(m.inverse());
    const dx = (lefty ? 124 - p.x : p.x) - CX;
    const next = Math.round(clamp((Math.atan2(CY - p.y, Math.max(3, dx)) * 180) / Math.PI, A[0], A[1]));
    moved.current = true;
    if (next !== alpha) setInputPartial({ alpha: next }, false);
  };
  const [hx, hy] = at(alpha);
  const [ax, ay] = at(A[0]);
  const [bx, by] = at(A[1]);

  return (
    <div className="arm">
      <svg
        ref={svg}
        viewBox="0 0 124 124"
        role="slider"
        tabIndex={0}
        aria-label="腕の角度"
        aria-valuemin={A[0]}
        aria-valuemax={A[1]}
        aria-valuenow={alpha}
        aria-valuetext={`${alpha}度`}
        onKeyDown={(e) => {
          const d = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -1 : 0;
          if (!d) return;
          e.preventDefault();
          setInputPartial({ alpha: alpha + d * (e.shiftKey ? 5 : 1) }, false);
        }}
        onPointerDown={(e) => {
          if (!e.isPrimary) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragging(true);
          update(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => e.isPrimary && e.buttons > 0 && update(e.clientX, e.clientY)}
        onPointerUp={(e) => {
          if (!e.isPrimary) return;
          setDragging(false);
          if (moved.current) throwCurrentPitch(true);
          moved.current = false;
        }}
        onPointerCancel={() => setDragging(false)}
      >
        <g transform={lefty ? 'translate(124 0) scale(-1 1)' : undefined}>
          <path d={`M${ax} ${ay}A${R} ${R} 0 0 0 ${bx} ${by}`} className="arm-arc" />
          {Array.from({ length: (A[1] - A[0]) / 5 + 1 },(_, i) => A[0] + i * 5).map((d) => {
            const [x1, y1] = at(d, R + 4);
            const [x2, y2] = at(d, R + (d % 10 === 0 ? 10 : 7));
            return <line key={d} x1={x1} y1={y1} x2={x2} y2={y2} className="arm-tick" />;
          })}
          <line x1={CX} y1={CY} x2={hx} y2={hy} className="arm-limb" />
          <circle cx={CX} cy={CY} r="2.5" className="arm-joint" />
          <circle cx={hx} cy={hy} r="7" className="arm-hand" />
        </g>
      </svg>
      <div className="arm-side">
        <div className="big">
          {alpha}
          <small>°</small>
          <em>リリース高 {height.toFixed(2)} m</em>
        </div>
        <div className="options">
          {SLOTS.map((s) => (
            <button
              key={s.label}
              type="button"
              className={Math.abs(alpha - s.alpha) <= 6 ? 'on' : ''}
              aria-pressed={Math.abs(alpha - s.alpha) <= 6}
              onClick={() => setInputPartial({ alpha: s.alpha }, true)}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
