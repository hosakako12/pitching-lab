import * as THREE from 'three';
import { RELEASE_FLEX } from '../sim/releaseKinematics';
import { MOUND, moundHeight, RUBBER_Z } from './bullpenField';
import { KeyTrack } from './keyTrack';
import { ROAD } from './playerTextures';
import { ballInThrowingHand, placeHead, PlayerBody, type Build } from './playerVisuals';

/**
 * The pitcher on the mound, seen from the front (from behind the plate): an articulated figure (about 1.82 m) driven by a keyframed delivery.
 *
 * Everything is posed in the rig's own frame, that of a right-hander: origin at the front edge of the rubber on top of
 * the mound, +z toward the plate, +y up, -x the throwing (right) side. A left-hander is the same figure mirrored in x.
 * The hips, the trunk and the feet follow keyframes and the knees come from two-bone IK. Both arms are keyframed as the
 * directions of the upper arm and of the forearm in the chest's frame, so they are carried by the turning trunk; the
 * throwing arm's key at the release (u = 1) is solved so that it holds the ball exactly where the simulation lets it go.
 */

/** Lengths of the limbs (m): hip-knee, knee-ankle, shoulder-elbow, elbow-ball centre. */
export const SEG = { thigh: 0.45, shin: 0.44, upper: 0.3, fore: 0.36 } as const;
const ANKLE_H = 0.08;
const TOE = 0.17;
export const PITCHER_HEIGHT = 1.82;
/** Height of the top of the cap above the centre of the head (m). */
export const HEAD_TOP = 0.135;

/** Moments of the delivery (u, share of the time from the first move to the release). */
export const DELIVERY = { lift: 0.36, strike: 0.88, release: 1, finish: 1.7 } as const;
/** The forearm laid back the farthest, the elbow leading it to the plate (maximum external rotation). */
export const LAYBACK = 0.97;
/** The hips are square and at their fastest, the shoulders only starting after them. */
const HIPS_LEAD = 0.92;

const RAD = Math.PI / 180;
const smooth = THREE.MathUtils.smoothstep;
const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;

// ---------------------------------------------------------------------------------------------------------------------
// Keyframes
// ---------------------------------------------------------------------------------------------------------------------

const KT = [0, DELIVERY.lift, 0.5, 0.62, 0.77, DELIVERY.strike, HIPS_LEAD, LAYBACK, DELIVERY.release, 1.09, 1.22, 1.44, DELIVERY.finish];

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
/*
 * The trunk tips forward gradually, the way an ace's does: nearly upright to the foot strike, about a third of the way
 * over at the release, a little more in the follow-through, never folded in half. In the set the knees are soft; as the
 * front knee comes up the hips coil a little past square, then lead down the mound over a loading back leg. They open
 * some 45 degrees before the shoulders at the foot strike; the front leg straightens against the stride and turns the
 * run into the whip of the trunk. He comes round over it, the back foot swinging up behind, and lands ready to field.
 */
