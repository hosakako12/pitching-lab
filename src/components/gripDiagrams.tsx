import React, { useMemo } from 'react';
import * as THREE from 'three';
import { fingerJoints, gripContacts, gripOrientation, gripPose, ReleaseClip, seamPoint } from '../render/releaseClip';
import { BALL_RADIUS_M } from '../sim/physics';
import { resolveGripStyle, simulateBreakingPitch, type GripStyleId, type SeamGripId } from '../sim/pitchModel';
import { FINGER_ORDER } from '../sim/releaseKinematics';
import { usePitchStore } from '../store/usePitchStore';

/** Everything is worked out for a right hand; a left hand is its mirror image, as in the 3-D view. */
const MIRROR = 'scale(-1 1)';

/** Looking down on the fingertips, the way a pitcher checks the grip. */
const VIEW = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), (40 * Math.PI) / 180);

/** Seams under the finger pads, projected from the very same seam curve and contact points the 3-D hand uses. */
export const SeamDiagram: React.FC<{ seam: SeamGripId; gripStyle: GripStyleId; lefty: boolean }> = ({ seam, gripStyle, lefty }) => {
  const d = useMemo(() => {
    const q = gripOrientation(seam, gripStyle).clone().premultiply(VIEW);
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
    const pads = gripContacts(seam, gripStyle)
      .map((c) => ({ ...c, n: c.n.clone().applyQuaternion(VIEW) }))
      .filter((c) => c.n.z > 0.1);
    return { line, ticks, pads };
  }, [seam, gripStyle]);
  return (
    <svg viewBox="-33 -33 66 66" aria-hidden="true">
      <g transform={lefty ? MIRROR : undefined}>
      <circle r="30" className="gd-ball" />
      <path d={d.line} className="gd-seam" />
      <path d={d.ticks} className="gd-stitch" />
      {d.pads.map((p) => (
        // a finger standing on its tip leaves a small round print, one on the side of the ball a narrow one
        <ellipse
          key={p.id}
          cx={p.n.x * 30}
          cy={-p.n.y * 30 + (p.onTip ? 0 : 2.5)}
          rx={p.onTip ? 4.4 : 6.2 * Math.max(0.55, Math.sqrt(1 - p.n.x * p.n.x))}
          ry={p.onTip ? 4.4 : 8.6}
          transform={`rotate(${(p.n.x * 16).toFixed(1)} ${(p.n.x * 30).toFixed(1)} ${(-p.n.y * 30).toFixed(1)})`}
          className="gd-pad"
        />
      ))}
      </g>
    </svg>
  );
};

/** px per millimetre of the close-up: the whole print of a fingertip, about 13 mm wide, stays in sight as it slides. */
const LENS = 2.4;

/** The seam under the finger that owns the grip, straight on, with the print of that finger where it has been slid to. */
export const SeamCloseUp: React.FC = () => {
  const seam = usePitchStore((s) => s.input.seam);
  const style = usePitchStore((s) => resolveGripStyle(s.input));
  const mm = usePitchStore((s) => s.input.seamMm ?? 0);
  const lefty = usePitchStore((s) => s.input.lefty);
  const d = useMemo(() => {
    const { lock } = gripPose(seam, style);
    const n = gripContacts(seam, style).find((c) => c.id === lock)!.n;
    const up = new THREE.Vector3(0, 1, 0).addScaledVector(n, -n.y).normalize();
    const side = new THREE.Vector3().crossVectors(up, n);
    const q = gripOrientation(seam, style);
    const S = BALL_RADIUS_M * 1000 * LENS;
    const N = 432;
    const see = (p: THREE.Vector3) => `${(p.dot(side) * S).toFixed(1)} ${(-p.dot(up) * S).toFixed(1)}`;
    const pts = Array.from({ length: N + 1 }, (_, i) => seamPoint((i / N) * Math.PI * 2).applyQuaternion(q));
    let line = '';
    let ticks = '';
    let pen = false;
    pts.forEach((p, i) => {
      if (p.dot(n) < 0.8) {
        pen = false;
        return;
      }
      line += `${pen ? 'L' : 'M'}${see(p)}`;
      pen = true;
      if (i % 4 || i === N) return;
      const t = pts[i + 1].clone().sub(p).normalize();
      const s = new THREE.Vector3().crossVectors(p, t);
      for (const g of [-1, 1]) ticks += `M${see(p)}L${see(p.clone().addScaledVector(s, 0.1 * g).addScaledVector(t, 0.05))}`;
    });
    return { line, ticks };
  }, [seam, style]);
  return (
    <svg className="close-up" viewBox="-22 -22 44 44" aria-hidden="true">
      <g transform={lefty ? MIRROR : undefined}>
        <circle r="22" className="gd-ball" />
        <path d={d.line} className="gd-seam" />
        <path d={d.ticks} className="gd-stitch" />
        <ellipse cx={mm * LENS} cy="3" rx={6.4 * LENS} ry={8.4 * LENS} className="gd-pad" />
      </g>
    </svg>
  );
};

