import React, { useMemo } from 'react';
import * as THREE from 'three';
import { SEAM_GRIP_LIST, type SeamGripId } from '../sim/pitchModel';
import { gripContacts, gripOrientation, seamPoint } from '../render/releaseClip';
import { usePitchStore } from '../store/usePitchStore';

/** Looking down on the fingertips, the way a pitcher checks the grip. */
const VIEW = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), (40 * Math.PI) / 180);

/** Projected from the very same seam curve and contact points the 3-D hand uses. */
const GripDiagram: React.FC<{ id: SeamGripId }> = ({ id }) => {
  const d = useMemo(() => {
    const q = gripOrientation(id).clone().premultiply(VIEW);
    const N = 432;
    const pts = Array.from({ length: N + 1 }, (_, i) => seamPoint((i / N) * Math.PI * 2).applyQuaternion(q));
    let line = '';
    let ticks = '';
    let pen = false;
    pts.forEach((p, i) => {
      if (p.z < 0.02) {
        pen = false;
        return;
      }
      const x = p.x * 30;
      const y = -p.y * 30;
      line += `${pen ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
      pen = true;
      if (i % 6 === 0 && i < N) {
        const t = pts[(i + 1) % N].clone().sub(p).normalize();
        const s = new THREE.Vector3().crossVectors(p, t);
        for (const g of [-1, 1]) {
          const e = p.clone().addScaledVector(s, 0.10 * g).addScaledVector(t, 0.05);
          ticks += `M${x.toFixed(1)} ${y.toFixed(1)}L${(e.x * 30).toFixed(1)} ${(-e.y * 30).toFixed(1)}`;
        }
      }
    });
    const pads = gripContacts(id).map((c) => ({ id: c.id, n: c.n.clone().applyQuaternion(VIEW) })).filter((c) => c.n.z > 0.1);
    return { line, ticks, pads };
  }, [id]);
  return (
    <svg viewBox="-33 -33 66 66" aria-hidden="true">
      <circle r="30" className="gd-ball" />
      <path d={d.line} className="gd-seam" />
      <path d={d.ticks} className="gd-stitch" />
      {d.pads.map((p) => (
        <ellipse
          key={p.id}
          cx={p.n.x * 30}
          cy={-p.n.y * 30 + 2.5}
          rx={6.2}
          ry={8.6}
          transform={`rotate(${(p.n.x * 16).toFixed(1)} ${(p.n.x * 30).toFixed(1)} ${(-p.n.y * 30).toFixed(1)})`}
          className="gd-pad"
        />
      ))}
    </svg>
  );
};

export const SeamGripSelector: React.FC = () => {
  const seam = usePitchStore((s) => s.input.seam);
  const ssw = usePitchStore((s) => s.currentResult.release.ssw);
  const off = usePitchStore((s) => s.disableSswPreview);
  const setSeam = usePitchStore((s) => s.setSeam);
  const setOff = usePitchStore((s) => s.setDisableSswPreview);
  const spec = SEAM_GRIP_LIST.find((g) => g.id === seam)!;

  return (
    <div className="grips">
      <div className="grip-row" role="radiogroup" aria-label="縫い目のかけ方">
        {SEAM_GRIP_LIST.map((g) => (
          <button
            key={g.id}
            type="button"
            role="radio"
            aria-checked={g.id === seam}
            className={`grip ${g.id === seam ? 'on' : ''}`}
            onClick={() => setSeam(g.id)}
          >
            <GripDiagram id={g.id} />
            <span>{g.shortJa.replace('掛け', '')}</span>
          </button>
        ))}
      </div>
      <div className="grip-note">
        <p>{spec.fingerNoteJa}</p>
        {ssw >= 0.03 && (
          <button
            type="button"
            className={`quiet ${off ? 'on' : ''}`}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              setOff(true);
            }}
            onPointerUp={() => setOff(false)}
            onPointerCancel={() => setOff(false)}
          >
            長押しで縫い目効果を消す
          </button>
        )}
      </div>
    </div>
  );
};