//                set    lift   break  down   stride strike hips   lay    release      follow        finish
const KEYS: number[][] = [
  /* px     */ [0.01, 0.02, 0.02, 0, -0.04, -0.1, -0.14, -0.22, -0.26, -0.27, -0.25, -0.26, -0.32],
  /* py     */ [0.975, 0.98, 0.935, 0.86, 0.785, 0.73, 0.748, 0.79, 0.82, 0.835, 0.852, 0.875, 0.877],
  /* pz     */ [0.2, 0.13, 0.25, 0.47, 0.79, 1.01, 1.075, 1.118, 1.13, 1.2, 1.29, 1.42, 1.5],
  /* pYaw   */ [-90, -112, -106, -93, -72, -40, -10, 3, 8, 20, 30, 20, 2],
  /* pPitch */ [6, 1, 3, 5, 6, 7, 9, 12, 14, 19, 21, 18, 16],
  /* pRoll  */ [0, -2, 4, 8, 7, 2, 1, 0, 0, 0, 0, 0, 0],
  /* cYaw   */ [-88, -108, -104, -97, -92, -85, -51, 2, 14, 38, 54, 40, 8],
  /* cPitch */ [9, 7, 7, 7, 8, 12, 17, 28, 35, 40.5, 42, 34, 24],
  /* cRoll  */ [0, 0, 5, 9, 8, 3, 1, 0, 0, 0, 0, 0, 0],
  /* lx     */ [0.02, -0.33, -0.32, -0.24, -0.15, -0.1, -0.1, -0.1, -0.1, -0.1, -0.1, -0.1, -0.1],
  /* lLift  */ [0, 0.46, 0.35, 0.17, 0.09, 0, 0, 0, 0, 0, 0, 0, 0],
  /* lz     */ [0.37, 0.19, 0.4, 0.83, 1.27, 1.63, 1.63, 1.63, 1.63, 1.63, 1.63, 1.63, 1.63],
  /* lYaw   */ [-86, -96, -84, -62, -36, -12, -9, -8, -8, -8, -8, -8, -8],
  /* lPitch */ [0, 28, 20, 6, -6, 0, 0, 0, 0, 0, 0, 0, 0],
  /* rx     */ [0, 0, 0, 0, -0.02, -0.06, -0.1, -0.18, -0.22, -0.3, -0.38, -0.5, -0.58],
  /* rLift  */ [0, 0, 0, 0, 0, 0, 0.01, 0.04, 0.07, 0.24, 0.42, 0.24, 0],
  /* rz     */ [0.05, 0.05, 0.05, 0.06, 0.16, 0.36, 0.46, 0.59, 0.64, 0.76, 0.9, 1.22, 1.5],
  /* rYaw   */ [-90, -90, -90, -90, -84, -62, -44, -21, -12, 2, 10, 0, -10],
  /* rPitch */ [0, 0, 0, 0, 14, 42, 52, 63, 66, 74, 72, 30, 0],
];

/** No overshoot: a lifted knee never kicks past its key. */
const TRACK = new KeyTrack(KT, KEYS);
/** Phase-shifted pelvic drive so the hips begin drifting down the mound slightly ahead of the knee apex (no robotic freeze). */
const PZ_TRACK = new KeyTrack([0, 0.31, 0.46, 0.6, 0.76, ...KT.slice(5)], [KEYS[C.pz]]);
/**
 * Throwing wrist (deg, - laid back / + flexed): the ball's inertia holds the hand laid back until the last 12 ms or so,
 * then it unhinges, still short of straight as a fastball leaves it. On a curveball it is past straight by then. The
 * same angles as in the clip of the hand up close. And the forearm: cocked out, turned in through the release and after.
 */
const WRIST_AT = [0, DELIVERY.strike, LAYBACK, 0.99, DELIVERY.release, 1.013, 1.08, 1.25, 1.5, DELIVERY.finish];
const WRIST_TRACK = new KeyTrack(WRIST_AT, [
  /* fastball */ [0, -30, -60, -58, RELEASE_FLEX[0], 20, 42, 30, 10, 0],
  /* topspin  */ [0, -24, -44, -34, RELEASE_FLEX[1], 34, 46, 30, 10, 0],
  /* pronate  */ [0, -10, -18, -8, 8, 18, 46, 40, 14, 0],
]);

