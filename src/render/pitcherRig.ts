import * as THREE from 'three';
import { MOUND, moundHeight, RUBBER_Z } from './bullpenField';

/**
 * The pitcher on the mound, seen from the front (from behind the plate): an articulated figure (about 1.82 m) driven by a keyframed delivery.
 *
 * Everything is posed in the rig's own frame, that of a right-hander: origin at the front edge of the rubber on top of
 * the mound, +z toward the plate, +y up, -x the throwing (right) side. A left-hander is the same figure mirrored in x.
 * The hips, the trunk and the feet follow keyframes; the knees and the elbows come from two-bone IK, and the throwing
 * hand follows its own path so that at the release (u = 1) it holds the ball exactly where the simulation lets it go.
 */

/** Lengths of the limbs (m): hip-knee, knee-ankle, shoulder-elbow, elbow-ball centre, and the forearm sleeve. */
export const SEG = { thigh: 0.45, shin: 0.44, upper: 0.3, fore: 0.36 } as const;
const FORE_MESH = 0.27;
const ANKLE_H = 0.08;
const TOE = 0.17;
export const PITCHER_HEIGHT = 1.82;
/** Height of the top of the cap above the centre of the head (m). */
export const HEAD_TOP = 0.135;

/** Moments of the delivery (u, share of the time from the first move to the release). */
export const DELIVERY = { lift: 0.32, strike: 0.68, release: 1, finish: 1.55 } as const;

const RAD = Math.PI / 180;
const smooth = THREE.MathUtils.smoothstep;
const clamp = THREE.MathUtils.clamp;

// ---------------------------------------------------------------------------------------------------------------------
// Keyframes
// ---------------------------------------------------------------------------------------------------------------------

const KT = [0, DELIVERY.lift, 0.5, DELIVERY.strike, 0.84, DELIVERY.release, 1.25, DELIVERY.finish];

/** Channels of a pose. Angles in degrees; positions in the rig's frame. */
const C = {
  px: 0, py: 1, pz: 2, pYaw: 3, pPitch: 4, pRoll: 5, cYaw: 6, cPitch: 7, cRoll: 8,
  lx: 9, lLift: 10, lz: 11, lYaw: 12, lPitch: 13, rx: 14, rLift: 15, rz: 16, rYaw: 17, rPitch: 18,
  gx: 19, gy: 20, gz: 21, hx: 22, hy: 23, hz: 24,
} as const;
const NCH = 25;

/** Where the throwing hand is cocked (chest frame): high behind the shoulder, laid back. */
const COCK = [-0.46, 0.74, -0.12];

/*
 * Yaw: the way the body faces, 0 = the plate, -90 = third base (a right-hander in the set). Pitch: forward bend.
 * Roll: lean toward the throwing side. lift: height of the ankle above where it would stand. Foot pitch: toes down.
 * gx..gz: glove hand, hx..hz: throwing hand, both in the chest frame (+x the glove side, +z the chest's front).
 */
//                set    lift   drift  strike accel  release follow finish
const KEYS: number[][] = [
  /* px     */ [0, 0, 0, 0.02, 0.03, 0.04, 0.06, 0.03],
  /* py     */ [0.92, 0.95, 0.84, 0.71, 0.7, 0.7, 0.66, 0.8],
  /* pz     */ [0.26, 0.08, 0.42, 0.8, 1.02, 1.2, 1.36, 1.32],
  /* pYaw   */ [-90, -102, -96, -45, -5, 15, 32, 14],
  /* pPitch */ [3, 0, 4, 8, 14, 20, 26, 12],
  /* pRoll  */ [0, -3, -3, 0, 2, 0, 0, 0],
  /* cYaw   */ [-88, -112, -108, -95, -42, 8, 48, 10],
  /* cPitch */ [6, 2, 4, 5, 14, 30, 44, 16],
  /* cRoll  */ [0, 4, 4, 0, 0, 0, 0, 0],
  /* lx     */ [0.02, -0.1, -0.04, 0.06, 0.06, 0.06, 0.06, 0.06],
  /* lLift  */ [0, 0.56, 0.2, 0, 0, 0, 0, 0],
  /* lz     */ [0.52, 0.14, 0.85, 1.45, 1.45, 1.45, 1.45, 1.45],
  /* lYaw   */ [-80, -70, -45, -18, -12, -10, -10, -10],
  /* lPitch */ [0, 25, 10, 0, 0, 0, 0, 0],
  /* rx     */ [-0.02, -0.02, -0.02, -0.02, 0, 0.02, -0.14, -0.32],
  /* rLift  */ [0, 0, 0, 0, 0.02, 0.06, 0.45, 0],
  /* rz     */ [0.06, 0.06, 0.06, 0.12, 0.26, 0.55, 0.95, 1.36],
  /* rYaw   */ [-90, -90, -90, -82, -45, -15, 10, -5],
  /* rPitch */ [0, 0, 0, 8, 35, 55, 40, 0],
  /* gx     */ [0.06, 0.05, 0.28, 0.62, 0.5, 0.24, 0.24, 0.16],
  /* gy     */ [0.24, 0.3, 0.24, 0.34, 0.24, 0.14, 0.06, 0.18],
  /* gz     */ [0.26, 0.24, 0.3, 0.1, 0.24, 0.26, 0.26, 0.32],
  /* hx     */ [-0.02, 0, -0.4, COCK[0], COCK[0], COCK[0], COCK[0], COCK[0]],
  /* hy     */ [0.22, 0.28, -0.04, COCK[1], COCK[1], COCK[1], COCK[1], COCK[1]],
  /* hz     */ [0.28, 0.26, 0.06, COCK[2], COCK[2], COCK[2], COCK[2], COCK[2]],
];

