import * as THREE from 'three';
import { BALL_RADIUS_M } from '../sim/physics';
import {
  activePress, resolveGripStyle, resolveSeam, type GripStyleId, type PitchSimulationResult, type SeamGripId, type SeamOrientationId,
} from '../sim/pitchModel';
import {
  computeReleaseFrame,
  CROWN_WRAP,
  FINGER_ORDER,
  pressShare,
  pronationShare,
  RELEASE_FLEX,
  RELEASE_FOREARM,
  sideCutShare,
  solveFingerForces,
  topspinShare,
  type FingerId,
} from '../sim/releaseKinematics';
import rigJson from './handRig.json';

/**
 * Release choreography: a pure function of time.
 *
 *   elbow -> forearm pitch -> pronation / supination -> ulnar deviation -> wrist flexion -> 5 finger IK
 *
 * Scene axes (right-handed pitcher seen from behind): +X pitcher's right, +Y up, -Z toward home.
 * Hand space: origin at the wrist crease, +Y to the fingertips, palm faces -Z, thumb on -X.
 * The ball centre at release (t = 0) is the scene origin. Left-handers are mirrored by the caller.
 */
export const T_MIN = -15;
export const T_MAX = 15;

const RAD = Math.PI / 180;
const R = BALL_RADIUS_M;
const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
const v3 = (a: number[]) => new THREE.Vector3(a[0], a[1], a[2]);
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Monotone cubic (Fritsch–Carlson): no overshoot, continuous joint velocity. */
function pchip(keys: Array<[number, number]>) {
  const n = keys.length;
  const h: number[] = [];
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    h.push(keys[i + 1][0] - keys[i][0]);
    d.push((keys[i + 1][1] - keys[i][1]) / h[i]);
  }
  const m = keys.map((_, i) => {
    if (i === 0) return d[0];
    if (i === n - 1) return d[n - 2];
    if (d[i - 1] * d[i] <= 0) return 0;
    const w1 = 2 * h[i] + h[i - 1];
    const w2 = h[i] + 2 * h[i - 1];
    return (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
  });
  return (x: number) => {
    if (x <= keys[0][0]) return keys[0][1];
    if (x >= keys[n - 1][0]) return keys[n - 1][1];
    let i = 0;
    while (x > keys[i + 1][0]) i++;
    const t = (x - keys[i][0]) / h[i];
    const t2 = t * t;
    const t3 = t2 * t;
    return (
      keys[i][1] * (2 * t3 - 3 * t2 + 1) +
      h[i] * m[i] * (t3 - 2 * t2 + t) +
      keys[i + 1][1] * (-2 * t3 + 3 * t2) +
      h[i] * m[i + 1] * (t3 - t2)
    );
  };
}

/** Motion of a joint for a fastball, and for a topspin pitch; everything between is a blend (see topspinShare). */
const blend = (fast: Array<[number, number]>, top: Array<[number, number]>) => {
  const a = pchip(fast);
  const b = pchip(top);
  return (t: number, share: number) => a(t) + (b(t) - a(t)) * share;
};
/**
 * Wrist flexion (deg): the ball's inertia holds the hand laid back, then it unhinges over the last 12 ms, no faster than
 * a wrist can (some 4000 deg/s), and is slowed down once the ball has gone.
 * On a curveball it is already past straight at release: the fingers have come over the top of the ball.
 */
const wristFlex = blend(
  [[-15, -62], [-12, -61], [-9, -53], [-5, -37.5], [-3, -29.7], [-1.5, -23.8], [0, RELEASE_FLEX[0]], [2, -10], [5, 3], [9, 20], [15, 42]],
  [[-15, -46], [-12, -36.5], [-9, -25], [-5, -9.5], [-3, -1.7], [-1.5, 4.2], [0, RELEASE_FLEX[1]], [2, 13], [5, 18], [9, 32], [15, 52]],
);
/** Forearm pitch (deg): deep layback -> whipped through vertical -> down into the follow-through. */
const forearmPitch = blend(
  [[-15, -46], [-9, -26], [-4, -6], [0, RELEASE_FOREARM[0]], [4, 12], [9, 22], [15, 35]],
  [[-15, -46], [-9, -24], [-4, 3], [0, RELEASE_FOREARM[1]], [4, 27], [9, 38], [15, 50]],
);
/** Elbow travel toward home (m, visually compressed). */
const elbowDrive = pchip([[-15, -0.090], [-6, -0.030], [0, 0], [6, 0.009], [15, 0.018]]);
/** The body adds what velocity the arm curves lack over the last ms, and the arm brakes once the ball is gone. */
const DRIFT_IN = 4.4;
const DRIFT_OUT = 0.8;
/**
 * Forearm rotation relative to release (deg): every pitch pronates through the finish.
 * - Fastball: mild pre-release supination, crisp pronation right after 0 ms.
 * - Side-cut (cutter / slider / sweeper): holds the cut angle briefly past 0 ms so outer fingers clear the ball cleanly before pronating.
 * - Pronated (changeup / sinker / splitter): turns the thumb down (doorknob pronation) harder right through release.
 * - Curveball: holds the karate-chop until the fingers drop clear of the ball, then turns over.
 */
const pronFast = pchip([[-15, 10], [-6, 5], [0, 0], [2, -5], [5, -22], [9, -46], [15, -70]]);
const pronSide = pchip([[-15, 3], [-6, 2], [0, 0], [2.5, -2], [5.5, -14], [9.5, -36], [15, -62]]);
const pronTurn = pchip([[-15, 14], [-6, 8], [-2, 3], [0, 0], [2, -8], [5, -28], [9, -54], [15, -76]]);
const pronTop = pchip([[-15, 0], [-6, 0], [0, 0], [4, -2], [7, -12], [10, -30], [15, -58]]);
const pronation = (t: number, top: number, side: number, pron: number) => {
  const base = pronFast(t) + (pronTurn(t) - pronFast(t)) * pron;
  const cut = base + (pronSide(t) - base) * side;
  return cut + (pronTop(t) - cut) * top;
};
/**
 * Follow-through hand pull-off relative to the departing ball (m):
 * - Curveball (`top`): outward first, then down off the front of the ball.
 * - Side-cut (`side`): crisp outward-and-slightly-down slice off the outer seam so middle/ring fingers clear cleanly.
 * - Pronated (`pron`): gentle inward-downward roll-away as the ball slips forward out of the palm/ring.
 */
const DRIFT_OUT_TOP = 1.05;
const DRIFT_OUT_SIDE = 0.94;
const PULL_OUT = 0.054;
const PULL_DOWN = 0.080;
const PULL_SIDE_OUT = 0.036;
const PULL_SIDE_DOWN = 0.024;
const PULL_PRON_IN = -0.024;
const PULL_PRON_DOWN = 0.020;
const pullThrough = (t: number, half: number) => (t <= 0 ? 0 : (t * t) / (t * t + half * half));

interface GripPose {
  /** Contact direction on the ball at release, hand space (az 0 = behind the ball, + = little finger side) */
  contact: Partial<Record<FingerId, [az: number, el: number]>>;
  /** Ball centre in hand space (mm) at release */
  ball: [number, number, number];
  /** Which way the seam runs under the fingertip */
  seam: 'across' | 'along';
  /** Finger the seam is locked to, and how far (deg on the ball) the partner should be from a seam */
  lock: FingerId;
  partner: FingerId;
  partnerGap: number;
  /** Where the side of the folded ring finger rests on the ball (two-finger grips) */
  cradle?: [az: number, el: number];
  /** Fingers that do not lie on their pads: 'tip' = spiked, 'edge' = curled round the side of the ball (OK ring) */
  touch?: Partial<Record<FingerId, 'tip' | 'edge'>>;
}

