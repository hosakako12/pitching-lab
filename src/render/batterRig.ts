import * as THREE from 'three';
import { Y_PLATE } from '../sim/physics';
import { BATTER_STEP_M, placeBatter } from './bullpenPlayers';
import { KeyTrack } from './keyTrack';
import { solveTwoBone } from './pitcherRig';
import { HOME } from './playerTextures';
import { createBat, placeHead, PlayerBody, type Build } from './playerVisuals';

/**
 * The batter in the box: an articulated figure of 1.78 m with a real 86 cm bat, driven by keyframes from the stance
 * through the stride and the swing to the follow-through.
 *
 * Posed as a right-hander in the scene's own frame (+x the catcher's right, +y up, -z toward the mound): he stands on
 * the -x side of the plate and faces +x, his left shoulder toward the pitcher. A left-hander is the same figure
 * mirrored. At the contact the bat lies through the spot the meet cursor marks on the front of the plate.
 */

export const BATTER_HEIGHT = 1.78;
/** Lengths (m): hip-knee, knee-ankle, shoulder-elbow, elbow-middle of the hand. */
export const BATTER_SEG = { thigh: 0.44, shin: 0.43, upper: 0.295, fore: 0.33 } as const;
/** The bat (m), measured from the knob: its length, the two hands, and the sweet spot. */
export const BAT = { length: 0.86, handL: 0.055, handR: 0.145, sweet: 0.68, radius: 0.033 } as const;
const ANKLE_H = 0.08;

/** Moments of the swing: stance, both feet down and loaded, bat on the ball, end of the follow-through. */
export const SWING = { stance: 0, loaded: 1, contact: 2, finish: 3 } as const;

const RAD = Math.PI / 180;
const smooth = THREE.MathUtils.smoothstep;
const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;

// ---------------------------------------------------------------------------------------------------------------------
// Keyframes
// ---------------------------------------------------------------------------------------------------------------------

const KT = [0, 0.5, 1, 1.25, 1.5, 1.75, 2, 2.24, 2.5, 2.75, 3];

const C = {
  px: 0, py: 1, pz: 2, pYaw: 3, pPitch: 4, cYaw: 5, cPitch: 6, cRoll: 7,
  lLift: 8, lz: 9, lYaw: 10, lPitch: 11, rz: 12, rYaw: 13, rPitch: 14, look: 15,
} as const;
const NCH = 16;

/*
 * Yaw: the way the body faces, 90 = the plate (+x), 180 = the pitcher. Pitch: bend forward. Roll: lean back over the rear leg.
 * l..: ankle of the front (left) foot, r..: ball of the rear foot, which it turns on; foot pitch: heel up.
 * look: head bent down toward the ball.
 *
 * A pro's swing: relaxed and balanced in the stance; the weight gathers over the rear leg while the front knee lifts and
 * the hands go back; a stride; then the hips fire first, some 35 degrees ahead of the shoulders, the rear elbow drops
 * into the slot and the barrel lies back in the plane of the swing; the back foot turns on its toe, the front leg firms
 * up into a wall, both arms run out long after the ball, and the chest turns through to the field.
 */