/** Slopes of a monotone cubic through each channel (no overshoot: a lifted knee never kicks past its key). */
const SLOPES: number[][] = KEYS.map((y) => {
  const n = KT.length;
  const h = KT.slice(1).map((t, i) => t - KT[i]);
  const d = h.map((hk, i) => (y[i + 1] - y[i]) / hk);
  const m = new Array<number>(n).fill(0);
  for (let k = 1; k < n - 1; k++) {
    if (d[k - 1] * d[k] <= 0) continue;
    const w1 = 2 * h[k] + h[k - 1];
    const w2 = h[k] + 2 * h[k - 1];
    m[k] = (w1 + w2) / (w1 / d[k - 1] + w2 / d[k]);
  }
  return m; // the delivery starts and ends at rest
});

function sampleKeys(u: number, out: Float64Array) {
  const x = clamp(u, 0, DELIVERY.finish);
  let i = 0;
  while (i < KT.length - 2 && x > KT[i + 1]) i++;
  const h = KT[i + 1] - KT[i];
  const t = (x - KT[i]) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  for (let c = 0; c < NCH; c++) {
    const y = KEYS[c];
    const m = SLOPES[c];
    out[c] = h00 * y[i] + h10 * h * m[i] + h01 * y[i + 1] + h11 * h * m[i + 1];
  }
}

/** Lean of the trunk toward the throwing side at the release (deg): over the top leans away, a submarine into it. */
export const slotRoll = (alpha: number) => -0.45 * (alpha - 25);

// ---------------------------------------------------------------------------------------------------------------------
// Pose solver
// ---------------------------------------------------------------------------------------------------------------------

export interface PitcherJoints {
  pelvis: THREE.Vector3;
  chest: THREE.Vector3;
  neck: THREE.Vector3;
  head: THREE.Vector3;
  hipL: THREE.Vector3;
  hipR: THREE.Vector3;
  kneeL: THREE.Vector3;
  kneeR: THREE.Vector3;
  ankleL: THREE.Vector3;
  ankleR: THREE.Vector3;
  shoulderL: THREE.Vector3;
  shoulderR: THREE.Vector3;
  elbowL: THREE.Vector3;
  elbowR: THREE.Vector3;
  /** glove hand (wrist) and throwing hand (centre of the ball) */
  handL: THREE.Vector3;
  handR: THREE.Vector3;
  pelvisQ: THREE.Quaternion;
  chestQ: THREE.Quaternion;
  headQ: THREE.Quaternion;
  footLQ: THREE.Quaternion;
  footRQ: THREE.Quaternion;
}

const POINTS = [
  'pelvis', 'chest', 'neck', 'head', 'hipL', 'hipR', 'kneeL', 'kneeR', 'ankleL', 'ankleR',
  'shoulderL', 'shoulderR', 'elbowL', 'elbowR', 'handL', 'handR',
] as const;
const TURNS = ['pelvisQ', 'chestQ', 'headQ', 'footLQ', 'footRQ'] as const;