/** Lean of the trunk toward the throwing side at the release (deg): over the top leans away, a submarine into it. */
export const slotRoll = (alpha: number) => (alpha > 15 ? Math.max(-40, -0.74 * (alpha - 15)) : -0.3 * (alpha - 15));
/** The hips go out from under the lean, the other way, so that he stays over his feet (m for the sine of the lean). */
const HIPS_OUT = 0.27;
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
  // the glove settled before the chest, up with the knee
  { u: 0, upper: [0.34, -0.93, 0.06], fore: [-0.6, 0.4, 0.68] },
  { u: DELIVERY.lift + 0.03, upper: [0.38, -0.88, 0.26], fore: [-0.64, 0.5, 0.6] },
  { u: 0.52, upper: [0.55, -0.7, 0.46], fore: [-0.12, 0.12, 0.98] },
  // the elbow leads it out to the plate, bent all the way
  { u: 0.65, upper: [0.86, -0.4, 0.32], fore: [0.4, 0.26, 0.82] },
  { u: 0.77, upper: [0.95, -0.2, 0.22], fore: [0.58, 0.32, 0.68] },
  { u: DELIVERY.strike, upper: [0.95, -0.22, 0.2], fore: [0.6, 0.32, 0.66] },
  // pulled in: the elbow drives down and back, the glove ends on the left ribs
  { u: 0.95, upper: [0.76, -0.64, 0.08], fore: [-0.08, 0.42, 0.9] },
  { u: 1.01, upper: [0.52, -0.83, -0.2], fore: [-0.56, 0.32, 0.76] },
  { u: 1.25, upper: [0.58, -0.76, -0.3], fore: [-0.46, 0.2, 0.86] },
  { u: DELIVERY.finish, upper: [0.34, -0.8, 0.48], fore: [-0.42, -0.02, 0.9] },
]);

/** After the release: where the hand goes, from the front knee (m, the rig's frame), and to which side the elbow points. */
interface FollowKey {
  u: number;
  hand: Dir;
  /** in the chest's frame */
  pole: Dir;
}
/** Out after the ball, then down and across the body to the outside of the front knee, and up again to field. */
const FOLLOW: readonly FollowKey[] = [
  { u: 1.062, hand: [0.22, 0.58, 1.1], pole: [-0.8, 0.3, 0.3] },
  { u: 1.12, hand: [0.16, 0.22, 0.5], pole: [-0.7, 0.2, 0.6] },
  { u: 1.22, hand: [0.27, 0.03, 0.1], pole: [-0.5, 0.2, 0.85] },
  { u: 1.42, hand: [0.16, 0.24, 0.16], pole: [-0.6, -0.1, 0.8] },
];
/** Farthest the hand gets from the shoulder in it: the elbow stays soft (m). */
const FOLLOW_REACH = 0.632;

/**
 * The whip of the arm, from the lay-back to a moment past the release: when the elbow opens and by when it is through;
 * how far the upper arm has come round and the forearm turned over at the one, and goes on at the other (shares of the
 * way to the release); the bend of the elbow at both (deg). Fitted so that the ball gains speed all the way out of the
 * hand, toward the plate, the elbow opening no faster than a man's (some 2500 deg/s) and still soft at the end of it.
 */
const WHIP = { at: 0.981, upper: 0.25, side: -0.15, bend: 71, past: 1.008, upperOn: 0.19, sideOn: 1.9, bendOn: 16.4 } as const;
/** The way a forearm bends off an upper arm, square to that. */
const sideOf = (upper: Dir, fore: Dir): Dir => {
  const a = new THREE.Vector3(...upper).normalize();
  const f = new THREE.Vector3(...fore).normalize();
  return f.addScaledVector(a, -f.dot(a)).normalize().toArray();
};

