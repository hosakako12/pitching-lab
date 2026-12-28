import * as THREE from 'three';
import { MOUND, moundHeight, RUBBER_Z } from './bullpenField';
import { KeyTrack } from './keyTrack';

/**
 * The pitcher on the mound, seen from the front (from behind the plate): an articulated figure (about 1.82 m) driven by a keyframed delivery.
 *
 * Everything is posed in the rig's own frame, that of a right-hander: origin at the front edge of the rubber on top of
 * the mound, +z toward the plate, +y up, -x the throwing (right) side. A left-hander is the same figure mirrored in x.
 * The hips, the trunk and the feet follow keyframes and the knees come from two-bone IK. Both arms are keyframed as the
 * directions of the upper arm and of the forearm in the chest's frame, so they are carried by the turning trunk; the
 * throwing arm's key at the release (u = 1) is solved so that it holds the ball exactly where the simulation lets it go.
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
export const DELIVERY = { lift: 0.34, strike: 0.8, release: 1, finish: 1.55 } as const;
/** The forearm laid back the farthest, the elbow leading it to the plate (maximum external rotation). */
const LAYBACK = 0.92;

const RAD = Math.PI / 180;
const smooth = THREE.MathUtils.smoothstep;
const clamp = THREE.MathUtils.clamp;

// ---------------------------------------------------------------------------------------------------------------------
// Keyframes
// ---------------------------------------------------------------------------------------------------------------------

const KT = [0, DELIVERY.lift, 0.46, 0.57, 0.68, DELIVERY.strike, LAYBACK, DELIVERY.release, 1.12, 1.25, 1.4, DELIVERY.finish];

/** Channels of a pose. Angles in degrees; positions in the rig's frame. */
const C = {
  px: 0, py: 1, pz: 2, pYaw: 3, pPitch: 4, pRoll: 5, cYaw: 6, cPitch: 7, cRoll: 8,
  lx: 9, lLift: 10, lz: 11, lYaw: 12, lPitch: 13, rx: 14, rLift: 15, rz: 16, rYaw: 17, rPitch: 18,
} as const;
const NCH = 19;

/*
 * Yaw: the way the body faces, 0 = the plate, -90 = third base (a right-hander in the set). Pitch: forward bend.
 * Roll: lean toward the throwing side. lift: height of the ankle above where it would stand. Foot pitch: toes down.
 */