export function createJoints(): PitcherJoints {
  const j = {} as Record<string, unknown>;
  for (const k of POINTS) j[k] = new THREE.Vector3();
  for (const k of TURNS) j[k] = new THREE.Quaternion();
  return j as unknown as PitcherJoints;
}

export function copyJoints(from: PitcherJoints, to: PitcherJoints) {
  for (const k of POINTS) to[k].copy(from[k]);
  for (const k of TURNS) to[k].copy(from[k]);
}

/** `a` moved toward `b` by `t` (0..1), in place. */
export function blendJoints(a: PitcherJoints, b: PitcherJoints, t: number) {
  for (const k of POINTS) a[k].lerp(b[k], t);
  for (const k of TURNS) a[k].slerp(b[k], t);
}

/** Ground under a point of the rig's frame, relative to the top of the mound. */
export const groundAt = (x: number, z: number) => moundHeight(x, RUBBER_Z + z) - MOUND.top;

/** A point of the scene (three.js) in the rig's frame: the rubber at the origin, a left-hander mirrored. */
export function toRig(world: THREE.Vector3, lefty: boolean, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(lefty ? -world.x : world.x, world.y - MOUND.top, world.z - RUBBER_Z);
}
export function fromRig(local: THREE.Vector3, lefty: boolean, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(lefty ? -local.x : local.x, local.y + MOUND.top, local.z + RUBBER_Z);
}

const tmpE = new THREE.Euler();
/** scratch of the IK */
const ikDir = new THREE.Vector3();
const ikBend = new THREE.Vector3();
/** scratch of the pose: a target, a pole, the way the hips face, a side, a direction */
const tC = new THREE.Vector3();
const tPole = new THREE.Vector3();
const tFwd = new THREE.Vector3();
const tSide = new THREE.Vector3();
const tD = new THREE.Vector3();

/**
 * Two-bone IK: the middle joint of the chain from `root` toward `target`, bent toward `pole`. Writes the middle joint
 * and the end (the target, or as near as the chain reaches).
 */
export function solveTwoBone(
  root: THREE.Vector3, target: THREE.Vector3, pole: THREE.Vector3, l1: number, l2: number,
  mid: THREE.Vector3, end: THREE.Vector3,
) {
  const dir = ikDir.subVectors(target, root);
  let d = dir.length();
  if (d < 1e-6) dir.set(0, -1, 0);
  else dir.multiplyScalar(1 / d);
  d = clamp(d, Math.abs(l1 - l2) + 1e-4, l1 + l2 - 1e-4);
  const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  const bend = ikBend.subVectors(pole, root);
  bend.addScaledVector(dir, -bend.dot(dir));
  if (bend.lengthSq() < 1e-10) bend.set(0, 0, 1).addScaledVector(dir, -dir.z);
  bend.normalize();
  mid.copy(root).addScaledVector(dir, a).addScaledVector(bend, h);
  end.copy(root).addScaledVector(dir, d);
}

/** Directions of the throwing elbow along the delivery (chest frame), at u = 0, 0.5, 0.68, 1, 1.3, 1.55. */
const ELBOW_U = [0, 0.5, 0.68, 1, 1.3, 1.55];
const ELBOW_DIR = [[-0.6, -1, 0], [-0.6, -0.4, -0.7], [-1, -0.2, -0.1], [-1, -0.6, -0.2], [-0.6, 0, 0.8], [-0.6, -0.6, 0.4]];

/** Solves the pitcher's joints for a moment of the delivery. Allocates nothing once built. */
export class PitcherPoser {
  readonly joints = createJoints();
  private readonly p = new Float64Array(NCH);
  private readonly release = new THREE.Vector3(-0.725, 1.58, 1.85);
  private readonly delta = new THREE.Vector3();
  private alpha = Number.NaN;
  private readonly chestLocal = new THREE.Vector3();

  /** Where the ball leaves the hand (rig frame) and the arm slot it is thrown from (deg). */
  setRelease(local: THREE.Vector3, alpha: number) {
    if (alpha === this.alpha && local.equals(this.release)) return;
    this.alpha = alpha;
    this.release.copy(local);
    // where the throwing shoulder has to be for the arm to reach the release along its slot
    this.delta.set(0, 0, 0);
    this.pose(DELIVERY.release, 0, 0);
    const a = alpha * RAD;
    const want = tC.set(-Math.cos(a), Math.sin(a), 0.3).normalize().multiplyScalar(-0.6).add(this.release);
    const d = want.sub(this.joints.shoulderR);
    this.delta.set(clamp(d.x, -0.25, 0.25), clamp(d.y, -0.18, 0.12), clamp(d.z, -0.35, 0.35));
  }