/** The throwing arm for an arm slot, with the directions solved for its release and its follow-through. */
function throwingArm(alpha: number, upper: Dir, fore: Dir, follow: readonly ArmKey[]): ArmTrack {
  // a low slot carries the ball lower and wider into the cocking
  const low = lowSlot(alpha);
  const layUpper: Dir = [-0.93, 0.1 - 0.06 * low, 0.35];
  const layFore: Dir = [-0.24 - 0.1 * low, 0.2 - 0.12 * low, -0.95];
  const mix = (a: Dir, b: Dir, t: number): Dir => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  // the elbow opens and the forearm turns over through the release and a moment past it: nothing stops as the ball leaves
  const laySide = sideOf(layUpper, layFore);
  const side = sideOf(upper, fore);
  const whipUpper = mix(layUpper, upper, WHIP.upper);
  const whipSide = mix(laySide, side, WHIP.side);
  return new ArmTrack([
    { u: 0, upper: [-0.32, -0.94, 0.06], fore: [0.7, 0.38, 0.64] },
    { u: DELIVERY.lift + 0.03, upper: [-0.36, -0.88, 0.26], fore: [0.74, 0.46, 0.56] },
    // the hands break by the thigh; then one circle on the throwing side: thumb down, back with a bent elbow, the
    // forearm turning up about the upper arm from under it, through level, to over it
    { u: 0.51, upper: [-0.42, -0.9, 0.12], fore: [0.12, -0.5, 0.86], bend: 58 },
    { u: 0.63, upper: [-0.68, -0.72, -0.14], fore: [-0.2, -0.86, 0.46], bend: 52 },
    { u: 0.72, upper: [-0.9, -0.36, -0.22], fore: [-0.1, -0.62, 0.78], bend: 72 },
    { u: 0.81, upper: [-0.98, -0.02, -0.2], fore: [-0.12, 0.36, 0.92], bend: 88 },
    // the ball up over the elbow at the foot strike
    { u: DELIVERY.strike, upper: [-0.98, 0.05 - 0.05 * low, -0.12], fore: [-0.14 - 0.1 * low, 0.94 - 0.35 * low, 0.3 + 0.3 * low], bend: 90 },
    // the elbow leads to the plate, the forearm lies back behind it, then snaps through last
    { u: LAYBACK, upper: layUpper, fore: layFore, bend: 94 },
    { u: WHIP.at, upper: whipUpper, fore: whipSide, bend: WHIP.bend },
    { u: DELIVERY.release, upper, fore },
    { u: WHIP.past, upper: mix(whipUpper, upper, 1 + WHIP.upperOn), fore: mix(whipSide, side, 1 + WHIP.sideOn), bend: WHIP.bendOn },
    ...follow,
    { u: DELIVERY.finish, upper: [-0.34, -0.8, 0.48], fore: [0.42, 0.02, 0.9] },
  ]);
}

/**
 * The reach from the shoulder to the ball that leaves, given as the bend of an elbow whose hand held it in line with the
 * forearm (deg from straight). The wrist, still laid back, holds it higher: the elbow itself is about 23 degrees bent.
 */
const ELBOW_FLEX = 29;
const RELEASE_REACH = Math.sqrt(SEG.upper ** 2 + SEG.fore ** 2 + 2 * SEG.upper * SEG.fore * Math.cos(ELBOW_FLEX * RAD));
/**
 * How far the arm reaches ahead of the shoulder at the release, against its reach along the slot: out in front of the
 * trunk, in the plane of the shoulder blade, so that the shoulder stays high and back and the trunk need not fold over.
 */
const RELEASE_AHEAD = 0.88;
/** From the front hip to its ankle at the release (m): some 17 degrees short of straight. */
const BRACE = 0.88;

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
  /** glove hand (wrist) and throwing hand (where it would hold the ball with the wrist straight) */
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

/** Recomputes chest, shoulders, neck, head and hips strictly from pelvis + rotations so torso width never collapses in blends. */
function derivePitcherTrunk(j: PitcherJoints) {
  j.chest.set(0, 0.08, 0).applyQuaternion(j.pelvisQ).add(j.pelvis);
  j.shoulderL.set(0.19, 0.42, -0.01).applyQuaternion(j.chestQ).add(j.chest);
  j.shoulderR.set(-0.19, 0.42, -0.01).applyQuaternion(j.chestQ).add(j.chest);
  j.neck.set(0, 0.47, 0).applyQuaternion(j.chestQ).add(j.chest);
  placeHead(j.neck, j.chestQ, j.headQ, j.head);
  j.hipL.set(0.1, -0.04, 0).applyQuaternion(j.pelvisQ).add(j.pelvis);
  j.hipR.set(-0.1, -0.04, 0).applyQuaternion(j.pelvisQ).add(j.pelvis);
}

/**
 * `a` moved toward `b` by `t` (0..1), in place: interpolates pelvis, rotations, ankles and hands, reconstructs torso
 * joints from rotations so shoulders never shrink during yaw turns, then re-solves limbs with IK.
 */
