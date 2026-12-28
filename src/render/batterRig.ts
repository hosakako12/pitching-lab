import * as THREE from 'three';
import { Y_PLATE } from '../sim/physics';
import { BATTER_STEP_M, placeBatter } from './bullpenPlayers';
import { KeyTrack } from './keyTrack';
import { Limb, lettering, solveTwoBone } from './pitcherRig';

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

// ---------------------------------------------------------------------------------------------------------------------
// Keyframes
// ---------------------------------------------------------------------------------------------------------------------

const KT = [0, 0.5, 1, 1.45, 2, 2.35, 2.7, 3];

const C = {
  px: 0, py: 1, pz: 2, pYaw: 3, pPitch: 4, cYaw: 5, cPitch: 6, cRoll: 7,
  lLift: 8, lz: 9, lYaw: 10, lPitch: 11, rz: 12, rYaw: 13, rPitch: 14,
  ox: 15, oy: 16, oz: 17, look: 18,
} as const;
const NCH = 19;

/*
 * Yaw: the way the body faces, 90 = the plate (+x), 180 = the pitcher. Pitch: bend forward. Roll: lean back over the rear leg.
 * l..: front (left) foot, r..: rear foot; foot pitch: heel up. ox..oz: knob of the bat. look: head bent down toward the ball.
 */
//               stance  lift  loaded  slot  contact  through  wrap  finish
const TRACK = new KeyTrack(KT, [
  /* px     */ [-0.69, -0.7, -0.7, -0.71, -0.72, -0.73, -0.73, -0.73],
  /* py     */ [0.83, 0.84, 0.81, 0.79, 0.82, 0.85, 0.86, 0.87],
  /* pz     */ [-0.02, 0.04, -0.03, -0.1, -0.15, -0.17, -0.17, -0.16],
  /* pYaw   */ [92, 82, 86, 130, 168, 188, 198, 202],
  /* pPitch */ [16, 16, 16, 12, 6, 2, 0, 0],
  /* cYaw   */ [86, 74, 70, 100, 158, 200, 226, 236],
  /* cPitch */ [30, 30, 30, 26, 16, 8, 2, -2],
  /* cRoll  */ [0, 0, 0, 4, 9, 7, 4, 2],
  /* lLift  */ [0, 0.13, 0, 0, 0, 0, 0, 0],
  /* lz     */ [-0.46, -0.44, -0.62, -0.62, -0.62, -0.62, -0.62, -0.62],
  /* lYaw   */ [92, 94, 116, 120, 126, 132, 136, 138],
  /* lPitch */ [0, 18, 0, 0, 0, 0, 0, 0],
  /* rz     */ [0.32, 0.32, 0.32, 0.31, 0.27, 0.24, 0.23, 0.23],
  /* rYaw   */ [86, 86, 86, 108, 142, 158, 164, 166],
  /* rPitch */ [0, 0, 0, 12, 34, 46, 50, 50],
  /* ox     */ [-0.32, -0.34, -0.38, -0.5, -0.67, -0.66, -0.9, -1],
  /* oy     */ [1.22, 1.24, 1.26, 1.08, 0.88, 1, 1.24, 1.38],
  /* oz     */ [0.22, 0.28, 0.33, 0.16, -0.36, -0.58, -0.48, -0.26],
  /* look   */ [4, 4, 4, 12, 22, 16, 4, 0],
]);

/** Feet of the stance: how far off the plate the ankles stand (scene x). */
const ANKLE_X = -0.65;

