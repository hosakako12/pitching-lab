import * as THREE from 'three';
import { BALL_RADIUS_M } from '../sim/physics';
import type { PitchSimulationResult, SeamGripId } from '../sim/pitchModel';
import {
  computeReleaseFrame,
  FINGER_ORDER,
  solveFingerForces,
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

/** Wrist flexion (deg): the ball's inertia holds the hand laid back, then it unhinges in the last 4 ms. */
const wristFlex = pchip([[-15, -54], [-9, -62], [-5, -59], [-3, -47], [-1.5, -32], [0, -18], [2, -6], [5, 9], [9, 29], [15, 48]]);
/** Forearm pitch (deg): deep layback -> whipped through vertical -> down into the follow-through. */
const forearmPitch = pchip([[-15, -46], [-9, -26], [-4, -6], [0, 6], [4, 12], [9, 22], [15, 35]]);
/** Elbow travel toward home (m, visually compressed). */
const elbowDrive = pchip([[-15, -0.090], [-6, -0.030], [0, 0], [6, 0.009], [15, 0.018]]);
/** The body adds what velocity the arm curves lack over the last ms, and the arm brakes once the ball is gone. */
const DRIFT_IN = 2.5;
const DRIFT_OUT = 0.8;
/** Forearm rotation after release (deg): every pitch pronates hard through the finish. */
const pronation = pchip([[-15, 10], [-6, 5], [0, 0], [2, -5], [5, -22], [9, -46], [15, -70]]);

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
}

export const GRIP_POSES: Record<SeamGripId, GripPose> = {
  four: {
    contact: { thumb: [-76, -33], index: [-22, 42], middle: [21, 48] },
    ball: [-17, 136, -62], seam: 'across', lock: 'middle', partner: 'index', partnerGap: 0, cradle: [84, -12],
  },
  two: {
    contact: { thumb: [-76, -33], index: [-26, 42], middle: [25, 47] },
    ball: [-17, 136, -62], seam: 'along', lock: 'index', partner: 'middle', partnerGap: 0, cradle: [84, -12],
  },
  index: {
    contact: { thumb: [-76, -33], index: [-22, 44], middle: [22, 46] },
    ball: [-17, 136, -62], seam: 'along', lock: 'index', partner: 'middle', partnerGap: 24, cradle: [84, -12],
  },
  slider: {
    contact: { thumb: [-74, -36], index: [-6, 45], middle: [38, 45] },
    ball: [-24, 136, -61], seam: 'along', lock: 'middle', partner: 'index', partnerGap: 26, cradle: [88, -12],
  },
  middle: {
    contact: { thumb: [-74, -34], index: [2, 43], middle: [44, 42] },
    ball: [-27, 135, -61], seam: 'along', lock: 'middle', partner: 'index', partnerGap: 14, cradle: [90, -12],
  },
  split: {
    contact: { thumb: [-78, -33], index: [-56, 22], middle: [50, 26] },
    ball: [-17, 138, -58], seam: 'along', lock: 'index', partner: 'middle', partnerGap: 20, cradle: [84, -24],
  },
  change: {
    contact: { thumb: [-88, -28], index: [-56, 22], middle: [-14, 48], ring: [30, 45], pinky: [66, 8] },
    ball: [0, 135, -58], seam: 'across', lock: 'ring', partner: 'middle', partnerGap: 0,
  },
};

// ------------------------------------------------------------------ finger chains
interface Chain {
  j: THREE.Vector3[];
  axis: THREE.Vector3;
  pad: THREE.Vector3;
  padN: THREE.Vector3;
  tip: THREE.Vector3;
  /** Thumb-ward flank of the fingertip and its outward normal: how a folded finger props the ball */
  side: THREE.Vector3;
  sideN: THREE.Vector3;
  rest: number[];
  thumb: boolean;
}

const FLANK = 0.0082;

const CHAINS = {} as Record<FingerId, Chain>;
for (const id of FINGER_ORDER) {
  const f = rigJson.fingers[id];
  const axis = v3(f.axis).normalize();
  CHAINS[id] = {
    j: f.joints.map(v3),
    axis,
    pad: v3(f.pad),
    padN: v3(f.padNormal).normalize(),
    tip: v3(f.joints[3]),
    side: v3(f.joints[2]).lerp(v3(f.joints[3]), 0.55).addScaledVector(axis, -FLANK),
    sideN: axis.clone().negate(),
    rest: f.restFlexDeg,
    thumb: id === 'thumb',
  };
}

/** Joint state (deg, relative to the sculpted pose): [flex1, flex2, flex3, spread, opposition] */
export type JointState = [number, number, number, number, number];