//                set    lift   break  down   stride strike lay    release      follow        finish
const KEYS: number[][] = [
  /* px     */ [0, 0, 0, -0.01, -0.03, -0.06, -0.1, -0.12, -0.12, -0.1, -0.08, -0.08],
  /* py     */ [1, 0.995, 0.96, 0.9, 0.82, 0.75, 0.79, 0.84, 0.86, 0.86, 0.88, 0.93],
  /* pz     */ [0.2, 0.1, 0.22, 0.43, 0.7, 0.97, 1.12, 1.2, 1.29, 1.35, 1.4, 1.43],
  /* pYaw   */ [-90, -100, -96, -88, -66, -32, -4, 10, 18, 22, 14, 4],
  /* pPitch */ [2, -2, 0, 3, 5, 8, 14, 20, 26, 28, 20, 10],
  /* pRoll  */ [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  /* cYaw   */ [-88, -100, -96, -92, -86, -68, -18, 16, 34, 44, 24, 5],
  /* cPitch */ [4, 1, 3, 4, 3, 0, 22, 49, 52, 48, 32, 18],
  /* cRoll  */ [0, 0, 1, 3, 4, 2, 0, 0, 0, 0, 0, 0],
  /* lx     */ [0.01, -0.44, -0.32, -0.16, -0.06, 0, 0, 0, 0, 0, 0, 0],
  /* lLift  */ [0, 0.42, 0.27, 0.12, 0.08, 0, 0, 0, 0, 0, 0, 0],
  /* lz     */ [0.36, 0.28, 0.48, 0.85, 1.24, 1.58, 1.58, 1.58, 1.58, 1.58, 1.58, 1.58],
  /* lYaw   */ [-86, -80, -72, -58, -38, -12, -8, -8, -8, -8, -8, -8],
  /* lPitch */ [0, 18, 14, 4, -6, 0, 0, 0, 0, 0, 0, 0],
  /* rx     */ [0, 0, 0, 0, -0.01, -0.04, -0.09, -0.13, -0.18, -0.24, -0.34, -0.38],
  /* rLift  */ [0, 0, 0, 0, 0, 0, 0.02, 0.08, 0.28, 0.45, 0.2, 0],
  /* rz     */ [0.05, 0.05, 0.05, 0.05, 0.09, 0.25, 0.56, 0.76, 0.86, 0.95, 1.28, 1.55],
  /* rYaw   */ [-90, -90, -90, -90, -84, -62, -32, -12, 0, 6, 0, -4],
  /* rPitch */ [0, 0, 0, 0, 14, 42, 58, 66, 74, 70, 30, 0],
];

/** No overshoot: a lifted knee never kicks past its key. */
const TRACK = new KeyTrack(KT, KEYS);

/** Lean of the trunk toward the throwing side at the release (deg): over the top leans away, a submarine into it. */
export const slotRoll = (alpha: number) => -0.4 * (alpha - 15) + 10 * lowSlot(alpha);
/** How low the slot is: 0 from three-quarter up, 1 at a submarine's -20 degrees. */
const lowSlot = (alpha: number) => clamp((25 - alpha) / 45, 0, 1);

type Dir = readonly [number, number, number];
/** A moment of an arm: which way the upper arm and the forearm point, in the chest's frame (+x the glove side, +z ahead). */
interface ArmKey {
  u: number;
  upper: Dir;
  fore: Dir;
  /** bend of the elbow (deg from straight), where it is not simply the angle between the two: `fore` gives its side */
  bend?: number;
}

/**
 * An arm on its keyframes: the way the upper arm points, how far the elbow is bent and to which side. The bend is a
 * channel of its own that never overshoots, so that between two keys the elbow can neither lock straight nor flip.
 */
class ArmTrack {
  private readonly track: KeyTrack;
  private readonly bend: KeyTrack;
  private readonly d = new Float64Array(6);
  private readonly b = new Float64Array(1);
  constructor(keys: readonly ArmKey[]) {
    const at = keys.map((k) => k.u);
    const bends: number[] = [];
    const dirs = keys.map((k) => {
      const upper = new THREE.Vector3(...k.upper).normalize();
      const fore = new THREE.Vector3(...k.fore).normalize();
      bends.push(k.bend === undefined ? upper.angleTo(fore) : k.bend * RAD);
      const side = fore.addScaledVector(upper, -fore.dot(upper)).normalize();
      return [...upper.toArray(), ...side.toArray()];
    });
    this.track = new KeyTrack(at, dirs[0].map((_, c) => dirs.map((v) => v[c])), true);
    this.bend = new KeyTrack(at, [bends]);
  }
  /** Writes the elbow and the hand of the arm hanging from `shoulder` on a chest turned by `q`. */
  pose(u: number, shoulder: THREE.Vector3, q: THREE.Quaternion, elbow: THREE.Vector3, hand: THREE.Vector3) {
    const d = this.d;
    this.track.sample(u, d);
    this.bend.sample(u, this.b);
    const upper = elbow.set(d[0], d[1], d[2]).normalize();
    const side = hand.set(d[3], d[4], d[5]);
    side.addScaledVector(upper, -side.dot(upper)).normalize();
    side.multiplyScalar(Math.sin(this.b[0])).addScaledVector(upper, Math.cos(this.b[0]));
    elbow.multiplyScalar(SEG.upper).applyQuaternion(q).add(shoulder);
    hand.multiplyScalar(SEG.fore).applyQuaternion(q).add(elbow);
  }
}

const GLOVE_ARM = new ArmTrack([
  { u: 0, upper: [0.32, -0.9, 0.28], fore: [-0.62, 0.2, 0.76] },
  { u: DELIVERY.lift, upper: [0.36, -0.82, 0.42], fore: [-0.66, 0.42, 0.62] },
  { u: 0.46, upper: [0.45, -0.75, 0.48], fore: [-0.35, 0.2, 0.9] },
  // out toward the plate, elbow up
  { u: 0.57, upper: [0.8, -0.45, 0.4], fore: [0.45, 0.05, 0.85] },
  { u: 0.68, upper: [0.94, -0.12, 0.3], fore: [0.85, 0.12, 0.5] },
  { u: DELIVERY.strike, upper: [0.93, -0.15, 0.3], fore: [0.72, 0.2, 0.66] },
  // pulled in: the elbow drives down and back, the glove ends on the left ribs
  { u: LAYBACK, upper: [0.75, -0.65, 0.05], fore: [0.1, 0.45, 0.88] },
  { u: DELIVERY.release, upper: [0.42, -0.88, -0.2], fore: [-0.48, -0.02, 0.86] },
  { u: 1.25, upper: [0.46, -0.85, -0.25], fore: [-0.42, 0, 0.9] },
  { u: DELIVERY.finish, upper: [0.35, -0.9, 0.15], fore: [-0.45, 0.25, 0.85] },
]);

/** The throwing arm for an arm slot, with the directions solved for its release. */
function throwingArm(alpha: number, upper: Dir, fore: Dir): ArmTrack {
  // a low slot carries the ball lower and wider into the cocking
  const low = lowSlot(alpha);
  const layUpper: Dir = [-0.92, 0.08, 0.38];
  const layFore: Dir = [-0.31, 0.31 - 0.2 * low, -0.9];
  const mix = (a: Dir, b: Dir, t: number): Dir => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  return new ArmTrack([
    { u: 0, upper: [-0.32, -0.9, 0.28], fore: [0.62, 0.2, 0.76] },
    { u: DELIVERY.lift, upper: [-0.36, -0.82, 0.42], fore: [0.66, 0.42, 0.62] },
    // the hands break: down past the thigh, then back and up in one circle on the throwing side
    { u: 0.46, upper: [-0.4, -0.88, 0.22], fore: [0.2, -0.45, 0.87] },
    { u: 0.57, upper: [-0.55, -0.8, 0.05], fore: [-0.3, -0.9, 0.32] },
    { u: 0.68, upper: [-0.93, -0.3, 0.05], fore: [-0.75, -0.35, 0.55] },
    // the ball up over the elbow at the foot strike
    { u: DELIVERY.strike, upper: [-0.98, 0.02, -0.12], fore: [-0.2 - 0.1 * low, 0.95 - 0.35 * low, 0.2 + 0.3 * low] },
    // the elbow leads to the plate, the forearm lies back behind it, then snaps through last
    { u: LAYBACK, upper: layUpper, fore: layFore },
    { u: 0.965, upper: mix(layUpper, upper, 1.1), fore: mix(layFore, fore, 0.2), bend: 58 },
    { u: DELIVERY.release, upper, fore },
    // out after the ball, then down and across the body, past the front hip and knee
    { u: 1.06, upper: mix(upper, [-0.72, -0.1, 0.7], 0.6), fore: [-0.38, 0, 0.92] },
    { u: 1.14, upper: [-0.3, -0.42, 0.86], fore: [0.2, -0.75, 0.62] },
    { u: 1.25, upper: [0.3, -0.66, 0.68], fore: [0.68, -0.75, 0.2] },
    { u: DELIVERY.finish, upper: [-0.35, -0.9, 0.15], fore: [0.45, 0.2, 0.87] },
  ]);
}

/** Bend of the elbow at the release (deg from straight), and the reach from the shoulder to the ball that leaves. */
const RELEASE_FLEX = 23;
const RELEASE_REACH = Math.sqrt(SEG.upper ** 2 + SEG.fore ** 2 + 2 * SEG.upper * SEG.fore * Math.cos(RELEASE_FLEX * RAD));
/** How far the arm reaches ahead of the shoulder at the release, against its reach along the slot. */
const RELEASE_AHEAD = 0.48;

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
/** scratch of the pose: a target, a pole, the way the hips face, a direction, a turn */
const tC = new THREE.Vector3();
const tPole = new THREE.Vector3();
const tFwd = new THREE.Vector3();
const tD = new THREE.Vector3();
const tQ = new THREE.Quaternion();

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

/** Brings the limbs of a blended pose back to their lengths, the knees and the elbows bent the way the blend left them. */
export function settleLimbs(j: PitcherJoints) {
  for (const s of ['L', 'R'] as const) {
    const [hip, knee, ankle] = [j[`hip${s}`], j[`knee${s}`], j[`ankle${s}`]];
    solveTwoBone(hip, ankle, knee, SEG.thigh, SEG.shin, knee, ankle);
    const [shoulder, elbow, hand] = [j[`shoulder${s}`], j[`elbow${s}`], j[`hand${s}`]];
    solveTwoBone(shoulder, hand, elbow, SEG.upper, SEG.fore, elbow, hand);
  }
}

/** Solves the pitcher's joints for a moment of the delivery. Allocates nothing between changes of the release. */
export class PitcherPoser {
  readonly joints = createJoints();
  private readonly p = new Float64Array(NCH);
  private readonly release = new THREE.Vector3();
  private readonly delta = new THREE.Vector3();
  private alpha = 40;
  private arm = throwingArm(40, [-0.9, 0.2, 0.3], [-0.6, 0.6, 0.5]);

  /** Where the ball leaves the hand (rig frame) and the arm slot it is thrown from (deg). */
  setRelease(local: THREE.Vector3, alpha: number) {
    if (alpha === this.alpha && local.equals(this.release)) return;
    this.alpha = alpha;
    this.release.copy(local);
    // bring the throwing shoulder to where the arm reaches the release along its slot, a little bent
    const a = alpha * RAD;
    this.delta.set(0, 0, 0);
    const j = this.pose(DELIVERY.release, 0, 0);
    tC.set(-Math.cos(a), Math.sin(a), RELEASE_AHEAD).setLength(RELEASE_REACH);
    this.delta.copy(local).sub(tC).sub(j.shoulderR);
    this.pose(DELIVERY.release, 0, 0);
    // the forearm rolls one way about the upper arm: laid back, up, over the front and down. At the release it is on its
    // way over the top, in whatever plane the trunk leans to
    const pole = tPole.set(0, -1, -0.25).applyQuaternion(j.chestQ).add(j.shoulderR);
    solveTwoBone(j.shoulderR, local, pole, SEG.upper, SEG.fore, j.elbowR, j.handR);
    const inv = tQ.copy(j.chestQ).invert();
    const turned = (from: THREE.Vector3, to: THREE.Vector3): Dir => tD.subVectors(to, from).applyQuaternion(inv).toArray();
    this.arm = throwingArm(alpha, turned(j.shoulderR, j.elbowR), turned(j.elbowR, j.handR));
  }

  /** How much of the hips' correction for the release applies: from the stride on, and less after the release. */
  private shift(u: number) {
    return u <= 1 ? smooth(u, 0.62, 1) : 1 - 0.7 * smooth(u, 1, 1.45);
  }

  /** `u` = moment of the delivery (0 = set .. 1 = release .. 1.55 = finish); `time` (s) drives the breathing at rest. */
  pose(u: number, time = 0, breath = 1): PitcherJoints {
    const p = this.p;
    const j = this.joints;
    const alpha = this.alpha;
    TRACK.sample(u, p);

    // the arm slot comes from the trunk: it leans with the slot, and hinges at the hips for a low one
    const bump = smooth(u, 0.6, 0.94) * (1 - smooth(u, 1.06, 1.42));
    const low = lowSlot(alpha);
    p[C.cRoll] += slotRoll(alpha) * bump;
    p[C.pRoll] += slotRoll(alpha) * 0.35 * bump;
    p[C.cPitch] += 14 * low * bump;
    p[C.pPitch] += 12 * low * bump;
    const w = this.shift(u);
    p[C.px] += this.delta.x * w;
    p[C.py] += this.delta.y * w;
    p[C.pz] += this.delta.z * w;
    // the feet go along sideways, so that the hips stay over them: the front one lands there and stays
    p[C.lx] += this.delta.x * 0.6 * smooth(u, DELIVERY.lift, DELIVERY.strike);
    p[C.rx] += this.delta.x * 0.7 * w;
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
    const pole = tPole.copy(j.hipL).add(forward);
    // the lifted knee comes up, its shin hanging under it
    pole.y += p[C.lLift] * 2;
    solveTwoBone(j.hipL, tC, pole, SEG.thigh, SEG.shin, j.kneeL, j.ankleL);
    foot(p[C.rx], p[C.rLift], p[C.rz], p[C.rPitch], tC);
    // the back knee stays low when its foot kicks up behind
    pole.copy(j.hipR).add(forward);
    solveTwoBone(j.hipR, tC, pole, SEG.thigh, SEG.shin, j.kneeR, j.ankleR);
    j.footLQ.setFromEuler(tmpE.set(p[C.lPitch] * RAD, p[C.lYaw] * RAD, 0, 'YXZ'));
    j.footRQ.setFromEuler(tmpE.set(p[C.rPitch] * RAD, p[C.rYaw] * RAD, 0, 'YXZ'));

    GLOVE_ARM.pose(u, j.shoulderL, j.chestQ, j.elbowL, j.handL);
    this.arm.pose(u, j.shoulderR, j.chestQ, j.elbowR, j.handR);
    return j;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The figure
// ---------------------------------------------------------------------------------------------------------------------

const Y = new THREE.Vector3(0, 1, 0);
const sA = new THREE.Vector3();
const sB = new THREE.Vector3();

/** A tapered limb between two joints, `t0`..`t1` of the way from one to the other. */
export class Limb {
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
export function lettering(text: string, width: number, font: string, fill = '#16213a', edge = '#e9ecef'): THREE.CanvasTexture {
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
    g.strokeStyle = edge;
    g.strokeText(text, width / 2, 70);
    g.fillStyle = fill;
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
  private fade = 1;
  private fadeFor = 1;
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

  /** Whether a crossfade is still running. */
  get fading() {
    return this.fade < 1;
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
    this.fade = Math.min(1, this.fade + dt / this.fadeFor);
    if (this.fade < 1) {
      copyJoints(this.from, this.shown);
      blendJoints(this.shown, j, smooth(this.fade, 0, 1));
      settleLimbs(this.shown);
    } else copyJoints(j, this.shown);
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