//               stance  lift  loaded launch slot   pre   contact  ext   wrap   high  finish
const TRACK = new KeyTrack(KT, [
  /* px     */ [-0.785, -0.79, -0.79, -0.79, -0.795, -0.815, -0.835, -0.835, -0.83, -0.83, -0.83],
  /* py     */ [0.875, 0.88, 0.865, 0.86, 0.862, 0.872, 0.884, 0.89, 0.895, 0.895, 0.895],
  /* pz     */ [0, 0.04, -0.01, -0.03, -0.04, -0.04, -0.04, -0.06, -0.08, -0.1, -0.1],
  /* pYaw   */ [88, 76, 80, 105, 136, 158, 173, 183, 189, 194, 196],
  /* pPitch */ [11, 11, 11, 10, 7, 4, 1, -2, -3, -3, -3],
  /* cYaw   */ [80, 66, 62, 74, 104, 134, 151, 172, 193, 204, 208],
  /* cPitch */ [17, 17, 18, 18, 15, 11, 8, 5, 3, 1, 0],
  /* cRoll  */ [2, 3, 3, 6, 12, 18, 22, 16, 9, 5, 4],
  /* lLift  */ [0, 0.13, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  /* lz     */ [-0.3, -0.29, -0.46, -0.46, -0.46, -0.46, -0.46, -0.46, -0.46, -0.46, -0.46],
  /* lYaw   */ [92, 92, 108, 112, 118, 124, 128, 134, 138, 140, 140],
  /* lPitch */ [0, 18, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  /* rz     */ [0.31, 0.31, 0.31, 0.31, 0.3, 0.29, 0.27, 0.24, 0.22, 0.21, 0.21],
  /* rYaw   */ [88, 88, 88, 92, 112, 134, 150, 164, 172, 176, 178],
  /* rPitch */ [0, 0, 0, 4, 18, 32, 42, 50, 54, 55, 55],
  /* look   */ [8, 8, 8, 10, 14, 20, 24, 20, 10, 4, 2],
]);

/**
 * The hands and the bat. The knob is carried by the chest (its frame: +x his left, +y up from the chest joint, +z ahead),
 * so that the arms keep clear of the trunk however far it turns. The bat's direction is one steady sweep round him: its
 * heading over the ground (0 = the catcher, 90 = the plate, 180 = the pitcher, 270 = behind him) never turns back.
 */
//               stance  lift  loaded launch slot   pre   contact  ext   wrap   high  finish
const HANDS = new KeyTrack(KT, [
  /* knob x */ [-0.1, -0.13, -0.17, -0.16, -0.12, -0.1, -0.06, 0.03, 0.16, 0.27, 0.32],
  /* knob y */ [0.29, 0.31, 0.32, 0.25, 0.13, 0.05, 0, 0.12, 0.36, 0.53, 0.59],
  /* knob z */ [0.28, 0.27, 0.25, 0.26, 0.28, 0.28, 0.27, 0.4, 0.38, 0.31, 0.3],
], true);
const BAT_TRACK = new KeyTrack(KT, [
  /* heading */ [-28, -36, -40, -26, 8, 54, 108, 172, 262, 340, 398],
  /* rise    */ [53, 58, 57, 48, 30, 4, -10, 6, 34, 22, -16],
]);

/**
 * Which way each elbow points, in the chest's frame, so that the arms fold the way a hitter's do at every moment:
 * the rear one up and away in the stance, close by the ribs in the slot, ahead of the chest once it has crossed it.
 */
//               stance  lift  loaded launch slot   pre   contact  ext   wrap   high  finish
const POLES = new KeyTrack(KT, [
  /* front x */ [0.4, 0.4, 0.35, 0.35, 0.35, 0.4, 0.5, 0.6, 0.85, 0.95, 0.95],
  /* front y */ [-0.8, -0.75, -0.7, -0.7, -0.75, -0.85, -0.9, -0.8, -0.6, -0.35, -0.25],
  /* front z */ [0.45, 0.5, 0.6, 0.6, 0.5, 0.3, 0.1, 0.1, 0.2, 0.3, 0.35],
  /* rear x  */ [-0.75, -0.8, -0.85, -0.7, -0.45, -0.4, -0.45, -0.5, -0.35, -0.2, -0.15],
  /* rear y  */ [-0.6, -0.5, -0.4, -0.75, -0.95, -0.95, -0.9, -0.85, -0.6, -0.25, -0.1],
  /* rear z  */ [-0.15, -0.2, -0.25, -0.15, 0, 0, 0, 0.1, 0.6, 0.9, 0.95],
]);

/** Feet of the stance: how far off the plate the ankles stand (scene x); the front one lands under the turning front hip. */
const ANKLE_X = -0.8;
const FRONT_X = -0.84;
/** The ball of the foot ahead of the ankle, which the rear foot turns on (m). */
const BALL = 0.15;

/**
 * Where the knob has to be for the bat to lie through a spot on the front of the plate: square to the pitch and out in
 * front of him, a hair pulled inside, a hair late outside; a low ball is met with the barrel under the hands, one in on
 * the hands nearer to them.
 */
export function contactKnob(x: number, y: number, out: THREE.Vector3): THREE.Vector3 {
  // choked in on the hands only as long as the tip keeps off the ground
  const sweet = BAT.sweet - lerp(0.05, 0.17, smooth(y, 0.3, 0.75)) * smooth(-x, 0.08, 0.38) + 0.06 * smooth(x, 0.1, 0.38);
  const ky = 0.89 + (y - 0.78) * (y < 0.78 ? 0.3 : 0.7);
  const flat = Math.sqrt(sweet ** 2 - (y - ky) ** 2);
  const ahead = lerp(15.5, 4, smooth(x, 0, 0.38)) * RAD;
  return out.set(x - flat * Math.cos(ahead), ky, -Y_PLATE + flat * Math.sin(ahead));
}

// ---------------------------------------------------------------------------------------------------------------------
// Pose solver
// ---------------------------------------------------------------------------------------------------------------------

const POINTS = [
  'pelvis', 'chest', 'neck', 'head', 'hipL', 'hipR', 'kneeL', 'kneeR', 'ankleL', 'ankleR',
  'shoulderL', 'shoulderR', 'elbowL', 'elbowR', 'handL', 'handR', 'knob', 'tip',
] as const;
const TURNS = ['pelvisQ', 'chestQ', 'headQ', 'footLQ', 'footRQ'] as const;
type PointId = (typeof POINTS)[number];
export type BatterJoints = Record<PointId, THREE.Vector3> & Record<(typeof TURNS)[number], THREE.Quaternion>;

function createJoints(): BatterJoints {
  const j = {} as Record<string, unknown>;
  for (const k of POINTS) j[k] = new THREE.Vector3();
  for (const k of TURNS) j[k] = new THREE.Quaternion();
  return j as unknown as BatterJoints;
}
function copyJoints(from: BatterJoints, to: BatterJoints) {
  for (const k of POINTS) to[k].copy(from[k]);
  for (const k of TURNS) to[k].copy(from[k]);
}
const tE = new THREE.Euler();
const tA = new THREE.Vector3();
const tB = new THREE.Vector3();
const tPole = new THREE.Vector3();
const tPoleL = new THREE.Vector3();
const tPoleR = new THREE.Vector3();
const tFwd = new THREE.Vector3();
const tKnob = new THREE.Vector3();
const tShift = new THREE.Vector3();
const bFrom = new THREE.Vector3();
const bTo = new THREE.Vector3();
const bDir = new THREE.Vector3();
const bAxis = new THREE.Vector3();
const bQ = new THREE.Quaternion();
const ARM = BATTER_SEG.upper + BATTER_SEG.fore - 0.012;
/** The front leg at its longest, braced but not locked (m). */
const FRONT_LEG = 0.862;
/** Lowest the tip of the bat gets over the ground (m). */
const TIP_LOW = 0.035;
/** Farthest the trunk moves to bring the hands to the bat (m). */
const SHIFT_MAX = 0.24;

/** Recomputes chest, shoulders, neck, head and hips strictly from pelvis + rotations so torso proportions never collapse. */
function deriveBatterTrunk(j: BatterJoints) {
  j.chest.set(0, 0.08, 0).applyQuaternion(j.pelvisQ).add(j.pelvis);
  j.shoulderL.set(0.185, 0.41, -0.01).applyQuaternion(j.chestQ).add(j.chest);
  j.shoulderR.set(-0.185, 0.41, -0.01).applyQuaternion(j.chestQ).add(j.chest);
  j.neck.set(0, 0.46, 0).applyQuaternion(j.chestQ).add(j.chest);
  placeHead(j.neck, j.chestQ, j.headQ, j.head);
  j.hipL.set(0.1, -0.04, 0).applyQuaternion(j.pelvisQ).add(j.pelvis);
  j.hipR.set(-0.1, -0.04, 0).applyQuaternion(j.pelvisQ).add(j.pelvis);
}

/** Both legs to the ankles, the knees out over the toes. */
function solveLegs(j: BatterJoints, ankleL: THREE.Vector3, ankleR: THREE.Vector3) {
  const forward = tFwd.set(0, 0, 1).applyQuaternion(j.pelvisQ);
  tPole.set(0, 0, 0.6).applyQuaternion(j.footLQ).add(forward).add(j.hipL);
  solveTwoBone(j.hipL, ankleL, tPole, BATTER_SEG.thigh, BATTER_SEG.shin, j.kneeL, j.ankleL);
  tPole.set(0, 0, 0.6).applyQuaternion(j.footRQ).add(forward).add(j.hipR);
  solveTwoBone(j.hipR, ankleR, tPole, BATTER_SEG.thigh, BATTER_SEG.shin, j.kneeR, j.ankleR);
}

/**
 * The shoulder blade glides round the ribs after an arm that reaches across the chest: the joint comes ahead and in, so
 * that the upper arm passes in front of the chest instead of through it and the back rounds off. `side` = +1 left.
 */
function protract(j: BatterJoints, side: number, hand: THREE.Vector3, shoulder: THREE.Vector3) {
  tFwd.subVectors(hand, shoulder).normalize().applyQuaternion(bQ.copy(j.chestQ).invert());
  const across = smooth(-side * tFwd.x, 0.05, 0.9);
  tFwd.set(-side * 0.03 * across, 0.008 * across, 0.055 * across).applyQuaternion(j.chestQ);
  shoulder.add(tFwd);
}

/** Both hands to the handle of the bat along `bat`; `poleL`, `poleR` = the way each elbow points, in the chest's frame. */
function solveArms(j: BatterJoints, bat: THREE.Vector3, poleL: THREE.Vector3, poleR: THREE.Vector3) {
  tA.copy(j.knob).addScaledVector(bat, BAT.handL);
  protract(j, 1, tA, j.shoulderL);
  tPole.copy(poleL).normalize().applyQuaternion(j.chestQ).add(j.shoulderL);
  solveTwoBone(j.shoulderL, tA, tPole, BATTER_SEG.upper, BATTER_SEG.fore, j.elbowL, j.handL);
  tA.copy(j.knob).addScaledVector(bat, BAT.handR);
  protract(j, -1, tA, j.shoulderR);
  tPole.copy(poleR).normalize().applyQuaternion(j.chestQ).add(j.shoulderR);
  solveTwoBone(j.shoulderR, tA, tPole, BATTER_SEG.upper, BATTER_SEG.fore, j.elbowR, j.handR);
}

/** Where the knob is from the chest, in its frame. */
const knobOnChest = (j: BatterJoints, out: THREE.Vector3) => out.subVectors(j.knob, j.chest).applyQuaternion(bQ.copy(j.chestQ).invert());

/** The way an elbow points off the line from the shoulder to the hand, in the chest's frame. */
function elbowPole(j: BatterJoints, side: 'L' | 'R', out: THREE.Vector3): THREE.Vector3 {
  const shoulder = j[`shoulder${side}`];
  out.subVectors(j[`elbow${side}`], shoulder);
  tFwd.subVectors(j[`hand${side}`], shoulder).normalize();
  out.addScaledVector(tFwd, -out.dot(tFwd));
  return out.normalize().applyQuaternion(bQ.copy(j.chestQ).invert());
}

/**
 * Blends two batter poses structurally: interpolates pelvis, rotations, ankles and bat, reconstructs trunk from
 * rotations (preventing shoulder collapse), and re-solves all limbs with IK. When `liftArc` is true (returning from
 * follow-through to stance), guides the hands out in front and the bat over the top, clear of the head.
 */
function blendBatterJoints(from: BatterJoints, to: BatterJoints, t: number, out: BatterJoints, liftArc: boolean) {
  out.pelvis.lerpVectors(from.pelvis, to.pelvis, t);
  out.pelvisQ.slerpQuaternions(from.pelvisQ, to.pelvisQ, t);
  out.chestQ.slerpQuaternions(from.chestQ, to.chestQ, t);
  out.headQ.slerpQuaternions(from.headQ, to.headQ, t);
  out.footLQ.slerpQuaternions(from.footLQ, to.footLQ, t);
  out.footRQ.slerpQuaternions(from.footRQ, to.footRQ, t);
  out.ankleL.lerpVectors(from.ankleL, to.ankleL, t);
  out.ankleR.lerpVectors(from.ankleR, to.ankleR, t);

  deriveBatterTrunk(out);
  // the hands go round with the chest, in front of it, never straight through
  knobOnChest(from, out.knob).lerp(knobOnChest(to, tA), t);
  const arc = liftArc ? Math.sin(Math.PI * t) : 0;
  out.knob.y += 0.05 * arc;
  out.knob.z += 0.1 * arc;
  out.knob.applyQuaternion(out.chestQ).add(out.chest);
  bFrom.subVectors(from.tip, from.knob).normalize();
  bTo.subVectors(to.tip, to.knob).normalize();
  const dot = clamp(bFrom.dot(bTo), -1, 1);
  if (dot > 0.9999) {
    bDir.copy(bTo);
  } else {
    const angle = Math.acos(dot);
    bAxis.crossVectors(bFrom, bTo);
    if (bAxis.lengthSq() < 1e-8) bAxis.set(0, 1, 0);
    else bAxis.normalize();
    bQ.setFromAxisAngle(bAxis, angle * t);
    bDir.copy(bFrom).applyQuaternion(bQ).normalize();
  }
  // and the bat comes back over the top, clear of the head
  bDir.y += 1.5 * arc;
  bDir.normalize();
  for (let n = 0; n < 4; n++) {
    let overMax = 0;
    for (const [shoulder, at] of [[out.shoulderL, BAT.handL], [out.shoulderR, BAT.handR]] as const) {
      const d = tA.copy(out.knob).addScaledVector(bDir, at).sub(shoulder);
      const over = d.length() - ARM;
      if (over <= 0) continue;
      overMax = Math.max(overMax, over);
      out.knob.addScaledVector(d.normalize(), -over * 0.65);
    }
    if (overMax < 1e-3) break;
  }
  out.tip.copy(out.knob).addScaledVector(bDir, BAT.length);

  solveLegs(out, out.ankleL, out.ankleR);
  // the elbows turn over from where the one pose has them to where the other does
  elbowPole(from, 'L', tPoleL).lerp(elbowPole(to, 'L', tA), t);
  elbowPole(from, 'R', tPoleR).lerp(elbowPole(to, 'R', tA), t);
  solveArms(out, bDir, tPoleL, tPoleR);
}

/** Turns the ankle of the rear foot about the ball of its foot, which stays on the ground at (x, z). */
function ankleOver(x: number, z: number, footQ: THREE.Quaternion, out: THREE.Vector3): THREE.Vector3 {
  out.set(0, ANKLE_H, -BALL).applyQuaternion(footQ);
  return out.set(out.x + x, out.y, out.z + z);
}

/** Solves the batter's joints for a moment of the swing. Allocates nothing once built. */
export class BatterPoser {
  readonly joints = createJoints();
  private readonly p = new Float64Array(NCH);
  private readonly hands = new Float64Array(3);
  private readonly aimed = new Float64Array(2);
  private readonly poles = new Float64Array(6);
  private readonly bat = new THREE.Vector3();
  private readonly base = new THREE.Vector3();
  /** what the cursor asks of the swing at the contact: the knob moved (m), the bat turned and raised (deg) */
  private readonly offset = new THREE.Vector3();
  private offsetHeading = 0;
  private offsetRise = 0;
  private aimX = NaN;
  private aimY = NaN;

  /** Hips, trunk, knob and the direction of the bat as they are keyed, the body going where the cursor is by `aim`. */
  private body(v: number, x: number, y: number, aim: number) {
    const { p, hands, aimed } = this;
    TRACK.sample(v, p);
    HANDS.sample(v, hands);
    BAT_TRACK.sample(v, aimed);
    const low = clamp((0.78 - y) / 0.5, -1, 1);
    const out = clamp(x / 0.38, -1, 1);
    // down after a low ball out of the knees, the hips and the side; up tall for a high one
    p[C.cPitch] += (low > 0 ? 16 : 7) * low * aim;
    p[C.pPitch] += 7 * Math.max(0, low) * aim;
    p[C.cRoll] += 6 * low * aim;
    p[C.py] -= (low > 0 ? 0.06 : -0.015) * Math.abs(low) * aim;
    // out after an outside ball, the shoulders staying closed; turned through early and off the plate for an inside one
    p[C.px] += (out > 0 ? 0.17 : 0.05) * out * aim;
    p[C.cYaw] -= (out > 0 ? 9 : 14) * out * aim;
    p[C.pYaw] -= (out > 0 ? 7 : 12) * out * aim;
    p[C.cPitch] += 5 * out * aim;
  }

  private turnTrunk() {
    const { p, joints: j } = this;
    j.pelvisQ.setFromEuler(tE.set(p[C.pPitch] * RAD, p[C.pYaw] * RAD, 0, 'YXZ'));
    j.chestQ.setFromEuler(tE.set(p[C.cPitch] * RAD, p[C.cYaw] * RAD, p[C.cRoll] * RAD, 'YXZ'));
    j.pelvis.copy(this.base.set(p[C.px], p[C.py], p[C.pz]));
    deriveBatterTrunk(j);
    j.knob.set(this.hands[0], this.hands[1], this.hands[2]).applyQuaternion(j.chestQ).add(j.chest);
  }

  /** Lowers the hips to where the front leg reaches its foot. */
  private keepFoot(x: number, y: number, z: number) {
    const { joints: j, base } = this;
    const flat = Math.hypot(j.hipL.x - x, j.hipL.z - z);
    const over = j.hipL.y - y - Math.sqrt(Math.max(0, FRONT_LEG ** 2 - flat ** 2));
    if (over <= 0) return;
    base.y -= over;
    j.pelvis.y -= over;
    deriveBatterTrunk(j);
  }

  /** What has to change at the contact for the bat to lie through the cursor. */
  private takeAim(x: number, y: number) {
    if (x === this.aimX && y === this.aimY) return;
    this.aimX = x;
    this.aimY = y;
    this.body(SWING.contact, x, y, 1);
    this.turnTrunk();
    contactKnob(x, y, tKnob);
    this.offset.copy(tKnob).sub(this.joints.knob);
    const d = tA.set(x, y, -Y_PLATE).sub(tKnob).normalize();
    this.offsetHeading = Math.atan2(d.x, d.z) / RAD - this.aimed[0];
    this.offsetRise = Math.asin(d.y) / RAD - this.aimed[1];
  }

  /**
   * `v` = moment of the swing (SWING); `x`, `y` = where the meet cursor stands on the front of the plate, seen by a
   * right-hander; `time` (s) drives the waggle of the bat and the breathing in the stance, as strong as `alive`.
   */
  pose(v: number, x: number, y: number, time = 0, alive = 1): BatterJoints {
    const { p, joints: j, bat, aimed } = this;
    this.takeAim(x, y);
    // the swing goes where the cursor is: hardest at the contact, nothing of it left in the follow-through
    const aim = smooth(v, 1.1, 2) * (1 - smooth(v, 2, 2.65));
    this.body(v, x, y, aim);
    const rest = (1 - smooth(v, 0, 0.3)) * alive;
    p[C.py] += 0.006 * Math.sin(time * 1.9) * rest;
    p[C.cPitch] += 0.8 * Math.sin(time * 1.9 + 0.5) * rest;
    this.turnTrunk();
    j.knob.addScaledVector(this.offset, aim);
    j.knob.y += 0.01 * Math.sin(time * 2.6) * rest;
    j.knob.z += 0.012 * Math.sin(time * 2.1 + 1) * rest;

    // the bat
    const heading = (aimed[0] + this.offsetHeading * aim) * RAD;
    const lowest = Math.asin(clamp((TIP_LOW - j.knob.y) / BAT.length, -1, 1));
    const rise = Math.max(lowest, (aimed[1] + this.offsetRise * aim) * RAD);
    bat.set(Math.sin(heading) * Math.cos(rise), Math.sin(rise), Math.cos(heading) * Math.cos(rise));
    bat.x += 0.07 * Math.sin(time * 2.6 + 0.4) * rest;
    bat.z += 0.09 * Math.sin(time * 2.1) * rest;
    bat.normalize();
    j.tip.copy(j.knob).addScaledVector(bat, BAT.length);

    // never further off the front foot than its leg is long, a hair short of locked
    this.keepFoot(FRONT_X, ANKLE_H + p[C.lLift], p[C.lz]);

    // the trunk goes as far as the arms need to hold the bat
    tShift.set(0, 0, 0);
    for (let n = 0; n < 10; n++) {
      let worst = 0;
      for (const [shoulder, at] of [[j.shoulderL, BAT.handL], [j.shoulderR, BAT.handR]] as const) {
        const d = tA.copy(j.knob).addScaledVector(bat, at).sub(shoulder);
        const over = d.length() - ARM;
        if (over <= worst) continue;
        worst = over;
        tB.copy(d).normalize();
      }
      if (worst < 1e-3) break;
      tShift.addScaledVector(tB, worst);
      tShift.clampLength(0, SHIFT_MAX);
      j.pelvis.copy(this.base).add(tShift);
      deriveBatterTrunk(j);
    }
    this.keepFoot(FRONT_X, ANKLE_H + p[C.lLift], p[C.lz]);

    // the head keeps to the pitcher as far as the neck allows, then follows the ball down
    const headYaw = p[C.cYaw] + clamp(178 - p[C.cYaw], -78, 78);
    j.headQ.setFromEuler(tE.set((p[C.cPitch] * 0.2 + p[C.look]) * RAD, headYaw * RAD, 0, 'YXZ'));
    placeHead(j.neck, j.chestQ, j.headQ, j.head);

    // legs: knees out over the toes
    j.footLQ.setFromEuler(tE.set(p[C.lPitch] * RAD, p[C.lYaw] * RAD, 0, 'YXZ'));
    j.footRQ.setFromEuler(tE.set(p[C.rPitch] * RAD, p[C.rYaw] * RAD, 0, 'YXZ'));
    tA.set(FRONT_X, ANKLE_H + p[C.lLift], p[C.lz]);
    solveLegs(j, tA, ankleOver(ANKLE_X + BALL, p[C.rz], j.footRQ, tB));

    // both hands on the handle, each elbow the way the moment of the swing folds it
    const e = this.poles;
    POLES.sample(v, e);
    solveArms(j, bat, tPoleL.set(e[0], e[1], e[2]), tPoleR.set(e[3], e[4], e[5]));
    return j;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Timing
// ---------------------------------------------------------------------------------------------------------------------

/** The stride starts this long before the ball leaves the hand and ends shortly after it (ms). */
const LOAD_FROM = -440;
const LOAD_TO = 90;
/** From the contact to the end of the follow-through (ms). */
export const FOLLOW_MS = 460;
/** Practice swing (素振り) timing: smooth stride + load before accelerating into the swing (no teleport). */
export const PRACTICE_LOAD_MS = 300;
export const PRACTICE_SWING_MS = 150;

/** The batter's moment while he waits: `ms` = time since the ball left the hand (negative during the delivery). */
export const loadMoment = (ms: number) => SWING.loaded * smooth(ms, LOAD_FROM, LOAD_TO);

/** The batter's moment in a swing: `ms` since the tap, `contactMs` from the tap to the bat crossing the plate. */
export function swingMoment(ms: number, contactMs: number): number {
  if (ms <= 0) return SWING.loaded;
  const c = Math.max(1, contactMs);
  // the bat gathers speed all the way into the ball, keeps most of it through the extension, then runs out smoothly
  if (ms < c) return SWING.loaded + (ms / c) ** 1.6;
  const t = Math.min(1, (ms - c) / FOLLOW_MS);
  return SWING.contact + 1 - (1 - t) ** 3.8;
}

/** Smooth full practice swing from stance (0) -> loaded (1) -> contact (2) -> finish (3). */
export function practiceSwingMoment(ms: number): number {
  if (ms <= 0) return SWING.stance;
  if (ms < PRACTICE_LOAD_MS) return SWING.loaded * smooth(ms, 0, PRACTICE_LOAD_MS);
  return swingMoment(ms - PRACTICE_LOAD_MS, PRACTICE_SWING_MS);
}

// ---------------------------------------------------------------------------------------------------------------------
// The figure
// ---------------------------------------------------------------------------------------------------------------------

const Y = new THREE.Vector3(0, 1, 0);
const sA = new THREE.Vector3();

/** Radius of the bat along its length: knob, handle, taper, barrel, rounded end. */
const BAT_PROFILE: ReadonlyArray<readonly [number, number]> = [
  [0, 0], [0.018, 0.0005], [0.0235, 0.004], [0.025, 0.01], [0.0235, 0.017], [0.0185, 0.024], [0.015, 0.032],
  // the tape stands a little off the wood
  [0.0142, 0.045], [0.0138, 0.15], [0.0144, 0.278], [0.0132, 0.281], [0.0148, 0.33], [0.0175, 0.4], [0.0215, 0.47],
  [0.026, 0.54], [0.03, 0.61], [0.0325, 0.67], [BAT.radius, 0.73], [BAT.radius, 0.8], [0.032, 0.832], [0.0285, 0.847], [0.022, 0.8555],
  [0.012, 0.859], [0, BAT.length],
];
/** The body: the shoulders and the neck sit where the solver puts them. */
const BUILD: Build = { ...BATTER_SEG, shoulder: [0.185, 0.41], neck: 0.46 };

/** The batter's figure, posed every frame from the solver. */
export class BatterRig {
  readonly root = new THREE.Group();
  /** offsets the box from the scene: the pose itself is in the scene's frame */
  private readonly body = new THREE.Group();
  private readonly poser = new BatterPoser();
  private readonly shown = createJoints();
  private readonly from = createJoints();
  private fade = 1;
  private fadeFor = 1;
  private fadeArc = false;

  /** home whites, kept off pure white under the lights, with crimson against the pitcher's navy */
  readonly figure = new PlayerBody({ team: HOME, build: BUILD, hands: 'bat', helmet: true });
  private readonly bat = createBat(BAT_PROFILE);
  private readonly shadow: THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>;

  constructor() {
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

    this.body.add(this.figure.cloth, this.figure.gear, this.bat.mesh, this.shadow);
    this.body.position.x = -BATTER_STEP_M;
    this.root.add(this.body);
    this.update(SWING.stance, 0, 0.78, false, 0, 0, 0);
  }

  /** Blends from the pose on screen into whatever comes next over `seconds`; `liftArc` guides the bat back clear of the chest. */
  crossfade(seconds: number, liftArc = false) {
    copyJoints(this.shown, this.from);
    this.fadeFor = Math.max(1e-3, seconds);
    this.fade = seconds > 0 ? 0 : 1;
    this.fadeArc = liftArc;
  }

  /**
   * Poses the figure. `v` = moment of the swing; `x`, `z` = the meet cursor on the front of the plate (Statcast m);
   * `dt` advances a running crossfade; `time` (s) drives the waggle, as strong as `alive`.
   */
  update(v: number, x: number, z: number, lefty: boolean, dt: number, time: number, alive = 1) {
    placeBatter(this.root, lefty);
    // the number reads the right way round on either side of the plate
    this.figure.mirror(lefty);
    const j = this.poser.pose(v, lefty ? -x : x, z, time, alive);
    if (this.fade < 1) {
      this.fade = Math.min(1, this.fade + dt / this.fadeFor);
      blendBatterJoints(this.from, j, smooth(this.fade, 0, 1), this.shown, this.fadeArc);
    } else copyJoints(j, this.shown);

    const s = this.shown;
    sA.subVectors(s.tip, s.knob).normalize();
    this.figure.pose(0, s, sA);
    this.bat.mesh.position.copy(s.knob);
    this.bat.mesh.quaternion.setFromUnitVectors(Y, sA);
    this.shadow.position.set(s.pelvis.x, 0.008, s.pelvis.z);
    this.shadow.scale.setScalar(0.72);
    this.root.updateMatrixWorld();
  }

  /** The bat as it is on screen, knob to tip (scene frame). */
  batLine(knob: THREE.Vector3, tip: THREE.Vector3) {
    knob.copy(this.shown.knob).applyMatrix4(this.body.matrixWorld);
    tip.copy(this.shown.tip).applyMatrix4(this.body.matrixWorld);
  }

  dispose() {
    this.figure.dispose();
    this.bat.dispose();
    this.shadow.geometry.dispose();
    this.shadow.material.dispose();
  }
}

/** The parts of the figure and how thick they are (m), for whoever needs to know what it covers on screen. */
export const BATTER_PARTS: ReadonlyArray<readonly [PointId, number]> = [
  ['head', 0.13], ['neck', 0.05], ['shoulderL', 0.068], ['shoulderR', 0.068], ['elbowL', 0.047], ['elbowR', 0.047],
  ['handL', 0.046], ['handR', 0.046], ['pelvis', 0.16], ['kneeL', 0.066], ['kneeR', 0.066], ['ankleL', 0.05], ['ankleR', 0.05],
  ['knob', 0.025], ['tip', 0.033],
];
