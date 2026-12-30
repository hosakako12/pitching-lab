import React from 'react';
import { INPUT_LIMITS, PITCH_RECIPES, type PitcherInput } from '../sim/pitchModel';
import { clamp } from '../sim/rng';
import { usePitchStore } from '../store/usePitchStore';
import { inSteps, NEAR_PX, twistDrag } from './relativeDrag';
import { useRelativeDrag } from './useRelativeDrag';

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

/** Whether a finger came down on the dot, where it works finely. */
const nearDot = ({ psi, tau }: PitcherInput, x: number, y: number, box: DOMRect, lefty: boolean) =>
  Math.hypot(
    x - box.left - ((lefty ? 100 - px(psi) : px(psi)) / 100) * box.width,
    y - box.top - (py(tau) / 100) * box.height,
  ) <= NEAR_PX;

/**
 * Two degrees of freedom of the wrist on one surface: cut (x) and tilt (y). A left hand turns the other way round, so
 * its pad is mirrored: dragging sideways always turns the hand on screen the way the finger moves. A finger on the dot
 * turns it in half degrees at a third of the pace; a tap elsewhere goes straight there.
 */
export const WristPadControl: React.FC = () => {
  const psi = usePitchStore((s) => s.input.psi);
  const tau = usePitchStore((s) => s.input.tau);
  const lefty = usePitchStore((s) => s.input.lefty);
  const release = usePitchStore((s) => s.currentResult.release);
  const setInputPartial = usePitchStore((s) => s.setInputPartial);
  const flip = (x: number) => (lefty ? 100 - x : x);

  const on = useRelativeDrag({
    axis: 'both',
    value: (from, dx, dy, { x, y, box }) => {
      const { speed, step } = twistDrag(nearDot(from, x, y, box, lefty));
      const across = (dx / box.width) * (PSI[1] - PSI[0]) * (lefty ? -1 : 1);
      return {
        psi: inSteps(from.psi + across * speed, step),
        tau: inSteps(from.tau + (dy / box.height) * (TAU[1] - TAU[0]) * speed, step),
      };
    },
    tap: (x, y, box) => {
      if (nearDot(usePitchStore.getState().input, x, y, box, lefty)) return null;
      const across = flip(clamp((x - box.left) / box.width, 0, 1) * 100) / 100;
      return {
        psi: Math.round(PSI[0] + across * (PSI[1] - PSI[0])),
        tau: Math.round(TAU[0] + clamp((y - box.top) / box.height, 0, 1) * (TAU[1] - TAU[0])),
      };
    },
  });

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
        {...on}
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