/** The two-finger grip on each seam placement; every other grip style is derived from it. */
export const GRIP_POSES: Record<SeamOrientationId, GripPose> = {
  four: {
    contact: { thumb: [-76, -39], index: [-22, 42], middle: [21, 48] },
    ball: [-17, 132.5, -62], seam: 'across', lock: 'middle', partner: 'index', partnerGap: 0, cradle: [84, -12],
  },
  two: {
    contact: { thumb: [-76, -39], index: [-26, 42], middle: [25, 47] },
    ball: [-17, 132.5, -62], seam: 'along', lock: 'index', partner: 'middle', partnerGap: 0, cradle: [84, -12],
  },
  index: {
    contact: { thumb: [-76, -39], index: [-22, 44], middle: [22, 46] },
    ball: [-17, 132.5, -62], seam: 'along', lock: 'index', partner: 'middle', partnerGap: 24, cradle: [84, -12],
  },
  slider: {
    contact: { thumb: [-74, -40], index: [-6, 45], middle: [38, 45] },
    ball: [-24, 132.5, -61], seam: 'along', lock: 'middle', partner: 'index', partnerGap: 26, cradle: [80, -24],
  },
  middle: {
    contact: { thumb: [-74, -39], index: [-1, 43], middle: [44, 42] },
    ball: [-27, 131.5, -61], seam: 'along', lock: 'middle', partner: 'index', partnerGap: 14, cradle: [82, -24],
  },
};

type Placement = Pick<GripPose, 'contact' | 'ball' | 'cradle' | 'touch'>;
/** Grips that hold the ball elsewhere: the hand is the same for every seam, only the ball is turned inside it. */
const STYLE_PLACEMENT: Record<'split' | 'circle' | 'threeFinger', Placement & { inner: FingerId; outer: FingerId }> = {
  split: {
    contact: { thumb: [-76, -40], index: [-56, 22], middle: [50, 26] },
    ball: [-17, 134.5, -58], cradle: [84, -24], inner: 'index', outer: 'middle',
  },
  circle: {
    contact: { thumb: [-92, -31], index: [-84, 6], middle: [-14, 48], ring: [29, 44], pinky: [68, -2] },
    ball: [0, 130.5, -58.5], inner: 'middle', outer: 'ring', touch: { index: 'edge' },
  },
  threeFinger: {
    contact: { thumb: [-66, -38], index: [-40, 38], middle: [0, 47], ring: [40, 39], pinky: [76, 14] },
    ball: [-6, 134, -61], inner: 'index', outer: 'middle',
  },
};

const poseCache = new Map<string, GripPose>();
/** Any grip style on any seam placement. */
export function gripPose(seamId: SeamGripId, style: GripStyleId = resolveGripStyle({ seam: seamId })): GripPose {
  const seam = resolveSeam(seamId);
  const base = GRIP_POSES[seam];
  if (style === 'standard') return base;
  const key = `${style}/${seam}`;
  const hit = poseCache.get(key);
  if (hit) return hit;
  const { index, middle } = base.contact as Record<FingerId, [number, number]>;
  const [x, y, z] = base.ball;
  let pose: GripPose;
  if (style === 'shallow') {
    pose = {
      ...base, ball: [x, y + 5, z],
      contact: { thumb: [-76, -46], index: [index[0], index[1] - 5], middle: [middle[0], middle[1] - 5] },
    };
  } else if (style === 'deep') {
    pose = {
      ...base, ball: [x, y - 7, z + 3], cradle: [base.cradle![0] + 4, -18],
      // higher on the ball the meridians close in: spread the fingers a little so they stay side by side
      contact: { ...base.contact, index: [index[0] - 5, index[1] + 4], middle: [middle[0] + 1, middle[1] + 3] },
    };
  } else if (style === 'spike') {
    pose = { ...base, contact: { ...base.contact, index: [index[0] - 4, 17] }, lock: 'middle', partner: 'index', touch: { index: 'tip' } };
  } else {
    const { inner, outer, ...place } = STYLE_PLACEMENT[style];
    const lockInner = base.lock === 'index';
    pose = { ...base, cradle: undefined, ...place, lock: lockInner ? inner : outer, partner: lockInner ? outer : inner };
  }
  poseCache.set(key, pose);
  return pose;
}

// ------------------------------------------------------------------ finger chains
/**
 * Part of the finger that touches the leather: the pulp, the thumb-ward flank of a folded finger, the very tip, or the
 * edge of the pulp on the little-finger side.
 */
type Touch = 'pad' | 'flank' | 'tip' | 'edge';
interface Chain {
  j: THREE.Vector3[];
  axis: THREE.Vector3;
  pad: THREE.Vector3;
  tip: THREE.Vector3;
  /** Centre of the rounded fingertip */
  core: THREE.Vector3;
  /** Skin point and outward normal of each kind of contact */
  touch: Record<Touch, { p: THREE.Vector3; n: THREE.Vector3 }>;
  rest: number[];
  thumb: boolean;
}

const FLANK = 0.0082;
/** Rounded end of a finger: radius (m) and how far off its axis, toward the pulp, a spiked finger touches (deg) */
const TIP_R = 0.007;
const TIP_LEAN = 28;

const CHAINS = {} as Record<FingerId, Chain>;
for (const id of FINGER_ORDER) {
  const f = rigJson.fingers[id];
  const axis = v3(f.axis).normalize();
  const tip = v3(f.joints[3]);
  const along = tip.clone().sub(v3(f.joints[2])).normalize();
  const padN = v3(f.padNormal).normalize();
  const core = tip.clone().addScaledVector(along, -TIP_R);
  const tipN = along.clone().multiplyScalar(Math.cos(TIP_LEAN * RAD)).addScaledVector(padN, Math.sin(TIP_LEAN * RAD)).normalize();
  const edgeN = padN.clone().multiplyScalar(0.6).addScaledVector(axis, 0.8).normalize();
  CHAINS[id] = {
    j: f.joints.map(v3),
    axis,
    pad: v3(f.pad),
    tip,
    core,
    touch: {
      pad: { p: v3(f.pad), n: padN },
      flank: { p: v3(f.joints[2]).lerp(tip, 0.55).addScaledVector(axis, -FLANK), n: axis.clone().negate() },
      tip: { p: core.clone().addScaledVector(tipN, TIP_R), n: tipN },
      edge: { p: v3(f.joints[2]).lerp(tip, 0.6).addScaledVector(edgeN, FLANK), n: edgeN },
    },
    rest: f.restFlexDeg,
    thumb: id === 'thumb',
  };
}

/** Joint state (deg, relative to the sculpted pose): [flex1, flex2, flex3, spread, opposition] */
export type JointState = [number, number, number, number, number];

