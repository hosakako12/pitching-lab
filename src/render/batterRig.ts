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
const TOE = 0.17;

/** Moments of the swing: stance, both feet down and loaded, bat on the ball, end of the follow-through. */
export const SWING = { stance: 0, loaded: 1, contact: 2, finish: 3 } as const;

const RAD = Math.PI / 180;
const smooth = THREE.MathUtils.smoothstep;
const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;

// ---------------------------------------------------------------------------------------------------------------------
// Keyframes
// ---------------------------------------------------------------------------------------------------------------------

const KT = [0, 0.5, 1, 1.45, 2, 2.24, 2.65, 3];

const C = {
  px: 0, py: 1, pz: 2, pYaw: 3, pPitch: 4, cYaw: 5, cPitch: 6, cRoll: 7,
  lLift: 8, lz: 9, lYaw: 10, lPitch: 11, rz: 12, rYaw: 13, rPitch: 14,
  ox: 15, oy: 16, oz: 17, look: 18,
} as const;
const NCH = 19;

/*
 * Yaw: the way the body faces, 90 = the plate (+x), 180 = the pitcher. Pitch: bend forward. Roll: lean back over the rear leg.
 * l..: front (left) foot, r..: rear foot; foot pitch: heel up. ox..oz: knob of the bat. look: head bent down toward the ball.
 *
 * A pro's swing: tall and balanced in the stance, the hands quiet by the rear shoulder; a short stride with a tap of the
 * toe while the hips coil and the hands go back; then the hips fire first, a good 35 degrees ahead of the shoulders,
 * the rear elbow drops into the slot and the barrel falls in behind the hands; the back foot turns onto its toe, the
 * front leg firms up into a wall, both arms push through the ball toward the pitcher, and the bat finishes high over the
 * front shoulder with the chest turned to the field.
 */
//               stance  lift  loaded  slot  contact  through  wrap  finish
const TRACK = new KeyTrack(KT, [
  /* px     */ [-0.71, -0.72, -0.73, -0.76, -0.78, -0.79, -0.79, -0.79],
  /* py     */ [0.84, 0.835, 0.83, 0.82, 0.82, 0.82, 0.83, 0.83],
  /* pz     */ [-0.21, -0.17, -0.15, -0.15, -0.18, -0.22, -0.24, -0.26],
  /* pYaw   */ [90, 80, 84, 128, 166, 188, 198, 202],
  /* pPitch */ [16, 16, 15, 11, 6, 3, 1, 0],
  /* cYaw   */ [84, 72, 68, 92, 128, 178, 198, 202],
  /* cPitch */ [20, 20, 20, 19, 14, 10, 6, 3],
  /* cRoll  */ [1, 0, 2, 7, 10, 8, 5, 3],
  /* lLift  */ [0, 0.09, 0, 0, 0, 0, 0, 0],
  /* lz     */ [-0.58, -0.56, -0.69, -0.69, -0.69, -0.69, -0.69, -0.69],
  /* lYaw   */ [92, 96, 112, 118, 124, 130, 134, 136],
  /* lPitch */ [0, 22, 0, 0, 0, 0, 0, 0],
  /* rz     */ [0.23, 0.23, 0.24, 0.24, 0.22, 0.2, 0.19, 0.19],
  /* rYaw   */ [88, 88, 88, 110, 146, 160, 166, 168],
  /* rPitch */ [0, 0, 0, 14, 38, 50, 54, 54],
  /* ox     */ [-0.41, -0.43, -0.46, -0.55, -0.62, -0.6, -0.84, -0.88],
  /* oy     */ [1.14, 1.16, 1.19, 1.04, 0.88, 1.04, 1.36, 1.52],
  /* oz     */ [0.03, 0.08, 0.18, 0.12, -0.15, -0.5, -0.34, -0.18],
  /* look   */ [8, 8, 8, 12, 22, 16, 6, 2],
]);

/**
 * Which way each elbow points, in the chest's frame (+x his left, +y up, +z ahead), from the stance through the slot and
 * the contact to the extension and the high finish: the arms fold the way a hitter's do at every moment instead of
 * collapsing across the chest. [front x, y, z, rear x, y, z]
 */
//                stance  lift  loaded  slot  contact  through  wrap  finish
const POLES = new KeyTrack(KT, [
  /* front x */ [0.35, 0.35, 0.35, 0.4, 0.2, 0.05, 0.35, 0.5],
  /* front y */ [-0.9, -0.9, -0.88, -0.75, -0.95, -1, -0.5, -0.35],
  /* front z */ [0.3, 0.3, 0.3, 0.45, 0.35, 0.2, 0.7, 0.8],
  /* rear x  */ [-0.6, -0.6, -0.62, -0.3, -0.2, -0.05, 0, 0.1],
  /* rear y  */ [-0.65, -0.62, -0.6, -1, -1, -1, -0.6, -0.5],
  /* rear z  */ [-0.3, -0.32, -0.34, 0.1, 0.3, 0.3, 0.75, 0.85],
]);