export function blendJoints(a: PitcherJoints, b: PitcherJoints, t: number) {
  a.pelvis.lerp(b.pelvis, t);
  for (const k of TURNS) a[k].slerp(b[k], t);
  a.ankleL.lerp(b.ankleL, t);
  a.ankleR.lerp(b.ankleR, t);
  a.handL.lerp(b.handL, t);
  a.handR.lerp(b.handR, t);
  a.kneeL.lerp(b.kneeL, t);
  a.kneeR.lerp(b.kneeR, t);
  a.elbowL.lerp(b.elbowL, t);
  a.elbowR.lerp(b.elbowR, t);
  derivePitcherTrunk(a);
  settleLimbs(a);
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
const tTarget = new THREE.Vector3();
const tBall = new THREE.Vector3();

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
  readonly wrist = { flex: 0, pronate: 0 };
  /** Centre of the ball in the throwing hand (rig frame), round the wrist with it. */
  readonly ball = new THREE.Vector3();
  private readonly p = new Float64Array(NCH);
  private readonly pzBuf = new Float64Array(1);
  private readonly wristBuf = new Float64Array(3);
  private readonly release = new THREE.Vector3();
  private readonly delta = new THREE.Vector3();
  /** how much shorter he strides (m): a tall release needs the front foot nearer for its leg to brace on the ground */
  private stride = 0;
  private alpha = 40;
  /** share of the wrist of a curveball (0..1) */
  private top = 0;
  private arm = throwingArm(40, [-0.9, 0.2, 0.3], [-0.6, 0.6, 0.5], []);

  /**
   * Where the ball leaves the hand (rig frame), the arm slot it is thrown from (deg) and how much of the wrist of a
   * curveball it is thrown with (0..1).
   */
  setRelease(local: THREE.Vector3, alpha: number, top = 0) {
    if (alpha === this.alpha && top === this.top && local.equals(this.release)) return;
    this.alpha = alpha;
    this.top = top;
    this.release.copy(local);
    // bring the throwing shoulder to where the arm reaches the release along its slot, a little bent
    const a = alpha * RAD;
    this.delta.set(0, 0, 0);
    this.stride = 0;
    const j = this.pose(DELIVERY.release, 0, 0);
    tC.set(-Math.cos(a), Math.sin(a), RELEASE_AHEAD).setLength(RELEASE_REACH);
    this.delta.copy(local).sub(tC).sub(j.shoulderR);
    this.pose(DELIVERY.release, 0, 0);
    // the front leg nearly straight against the stride, never locked, its foot flat on the slope
    const landed = KEYS[C.lz][KT.indexOf(DELIVERY.strike)];
    const down = j.hipL.y - groundAt(j.ankleL.x, landed) - ANKLE_H;
    const ahead = Math.sqrt(Math.max(0, BRACE ** 2 - down ** 2 - (j.hipL.x - j.ankleL.x) ** 2));
    this.stride = clamp(j.hipL.z + ahead - landed, -0.2, 0.03);
    this.pose(DELIVERY.release, 0, 0);
    // the elbow leads the ball a little: below the line of the arm and ahead of it, so that opening drives the ball forward
    const pole = tPole.set(0, -1, 0.9).applyQuaternion(j.chestQ).add(j.shoulderR);
    // the ball is held off the line of the forearm by the wrist: the arm goes where that puts the ball at the release
    const target = tTarget.copy(local);
    for (let i = 0; i < 12; i++) {
      solveTwoBone(j.shoulderR, target, pole, SEG.upper, SEG.fore, j.elbowR, j.handR);
      target.add(local).sub(ballInThrowingHand(j, this.wrist, tBall));
    }
    const turned = (from: THREE.Vector3, to: THREE.Vector3): Dir =>
      tD.subVectors(to, from).applyQuaternion(tQ.copy(j.chestQ).invert()).toArray();
    const upper = turned(j.shoulderR, j.elbowR);
    const fore = turned(j.elbowR, j.handR);
    const follow = FOLLOW.map((k): ArmKey => {
      this.pose(k.u, 0, 0);
      const hand = tC.set(...k.hand).add(j.kneeL).sub(j.shoulderR).clampLength(0, FOLLOW_REACH).add(j.shoulderR);
      tPole.set(...k.pole).applyQuaternion(j.chestQ).add(j.shoulderR);
      solveTwoBone(j.shoulderR, hand, tPole, SEG.upper, SEG.fore, j.elbowR, j.handR);
      return { u: k.u, upper: turned(j.shoulderR, j.elbowR), fore: turned(j.elbowR, j.handR) };
    });
    this.arm = throwingArm(alpha, upper, fore, follow);
  }

  /** How much of the hips' correction for the release applies: from the stride on, and less after the release. */
  private shift(u: number) {
    return u <= 1 ? smooth(u, 0.62, 1) : 1 - 0.7 * smooth(u, 1, 1.45);
  }

  /** `u` = moment of the delivery (0 = set .. 1 = release .. 1.7 = finish); `time` (s) drives the breathing at rest and finish. */
  pose(u: number, time = 0, breath = 1): PitcherJoints {
    const p = this.p;
    const j = this.joints;
    const alpha = this.alpha;
    TRACK.sample(u, p);
    PZ_TRACK.sample(u, this.pzBuf);
    p[C.pz] = this.pzBuf[0];
    WRIST_TRACK.sample(u, this.wristBuf);
    this.wrist.flex = lerp(this.wristBuf[0], this.wristBuf[1], this.top);
    this.wrist.pronate = this.wristBuf[2];

    // the arm slot comes from the trunk: it leans with the slot, and hinges at the hips for a low one
    const bump = smooth(u, 0.69, 0.98) * (1 - smooth(u, 1.08, 1.48));
    const low = lowSlot(alpha);
    p[C.cRoll] += slotRoll(alpha) * bump;
    p[C.pRoll] += slotRoll(alpha) * 0.35 * bump;
    p[C.cPitch] += 16 * low * bump;
    p[C.pPitch] += 12 * low * bump;
    const w = this.shift(u);
    const out = this.delta.x + HIPS_OUT * Math.sin(slotRoll(alpha) * RAD);
    // (out to the side they stay for longer: he comes up over his front foot before he comes back across)
    const wide = u <= 1 ? w : 1 - 0.45 * smooth(u, 1, 1.45);
    p[C.px] += out * wide;
    p[C.py] += this.delta.y * w;
    p[C.pz] += this.delta.z * w;
    // the feet go along sideways, so that the hips stay over them: the front one lands there and stays
    p[C.lx] += out * 0.85 * smooth(u, DELIVERY.lift, DELIVERY.strike);
    p[C.rx] += out * 0.75 * wide;
    p[C.lz] += this.stride * smooth(u, DELIVERY.lift, DELIVERY.strike);
    // natural breathing in the set and after landing in the fielding finish
    const rest = (1 - smooth(u, 0, 0.08)) + 0.7 * smooth(u, DELIVERY.finish - 0.18, DELIVERY.finish);
    p[C.py] += 0.006 * Math.sin(time * 1.7) * rest * breath;
    p[C.cPitch] += 0.9 * Math.sin(time * 1.7 + 0.6) * rest * breath;

    // trunk
    j.pelvis.set(p[C.px], p[C.py], p[C.pz]);
    j.pelvisQ.setFromEuler(tmpE.set(p[C.pPitch] * RAD, p[C.pYaw] * RAD, p[C.pRoll] * RAD, 'YXZ'));
    j.chestQ.setFromEuler(tmpE.set(p[C.cPitch] * RAD, p[C.cYaw] * RAD, p[C.cRoll] * RAD, 'YXZ'));
    // the head turns to the plate as far as the neck allows, and stays a little more upright than the trunk
    const cy = p[C.cYaw];
    const headYaw = cy + clamp(-cy, -80, 80);
    j.headQ.setFromEuler(tmpE.set(p[C.cPitch] * 0.35 * RAD, headYaw * RAD, p[C.cRoll] * 0.4 * RAD, 'YXZ'));
    derivePitcherTrunk(j);

    // legs: feet on the ground of the mound (or lifted), knees out in front of the hips
    const forward = tFwd.set(0, 0, 1).applyQuaternion(j.pelvisQ);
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
    ballInThrowingHand(j, this.wrist, this.ball);
    return j;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The figure
// ---------------------------------------------------------------------------------------------------------------------

/** The body of the pitcher, and of the fielders behind him: the shoulders and the neck sit where the solvers put them. */
export const FIELD_BUILD: Build = { ...SEG, shoulder: [0.19, 0.42], neck: 0.47 };
export const PITCHER_DETAIL = 0.78;

/** The pitcher's figure, posed every frame from the solver. */
export class PitcherRig {
  readonly root = new THREE.Group();
  /** Centre of the ball in the throwing hand (scene frame), updated by `update` */
  readonly ball = new THREE.Vector3();
  readonly poser = new PitcherPoser();
  private readonly shown = createJoints();
  private readonly from = createJoints();
  private readonly shownWrist = { flex: 0, pronate: 0 };
  private readonly fromWrist = { flex: 0, pronate: 0 };
  private fade = 1;
  private fadeFor = 1;
  private readonly releaseLocal = new THREE.Vector3();

  /** road greys with navy: readable under the lights and under the white read-outs. He is 20 m away: fewer sides will do */
  readonly body = new PlayerBody({ team: ROAD, build: FIELD_BUILD, hands: 'glove', detail: PITCHER_DETAIL });
  private readonly shadow: THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>;

  constructor() {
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
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.renderOrder = -5;

    this.root.add(this.body.cloth, this.body.gear, this.shadow);
    this.root.position.set(0, MOUND.top, RUBBER_Z);
  }

  /** Whether a crossfade is still running. */
  get fading() {
    return this.fade < 1;
  }

  /** Blends from the pose on screen into whatever comes next over `seconds` (a new delivery, the reset to the set). */
  crossfade(seconds: number) {
    copyJoints(this.shown, this.from);
    this.fromWrist.flex = this.shownWrist.flex;
    this.fromWrist.pronate = this.shownWrist.pronate;
    this.fadeFor = Math.max(1e-3, seconds);
    this.fade = seconds > 0 ? 0 : 1;
  }

  /**
   * Poses the figure. `u` = moment of the delivery; `release` = where the simulation lets the ball go (scene frame);
   * `alpha` = arm slot (deg); `dt` advances a running crossfade; `time` (s) drives the breathing; `top` = how much of the
   * wrist of a curveball he throws with (0..1).
   */
  update(u: number, release: THREE.Vector3, alpha: number, lefty: boolean, dt: number, time: number, breath = 1, top = 0) {
    this.root.scale.x = lefty ? -1 : 1;
    // the lettering reads the right way round on either hand
    this.body.mirror(lefty);
    this.poser.setRelease(toRig(release, lefty, this.releaseLocal), alpha, top);
    const j = this.poser.pose(u, time, breath);
    this.fade = Math.min(1, this.fade + dt / this.fadeFor);
    if (this.fade < 1) {
      const k = smooth(this.fade, 0, 1);
      copyJoints(this.from, this.shown);
      blendJoints(this.shown, j, k);
      this.shownWrist.flex = lerp(this.fromWrist.flex, this.poser.wrist.flex, k);
      this.shownWrist.pronate = lerp(this.fromWrist.pronate, this.poser.wrist.pronate, k);
    } else {
      copyJoints(j, this.shown);
      this.shownWrist.flex = this.poser.wrist.flex;
      this.shownWrist.pronate = this.poser.wrist.pronate;
    }
    const s = this.shown;
    this.body.pose(0, s, null, this.shownWrist);
    this.shadow.position.set(s.pelvis.x, groundAt(s.pelvis.x, s.pelvis.z) + 0.004, s.pelvis.z + 0.1);
    this.shadow.scale.setScalar(0.62);
    this.root.updateMatrixWorld();
    ballInThrowingHand(s, this.shownWrist, this.ball).applyMatrix4(this.root.matrixWorld);
  }

  dispose() {
    this.body.dispose();
    this.shadow.geometry.dispose();
    this.shadow.material.dispose();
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