const BOUNDS: Record<'finger' | 'spiked' | 'thumb', Array<[number, number]>> = {
  finger: [[-32, 66], [-26, 78], [-28, 50], [-20, 20], [0, 0]],
  // the knuckle rides up while the middle joint is folded: PIP 70-85 deg on top of the sculpted 30
  spiked: [[-52, 66], [48, 55], [-14, 34], [-20, 20], [0, 0]],
  thumb: [[-34, 40], [-14, 52], [-22, 58], [-34, 40], [-45, 45]],
};

const qa = new THREE.Quaternion();
const THUMB_LONG = CHAINS.thumb.j[1].clone().sub(CHAINS.thumb.j[0]).normalize();
const THUMB_SPREAD = new THREE.Vector3().crossVectors(THUMB_LONG, CHAINS.thumb.axis).normalize();

/** Hand-space rotation of the three phalanges (relative to the sculpted pose). */
export function fingerRotations(id: FingerId, s: JointState, out: THREE.Quaternion[]): void {
  const c = CHAINS[id];
  const [q1, q2, q3] = out;
  if (c.thumb) {
    q1.setFromAxisAngle(THUMB_SPREAD, s[3] * RAD);
    q1.multiply(qa.setFromAxisAngle(THUMB_LONG, s[4] * RAD));
  } else {
    q1.setFromAxisAngle(Z, -s[3] * RAD);
  }
  q1.multiply(qa.setFromAxisAngle(c.axis, -s[0] * RAD));
  q2.copy(q1).multiply(qa.setFromAxisAngle(c.axis, -s[1] * RAD));
  q3.copy(q2).multiply(qa.setFromAxisAngle(c.axis, -s[2] * RAD));
}

const qs = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()];
const t1 = new THREE.Vector3();
function fingerPoint(
  id: FingerId,
  s: JointState,
  local: THREE.Vector3,
  pos: THREE.Vector3,
  nrm?: THREE.Vector3,
  localN = CHAINS[id].touch.pad.n,
) {
  const c = CHAINS[id];
  fingerRotations(id, s, qs);
  pos.copy(c.j[0]);
  pos.add(t1.subVectors(c.j[1], c.j[0]).applyQuaternion(qs[0]));
  pos.add(t1.subVectors(c.j[2], c.j[1]).applyQuaternion(qs[1]));
  pos.add(t1.subVectors(local, c.j[2]).applyQuaternion(qs[2]));
  nrm?.copy(localN).applyQuaternion(qs[2]);
}

const pB = new THREE.Vector3();
const pC = new THREE.Vector3();
const pD = new THREE.Vector3();
const segGap = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => {
  t1.subVectors(b, a);
  const u = clamp((c.dot(t1) - a.dot(t1)) / t1.lengthSq(), 0, 1);
  return t1.multiplyScalar(u).add(a).distanceTo(c) - R;
};
/**
 * Distance (m) from the bones of a finger to the ball surface: [middle phalanx, distal phalanx].
 * A finger standing on its tip touches with the rounded end, so its bone stops at the centre of that rounding.
 */
export function boneGaps(id: FingerId, s: JointState, centre: THREE.Vector3, onTip = false): [number, number] {
  const c = CHAINS[id];
  fingerRotations(id, s, qs);
  pB.subVectors(c.j[1], c.j[0]).applyQuaternion(qs[0]).add(c.j[0]);
  pC.subVectors(c.j[2], c.j[1]).applyQuaternion(qs[1]).add(pB);
  pD.subVectors(onTip ? c.core : c.tip, c.j[2]).applyQuaternion(qs[2]).add(pC);
  return [segGap(pB, pC, centre), segGap(pC, pD, centre)];
}

/** Joint positions of a finger in hand space: [MCP, PIP, DIP, tip]. */
export function fingerJoints(id: FingerId, s: JointState): THREE.Vector3[] {
  const c = CHAINS[id];
  fingerRotations(id, s, qs);
  const out = [c.j[0].clone()];
  const ends = [c.j[1], c.j[2], c.tip];
  for (let k = 0; k < 3; k++) out.push(ends[k].clone().sub(c.j[k]).applyQuaternion(qs[k]).add(out[k]));
  return out;
}

/** Position of the DIP joint and fingertip (hand space), used for contact shading. */
export function fingerDistalSegment(id: FingerId, s: JointState, a: THREE.Vector3, b: THREE.Vector3): void {
  fingerPoint(id, s, CHAINS[id].j[2], a);
  fingerPoint(id, s, CHAINS[id].tip, b);
}

const pA = new THREE.Vector3();
const nA = new THREE.Vector3();
const NRES = 16;
/** Flesh between bone and skin (mm): [middle, distal] phalanx must stay this far off the ball */
const FLESH = [8.5, 7.2];
/**
 * Comfortable range of [MCP, PIP, DIP] (deg, relative to the sculpted pose). Outside it the finger reads as bent
 * backwards (swan neck, hyperextended thumb) or jack-knifed at the middle joint; the IK leaves it only as far as the
 * contact really demands.
 */
const SOFT: Record<keyof typeof BOUNDS | 'folded', Array<[number, number]>> = {
  finger: [[-16, 60], [-10, 28], [-14, 44]],
  folded: [[-16, 60], [-10, 70], [-14, 44]],
  spiked: [[-60, 66], [44, 55], [-14, 34]],
  thumb: [[-22, 42], [-4, 52], [-6, 56]],
};
/**
 * Weight of SOFT (per deg; 1 = 1 mm of contact error) while a finger presses on the ball, and once it has let go and
 * no longer has to: the thumb keeps a natural slight bend rather than locking straight backwards against its stops.
 */