/** Feet of the stance: how far off the plate the ankles stand (scene x); the front one lands under the turning front hip. */
const ANKLE_X = -0.73;
const FRONT_X = -0.79;

const dir = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).normalize();
/** The way the bat points, knob to tip: over the shoulder, laid back, [contact], out at the pitcher, round behind the back. */
const BAT_AT = [0, 1, 1.45, 2, 2.24, 2.65, 3];
/** up and back over the rear shoulder, cocked upright, flat behind the hands, [contact], out at the pitcher, up round the front side, high over the front shoulder and down the back */
const BAT_DIR = [
  dir(-0.35, 0.8, 0.48), dir(-0.12, 0.96, 0.12), dir(-0.3, 0.1, 0.95), dir(1, 0, 0),
  dir(-0.1, 0.12, -1), dir(-0.75, 0.6, 0.15), dir(-0.3, -0.38, 0.88),
];
const CONTACT_KEY = 3;

/** `a` turned toward `b` (unit vectors) by `t` of the way, at a steady rate. */
function turn(a: THREE.Vector3, b: THREE.Vector3, t: number, out: THREE.Vector3): THREE.Vector3 {
  const w = Math.acos(clamp(a.dot(b), -1, 1));
  if (w < 1e-4) return out.copy(b);
  const k = 1 / Math.sin(w);
  const ka = Math.sin((1 - t) * w) * k;
  const kb = Math.sin(t * w) * k;
  return out.set(a.x * ka + b.x * kb, a.y * ka + b.y * kb, a.z * ka + b.z * kb).normalize();
}

/**
 * Where the knob has to be for the bat to lie through a spot on the front of the plate: an inside pitch is met farther
 * out with the bat turned toward the field, a low one with the barrel below the hands.
 */