  /** Bring the hips (and so the shoulder) to where the release needs them, from the stride on. */
  private shift(u: number) {
    return u <= 1 ? smooth(u, 0.5, 1) : 1 - 0.6 * smooth(u, 1, 1.45);
  }

  /** `u` = moment of the delivery (0 = set .. 1 = release .. 1.55 = finish); `time` (s) drives the breathing at rest. */
  pose(u: number, time = 0, breath = 1): PitcherJoints {
    const p = this.p;
    const j = this.joints;
    const alpha = Number.isFinite(this.alpha) ? this.alpha : 40;
    sampleKeys(u, p);

    // the arm slot: leans and bends the trunk around the release
    const bump = smooth(u, 0.55, 0.92) * (1 - smooth(u, 1.08, 1.4));
    const low = Math.max(0, 15 - alpha);
    p[C.cRoll] += slotRoll(alpha) * bump;
    p[C.cPitch] += low * 0.7 * bump;
    p[C.py] -= low * 0.004 * bump;
    const w = this.shift(u);
    p[C.px] += this.delta.x * w;
    p[C.py] += this.delta.y * w;
    p[C.pz] += this.delta.z * w;
    // breathing in the set
    const rest = 1 - smooth(u, 0, 0.08);
    p[C.py] += 0.006 * Math.sin(time * 1.7) * rest * breath;
    p[C.cPitch] += 0.9 * Math.sin(time * 1.7 + 0.6) * rest * breath;

    // trunk
    j.pelvis.set(p[C.px], p[C.py], p[C.pz]);
    j.pelvisQ.setFromEuler(tmpE.set(p[C.pPitch] * RAD, p[C.pYaw] * RAD, p[C.pRoll] * RAD, 'YXZ'));
    j.chest.set(0, 0.08, 0).applyQuaternion(j.pelvisQ).add(j.pelvis);
    j.chestQ.setFromEuler(tmpE.set(p[C.cPitch] * RAD, p[C.cYaw] * RAD, p[C.cRoll] * RAD, 'YXZ'));
    const atChest = (x: number, y: number, z: number, out: THREE.Vector3) =>
      out.set(x, y, z).applyQuaternion(j.chestQ).add(j.chest);
    atChest(0.19, 0.42, -0.01, j.shoulderL);
    atChest(-0.19, 0.42, -0.01, j.shoulderR);
    atChest(0, 0.47, 0, j.neck);
    // the head turns to the plate as far as the neck allows, and stays a little more upright than the trunk
    const cy = p[C.cYaw];
    const headYaw = cy + clamp(-cy, -80, 80);
    j.headQ.setFromEuler(tmpE.set(p[C.cPitch] * 0.35 * RAD, headYaw * RAD, p[C.cRoll] * 0.4 * RAD, 'YXZ'));
    j.head.set(0, 0.115, 0.02).applyQuaternion(j.headQ).add(j.neck);

    // legs: feet on the ground of the mound (or lifted), knees out in front of the hips
    const forward = tFwd.set(0, 0, 1).applyQuaternion(j.pelvisQ);
    j.hipL.set(0.1, -0.04, 0).applyQuaternion(j.pelvisQ).add(j.pelvis);
    j.hipR.set(-0.1, -0.04, 0).applyQuaternion(j.pelvisQ).add(j.pelvis);
    const foot = (x: number, lift: number, z: number, pitch: number, out: THREE.Vector3) =>
      out.set(x, groundAt(x, z) + ANKLE_H + lift + Math.max(0, Math.sin(pitch * RAD)) * TOE * 0.9, z);
    foot(p[C.lx], p[C.lLift], p[C.lz], p[C.lPitch], tC);
    const side = tSide.set(1, 0, 0).applyQuaternion(j.pelvisQ);
    const pole = tPole.copy(j.hipL).addScaledVector(forward, 1).addScaledVector(side, 0.15);
    pole.y += p[C.lLift] * 1.6;
    solveTwoBone(j.hipL, tC, pole, SEG.thigh, SEG.shin, j.kneeL, j.ankleL);
    foot(p[C.rx], p[C.rLift], p[C.rz], p[C.rPitch], tC);
    side.set(-1, 0, 0).applyQuaternion(j.pelvisQ);
    pole.copy(j.hipR).addScaledVector(forward, 1).addScaledVector(side, 0.15);
    pole.y += p[C.rLift] * 1.2;
    solveTwoBone(j.hipR, tC, pole, SEG.thigh, SEG.shin, j.kneeR, j.ankleR);
    j.footLQ.setFromEuler(tmpE.set(p[C.lPitch] * RAD, p[C.lYaw] * RAD, 0, 'YXZ'));
    j.footRQ.setFromEuler(tmpE.set(p[C.rPitch] * RAD, p[C.rYaw] * RAD, 0, 'YXZ'));

    // glove arm
    atChest(p[C.gx], p[C.gy], p[C.gz], tC);
    pole.set(0.4, -1, -0.1).applyQuaternion(j.chestQ).add(j.shoulderL);
    solveTwoBone(j.shoulderL, tC, pole, SEG.upper, SEG.fore, j.elbowL, j.handL);

    // throwing arm: its own path through the cocking, the whip into the release and the follow-through
    this.throwingHand(u, alpha, tC);
    this.elbowPole(u, pole);
    solveTwoBone(j.shoulderR, tC, pole.add(j.shoulderR), SEG.upper, SEG.fore, j.elbowR, j.handR);
    return j;
  }