const SOFT_W = { finger: 0.05, thumb: 0.17, free: 0.32 };
/** A finger that has let go keeps its flesh off the leather this much harder. */
const FREE_FLESH_W = 3;
let solvedCost = Infinity;
/** Damped Gauss–Newton: pad on the target, pad normal into the ball, joints near a natural posture. */
function solveFinger(
  id: FingerId,
  target: THREE.Vector3,
  normal: THREE.Vector3,
  centre: THREE.Vector3,
  prefer: JointState,
  init: JointState,
  iters: number,
  touch: Touch = 'pad',
  ease = 0,
): JointState {
  const { p: local, n: localN } = CHAINS[id].touch[touch];
  const thumb = id === 'thumb';
  const onTip = touch === 'tip';
  const np = thumb ? 5 : 4;
  const bounds = thumb ? BOUNDS.thumb : onTip ? BOUNDS.spiked : BOUNDS.finger;
  const soft = SOFT[thumb ? 'thumb' : onTip ? 'spiked' : prefer[1] > 30 ? 'folded' : 'finger'];
  const s = init.slice() as JointState;
  // 1 rad of pad tilt ~ 4 mm of position error; a finger that has let go need not lie flat any more
  const wn = (thumb ? 0.005 : 0.004) * (1 - 0.7 * ease);
  const w0 = thumb ? SOFT_W.thumb : SOFT_W.finger;
  const ws = w0 + (SOFT_W.free - w0) * ease;
  const wf = 1 + (FREE_FLESH_W - 1) * ease;
  const residual = (q: JointState, r: number[]) => {
    fingerPoint(id, q, local, pA, nA, localN);
    r[0] = (pA.x - target.x) * 1000;
    r[1] = (pA.y - target.y) * 1000;
    r[2] = (pA.z - target.z) * 1000;
    r[3] = (nA.x + normal.x) * wn * 1000;
    r[4] = (nA.y + normal.y) * wn * 1000;
    r[5] = (nA.z + normal.z) * wn * 1000;
    for (let k = 0; k < 5; k++) r[6 + k] = (q[k] - prefer[k]) * 0.016;
    // DIP follows PIP through the shared flexor tendon
    if (!thumb) r[8] = (q[2] - prefer[2] - 0.6 * (q[1] - prefer[1])) * 0.05;
    const g = boneGaps(id, q, centre, onTip);
    for (let k = 0; k < 2; k++) r[11 + k] = Math.max(0, (onTip && k ? TIP_R * 1000 - 0.5 : FLESH[k]) - g[k] * 1000) * wf;
    // a joint bent backwards (or a middle joint jack-knifed) only as far as the contact really demands
    for (let k = 0; k < 3; k++) r[13 + k] = Math.max(0, soft[k][0] - q[k], q[k] - soft[k][1]) * ws;
  };
  const r0 = new Array<number>(NRES).fill(0);
  const r1 = new Array<number>(NRES).fill(0);
  const J: number[][] = Array.from({ length: np }, () => new Array<number>(NRES).fill(0));
  const cost = (r: number[]) => r.reduce((a, x) => a + x * x, 0);
  let lambda = 0.01;
  const prev = s.slice() as JointState;
  let prevCost = Infinity;
  for (let it = 0; it <= iters; it++) {
    residual(s, r0);
    const c0 = cost(r0);
    if (c0 > prevCost) {
      for (let k = 0; k < 5; k++) s[k] = prev[k];
      lambda *= 10;
      residual(s, r0);
    } else {
      prevCost = c0;
      for (let k = 0; k < 5; k++) prev[k] = s[k];
      lambda = Math.max(1e-4, lambda * 0.3);
    }
    if (it === iters) break;
    for (let k = 0; k < np; k++) {
      const keep = s[k];
      s[k] = keep + 0.5;
      residual(s, r1);
      s[k] = keep;
      for (let i = 0; i < NRES; i++) J[k][i] = (r1[i] - r0[i]) * 2;
    }
    const A: number[][] = [];
    for (let a = 0; a < np; a++) {
      const row = new Array<number>(np + 1).fill(0);
      for (let b = 0; b < np; b++) for (let i = 0; i < NRES; i++) row[b] += J[a][i] * J[b][i];
      for (let i = 0; i < NRES; i++) row[np] -= J[a][i] * r0[i];
      row[a] += lambda;
      A.push(row);
    }
    for (let a = 0; a < np; a++) {
      const p = A[a][a];
      for (let b = a + 1; b < np; b++) {
        const f = A[b][a] / p;
        for (let c = a; c <= np; c++) A[b][c] -= f * A[a][c];
      }
    }
    for (let a = np - 1; a >= 0; a--) {
      let x = A[a][np];
      for (let b = a + 1; b < np; b++) x -= A[a][b] * r1[b];
      r1[a] = x / A[a][a];
    }
    for (let a = 0; a < np; a++) s[a] = clamp(s[a] + clamp(r1[a], -22, 22), bounds[a][0], bounds[a][1]);
  }
  solvedCost = prevCost;
  return s;
}

const NATURAL: Record<FingerId, JointState> = {
  thumb: [4, 12, 10, 0, 0],
  index: [4, 8, 6, 0, 0],
  middle: [4, 8, 6, 0, 0],
  ring: [34, 44, 24, 0, 0],
  pinky: [30, 44, 24, 0, 0],
};
/** Index finger folded onto its tip: knuckle up, middle joint bent ~80 deg. */
const SPIKED: JointState = [-44, 50, 10, 0, 0];
/** Index finger of the OK ring: curled round the thumb side of the ball toward the thumb. */
const RINGED: JointState = [14, 34, 24, -8, 0];
/** Follow-through posture for an OK-ringed index finger so it stays softly curved instead of flinging backward. */
const FOLLOW_RINGED: JointState = [16, 26, 14, -5, 0];
/** Relaxed, half-open hand of the follow-through. */
const FOLLOW: Record<FingerId, JointState> = {
  thumb: [18, 15, 14, 6, -18],
  index: [12, 10, 5, -2, 0],
  middle: [16, 13, 7, 0, 0],
  ring: [22, 20, 11, 2, 0],
  pinky: [22, 22, 12, 4, 0],
};

// ------------------------------------------------------------------ seam placement
const SA = 0.67;
const SB = 0.33;
/** Same seam curve as scripts/make_ball.py, mapped Blender -> three.js */
export function seamPoint(t: number, out = new THREE.Vector3()): THREE.Vector3 {
  const x = SA * Math.cos(t) + SB * Math.cos(3 * t);
  const y = SA * Math.sin(t) - SB * Math.sin(3 * t);
  const z = 2 * Math.sqrt(SA * SB) * Math.sin(2 * t);
  return out.set(x, z, -y).normalize();
}
/**
 * Spin axis (ball space) of a left-hander's ball, from that of the mirrored right-hander. The seam curve is its own
 * mirror image in the plane x = -z, so the mirrored ball is the same ball, turning about the reflected pseudovector.
 */
export const mirrorBallAxis = (a: THREE.Vector3): THREE.Vector3 => a.set(a.z, -a.y, a.x);

const SEAM: THREE.Vector3[] = Array.from({ length: 360 }, (_, i) => seamPoint((i / 360) * Math.PI * 2));

const sph = (az: number, el: number) =>
  new THREE.Vector3(
    Math.cos(el * RAD) * Math.sin(az * RAD),
    Math.sin(el * RAD),
    Math.cos(el * RAD) * Math.cos(az * RAD),
  );

const gripCache = new Map<GripPose, THREE.Quaternion>();
/**
 * Ball orientation in hand space that puts the seam exactly under the locked fingertip. With an offset the ball is
 * turned under the fingers instead, so that they lie `seamMm` further toward the middle finger's side.
 */
export function gripOrientation(seam: SeamGripId, style?: GripStyleId, seamMm = 0): THREE.Quaternion {
  const g = gripPose(seam, style);
  if (seamMm) {
    const n = sph(...g.contact[g.lock]!);
    const axis = Y.clone().addScaledVector(n, -n.y).normalize();
    return new THREE.Quaternion().setFromAxisAngle(axis, -seamMm / (R * 1000)).multiply(gripOrientation(seam, style));
  }
  const hit = gripCache.get(g);
  if (hit) return hit;
  const n = sph(...g.contact[g.lock]!);
  const other = sph(...g.contact[g.partner]!);
  const along = Y.clone().addScaledVector(n, -n.y).normalize();
  const want = g.seam === 'along' ? along : new THREE.Vector3().crossVectors(along, n).normalize();
  const target = new THREE.Matrix4().makeBasis(n, want, new THREE.Vector3().crossVectors(n, want));
  const best = { cost: Infinity, q: new THREE.Quaternion() };
  const src = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const inv = new THREE.Quaternion();
  const o = new THREE.Vector3();
  for (let i = 0; i < 360; i++) {
    const p = SEAM[i];
    const tan = SEAM[(i + 1) % 360].clone().sub(SEAM[(i + 359) % 360]);
    tan.addScaledVector(p, -tan.dot(p)).normalize();
    for (const sg of [1, -1]) {
      const tt = tan.clone().multiplyScalar(sg);
      src.makeBasis(p, tt, new THREE.Vector3().crossVectors(p, tt)).transpose();
      q.setFromRotationMatrix(src.premultiply(target));
      o.copy(other).applyQuaternion(inv.copy(q).invert());
      let dot = -1;
      for (const s of SEAM) dot = Math.max(dot, s.dot(o));
      const gap = Math.acos(clamp(dot, -1, 1)) / RAD;
      const cost = Math.abs(gap - g.partnerGap);
      if (cost < best.cost - 1e-4) {
        best.cost = cost;
        best.q.copy(q);
      }
    }
  }
  gripCache.set(g, best.q);
  return best.q;
}