const BOUNDS: Record<'finger' | 'thumb', Array<[number, number]>> = {
  finger: [[-32, 66], [-26, 78], [-28, 50], [-20, 20], [0, 0]],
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
  localN = CHAINS[id].padN,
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
/** Distance (m) from the bones of a finger to the ball surface: [middle phalanx, distal phalanx]. */
export function boneGaps(id: FingerId, s: JointState, centre: THREE.Vector3): [number, number] {
  const c = CHAINS[id];
  fingerRotations(id, s, qs);
  pB.subVectors(c.j[1], c.j[0]).applyQuaternion(qs[0]).add(c.j[0]);
  pC.subVectors(c.j[2], c.j[1]).applyQuaternion(qs[1]).add(pB);
  pD.subVectors(c.tip, c.j[2]).applyQuaternion(qs[2]).add(pC);
  return [segGap(pB, pC, centre), segGap(pC, pD, centre)];
}

/** Position of the DIP joint and fingertip (hand space), used for contact shading. */
export function fingerDistalSegment(id: FingerId, s: JointState, a: THREE.Vector3, b: THREE.Vector3): void {
  fingerPoint(id, s, CHAINS[id].j[2], a);
  fingerPoint(id, s, CHAINS[id].tip, b);
}

const pA = new THREE.Vector3();
const nA = new THREE.Vector3();
const NRES = 13;
/** Flesh between bone and skin (mm): [middle, distal] phalanx must stay this far off the ball */
const FLESH = [8.5, 7.2];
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
  flank = false,
): JointState {
  const local = flank ? CHAINS[id].side : CHAINS[id].pad;
  const localN = flank ? CHAINS[id].sideN : CHAINS[id].padN;
  const thumb = id === 'thumb';
  const np = thumb ? 5 : 4;
  const bounds = thumb ? BOUNDS.thumb : BOUNDS.finger;
  const s = init.slice() as JointState;
  const wn = thumb ? 0.011 : 0.004;                  // 1 rad of pad tilt ~ 4 mm of position error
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
    const g = boneGaps(id, q, centre);
    for (let k = 0; k < 2; k++) r[11 + k] = Math.max(0, FLESH[k] - g[k] * 1000);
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
  thumb: [0, 8, 6, 0, 0],
  index: [4, 8, 6, 0, 0],
  middle: [4, 8, 6, 0, 0],
  ring: [34, 44, 24, 0, 0],
  pinky: [30, 44, 24, 0, 0],
};
/** Relaxed, half-open hand of the follow-through. */
const FOLLOW: Record<FingerId, JointState> = {
  thumb: [20, 12, 14, 8, -24],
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
const SEAM: THREE.Vector3[] = Array.from({ length: 360 }, (_, i) => seamPoint((i / 360) * Math.PI * 2));

const sph = (az: number, el: number) =>
  new THREE.Vector3(
    Math.cos(el * RAD) * Math.sin(az * RAD),
    Math.sin(el * RAD),
    Math.cos(el * RAD) * Math.cos(az * RAD),
  );

const gripCache = new Map<SeamGripId, THREE.Quaternion>();
/** Ball orientation in hand space that puts the seam exactly under the locked fingertip. */
export function gripOrientation(seam: SeamGripId): THREE.Quaternion {
  const hit = gripCache.get(seam);
  if (hit) return hit;
  const g = GRIP_POSES[seam];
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
  gripCache.set(seam, best.q);
  return best.q;
}

/** Contact directions of a grip (hand space) — shared with the 2-D grip diagrams. */
export function gripContacts(seam: SeamGripId): Array<{ id: FingerId; n: THREE.Vector3 }> {
  return FINGER_ORDER.filter((id) => GRIP_POSES[seam].contact[id]).map((id) => ({
    id,
    n: sph(...GRIP_POSES[seam].contact[id]!),
  }));
}

// ------------------------------------------------------------------ clip
export interface FingerContact {
  id: FingerId;
  releaseMs: number;
  isLast: boolean;
  weight: number;
  /** ball-local direction of the fingerprint at the moment this finger lets go */
  mark: THREE.Vector3;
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
const ROLL_T = -3.5;
const CLIMB = 0.0095;
const HOLD_ROLL = 16 * RAD;
const FOREARM = 0.25;
const FINGER_SKIN = 0.0009;
/** A finger that has let go glides this far off the leather while the ball is still in the hand. */
const PEEL = 0.0032;

export class ReleaseClip {
  readonly axis = new THREE.Vector3();
  readonly omega: number;
  readonly contacts: FingerContact[] = [];
  readonly last: FingerContact;
  readonly exitSpeed: number;
  private readonly sup0: number;
  private readonly dev: number;
  private readonly roll: number;
  private readonly rampMs: number;
  private readonly axisHand = new THREE.Vector3();
  private readonly gripQ: THREE.Quaternion;
  private readonly ballRel: THREE.Vector3;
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

    const grip = GRIP_POSES[input.seam];
    this.gripQ = gripOrientation(input.seam);
    this.ballRel = v3(grip.ball).multiplyScalar(0.001);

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
    this.drift.set(0, 0, -this.exitSpeed).addScaledVector(before, 1 / h);

    for (const id of FINGER_ORDER) {
      this.rel[id] = f0.fingers[id].releaseMs;
      const c = grip.contact[id];
      this.n0[id] = c ? sph(...c) : null;
    }
    this.solveTable(0.32 + 0.9 * (input.grip - 0.5), grip.cradle, f0.lastFinger.id);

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
    return this.sup0 + pronation(t);
  }

  private forearm(t: number, out: THREE.Quaternion) {
    return out.setFromAxisAngle(Z, -this.roll * RAD).multiply(qa.setFromAxisAngle(X, -forearmPitch(t) * RAD));
  }

  private handLocal(t: number, out: THREE.Quaternion) {
    out.setFromAxisAngle(Y, this.supination(t) * RAD);
    out.multiply(qa.setFromAxisAngle(Z, -this.dev * smooth(-15, -2, t) * RAD));
    return out.multiply(qa.setFromAxisAngle(X, -wristFlex(t) * RAD));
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

  /** Fingers ride the seam: their contact turns with the ball. The thumb stays under it. */
  private contactNormal(id: FingerId, t: number, out: THREE.Vector3) {
    out.copy(this.n0[id]!);
    if (id === 'thumb') return out;
    const k = id === 'pinky' ? 0.4 : 1;
    return out.applyAxisAngle(this.axisHand, k * this.spinAngle(Math.min(0, t)));
  }

  /** Joint angles of every finger over the whole clip: IK on the ball up to 0 ms, recoil after it. */
  private solveTable(squeeze: number, cradle: [number, number] | undefined, lastId: FingerId) {
    const n = new THREE.Vector3();
    const c = new THREE.Vector3();
    const target = new THREE.Vector3();
    const skin = FINGER_SKIN * clamp(squeeze, 0.2, 1);
    for (const id of FINGER_ORDER) {
      const grips = !!this.n0[id];
      const flank = !grips && id === 'ring' && !!cradle;
      if (!grips && !flank) {
        // the little finger folds in beside the ring finger
        const ring = this.table.ring;
        this.table[id] = ring.slice(0, AT_RELEASE + 1)
          .map((s): JointState => [s[0] + 1, s[1] + 5, s[2] + 4, 4, 0]);
        this.recoil(id);
        continue;
      }
      const natural = (grips && (id === 'ring' || id === 'pinky') ? [8, 14, 8, 0, 0] : NATURAL[id]) as JointState;
      const row: JointState[] = new Array(AT_RELEASE + 1);
      const prefer = natural.slice() as JointState;
      let s = natural;
      for (let i = AT_RELEASE; i >= 0; i--) {
        const t = GRIP_T + i * STEP;
        const on = Math.min(t, this.rel[id]);
        if (flank) n.copy(sph(...cradle!));
        else this.contactNormal(id, on, n);
        this.ballCentre(t, c);
        target.copy(c).addScaledVector(n, R - skin + (PEEL + skin) * smooth(0, 1.5, t - this.rel[id]));
        // peak shear bends the last fingertip back against the seam
        prefer[2] = natural[2] - (id === lastId ? 26 : 0) * smooth(-3.2, -0.4, t);
        if (i === AT_RELEASE) {
          // several starting postures: the first solve must not end in a local minimum
          let best = Infinity;
          for (const [a, b, d] of [[0, 0, 0], [24, 26, 0], [-18, 34, -12], [30, -10, 14], [-20, 10, 24]]) {
            const seed: JointState = [natural[0] + a, natural[1] + b, natural[2], d, id === 'thumb' ? d : 0];
            const r = solveFinger(id, target, n, c, prefer, seed, 30, flank);
            if (solvedCost < best) {
              best = solvedCost;
              s = r;
            }
          }
        } else {
          s = solveFinger(id, target, n, c, prefer, s, 7, flank);
        }
        row[i] = s;
      }
      this.table[id] = row;
      this.recoil(id);
    }
  }

  /**
   * After 0 ms: carry on with the joint velocity of the release, relax into the follow-through, and yield
   * just enough at the knuckle that the departing ball is never touched.
   */
  private recoil(id: FingerId) {
    const row = this.table[id];
    const a = row[AT_RELEASE];
    const v = a.map((x, k) => clamp((x - row[AT_RELEASE - 1][k]) / STEP, -10, 10));
    const b = FOLLOW[id];
    const open = id === 'thumb' ? 3 : 0;
    const c = new THREE.Vector3();
    const start = boneGaps(id, a, this.ballInHandSpace(0, c));
    const count = AT_END - AT_RELEASE;
    const base: JointState[] = [];
    const ball: THREE.Vector3[] = [];
    for (let i = 1; i <= count; i++) {
      const t = i * STEP;
      const u = smooth(0.2, 11, t);
      base.push(a.map((x, k) => {
        const coast = x + v[k] * t * Math.exp(-t / 0.9);
        return coast + (b[k] - coast) * u;
      }) as JointState);
      ball.push(this.ballInHandSpace(t, new THREE.Vector3()));
    }
    const probe = a.slice() as JointState;
    const padGap = (s: JointState, at: THREE.Vector3) => {
      fingerPoint(id, s, CHAINS[id].pad, pA);
      return pA.distanceTo(at) - R;
    };
    const pad0 = padGap(a, c);
    const grips = !!this.n0[id];
    /** Smallest extra travel >= from (deg, sign = which way) that clears the ball at step i. */
    const travel = (i: number, sign: number, from: number, pad: number) => {
      const t = (i + 1) * STEP;
      for (let k = 0; k < 5; k++) probe[k] = base[i][k];
      for (let e = from; e < 60; e += 0.5) {
        probe[open] = base[i][open] + sign * e;
        const g = boneGaps(id, probe, ball[i]);
        const free = g.every((x, k) => x >= Math.min(start[k], 0.012) + 0.0009 * Math.min(t, 4));
        if (free && (!grips || padGap(probe, ball[i]) >= pad)) return e;
      }
      return 60;
    };
    // straighten off the ball, or (folded fingers of a turned hand) tuck in under it: whichever is less
    const plans = (grips ? [-1] : [-1, 1]).map((sign) => ({ sign, need: base.map((_, i) => travel(i, sign, 0, pad0)) }));
    const sum = (x: number[]) => x.reduce((p, q) => p + q, 0);
    const { sign, need } = plans.reduce((p, q) => (sum(q.need) < sum(p.need) ? q : p));
    let gap = pad0;
    for (let i = 0; i < count; i++) {
      let e = 0;
      for (let j = 0; j < count; j++) e = Math.max(e, need[j] * (1 - smooth(0, 2.5, Math.abs(i - j) * STEP)));
      base[i][open] += sign * travel(i, sign, e, gap + 0.0001);
      gap = padGap(base[i], ball[i]);
      row.push(base[i]);
    }
  }

  /** Ball centre as seen from the hand, in flight as well as in the grip. */
  private ballInHandSpace(t: number, out: THREE.Vector3): THREE.Vector3 {
    if (t <= 0) return this.ballCentre(t, out);
    const q = this.forearm(t, new THREE.Quaternion());
    this.wrist(t, q, out).negate();
    out.z -= this.flight(t);
    return out.applyQuaternion(q.multiply(this.handLocal(t, new THREE.Quaternion())).invert());
  }

  private wrist(t: number, forearmQ: THREE.Quaternion, out: THREE.Vector3): THREE.Vector3 {
    out.set(0, FOREARM, 0).applyQuaternion(forearmQ).add(this.elbow0);
    out.z -= elbowDrive(t);
    return out.addScaledVector(this.drift, t * Math.exp(t < 0 ? t / DRIFT_IN : -t / DRIFT_OUT));
  }

  private joint(id: FingerId, t: number, out: JointState): JointState {
    // Catmull–Rom through the table: joint velocity stays continuous, also across 0 ms
    const row = this.table[id];
    const end = row.length - 1;
    const x = clamp((t - GRIP_T) / STEP, 0, end);
    const i = Math.min(end - 1, Math.floor(x));
    const u = x - i;
    const [p, a, b, q] = [row[Math.max(0, i - 1)], row[i], row[i + 1], row[Math.min(end, i + 2)]];
    for (let k = 0; k < 5; k++) {
      const m0 = (b[k] - p[k]) / 2;
      const m1 = (q[k] - a[k]) / 2;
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
    out.flexDeg = wristFlex(t);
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
      out.ballPos.set(0, 0, -this.flight(t));
      this.ballInHand(0, out.ballQ).premultiply(this.hand0).premultiply(qa.setFromAxisAngle(this.axis, this.spinAngle(t)));
    }
    for (const id of FINGER_ORDER) this.joint(id, t, out.joints[id]);
    return out;
  }

  /** Scene position of a fingertip pad. */
  padWorld(id: FingerId, pose: ReleasePose, out: THREE.Vector3): THREE.Vector3 {
    fingerPoint(id, pose.joints[id], CHAINS[id].pad, out);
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

/** One sentence: last finger -> direction it drags the seam -> what the ball does. */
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
    h > Math.abs(v) ? `${side}へ ${h} cm 曲がる` : v >= 0 ? `${v} cm ホップする` : `${-v} cm 沈む`;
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
  return { flex: wristFlex(t), supination: computeReleaseFrame(res, 0).forearmSupinationDeg + pronation(t) };
}