  private throwingHand(u: number, alpha: number, out: THREE.Vector3) {
    const j = this.joints;
    const p = this.p;
    const low = clamp((25 - alpha) / 45, 0, 1);
    const cock = this.chestLocal.set(COCK[0] - 0.1 * low, COCK[1] - 0.22 * low, COCK[2]);
    if (u <= DELIVERY.strike) {
      const k = smooth(u, 0.5, DELIVERY.strike);
      out.set(p[C.hx] + (cock.x - COCK[0]) * k, p[C.hy] + (cock.y - COCK[1]) * k, p[C.hz]);
      out.applyQuaternion(j.chestQ).add(j.chest);
      return out;
    }
    if (u <= DELIVERY.release) {
      const t = (u - DELIVERY.strike) / (DELIVERY.release - DELIVERY.strike);
      const e = t * t;
      out.copy(cock).applyQuaternion(j.chestQ).add(j.chest).lerp(this.release, e);
      // swing out along the slot, around the head rather than through it
      const a = alpha * RAD;
      return out.addScaledVector(tD.set(-Math.cos(a), Math.sin(a), 0.2).normalize(), 0.16 * Math.sin(Math.PI * e));
    }
    const across = tD.set(0.3, -0.3, 0.32).applyQuaternion(j.chestQ).add(j.chest);
    if (u <= 1.3) {
      const t = (u - 1) / 0.3;
      const e = 1 - (1 - t) * (1 - t);
      out.copy(this.release).lerp(across, e);
      out.y -= 0.04 * Math.sin(Math.PI * e);
      out.z += 0.14 * Math.sin(Math.PI * e);
      return out;
    }
    const t = smooth(u, 1.3, DELIVERY.finish);
    const fin = this.chestLocal.set(0.14, -0.16, 0.3).applyQuaternion(j.chestQ).add(j.chest);
    return out.copy(across).lerp(fin, t);
  }