/** From behind the thumb, slightly above: every grip is told apart by its silhouette. */
const EYE = new THREE.Quaternion().setFromEuler(new THREE.Euler((14 * Math.PI) / 180, (48 * Math.PI) / 180, 0, 'XYZ'));
const K = 480; // px per metre
const WIDTH: Record<string, number> = { thumb: 9.4, index: 8.4, middle: 8.6, ring: 8.2, pinky: 7.2 };

interface Limb { id: string; d: string; w: number; z: number; last: boolean }
const handCache = new Map<GripStyleId, { back: Limb[]; front: Limb[] }>();

/** The bones of the 3-D hand at the moment of release, seen from the ball centre. */
function handLimbs(gripStyle: GripStyleId) {
  const hit = handCache.get(gripStyle);
  if (hit) return hit;
  const clip = new ReleaseClip(simulateBreakingPitch({
    input: { alpha: 40, psi: 0, tau: 0, gripStyle, seam: 'four', effort: 1, grip: 0.7, lefty: false },
  }));
  const pose = clip.sample(0, clip.createPose());
  const ball = pose.ballPos.clone().sub(pose.wristPos).applyQuaternion(pose.handW.clone().invert());
  const see = (p: THREE.Vector3) => p.clone().sub(ball).applyQuaternion(EYE);
  const path = (pts: THREE.Vector3[]) => pts.map((p, i) => `${i ? 'L' : 'M'}${(p.x * K).toFixed(1)} ${(-p.y * K).toFixed(1)}`).join('');
  const limbs: Limb[] = [];
  const wrist = see(new THREE.Vector3(0.002, 0.012, 0));
  for (const id of FINGER_ORDER) {
    const j = fingerJoints(id, pose.joints[id]);
    // the stroke has round ends: stop it half a width short of the fingertip
    j[3].add(j[2].clone().sub(j[3]).setLength(WIDTH[id] / 2 / K));
    const v = j.map(see);
    if (id !== 'thumb') limbs.push({ id: `${id}-palm`, d: path([wrist, v[0]]), w: 13, z: -1, last: false });
    limbs.push({ id, d: path(v), w: WIDTH[id], z: (v[2].z + v[3].z) / 2, last: id === clip.last.id });
  }
  limbs.sort((a, b) => a.z - b.z);
  const out = { back: limbs.filter((l) => l.z < 0), front: limbs.filter((l) => l.z >= 0) };
  handCache.set(gripStyle, out);
  return out;
}

/** Hand on the ball, drawn from the pose of the 3-D hand. The finger that leaves last is marked. */
export const HandIcon: React.FC<{ gripStyle: GripStyleId; lefty: boolean }> = ({ gripStyle, lefty }) => {
  const { back, front } = handLimbs(gripStyle);
  const draw = (l: Limb) => (
    <g key={l.id}>
      <path d={l.d} className="hi-edge" strokeWidth={l.w + 1.8} />
      <path d={l.d} className={l.last ? 'hi-limb last' : 'hi-limb'} strokeWidth={l.w} />
    </g>
  );
  return (
    <svg viewBox={lefty ? '-38 -27 72 72' : '-34 -27 72 72'} aria-hidden="true">
      <g transform={lefty ? MIRROR : undefined}>
        {back.map(draw)}
        <circle r={0.0366 * K} className="gd-ball" />
        {front.map(draw)}
      </g>
    </svg>
  );
};