/** Contact directions of a grip (hand space) — shared with the 2-D grip diagrams. */
export function gripContacts(seam: SeamGripId, style?: GripStyleId): Array<{ id: FingerId; n: THREE.Vector3; onTip: boolean }> {
  const { contact, touch } = gripPose(seam, style);
  return FINGER_ORDER.filter((id) => contact[id]).map((id) => ({ id, n: sph(...contact[id]!), onTip: touch?.[id] === 'tip' }));
}

// ------------------------------------------------------------------ clip
export interface FingerContact {
  id: FingerId;
  releaseMs: number;
  isLast: boolean;
  weight: number;
  /** ball-local direction of the fingerprint at the moment this finger lets go */
  mark: THREE.Vector3;
  /** 1 with even pressure, 0.6 .. 1.4 as the load moves between the two leading fingers */
  press: number;
  /** friction force direction and relative size at release (scene space) */
  force: THREE.Vector3;
}

export interface ReleasePose {
  t: number;
  flexDeg: number;
  supinationDeg: number;
  deviationDeg: number;
  forearmQ: THREE.Quaternion;
  wristPos: THREE.Vector3;
  handR: THREE.Quaternion;
  handW: THREE.Quaternion;
  ballPos: THREE.Vector3;
  ballQ: THREE.Quaternion;
  joints: Record<FingerId, JointState>;
}

/** Joint tables: one entry per STEP ms from GRIP_T (nothing moves inside the grip before that) to T_MAX. */
const STEP = 0.25;
const GRIP_T = -6;
const AT_RELEASE = -GRIP_T / STEP;
const AT_END = AT_RELEASE + T_MAX / STEP;
/** The grip is locked until ROLL_T, then the ball climbs CLIMB metres and turns HOLD_ROLL onto the distal pads. */
const ROLL_T = -2.2;
const CLIMB = 0.006;
const HOLD_ROLL = 26 * RAD;
const FOREARM = 0.25;
const FINGER_SKIN = 0.0009;
/** A finger that has let go glides this far off the leather while the ball is still in the hand. */
const PEEL = 0.0012;
/** A finger that let go relaxes its joints over EASE_MS, smoothed over a few frames so it never changes shape at once. */
const EASE_MS = 3;
const SMOOTH_PASSES = 2;
/** A pad that let go is still carried along the seam, slowing over CARRY_MS, rather than stopping dead. */
const CARRY_MS = 0.3;
/** After 0 ms: the release velocity fades over COAST_MS, the hand relaxes into FOLLOW over FOLLOW_MS. */
const COAST_MS = 0.35;
const FOLLOW_MS = 2.8;
/** The thumb has been free since about -1 ms: it is already on its way into the follow-through. */
const THUMB_FOLLOW_MS = 1.8;
/** Clearance for the departing ball is eased in over LEAD_MS ahead of need and given back over LAG_MS. */
const LEAD_MS = 1.5;
const LAG_MS = 3;
/** A pad that let go is LIFT metres off the leather LIFT_MS after the release. */
const LIFT = 0.0068;
const LIFT_MS = 2.2;
/** Bone-to-leather distance (m) a freed finger keeps: the flesh may give SQUASH while the ball rolls off it. */
const BONE_MIN = 0.0064;
const SQUASH = 0.0012;

export class ReleaseClip {
  readonly axis = new THREE.Vector3();
  readonly omega: number;
  readonly contacts: FingerContact[] = [];
  readonly last: FingerContact;
  readonly exitSpeed: number;
  private readonly touch: NonNullable<GripPose['touch']>;
  private readonly sup0: number;
  private readonly dev: number;
  private readonly roll: number;
  private readonly rampMs: number;
  private readonly axisHand = new THREE.Vector3();
  private readonly gripQ: THREE.Quaternion;
  private readonly ballRel: THREE.Vector3;
  /** Share of the curveball release in this pitch (0..1) */
  private readonly top: number;
  /** Share of the side-cut release (cutter / slider / sweeper) (0..1) */
  private readonly side: number;
  /** Share of the pronated release (changeup / sinker / splitter) (0..1) */
  private readonly pron: number;
  private readonly exitDir = new THREE.Vector3();
  private readonly elbow0 = new THREE.Vector3();
  private readonly drift = new THREE.Vector3();
  private readonly hand0 = new THREE.Quaternion();
  private readonly n0 = {} as Record<FingerId, THREE.Vector3 | null>;
  private readonly rel = {} as Record<FingerId, number>;
  private readonly table = {} as Record<FingerId, JointState[]>;