export function contactKnob(x: number, y: number, out: THREE.Vector3): THREE.Vector3 {
  // the hands out in front of the body, where the front arm reaches nearly straight and the barrel meets the ball ahead
  const kx = clamp(x - 0.56, -0.8, -0.32);
  // a low ball is met with the barrel dropped under the hands, not with the hands down at the knees
  const ky = 0.84 + (y - 0.78) * (y < 0.78 ? 0.36 : 0.58);
  const dx = x - kx;
  const dy = y - ky;
  return out.set(kx, ky, -Y_PLATE + Math.sqrt(Math.max(0.0036, BAT.sweet ** 2 - dx * dx - dy * dy)));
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
const tFwd = new THREE.Vector3();
const tKnob = new THREE.Vector3();
const tShift = new THREE.Vector3();
const bFrom = new THREE.Vector3();
const bTo = new THREE.Vector3();
const bDir = new THREE.Vector3();
const bAxis = new THREE.Vector3();
const bQ = new THREE.Quaternion();
const ARM = BATTER_SEG.upper + BATTER_SEG.fore - 0.012;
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

/**
 * Blends two batter poses structurally: interpolates pelvis, rotations, ankles and bat, reconstructs trunk from
 * rotations (preventing shoulder collapse), and re-solves all limbs with IK. When `liftArc` is true (returning from
 * follow-through to stance), guides the hands smoothly up and clear of the throat/chest.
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

  out.knob.lerpVectors(from.knob, to.knob, t);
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
  if (liftArc) {
    // bring the knob up and slightly forward over the shoulder so the bat never slices through the neck/chest
    const arc = Math.sin(Math.PI * t);
    out.knob.x += 0.14 * arc;
    out.knob.y += 0.12 * arc;
    out.knob.z += 0.08 * arc;
    bDir.y += 0.5 * arc;
    bDir.normalize();
  }
  out.tip.copy(out.knob).addScaledVector(bDir, BAT.length);

  deriveBatterTrunk(out);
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

  const forward = tFwd.set(0, 0, 1).applyQuaternion(out.pelvisQ);
  tPole.set(0, 0, 0.6).applyQuaternion(out.footLQ).add(forward).add(out.hipL);
  solveTwoBone(out.hipL, out.ankleL, tPole, BATTER_SEG.thigh, BATTER_SEG.shin, out.kneeL, out.ankleL);
  tPole.set(0, 0, 0.6).applyQuaternion(out.footRQ).add(forward).add(out.hipR);
  solveTwoBone(out.hipR, out.ankleR, tPole, BATTER_SEG.thigh, BATTER_SEG.shin, out.kneeR, out.ankleR);

  tA.copy(out.knob).addScaledVector(bDir, BAT.handL);
  tPole.set(lerp(0.5, 0.35, t), lerp(-0.35, -0.9, t), lerp(0.8, 0.3, t)).normalize().applyQuaternion(out.chestQ).add(out.shoulderL);
  solveTwoBone(out.shoulderL, tA, tPole, BATTER_SEG.upper, BATTER_SEG.fore, out.elbowL, out.handL);
  tB.copy(out.knob).addScaledVector(bDir, BAT.handR);
  tPole.set(lerp(0.1, -0.6, t), lerp(-0.5, -0.65, t), lerp(0.85, -0.3, t)).normalize().applyQuaternion(out.chestQ).add(out.shoulderR);
  solveTwoBone(out.shoulderR, tB, tPole, BATTER_SEG.upper, BATTER_SEG.fore, out.elbowR, out.handR);
}

/** Solves the batter's joints for a moment of the swing. Allocates nothing once built. */
export class BatterPoser {
  readonly joints = createJoints();
  private readonly p = new Float64Array(NCH);
  private readonly poles = new Float64Array(6);
  private readonly bat = new THREE.Vector3();
  private readonly contactDir = new THREE.Vector3();

  /**
   * `v` = moment of the swing (SWING); `x`, `y` = where the meet cursor stands on the front of the plate, seen by a
   * right-hander; `time` (s) drives the waggle of the bat and the breathing in the stance, as strong as `alive`.
   */
  pose(v: number, x: number, y: number, time = 0, alive = 1): BatterJoints {
    const { p, joints: j, bat } = this;
    TRACK.sample(v, p);
    // the swing goes where the cursor is: hardest at the contact, nothing of it left in the follow-through
    const aim = smooth(v, 1.1, 2) * (1 - smooth(v, 2, 2.6));
    const low = clamp((0.78 - y) / 0.5, -1, 1);
    p[C.cPitch] += 15 * low * aim;
    p[C.py] -= 0.08 * Math.max(0, low) * aim;
    // out after an outside ball; only a little way back off an inside one, the front leg keeps its foot down
    p[C.px] += (x > 0 ? 0.14 : 0.08) * clamp(x / 0.38, -1, 1) * aim;

    contactKnob(x, y, tKnob);
    this.contactDir.set(x, y, -Y_PLATE).sub(tKnob).normalize();
    p[C.ox] += (tKnob.x - p[C.ox]) * aim;
    p[C.oy] += (tKnob.y - p[C.oy]) * aim;
    p[C.oz] += (tKnob.z - p[C.oz]) * aim;

    const rest = (1 - smooth(v, 0, 0.3)) * alive;
    p[C.py] += 0.006 * Math.sin(time * 1.9) * rest;
    p[C.cPitch] += 0.8 * Math.sin(time * 1.9 + 0.5) * rest;
    p[C.oy] += 0.01 * Math.sin(time * 2.6) * rest;
    p[C.oz] += 0.012 * Math.sin(time * 2.1 + 1) * rest;

    // the bat
    let i = 0;
    while (i < BAT_AT.length - 2 && v > BAT_AT[i + 1]) i++;
    const key = (n: number) => (n === CONTACT_KEY ? this.contactDir : BAT_DIR[n]);
    turn(key(i), key(i + 1), clamp((v - BAT_AT[i]) / (BAT_AT[i + 1] - BAT_AT[i]), 0, 1), bat);
    bat.x += 0.07 * Math.sin(time * 2.6 + 0.4) * rest;
    bat.z += 0.09 * Math.sin(time * 2.1) * rest;
    bat.normalize();
    j.knob.set(p[C.ox], p[C.oy], p[C.oz]);
    j.tip.copy(j.knob).addScaledVector(bat, BAT.length);

    // trunk, moved as far as the arms need to hold the bat
    j.pelvisQ.setFromEuler(tE.set(p[C.pPitch] * RAD, p[C.pYaw] * RAD, 0, 'YXZ'));
    j.chestQ.setFromEuler(tE.set(p[C.cPitch] * RAD, p[C.cYaw] * RAD, p[C.cRoll] * RAD, 'YXZ'));
    j.pelvis.set(p[C.px], p[C.py], p[C.pz]);
    tShift.set(0, 0, 0);
    for (let n = 0; n < 8; n++) {
      this.trunk();
      let off = 0;
      for (const [shoulder, at] of [[j.shoulderL, BAT.handL], [j.shoulderR, BAT.handR]] as const) {
        const d = tA.copy(j.knob).addScaledVector(bat, at).sub(shoulder);
        const over = d.length() - ARM;
        if (over <= 0) continue;
        off = Math.max(off, over);
        tShift.addScaledVector(d.normalize(), over * 0.8);
      }
      if (off < 1e-3) break;
      tShift.clampLength(0, SHIFT_MAX);
      j.pelvis.set(p[C.px], p[C.py], p[C.pz]).add(tShift);
    }
    this.trunk();

    // the head keeps to the pitcher as far as the neck allows, then follows the ball down
    const headYaw = p[C.cYaw] + clamp(178 - p[C.cYaw], -78, 78);
    j.headQ.setFromEuler(tE.set((p[C.cPitch] * 0.2 + p[C.look]) * RAD, headYaw * RAD, 0, 'YXZ'));
    placeHead(j.neck, j.chestQ, j.headQ, j.head);

    // legs
    const forward = tFwd.set(0, 0, 1).applyQuaternion(j.pelvisQ);
    j.hipL.set(0.1, -0.04, 0).applyQuaternion(j.pelvisQ).add(j.pelvis);
    j.hipR.set(-0.1, -0.04, 0).applyQuaternion(j.pelvisQ).add(j.pelvis);
    const heel = (pitch: number) => Math.max(0, Math.sin(pitch * RAD)) * TOE * 0.9;
    j.footLQ.setFromEuler(tE.set(p[C.lPitch] * RAD, p[C.lYaw] * RAD, 0, 'YXZ'));
    j.footRQ.setFromEuler(tE.set(p[C.rPitch] * RAD, p[C.rYaw] * RAD, 0, 'YXZ'));
    // knees out over the toes
    tA.set(FRONT_X, ANKLE_H + p[C.lLift] + heel(p[C.lPitch]), p[C.lz]);
    tPole.set(0, 0, 0.6).applyQuaternion(j.footLQ).add(forward).add(j.hipL);
    solveTwoBone(j.hipL, tA, tPole, BATTER_SEG.thigh, BATTER_SEG.shin, j.kneeL, j.ankleL);
    tA.set(ANKLE_X, ANKLE_H + heel(p[C.rPitch]), p[C.rz]);
    tPole.set(0, 0, 0.6).applyQuaternion(j.footRQ).add(forward).add(j.hipR);
    solveTwoBone(j.hipR, tA, tPole, BATTER_SEG.thigh, BATTER_SEG.shin, j.kneeR, j.ankleR);

    // both hands on the handle, each elbow the way the moment of the swing folds it
    const e = this.poles;
    POLES.sample(v, e);
    tA.copy(j.knob).addScaledVector(bat, BAT.handL);
    tPole.set(e[0], e[1], e[2]).normalize().applyQuaternion(j.chestQ).add(j.shoulderL);
    solveTwoBone(j.shoulderL, tA, tPole, BATTER_SEG.upper, BATTER_SEG.fore, j.elbowL, j.handL);
    tB.copy(j.knob).addScaledVector(bat, BAT.handR);
    tPole.set(e[3], e[4], e[5]).normalize().applyQuaternion(j.chestQ).add(j.shoulderR);
    solveTwoBone(j.shoulderR, tB, tPole, BATTER_SEG.upper, BATTER_SEG.fore, j.elbowR, j.handR);
    return j;
  }

  /** Chest, shoulders and neck over the hips. */
  private trunk() {
    const j = this.joints;
    j.chest.set(0, 0.08, 0).applyQuaternion(j.pelvisQ).add(j.pelvis);
    j.shoulderL.set(0.185, 0.41, -0.01).applyQuaternion(j.chestQ).add(j.chest);
    j.shoulderR.set(-0.185, 0.41, -0.01).applyQuaternion(j.chestQ).add(j.chest);
    j.neck.set(0, 0.46, 0).applyQuaternion(j.chestQ).add(j.chest);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Timing
// ---------------------------------------------------------------------------------------------------------------------

/** The stride starts this long before the ball leaves the hand and ends shortly after it (ms). */
const LOAD_FROM = -440;
const LOAD_TO = 90;
/** From the contact to the end of the follow-through (ms). */
export const FOLLOW_MS = 420;
/** Practice swing (素振り) timing: smooth stride + load before accelerating into the swing (no teleport). */
export const PRACTICE_LOAD_MS = 155;
export const PRACTICE_SWING_MS = 135;

/** The batter's moment while he waits: `ms` = time since the ball left the hand (negative during the delivery). */
export const loadMoment = (ms: number) => SWING.loaded * smooth(ms, LOAD_FROM, LOAD_TO);

/** The batter's moment in a swing: `ms` since the tap, `contactMs` from the tap to the bat crossing the plate. */
export function swingMoment(ms: number, contactMs: number): number {
  if (ms <= 0) return SWING.loaded;
  const c = Math.max(1, contactMs);
  // the bat gathers speed all the way into the ball, then runs out smoothly
  if (ms < c) return SWING.loaded + (ms / c) ** 1.6;
  const t = Math.min(1, (ms - c) / FOLLOW_MS);
  return SWING.contact + 1 - (1 - t) ** 2.6;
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