const dir = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).normalize();
/** The way the bat points, knob to tip: over the shoulder, laid back, [contact], out at the pitcher, round behind the back. */
const BAT_AT = [0, 1, 1.45, 2, 2.35, 2.7, 3];
const BAT_DIR = [
  dir(0.06, 0.76, -0.42), dir(-0.05, 0.8, -0.14), dir(-0.25, 0.3, 0.92), dir(1, 0, 0),
  dir(-0.15, 0.2, -1), dir(-0.9, 0.3, 0.1), dir(-0.35, 0.02, 0.93),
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
  const kx = clamp(x - 0.66, -0.78, -0.36);
  const ky = 0.62 + (y - 0.3) * 0.55;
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
function blendJoints(a: BatterJoints, b: BatterJoints, t: number) {
  for (const k of POINTS) a[k].lerp(b[k], t);
  for (const k of TURNS) a[k].slerp(b[k], t);
}

const tE = new THREE.Euler();
const tA = new THREE.Vector3();
const tB = new THREE.Vector3();
const tPole = new THREE.Vector3();
const tFwd = new THREE.Vector3();
const tKnob = new THREE.Vector3();
const tShift = new THREE.Vector3();
const ARM = BATTER_SEG.upper + BATTER_SEG.fore - 0.012;
/** Farthest the trunk moves to bring the hands to the bat (m). */
const SHIFT_MAX = 0.24;

/** Solves the batter's joints for a moment of the swing. Allocates nothing once built. */
export class BatterPoser {
  readonly joints = createJoints();
  private readonly p = new Float64Array(NCH);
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
    p[C.px] += 0.1 * clamp(x / 0.38, -1, 1) * aim;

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
    j.head.set(0, 0.115, 0.02).applyQuaternion(j.headQ).add(j.neck);

    // legs
    const forward = tFwd.set(0, 0, 1).applyQuaternion(j.pelvisQ);
    j.hipL.set(0.1, -0.04, 0).applyQuaternion(j.pelvisQ).add(j.pelvis);
    j.hipR.set(-0.1, -0.04, 0).applyQuaternion(j.pelvisQ).add(j.pelvis);
    const heel = (pitch: number) => Math.max(0, Math.sin(pitch * RAD)) * TOE * 0.9;
    j.footLQ.setFromEuler(tE.set(p[C.lPitch] * RAD, p[C.lYaw] * RAD, 0, 'YXZ'));
    j.footRQ.setFromEuler(tE.set(p[C.rPitch] * RAD, p[C.rYaw] * RAD, 0, 'YXZ'));
    // knees out over the toes
    tA.set(ANKLE_X, ANKLE_H + p[C.lLift] + heel(p[C.lPitch]), p[C.lz]);
    tPole.set(0, 0, 0.6).applyQuaternion(j.footLQ).add(forward).add(j.hipL);
    solveTwoBone(j.hipL, tA, tPole, BATTER_SEG.thigh, BATTER_SEG.shin, j.kneeL, j.ankleL);
    tA.set(ANKLE_X, ANKLE_H + heel(p[C.rPitch]), p[C.rz]);
    tPole.set(0, 0, 0.6).applyQuaternion(j.footRQ).add(forward).add(j.hipR);
    solveTwoBone(j.hipR, tA, tPole, BATTER_SEG.thigh, BATTER_SEG.shin, j.kneeR, j.ankleR);

    // both hands on the handle: the front elbow out over the plate, the rear one down
    tA.copy(j.knob).addScaledVector(bat, BAT.handL);
    tPole.set(0.3, -0.75, 0.75).applyQuaternion(j.chestQ).add(j.shoulderL);
    solveTwoBone(j.shoulderL, tA, tPole, BATTER_SEG.upper, BATTER_SEG.fore, j.elbowL, j.handL);
    tB.copy(j.knob).addScaledVector(bat, BAT.handR);
    tPole.set(-0.6, -0.8, -0.2).applyQuaternion(j.chestQ).add(j.shoulderR);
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
export const FOLLOW_MS = 380;

/** The batter's moment while he waits: `ms` = time since the ball left the hand (negative during the delivery). */
export const loadMoment = (ms: number) => SWING.loaded * smooth(ms, LOAD_FROM, LOAD_TO);

/** The batter's moment in a swing: `ms` since the tap, `contactMs` from the tap to the bat crossing the plate. */
export function swingMoment(ms: number, contactMs: number): number {
  if (ms <= 0) return SWING.loaded;
  const c = Math.max(1, contactMs);
  // the bat gathers speed all the way into the ball, then runs out
  if (ms < c) return SWING.loaded + (ms / c) ** 1.6;
  const t = Math.min(1, (ms - c) / FOLLOW_MS);
  return SWING.contact + 1 - (1 - t) ** 3;
}

// ---------------------------------------------------------------------------------------------------------------------
// The figure
// ---------------------------------------------------------------------------------------------------------------------

const Y = new THREE.Vector3(0, 1, 0);
const sA = new THREE.Vector3();

/** Radius of the bat along its length: knob, handle, taper, barrel, rounded end. */
const BAT_PROFILE: ReadonlyArray<readonly [number, number]> = [
  [0, 0], [0.022, 0.001], [0.025, 0.01], [0.021, 0.022], [0.0128, 0.034], [0.0125, 0.24], [0.0155, 0.36], [0.023, 0.5],
  [0.031, 0.62], [BAT.radius, 0.7], [0.0325, 0.82], [0.028, 0.848], [0.016, 0.858], [0, BAT.length],
];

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

  private readonly pelvisG = new THREE.Group();
  private readonly chestG = new THREE.Group();
  private readonly headG = new THREE.Group();
  private readonly footL = new THREE.Group();
  private readonly footR = new THREE.Group();
  private readonly bat = new THREE.Group();
  private readonly limbs: Array<[Limb, PointId, PointId]> = [];
  private readonly balls: Array<[THREE.Mesh, PointId]> = [];
  private readonly letters: THREE.Mesh[] = [];
  private readonly shadow: THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>;
  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];

  constructor() {
    const mat = (color: string, roughness = 0.75) => {
      const m = new THREE.MeshStandardMaterial({ color, roughness, metalness: 0 });
      this.materials.push(m);
      return m;
    };
    // home whites, kept off pure white under the lights, with crimson against the pitcher's navy
    const jersey = mat('#bdb9ae', 0.82);
    const crimson = mat('#7a1b26', 0.7);
    const shell = mat('#6d1520', 0.28);
    const skin = mat('#c28a68', 0.6);
    const dark = mat('#0e0f12', 0.45);
    const glove = mat('#d2d2ce', 0.6);
    const wood = mat('#c08d50', 0.42);
    const grip = mat('#2a2320', 0.85);

    const add = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material) => {
      const m = new THREE.Mesh(geometry, material);
      parent.add(m);
      return m;
    };
    const sphere = (r: number) => new THREE.SphereGeometry(r, 18, 12);

    // hips and belt
    add(this.pelvisG, sphere(1), jersey).scale.set(0.165, 0.13, 0.125);
    const belt = add(this.pelvisG, new THREE.CylinderGeometry(0.156, 0.16, 0.045, 24, 1, true), dark);
    belt.position.y = 0.09;
    belt.scale.z = 0.78;
    for (const x of [-0.1, 0.1]) add(this.pelvisG, sphere(0.087), jersey).position.set(x, -0.04, 0);

    // trunk
    const torso = add(this.chestG, new THREE.CapsuleGeometry(0.13, 0.21, 6, 18), jersey);
    torso.position.y = 0.24;
    torso.scale.set(1.34, 1, 0.85);
    for (const x of [-0.185, 0.185]) add(this.chestG, sphere(0.068), jersey).position.set(x, 0.4, -0.01);
    const placket = add(this.chestG, new THREE.BoxGeometry(0.012, 0.35, 0.006), crimson);
    placket.position.set(0, 0.24, 0.112);
    const map = lettering('7', 128, '700 100px "Arial Black", Impact, sans-serif', '#7a1b26', '#f2efe6');
    this.textures.push(map);
    const ink = new THREE.MeshStandardMaterial({ map, transparent: true, roughness: 0.8, alphaTest: 0.05 });
    this.materials.push(ink);
    const number = add(this.chestG, new THREE.PlaneGeometry(0.2, 0.2), ink);
    number.position.set(0, 0.28, -0.1125);
    number.rotation.y = Math.PI;
    this.letters.push(number);

    // head and helmet: a hard shell, the bill, and the flap over the ear that faces the pitcher
    add(this.headG, sphere(0.098), skin).scale.set(1, 1.12, 1.02);
    const dome = add(this.headG, new THREE.SphereGeometry(0.118, 22, 12, 0, Math.PI * 2, 0, Math.PI * 0.56), shell);
    dome.position.set(0, 0.018, -0.006);
    dome.scale.set(1, 0.98, 1.06);
    const bill = add(this.headG, new THREE.CylinderGeometry(0.086, 0.086, 0.012, 20), shell);
    bill.position.set(0, 0.032, 0.105);
    bill.scale.set(1, 1, 0.8);
    bill.rotation.x = 0.14;
    const flap = add(this.headG, sphere(1), shell);
    flap.position.set(0.094, -0.028, 0.004);
    flap.scale.set(0.022, 0.062, 0.056);
    add(this.headG, sphere(0.022), skin).position.set(-0.097, -0.008, -0.005);
    for (const x of [-0.036, 0.036]) {
      const eye = add(this.headG, sphere(0.012), dark);
      eye.position.set(x, 0.002, 0.09);
      eye.scale.set(1.3, 0.7, 0.6);
    }
    const nose = add(this.headG, sphere(0.014), skin);
    nose.position.set(0, -0.022, 0.099);
    nose.scale.set(0.8, 1.3, 1);

    // spikes: the ankle at the origin, toes toward +z
    for (const g of [this.footL, this.footR]) {
      add(g, new THREE.BoxGeometry(0.095, 0.07, 0.26), dark).position.set(0, -0.045, 0.055);
      const toe = add(g, sphere(0.048), dark);
      toe.position.set(0, -0.05, 0.17);
      toe.scale.set(1, 0.72, 1.1);
    }

    // the bat: turned ash with a taped handle, the knob at the origin
    add(this.bat, new THREE.LatheGeometry(BAT_PROFILE.map(([r, y]) => new THREE.Vector2(r, y)), 20), wood);
    add(this.bat, new THREE.CylinderGeometry(0.0142, 0.0142, 0.22, 14, 1, true), grip).position.y = 0.145;

    const limb = (len: number, r0: number, r1: number, m: THREE.Material, a: PointId, b: PointId, t0 = 0, t1 = 1) => {
      const l = new Limb(len, r0, r1, m, t0, t1);
      this.limbs.push([l, a, b]);
      this.body.add(l.mesh);
    };
    for (const s of ['L', 'R'] as const) {
      limb(BATTER_SEG.thigh, 0.088, 0.066, jersey, `hip${s}`, `knee${s}`);
      limb(BATTER_SEG.shin, 0.064, 0.052, jersey, `knee${s}`, `ankle${s}`, 0, 0.5);
      limb(BATTER_SEG.shin, 0.052, 0.039, crimson, `knee${s}`, `ankle${s}`, 0.5, 1);
      limb(BATTER_SEG.upper, 0.061, 0.055, jersey, `shoulder${s}`, `elbow${s}`, 0, 0.5);
      limb(BATTER_SEG.upper, 0.05, 0.044, crimson, `shoulder${s}`, `elbow${s}`, 0.5, 1);
      limb(BATTER_SEG.fore, 0.044, 0.031, crimson, `elbow${s}`, `hand${s}`, 0, 0.88);
      for (const [k, r, m] of [[`knee${s}`, 0.066, jersey], [`elbow${s}`, 0.047, crimson], [`hand${s}`, 0.046, glove]] as const) {
        const b = new THREE.Mesh(sphere(r), m);
        this.body.add(b);
        this.balls.push([b, k as PointId]);
      }
    }
    limb(0.14, 0.05, 0.048, skin, 'neck', 'head');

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

    this.body.add(this.pelvisG, this.chestG, this.headG, this.footL, this.footR, this.bat, this.shadow);
    this.body.position.x = -BATTER_STEP_M;
    this.root.add(this.body);
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh) this.geometries.add(o.geometry);
    });
    this.update(SWING.stance, 0, 0.78, false, 0, 0, 0);
  }

  /** Blends from the pose on screen into whatever comes next over `seconds`. */
  crossfade(seconds: number) {
    copyJoints(this.shown, this.from);
    this.fadeFor = Math.max(1e-3, seconds);
    this.fade = 0;
  }

  /**
   * Poses the figure. `v` = moment of the swing; `x`, `z` = the meet cursor on the front of the plate (Statcast m);
   * `dt` advances a running crossfade; `time` (s) drives the waggle, as strong as `alive`.
   */
  update(v: number, x: number, z: number, lefty: boolean, dt: number, time: number, alive = 1) {
    placeBatter(this.root, lefty);
    // the number reads the right way round on either side of the plate
    for (const l of this.letters) l.scale.x = lefty ? -1 : 1;
    const j = this.poser.pose(v, lefty ? -x : x, z, time, alive);
    if (this.fade < 1) {
      // the share of the rest of the way that keeps to an eased curve over the whole fade
      const was = smooth(this.fade, 0, 1);
      this.fade = Math.min(1, this.fade + dt / this.fadeFor);
      const is = smooth(this.fade, 0, 1);
      blendJoints(this.from, j, was < 1 ? (is - was) / (1 - was) : 1);
      copyJoints(this.from, this.shown);
    } else copyJoints(j, this.shown);

    const s = this.shown;
    for (const [g, at, q] of [
      [this.pelvisG, s.pelvis, s.pelvisQ], [this.chestG, s.chest, s.chestQ], [this.headG, s.head, s.headQ],
      [this.footL, s.ankleL, s.footLQ], [this.footR, s.ankleR, s.footRQ],
    ] as const) {
      g.position.copy(at);
      g.quaternion.copy(q);
    }
    for (const [l, a, b] of this.limbs) l.place(s[a], s[b]);
    for (const [m, k] of this.balls) m.position.copy(s[k]);
    this.bat.position.copy(s.knob);
    this.bat.quaternion.setFromUnitVectors(Y, sA.subVectors(s.tip, s.knob).normalize());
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
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
  }
}

/** The parts of the figure and how thick they are (m), for whoever needs to know what it covers on screen. */
export const BATTER_PARTS: ReadonlyArray<readonly [PointId, number]> = [
  ['head', 0.13], ['neck', 0.05], ['shoulderL', 0.068], ['shoulderR', 0.068], ['elbowL', 0.047], ['elbowR', 0.047],
  ['handL', 0.046], ['handR', 0.046], ['pelvis', 0.16], ['kneeL', 0.066], ['kneeR', 0.066], ['ankleL', 0.05], ['ankleR', 0.05],
  ['knob', 0.025], ['tip', 0.033],
];