  constructor(res: PitchSimulationResult) {
    const { input, release } = res;
    // Canonical right-hander. The spin axis is a pseudovector: a mirrored pitcher flips y and z.
    const m = input.lefty ? -1 : 1;
    this.axis.set(release.axisLocal[0], m * release.axisLocal[2], -m * release.axisLocal[1]).normalize();
    this.omega = (release.rpm * 2 * Math.PI) / 60 / 1000;
    this.exitSpeed = release.kmh / 3.6 / 1000;

    const f0 = computeReleaseFrame(res, 0);
    this.sup0 = f0.forearmSupinationDeg;
    this.dev = f0.wristTiltDeg;
    this.roll = clamp(release.phiArmDeg, 4, 78);
    this.rampMs = Math.min(-GRIP_T, (2 * HOLD_ROLL) / this.omega);

    const style = resolveGripStyle(input);
    const grip = gripPose(input.seam, style);
    this.touch = grip.touch ?? {};
    this.ballRel = v3(grip.ball).multiplyScalar(0.001);
    // the fingers of a curveball reach over the crown: contacts and seams turn together, the thumb stays below
    this.top = topspinShare(input.psi);
    this.side = sideCutShare(input.psi);
    this.pron = pronationShare(input.psi);
    const crown = new THREE.Quaternion().setFromAxisAngle(X, -CROWN_WRAP * this.top * RAD);
    this.gripQ = gripOrientation(input.seam, style, input.seamMm).clone().premultiply(crown);
    // the ball leaves in the direction of the simulated launch, so what is drawn does not turn a corner at 0 ms
    const v0 = res.trajectory[0].v;
    this.exitDir.set(-m * v0[0], v0[2], v0[1]).normalize();

    const F0 = this.forearm(0, new THREE.Quaternion());
    this.hand0.copy(F0).multiply(this.handLocal(0, new THREE.Quaternion()));
    this.axisHand.copy(this.axis).applyQuaternion(this.hand0.clone().invert());
    // elbow position that makes the ball centre pass through the origin at t = 0
    this.elbow0
      .copy(this.ballRel)
      .applyQuaternion(this.hand0)
      .add(new THREE.Vector3(0, FOREARM, 0).applyQuaternion(F0))
      .negate();

    // whatever the joints do not deliver at 0 ms comes from the body: the hand carries the ball at exactly
    // its exit velocity, so nothing jumps when it lets go
    const h = 0.01;
    const q = this.forearm(-h, new THREE.Quaternion());
    const before = this.wrist(-h, q, new THREE.Vector3());
    const hand = q.multiply(this.handLocal(-h, new THREE.Quaternion()));
    before.add(this.ballCentre(-h, new THREE.Vector3()).applyQuaternion(hand));
    this.drift.copy(this.exitDir).multiplyScalar(this.exitSpeed).addScaledVector(before, 1 / h);

    for (const id of FINGER_ORDER) {
      this.rel[id] = f0.fingers[id].releaseMs;
      const c = grip.contact[id];
      this.n0[id] = c ? sph(...c) : null;
      if (id !== 'thumb' && this.touch[id] !== 'edge') this.n0[id]?.applyQuaternion(crown);
    }
    const press = activePress(input);
    this.solveTable(0.32 + 0.9 * (input.grip - 0.5), (id) => pressShare(id, style, press), grip.cradle, f0.lastFinger.id);

    // Friction that actually produces this spin axis from these contact points (same solver as the sim)
    const active = FINGER_ORDER.filter((id) => this.n0[id] && f0.fingers[id].weight > 0);
    const worldN = active.map((id) => this.n0[id]!.clone().applyQuaternion(this.hand0));
    const forces = solveFingerForces(
      this.axis,
      active.map((id, i) => ({ n: worldN[i], w: f0.fingers[id].weight })),
    );
    const top = Math.max(1e-6, ...forces.map((f) => f.length()));
    active.forEach((id, i) => {
      this.contacts.push({
        id,
        releaseMs: this.rel[id],
        isLast: id === f0.lastFinger.id,
        weight: f0.fingers[id].weight,
        press: pressShare(id, style, press),
        mark: this.contactNormal(id, this.rel[id], new THREE.Vector3())
          .applyQuaternion(this.ballInHand(this.rel[id], new THREE.Quaternion()).invert())
          .normalize(),
        force: forces[i].multiplyScalar(1 / top),
      });
    });
    this.contacts.sort((a, b) => a.releaseMs - b.releaseMs);
    this.last = this.contacts.find((c) => c.isLast) ?? this.contacts[this.contacts.length - 1];
  }

  /** Spin already put on the ball by the rolling fingers: C1-continuous into free rotation. */
  spinAngle(t: number): number {
    if (t >= 0) return this.omega * t;
    const u = Math.max(0, 1 + t / this.rampMs);
    return 0.5 * this.omega * this.rampMs * (u * u - 1);
  }

  supination(t: number): number {
    return this.sup0 + pronation(t, this.top, this.side, this.pron);
  }

  private forearm(t: number, out: THREE.Quaternion) {
    return out.setFromAxisAngle(Z, -this.roll * RAD).multiply(qa.setFromAxisAngle(X, -forearmPitch(t, this.top) * RAD));
  }

  private handLocal(t: number, out: THREE.Quaternion) {
    out.setFromAxisAngle(Y, this.supination(t) * RAD);
    out.multiply(qa.setFromAxisAngle(Z, -this.dev * smooth(-15, -2, t) * RAD));
    return out.multiply(qa.setFromAxisAngle(X, -wristFlex(t, this.top) * RAD));
  }

  private ballInHand(t: number, out: THREE.Quaternion) {
    return out.setFromAxisAngle(this.axisHand, this.spinAngle(Math.min(0, t))).multiply(this.gripQ);
  }

  private ballCentre(t: number, out: THREE.Vector3) {
    // locked in the grip, then climbing onto the fingertips and still moving when it leaves
    const u = clamp(1 - t / ROLL_T, 0, 1);
    out.copy(this.ballRel);
    out.y -= CLIMB * (1 - u * u * (2 - u));
    return out;
  }

  /** Fingers ride the seam: their contact turns with the ball. The thumb stays under it, fingers on its side slip. */
  private contactNormal(id: FingerId, t: number, out: THREE.Vector3) {
    out.copy(this.n0[id]!);
    if (id === 'thumb') return out;
    if (this.touch[id] === 'edge') return out;
    const k = id === 'pinky' ? 0.4 : 1;
    return out.applyAxisAngle(this.axisHand, k * this.spinAngle(Math.min(0, t)));
  }

  /** Joint angles of every finger over the whole clip: IK on the ball up to 0 ms, recoil after it. */
  private solveTable(squeeze: number, share: (id: FingerId) => number, cradle: [number, number] | undefined, lastId: FingerId) {
    const n = new THREE.Vector3();
    const c = new THREE.Vector3();
    const target = new THREE.Vector3();
    for (const id of FINGER_ORDER) {
      const skin = FINGER_SKIN * clamp(squeeze, 0.2, 1) * share(id);
      const grips = !!this.n0[id];
      const flank = !grips && id === 'ring' && !!cradle;
      if (!grips && !flank) {
        // the little finger folds in beside the ring finger, and goes where it goes after the release
        const beside = this.table.ring.map((s): JointState => [s[0] + 1, s[1] + 5, s[2] + 4, 4, 0]);
        this.table[id] = beside.slice(0, AT_RELEASE + 1);
        this.recoil(id, beside.slice(AT_RELEASE + 1));
        continue;
      }
      const touch: Touch = flank ? 'flank' : this.touch[id] ?? 'pad';
      const natural = (
        touch === 'tip' ? SPIKED : touch === 'edge' ? RINGED : grips && (id === 'ring' || id === 'pinky') ? [8, 14, 8, 0, 0] : NATURAL[id]
      ) as JointState;
      const row: JointState[] = new Array(AT_RELEASE + 1);
      let ease = 0;
      const setup = (i: number) => {
        const t = GRIP_T + i * STEP;
        if (flank) n.copy(sph(...cradle!));
        // a pad that lets go does not stop dead on the seam: it is carried on a little as it peels away
        else this.contactNormal(id, t <= this.rel[id] ? t : this.rel[id] + CARRY_MS * (1 - Math.exp((this.rel[id] - t) / CARRY_MS)), n);
        this.ballCentre(t, c);
        target.copy(c).addScaledVector(n, R - skin + (PEEL + skin) * smooth(0, 1.8, t - this.rel[id]));
        // a finger that has let go stops pressing: it no longer has to lie flat on the leather and eases its joints
        ease = id === lastId ? 0 : smooth(0.6, EASE_MS, t - this.rel[id]);
      };
      let s = natural;
      for (let i = AT_RELEASE; i >= 0; i--) {
        setup(i);
        if (i === AT_RELEASE) {
          // several starting postures: the first solve must not end in a local minimum
          let best = Infinity;
          for (const [a, b, d] of [[0, 0, 0], [24, 26, 0], [-18, 34, -12], [30, -10, 14], [-20, 10, 24]]) {
            const seed: JointState = [natural[0] + a, natural[1] + b, natural[2], d, id === 'thumb' ? d : 0];
            const r = solveFinger(id, target, n, c, natural, seed, 30, touch, ease);
            if (solvedCost < best) {
              best = solvedCost;
              s = r;
            }
          }
        } else {
          s = solveFinger(id, target, n, c, natural, s, 7, touch, ease);
        }
        row[i] = s;
      }
      // a finger that has let go changes its shape over a few frames, never between two of them
      const from = Math.max(1, Math.floor((this.rel[id] - GRIP_T) / STEP));
      for (let pass = 0; id !== lastId && pass < SMOOTH_PASSES; pass++) {
        const prev = row.map((q) => q.slice() as JointState);
        for (let i = from; i < AT_RELEASE; i++) {
          for (let k = 0; k < 5; k++) row[i][k] = (prev[i - 1][k] + 2 * prev[i][k] + prev[i + 1][k]) / 4;
        }
      }
      this.table[id] = row;
      this.recoil(id);
    }
  }