  /** Where the throwing elbow points (rig frame, relative to the shoulder). */
  private elbowPole(u: number, out: THREE.Vector3) {
    let i = 0;
    while (i < ELBOW_U.length - 2 && u > ELBOW_U[i + 1]) i++;
    const t = smooth(u, ELBOW_U[i], ELBOW_U[i + 1]);
    const a = ELBOW_DIR[i];
    const b = ELBOW_DIR[i + 1];
    out.set(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t).normalize();
    return out.applyQuaternion(this.joints.chestQ);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The figure
// ---------------------------------------------------------------------------------------------------------------------

const Y = new THREE.Vector3(0, 1, 0);
const sA = new THREE.Vector3();
const sB = new THREE.Vector3();

/** A tapered limb between two joints, `t0`..`t1` of the way from one to the other. */
class Limb {
  readonly mesh: THREE.Mesh;
  private readonly t0: number;
  private readonly t1: number;
  constructor(length: number, r0: number, r1: number, material: THREE.Material, t0 = 0, t1 = 1) {
    this.t0 = t0;
    this.t1 = t1;
    this.mesh = new THREE.Mesh(new THREE.CylinderGeometry(r1, r0, length * (t1 - t0), 14, 1), material);
  }
  place(a: THREE.Vector3, b: THREE.Vector3) {
    sA.subVectors(b, a);
    const l = sA.length();
    if (l < 1e-6) return;
    sA.multiplyScalar(1 / l);
    this.mesh.quaternion.setFromUnitVectors(Y, sA);
    sB.copy(a).addScaledVector(sA, l * (this.t0 + this.t1) * 0.5);
    this.mesh.position.copy(sB);
  }
}

/** Lettering sewn on the jersey: the number on the back, the team across the chest. */
function lettering(text: string, width: number, font: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = 128;
  const g = canvas.getContext('2d');
  if (g) {
    g.font = font;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 9;
    g.lineJoin = 'round';
    g.strokeStyle = '#e9ecef';
    g.strokeText(text, width / 2, 70);
    g.fillStyle = '#16213a';
    g.fillText(text, width / 2, 70);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** The pitcher's figure, posed every frame from the solver. */
export class PitcherRig {
  readonly root = new THREE.Group();
  /** Centre of the ball in the throwing hand (scene frame), updated by `update` */
  readonly ball = new THREE.Vector3();
  readonly poser = new PitcherPoser();
  private readonly shown = createJoints();
  private readonly from = createJoints();
  private fade = 0;
  private fadeFor = 0;
  private readonly releaseLocal = new THREE.Vector3();

  private readonly pelvisG = new THREE.Group();
  private readonly chestG = new THREE.Group();
  private readonly headG = new THREE.Group();
  private readonly footL = new THREE.Group();
  private readonly footR = new THREE.Group();
  private readonly gloveG = new THREE.Group();
  private readonly limbs: Array<[Limb, keyof PitcherJoints, keyof PitcherJoints]> = [];
  private readonly balls: Array<[THREE.Mesh, keyof PitcherJoints]> = [];
  private readonly handR: THREE.Mesh;
  /** number and team name: turned back on a mirrored left-hander, so that they can be read */
  private readonly letters: THREE.Mesh[] = [];
  private readonly shadow: THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>;
  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.CanvasTexture[] = [];

  constructor() {
    const mat = (color: string, roughness = 0.75, extra: THREE.MeshStandardMaterialParameters = {}) => {
      const m = new THREE.MeshStandardMaterial({ color, roughness, metalness: 0, ...extra });
      this.materials.push(m);
      return m;
    };
    // road greys with navy: readable under the lights and under the white read-outs
    const jersey = mat('#9aa0a8', 0.82);
    const navy = mat('#18223a', 0.7);
    const skin = mat('#c28a68', 0.6);
    const cleat = mat('#0e0f12', 0.45);
    const leather = mat('#6a3a1c', 0.55);
    const lace = mat('#3d2210', 0.7);

    const add = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material) => {
      const m = new THREE.Mesh(geometry, material);
      parent.add(m);
      return m;
    };
    const sphere = (r: number) => new THREE.SphereGeometry(r, 18, 12);

    // hips and belt
    add(this.pelvisG, sphere(1), jersey).scale.set(0.165, 0.13, 0.12);
    const belt = add(this.pelvisG, new THREE.CylinderGeometry(0.158, 0.162, 0.045, 24, 1, true), navy);
    belt.position.y = 0.09;
    belt.scale.z = 0.76;
    for (const x of [-0.1, 0.1]) add(this.pelvisG, sphere(0.085), jersey).position.set(x, -0.04, 0);

    // trunk: jersey, shoulders, piping, the team across the chest and the number on the back
    const torso = add(this.chestG, new THREE.CapsuleGeometry(0.13, 0.22, 6, 18), jersey);
    torso.position.y = 0.25;
    torso.scale.set(1.36, 1, 0.84);
    for (const x of [-0.19, 0.19]) add(this.chestG, sphere(0.068), jersey).position.set(x, 0.41, -0.01);
    const placket = add(this.chestG, new THREE.BoxGeometry(0.012, 0.36, 0.006), navy);
    placket.position.set(0, 0.25, 0.112);
    const sew = (text: string, width: number, font: string, w: number, h: number) => {
      const map = lettering(text, width, font);
      this.textures.push(map);
      const m = new THREE.MeshStandardMaterial({ map, transparent: true, roughness: 0.8, alphaTest: 0.05 });
      this.materials.push(m);
      const mesh = add(this.chestG, new THREE.PlaneGeometry(w, h), m);
      this.letters.push(mesh);
      return mesh;
    };
    const number = sew('18', 128, '700 92px "Arial Black", Impact, sans-serif', 0.19, 0.19);
    number.position.set(0, 0.29, -0.111);
    number.rotation.y = Math.PI;
    sew('LAB', 256, 'italic 700 96px "Arial Black", Impact, sans-serif', 0.24, 0.12).position.set(0, 0.32, 0.117);

    // head and cap
    add(this.headG, sphere(0.1), skin).scale.set(1, 1.12, 1.02);
    const cap = add(this.headG, new THREE.SphereGeometry(0.106, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), navy);
    cap.position.y = 0.03;
    cap.scale.set(1, 0.95, 1.04);
    const brim = add(this.headG, new THREE.CylinderGeometry(0.085, 0.085, 0.012, 20), navy);
    brim.position.set(0, 0.035, 0.1);
    brim.scale.set(1, 1, 0.8);
    brim.rotation.x = 0.12;
    for (const x of [-0.098, 0.098]) add(this.headG, sphere(0.022), skin).position.set(x, -0.005, -0.005);
    // the face under the brim: eyes and nose
    for (const x of [-0.036, 0.036]) {
      const eye = add(this.headG, sphere(0.012), cleat);
      eye.position.set(x, 0.002, 0.092);
      eye.scale.set(1.3, 0.7, 0.6);
    }
    const nose = add(this.headG, sphere(0.014), skin);
    nose.position.set(0, -0.022, 0.101);
    nose.scale.set(0.8, 1.3, 1);

    // feet: cleats with the ankle at the origin, toes toward +z
    for (const g of [this.footL, this.footR]) {
      const shoe = add(g, new THREE.BoxGeometry(0.095, 0.07, 0.27), cleat);
      shoe.position.set(0, -0.045, 0.06);
      const toe = add(g, sphere(0.048), cleat);
      toe.position.set(0, -0.05, 0.18);
      toe.scale.set(1, 0.72, 1.1);
    }

    // glove on the glove hand: its long axis along the forearm
    const glove = add(this.gloveG, sphere(1), leather);
    glove.scale.set(0.075, 0.125, 0.05);
    glove.position.set(0, 0.07, 0.01);
    const web = add(this.gloveG, sphere(1), lace);
    web.scale.set(0.05, 0.05, 0.03);
    web.position.set(0, 0.17, 0.012);

    // limbs: pants to the shins then navy socks, a short jersey sleeve over a navy undershirt
    const limb = (len: number, r0: number, r1: number, m: THREE.Material, a: keyof PitcherJoints, b: keyof PitcherJoints, t0 = 0, t1 = 1) => {
      const l = new Limb(len, r0, r1, m, t0, t1);
      this.limbs.push([l, a, b]);
      this.root.add(l.mesh);
    };
    for (const s of ['L', 'R'] as const) {
      limb(SEG.thigh, 0.085, 0.064, jersey, `hip${s}`, `knee${s}`);
      limb(SEG.shin, 0.062, 0.05, jersey, `knee${s}`, `ankle${s}`, 0, 0.5);
      limb(SEG.shin, 0.05, 0.038, navy, `knee${s}`, `ankle${s}`, 0.5, 1);
      limb(SEG.upper, 0.06, 0.054, jersey, `shoulder${s}`, `elbow${s}`, 0, 0.42);
      limb(SEG.upper, 0.05, 0.043, navy, `shoulder${s}`, `elbow${s}`, 0.42, 1);
      limb(SEG.fore, 0.043, 0.032, navy, `elbow${s}`, `hand${s}`, 0, FORE_MESH / SEG.fore);
      for (const [k, r, m] of [[`knee${s}`, 0.064, jersey], [`elbow${s}`, 0.046, navy]] as const) {
        const b = new THREE.Mesh(sphere(r), m);
        this.root.add(b);
        this.balls.push([b, k as keyof PitcherJoints]);
      }
    }
    limb(0.14, 0.05, 0.048, skin, 'neck', 'head', 0, 1);
    this.handR = new THREE.Mesh(sphere(0.04), skin);
    this.handR.scale.set(1, 1.15, 0.85);

    // a soft shadow on the mound under the pitcher
    this.shadow = new THREE.Mesh(
      new THREE.CircleGeometry(1, 32),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        vertexShader: 'varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
        fragmentShader: 'varying vec2 vP; void main(){ float r = length(vP); gl_FragColor = vec4(0.,0.,0., .55*exp(-r*r*3.2)*(1.-smoothstep(.85,1.,r))); }',
      }),
    );
    this.materials.push(this.shadow.material);
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.renderOrder = -5;

    this.root.add(this.pelvisG, this.chestG, this.headG, this.footL, this.footR, this.gloveG, this.handR, this.shadow);
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh) this.geometries.add(o.geometry);
    });
    this.root.position.set(0, MOUND.top, RUBBER_Z);
  }

  /** Blends from the pose on screen into whatever comes next over `seconds` (a new delivery, the reset to the set). */
  crossfade(seconds: number) {
    copyJoints(this.shown, this.from);
    this.fadeFor = Math.max(1e-3, seconds);
    this.fade = seconds > 0 ? 0 : 1;
  }

  /**
   * Poses the figure. `u` = moment of the delivery; `release` = where the simulation lets the ball go (scene frame);
   * `alpha` = arm slot (deg); `dt` advances a running crossfade; `time` (s) drives the breathing.
   */
  update(u: number, release: THREE.Vector3, alpha: number, lefty: boolean, dt: number, time: number, breath = 1) {
    this.root.scale.x = lefty ? -1 : 1;
    // the lettering reads the right way round on either hand
    for (const l of this.letters) l.scale.x = lefty ? -1 : 1;
    this.poser.setRelease(toRig(release, lefty, this.releaseLocal), alpha);
    const j = this.poser.pose(u, time, breath);
    copyJoints(j, this.shown);
    if (this.fade < 1) {
      this.fade = Math.min(1, this.fade + dt / this.fadeFor);
      const k = smooth(this.fade, 0, 1);
      blendJoints(this.from, j, k);
      copyJoints(this.from, this.shown);
      // keep blending from where the previous frame was, so the fade eases on a moving pose
      copyJoints(this.shown, this.from);
    }
    const s = this.shown;
    this.pelvisG.position.copy(s.pelvis);
    this.pelvisG.quaternion.copy(s.pelvisQ);
    this.chestG.position.copy(s.chest);
    this.chestG.quaternion.copy(s.chestQ);
    this.headG.position.copy(s.head);
    this.headG.quaternion.copy(s.headQ);
    this.footL.position.copy(s.ankleL);
    this.footL.quaternion.copy(s.footLQ);
    this.footR.position.copy(s.ankleR);
    this.footR.quaternion.copy(s.footRQ);
    for (const [l, a, b] of this.limbs) l.place(s[a] as THREE.Vector3, s[b] as THREE.Vector3);
    for (const [m, k] of this.balls) m.position.copy(s[k] as THREE.Vector3);
    // glove along the forearm, pocket toward the chest's front
    sA.subVectors(s.handL, s.elbowL).normalize();
    this.gloveG.quaternion.setFromUnitVectors(Y, sA);
    this.gloveG.position.copy(s.elbowL).addScaledVector(sA, FORE_MESH);
    // the throwing hand wraps the back of the ball
    sA.subVectors(s.handR, s.elbowR).normalize();
    this.handR.position.copy(s.handR).addScaledVector(sA, -0.045);
    this.handR.quaternion.setFromUnitVectors(Y, sA);
    this.shadow.position.set(s.pelvis.x, groundAt(s.pelvis.x, s.pelvis.z) + 0.004, s.pelvis.z + 0.1);
    this.shadow.scale.setScalar(0.62);
    this.root.updateMatrixWorld();
    this.ball.copy(s.handR).applyMatrix4(this.root.matrixWorld);
  }

  dispose() {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
  }
}

/**
 * Points of the figure the camera must keep between the header and the zone (scene frame): the top of the cap, the head,
 * both shoulders and the soles under both ankles. `release` in the scene frame.
 */
export function pitcherOutline(u: number, release: THREE.Vector3, alpha: number, lefty: boolean): THREE.Vector3[] {
  const poser = new PitcherPoser();
  poser.setRelease(toRig(release, lefty), alpha);
  const j = poser.pose(u, 0, 0);
  const top = new THREE.Vector3(0, HEAD_TOP, 0).applyQuaternion(j.headQ).add(j.head);
  const sole = (ankle: THREE.Vector3) => ankle.clone().setY(ankle.y - ANKLE_H);
  return [top, j.head.clone(), j.shoulderL.clone(), j.shoulderR.clone(), sole(j.ankleL), sole(j.ankleR)].map((p) => fromRig(p, lefty));
}