  /**
   * After 0 ms: the joint velocity of the release dies away, the loaded fingers spring back into the relaxed
   * follow-through, and the whole finger (never the knuckle alone, never past its anatomical range) eases off the
   * departing ball just enough that it is never touched.
   */
  private recoil(id: FingerId, follow?: JointState[]) {
    const row = this.table[id];
    const a = row[AT_RELEASE];
    const v = a.map((x, k) => clamp((x - row[AT_RELEASE - 1][k]) / STEP, -10, 10));
    const b = this.touch[id] === 'edge' ? FOLLOW_RINGED : FOLLOW[id];
    const thumb = id === 'thumb';
    // anatomical range of the free finger (a spiked finger unfolds from wherever the grip left it)
    const lim = BOUNDS[thumb ? 'thumb' : 'finger'].map(([lo, hi], k) => [Math.min(lo, a[k]), Math.max(hi, a[k])]);
    const c = new THREE.Vector3();
    const skin = CHAINS[id].touch[this.touch[id] ?? 'pad'].p;
    const start = this.boneGaps(id, a, this.ballInHandSpace(0, c));
    const count = AT_END - AT_RELEASE;
    const base: JointState[] = [];
    const ball: THREE.Vector3[] = [];
    for (let i = 1; i <= count; i++) {
      const t = i * STEP;
      // the release velocity dies away without swinging back, while the hand relaxes into the follow-through
      // a finger that was loaded springs back quickly; one that was only folded alongside drifts with the hand
      const u = 1 - Math.exp(-((t / (thumb ? THUMB_FOLLOW_MS : this.n0[id] ? FOLLOW_MS : 2 * FOLLOW_MS)) ** 2));
      base.push(follow ? (follow[i - 1].slice() as JointState) : a.map((x, k) => {
        const coast = x + v[k] * COAST_MS * (1 - Math.exp(-t / COAST_MS));
        return coast + (b[k] - coast) * u;
      }) as JointState);
      ball.push(this.ballInHandSpace(t, new THREE.Vector3()));
    }
    const probe = a.slice() as JointState;
    const padGap = (s: JointState, at: THREE.Vector3) => {
      fingerPoint(id, s, skin, pA);
      return pA.distanceTo(at) - R;
    };
    const pad0 = padGap(a, c);
    const grips = !!this.n0[id];
    const flesh = FLESH.map((x) => x / 1000);
    const pose = (i: number, dir: number[], e: number, out: JointState) => {
      for (let k = 0; k < 5; k++) out[k] = clamp(base[i][k] + dir[k] * e, lim[k][0], lim[k][1]);
      return out;
    };
    /** Smallest travel >= from (deg along dir) that keeps the bones off the ball at step i. */
    const travel = (i: number, dir: number[], from: number, pad: number) => {
      const t = (i + 1) * STEP;
      for (let e = from; e < 60; e += 0.25) {
        const g = this.boneGaps(id, pose(i, dir, e, probe), ball[i]);
        // flesh may stay pressed only as far as it was at the release, and the ball keeps drawing away
        const free = g.every((x, k) => x >= Math.max(BONE_MIN, Math.min(start[k], flesh[k]) - SQUASH) + 0.0009 * Math.min(t, 4));
        if (free && (!grips || padGap(probe, ball[i]) >= Math.max(pad, LIFT * smooth(0, LIFT_MS, t)))) return e;
      }
      return 60;
    };
    // straighten the whole finger off the ball, swing it out sideways, or (a folded finger of a turned hand)
    // tuck it in underneath: whichever asks the least of the joints
    const out = id === 'index' ? -1 : 1;
    const ringed = this.touch[id] === 'edge';
    const dirs: number[][] = thumb
      ? [[0, 0, 0, -1, 0], [0, 0, 0, 1, 0], [-0.4, -0.5, -0.6, -0.7, 0], [0, 0, 0, -0.7, 0.7]]
      : ringed
        ? [[0, 0.2, 0.15, out, 0], [-0.4, 0.1, 0.1, 0.8 * out, 0], [-0.7, -0.35, -0.3, 0.6 * out, 0], [-1, -0.5, -0.4, 0, 0]]
        : [[-1, -0.5, -0.4, 0, 0], [-0.7, -0.35, -0.3, 0.6 * out, 0], [0, 0, 0, out, 0],
          ...(grips ? [] : [[0.5, 1, 0.7, 0, 0], [0.4, 0.8, 0.6, 0.6 * out, 0]])];
    const sum = (x: number[]) => x.reduce((p, q) => p + q, 0);
    const plans = dirs.map((dir) => {
      const need = base.map((_, i) => travel(i, dir, 0, pad0));
      // a travel needed right after the release has to be covered at once: weigh it by the speed it takes
      return { dir, need, cost: sum(need) + need.reduce((p, e, i) => Math.max(p, (e * LEAD_MS) / ((i + 1) * STEP)), 0) };
    });
    const { dir, need } = plans.reduce((p, q) => (q.cost < p.cost ? q : p));
    // the travel is eased in from 0 ms and given back gradually: the finger leaves the ball, it does not jump
    const plan = need.map((_, i) => {
      const t = (i + 1) * STEP;
      let e = 0;
      for (let j = 0; j < count; j++) {
        const tj = (j + 1) * STEP;
        const w = j >= i ? smooth(Math.max(0, tj - LEAD_MS), tj, t) : 1 - smooth(tj, tj + LAG_MS, t);
        e = Math.max(e, need[j] * w);
      }
      return e;
    });
    let gap = pad0;
    for (let i = 0; i < count; i++) {
      const e = travel(i, dir, plan[i], gap + 0.0001);
      pose(i, dir, e, base[i]);
      gap = padGap(base[i], ball[i]);
      row.push(base[i]);
    }
  }

  /** Ball centre as seen from the hand, in flight as well as in the grip. */
  private ballInHandSpace(t: number, out: THREE.Vector3): THREE.Vector3 {
    if (t <= 0) return this.ballCentre(t, out);
    const q = this.forearm(t, new THREE.Quaternion());
    this.wrist(t, q, out).negate();
    out.addScaledVector(this.exitDir, this.flight(t));
    return out.applyQuaternion(q.multiply(this.handLocal(t, new THREE.Quaternion())).invert());
  }

  private wrist(t: number, forearmQ: THREE.Quaternion, out: THREE.Vector3): THREE.Vector3 {
    out.set(0, FOREARM, 0).applyQuaternion(forearmQ).add(this.elbow0);
    out.z -= elbowDrive(t);
    out.x += (PULL_OUT * this.top + PULL_SIDE_OUT * this.side + PULL_PRON_IN * this.pron) * pullThrough(t, 1.4);
    out.y -= (PULL_DOWN * this.top + PULL_SIDE_DOWN * this.side + PULL_PRON_DOWN * this.pron) * pullThrough(t, 3);
    const brake = DRIFT_OUT + (DRIFT_OUT_TOP - DRIFT_OUT) * this.top + (DRIFT_OUT_SIDE - DRIFT_OUT) * this.side;
    return out.addScaledVector(this.drift, t * Math.exp(t < 0 ? t / DRIFT_IN : -t / brake));
  }

  private joint(id: FingerId, t: number, out: JointState): JointState {
    // Catmull–Rom through the table. At 0 ms the slope is taken from the grip side only: recoil() starts with exactly
    // that velocity, and nothing of the recoil reaches back to pull the last finger off the seam before the release.
    const row = this.table[id];
    const end = row.length - 1;
    const x = clamp((t - GRIP_T) / STEP, 0, end);
    const i = Math.min(end - 1, Math.floor(x));
    const u = x - i;
    const [p, a, b, q] = [row[Math.max(0, i - 1)], row[i], row[i + 1], row[Math.min(end, i + 2)]];
    const rip = row[AT_RELEASE - 1];
    for (let k = 0; k < 5; k++) {
      const m0 = i === AT_RELEASE ? a[k] - rip[k] : (b[k] - p[k]) / 2;
      const m1 = i + 1 === AT_RELEASE ? b[k] - rip[k] : (q[k] - a[k]) / 2;
      const d = b[k] - a[k];
      out[k] = a[k] + u * (m0 + u * (3 * d - 2 * m0 - m1 + u * (m0 + m1 - 2 * d)));
    }
    return out;
  }

  createPose(): ReleasePose {
    return {
      t: 0, flexDeg: 0, supinationDeg: 0, deviationDeg: 0,
      forearmQ: new THREE.Quaternion(), wristPos: new THREE.Vector3(),
      handR: new THREE.Quaternion(), handW: new THREE.Quaternion(),
      ballPos: new THREE.Vector3(), ballQ: new THREE.Quaternion(),
      joints: {
        thumb: [0, 0, 0, 0, 0], index: [0, 0, 0, 0, 0], middle: [0, 0, 0, 0, 0],
        ring: [0, 0, 0, 0, 0], pinky: [0, 0, 0, 0, 0],
      },
    };
  }

  /** Free flight distance (m). Real speed at the fingertips, eased so the ball stays in frame. */
  flight(t: number): number {
    if (t <= 0) return 0;
    const reach = 0.42;
    return reach * Math.tanh((this.exitSpeed * t) / reach);
  }

  sample(tIn: number, out: ReleasePose): ReleasePose {
    const t = clamp(tIn, T_MIN, T_MAX);
    out.t = t;
    out.flexDeg = wristFlex(t, this.top);
    out.supinationDeg = this.supination(t);
    out.deviationDeg = this.dev;
    this.forearm(t, out.forearmQ);
    this.handLocal(t, out.handR);
    out.handW.copy(out.forearmQ).multiply(out.handR);
    this.wrist(t, out.forearmQ, out.wristPos);
    if (t <= 0) {
      this.ballCentre(t, out.ballPos).applyQuaternion(out.handW).add(out.wristPos);
      this.ballInHand(t, out.ballQ).premultiply(out.handW);
    } else {
      out.ballPos.copy(this.exitDir).multiplyScalar(this.flight(t));
      this.ballInHand(0, out.ballQ).premultiply(this.hand0).premultiply(qa.setFromAxisAngle(this.axis, this.spinAngle(t)));
    }
    for (const id of FINGER_ORDER) this.joint(id, t, out.joints[id]);
    return out;
  }

  /** Distance (m) from the finger bones to a ball at `centre` (hand space), for the way this grip uses the finger. */
  boneGaps(id: FingerId, s: JointState, centre: THREE.Vector3): [number, number] {
    return boneGaps(id, s, centre, this.touch[id] === 'tip');
  }

  /** Scene position of the skin that touches the ball: the pad, the very tip of a spiked finger, the edge of a ringed one. */
  padWorld(id: FingerId, pose: ReleasePose, out: THREE.Vector3): THREE.Vector3 {
    fingerPoint(id, pose.joints[id], CHAINS[id].touch[this.touch[id] ?? 'pad'].p, out);
    return out.applyQuaternion(pose.handW).add(pose.wristPos);
  }

  /** Distance between pad and ball surface at time t (m) — used by tests. */
  contactError(id: FingerId, t: number): number {
    const pose = this.sample(t, this.createPose());
    return this.padWorld(id, pose, new THREE.Vector3()).distanceTo(pose.ballPos) - R;
  }
}

const FINGER_JA: Record<FingerId, string> = {
  thumb: '親指', index: '人差し指', middle: '中指', ring: '薬指', pinky: '小指',
};

/**
 * One sentence: last finger -> direction it drags the seam -> what the ball does. Both the clip (canonical
 * right-hander, +X = arm side) and hbCm are arm-side positive, so the wording holds for either hand.
 */
export function describeRelease(clip: ReleaseClip, res: PitchSimulationResult): { cause: string; effect: string } {
  const f = clip.last.force.clone().normalize();
  const parts: Array<[number, string]> = [
    [Math.abs(f.y), f.y < 0 ? '下' : '上'],
    [Math.abs(f.z), f.z < 0 ? '前' : '手前'],
    [Math.abs(f.x), f.x > 0 ? '利き腕側' : 'グラブ側'],
  ];
  const dir = parts.sort((a, b) => b[0] - a[0]).filter((p, i) => i === 0 || p[0] > 0.45).slice(0, 2);
  const side = res.hbCm > 0 ? '利き腕側' : 'グラブ側';
  const h = Math.abs(Math.round(res.hbCm));
  const v = Math.round(res.ivbCm);
  const effect =
    h <= 1 && Math.abs(v) <= 1 ? 'ほとんど曲がらない' : h > Math.abs(v) ? `${side}へ ${h} cm 曲がる` : v >= 0 ? `${v} cm 沈みにくい` : `${-v} cm 沈む`;
  return { cause: `${FINGER_JA[clip.last.id]}が最後に縫い目を${dir.map((p) => p[1]).join('・')}へ切る`, effect };
}

export function phaseLabel(t: number): string {
  if (t < -11) return '前腕の加速';
  if (t < -4) return '最大背屈';
  if (t < -0.05) return 'スナップ';
  if (t <= 0.3) return 'リリース';
  return 'フォロースルー';
}

/** Wrist read-out for the UI, taken from the same curves that move the hand. */
export function wristAngles(res: PitchSimulationResult, t: number): { flex: number; supination: number } {
  const top = topspinShare(res.input.psi);
  const side = sideCutShare(res.input.psi);
  const pron = pronationShare(res.input.psi);
  return {
    flex: wristFlex(t, top),
    supination: computeReleaseFrame(res, 0).forearmSupinationDeg + pronation(t, top, side, pron),
  };
}

const clipOf = new WeakMap<PitchSimulationResult, ReleaseClip>();
/** The clip of a pitch: solving the hand takes a few ms, and the view, the ruler and the flying ball all want the same one. */
export function releaseClip(res: PitchSimulationResult): ReleaseClip {
  let clip = clipOf.get(res);
  if (!clip) clipOf.set(res, clip = new ReleaseClip(res));
  return clip;
}
