import * as THREE from 'three';
import {
  createFielderState, FIELDER_HOME, FIELDER_IDS, fielderStateAt, stepShare, THROW_RELEASE,
  type FielderPoseState, type FieldingPhase, type FieldingPlay,
} from '../sim/fielding';
import {
  blendJoints, copyJoints, createJoints, FIELD_BUILD, SEG, settleLimbs, solveTwoBone, type PitcherJoints,
} from './pitcherRig';
import { ROAD } from './playerTextures';
import { placeHead, PlayerBody } from './playerVisuals';

/**
 * The seven fielders behind the pitcher, at their real size in their real places, in the road greys of the pitcher.
 * They are posed from the plan of the play; all of them are instances of the pitcher's own body, so that together, with
 * their shadows, they cost three draw calls. Nothing is allocated while they move.
 *
 * A fielder is posed in his own frame: origin on the ground between his feet, +z ahead, +y up, +x his left (the glove).
 */

const RAD = Math.PI / 180;
const { clamp, lerp, smoothstep: smooth } = THREE.MathUtils;
/** Height of the ankle over the ground with the foot flat, and from the ankle to the ball of the foot (m). */
const ANKLE_H = 0.08;
const BALL_OF_FOOT = 0.13;
/** Metres over the ground of one full stride, left and right: at a jog, and at a sprint. */
const STRIDE = { jog: 2.5, sprint: 3.0 } as const;
const strideOf = (speed: number) => lerp(STRIDE.jog, STRIDE.sprint, smooth(speed, 4, 7.4));
/** Where in his stride a man is when he has run nothing yet (cycles). */
const STRIDE_AT = 0.12;
/** Share of a stride that a foot is on the ground: at a jog, and at a sprint. */
const DUTY = { jog: 0.44, sprint: 0.32 } as const;
/** A step of the clock longer than this (s) is not eased: the pose is the very one of the moment. */
const SNAP_DT = 0.5;
/** Seconds for the joints to catch up with a pose that changed all at once: a new phase, the ball out of the hand. */
const FADE_TAU = 0.07;
const FADE_FOR = 0.16;
/** Share of the lean of the trunk taken by the hips. */
const PELVIS_LEAN = 0.55;
/** Pace of the jog back to his place between two plays (m/s), and the longest it takes (s). */
const BACK_MS = 6;
const BACK_S = 0.9;
/** Fastest the feet go round on the way back, whatever the pace (m/s). */
const BACK_STRIDE_MS = 7.5;

// ---------------------------------------------------------------------------------------------------------------------
// The pose of one fielder
// ---------------------------------------------------------------------------------------------------------------------

/** Where the feet are under a man down on a ground ball (m, his own frame): a throw starts from there. */
const STANCE = { lx: 0.23, lz: 0.33, rx: -0.21, rz: -0.33 } as const;

/** The phases, in the order of their weights. */
const PHASES: readonly FieldingPhase[] = ['ready', 'run', 'field', 'throw', 'cover', 'watch'];
/** What a body eases: the weight of every phase, then the rest. Angles in degrees. */
const C = { amp: 6, speed: 7, accel: 8, bank: 9, look: 10, headYaw: 11, headPitch: 12, land: 13 } as const;
const NC = 14;
const THROWING = PHASES.indexOf('throw');
/** Seconds each of them takes to come round (1 - 1/e of the way). */
const TAU = [0.12, 0.09, 0.055, 0.07, 0.12, 0.2, 0.1, 0.18, 0.2, 0.18, 0.3, 0.09, 0.09, 0.04];

/**
 * The layout of a body, all of it numbers so that the poses of two phases blend: the pelvis, the lean, twists and roll
 * of the trunk (deg); the feet (ankle, toe down and toe out in deg); the hands; the way the elbows point, in the frame
 * of the chest; how far the knees go out over the toes.
 */
const K = {
  px: 0, py: 1, pz: 2, lean: 3, pYaw: 4, cYaw: 5, roll: 6,
  lx: 7, ly: 8, lz: 9, lp: 10, lw: 11, rx: 12, ry: 13, rz: 14, rp: 15, rw: 16,
  hlx: 17, hly: 18, hlz: 19, hrx: 20, hry: 21, hrz: 22,
  olx: 23, oly: 24, olz: 25, orx: 26, ory: 27, orz: 28, knee: 29,
} as const;
const NK = 30;

const euler = new THREE.Euler();
const aim = new THREE.Vector3();
const reach = new THREE.Vector3();
const pole = new THREE.Vector3();
const reach2 = new THREE.Vector3();
const aim2 = new THREE.Vector3();
const aim3 = new THREE.Vector3();
const cPos = new THREE.Vector3();
const cQ = new THREE.Quaternion();
const pQ = new THREE.Quaternion();
const off = new THREE.Vector3();
const tmp = new THREE.Vector3();

/** One foot through a stride: z ahead of the hip, the ankle's height, the toe down (deg). */
const foot = { z: 0, y: 0, pitch: 0 };
const footB = { z: 0, y: 0, pitch: 0 };

/**
 * A foot at `u` (cycles) of a stride of `S` m, on the ground for the share `D` of it. On the ground it goes back under
 * him exactly as fast as he goes over it, so that it never slides: from the heel strike ahead of the hip, flat, to the
 * push off the toe behind it. Off the ground the heel kicks up behind, the knee drives through high and the foot reaches
 * out and paws back to the next strike.
 */
function strideFoot(u: number, S: number, D: number, sprint: number, out: typeof foot) {
  u -= Math.floor(u);
  const sd = S * D;
  const strike = 0.42 * sd;
  const off = strike - sd;
  const push = lerp(24, 38, sprint);
  if (u < D) {
    const s = u / D;
    out.z = strike - sd * s;
    out.pitch = lerp(-8, 0, smooth(s, 0, 0.3)) + push * smooth(s, 0.5, 1);
    out.y = ANKLE_H + BALL_OF_FOOT * Math.sin(Math.max(0, out.pitch) * RAD);
    return out;
  }
  const s = (u - D) / (1 - D);
  const over = 0.07;
  out.z = s < 0.82 ? off + (strike + over - off) * smooth(s, 0, 0.82) : strike + over * (1 - smooth(s, 0.82, 1));
  out.y = ANKLE_H + BALL_OF_FOOT * Math.sin(push * RAD) * (1 - s) ** 2 + lerp(0.16, 0.4, sprint) * Math.sin(Math.PI * s ** 0.8);
  out.pitch = s < 0.65 ? lerp(push, -15, smooth(s, 0, 0.65)) : lerp(-15, -8, smooth(s, 0.65, 1));
  return out;
}

const bump = (x: number, a: number, b: number) => Math.sin(Math.PI * smooth(x, a, b));
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export class FielderPoser {
  readonly joints: PitcherJoints = createJoints();
  private readonly c = new Float64Array(NC);
  private readonly goal = new Float64Array(NC);
  private readonly sum = new Float64Array(NK);
  private readonly one = new Float64Array(NK);
  private readonly prev: PitcherJoints = createJoints();
  private fresh = true;
  /** where he is in his stride (cycles) */
  private stride = 0;
  private lastRunM = 0;
  private lastYaw = 0;
  private lastSpeed = 0;
  private lastLift = 0;
  /** the highest he got off the ground, and seconds since he came down */
  private leapM = 0;
  private landS = Infinity;
  private lastPhase: FieldingPhase = 'ready';
  private lastHand = 0;
  private lastGlove = 0;
  private fade = 0;

  /**
   * `look` = what he keeps his eyes on (scene frame); `alert` = 0 at ease .. 1 on his toes for the pitch;
   * `dt`, `time` (s) ease the attitudes and drive the breathing. A `dt` of half a second or more poses the moment itself.
   */
  pose(st: FielderPoseState, look: THREE.Vector3, alert: number, dt: number, time: number, breath: number): PitcherJoints {
    const { joints: j, c, goal: g } = this;
    const { phase, glove, hand } = st;
    const snap = this.fresh || !(dt < SNAP_DT) || !(dt > 0);
    const sin = Math.sin(st.yawRad);
    const cos = Math.cos(st.yawRad);
    /** a point of the field, in his own frame */
    const local = (x: number, y: number, z: number, out: THREE.Vector3) => {
      const dx = x - st.pos[0];
      const dy = y - st.pos[1];
      return out.set(dy * sin - dx * cos, z - st.lift, dx * sin + dy * cos);
    };

    // --- what he is about, eased
    for (let i = 0; i < PHASES.length; i++) g[i] = PHASES[i] === phase ? 1 : 0;
    g[C.amp] = phase === 'run' ? smooth(st.speed, 0.3, 3) : 0;
    g[C.speed] = phase === 'run' ? st.speed : 0;
    const turnRate = snap ? 0 : wrap(st.yawRad - this.lastYaw) / dt;
    const accel = snap ? 0 : (st.speed - this.lastSpeed) / dt;
    // leaning into a turn as a runner does (tan = v w / g), and into a start, back against a stop
    g[C.bank] = phase === 'run' ? clamp(Math.atan((st.speed * turnRate) / 9.81) * 0.55, -0.28, 0.28) / RAD : 0;
    g[C.accel] = phase === 'run' ? clamp(accel * 1.1, -7, 5) * smooth(st.speed, 0.5, 3) : 0;
    local(look.x, -look.z, look.y, aim);
    aim.y -= 1.6;
    const lookYaw = Math.atan2(aim.x, aim.z);
    g[C.headYaw] = clamp(lookYaw, -1.6, 1.6);
    g[C.headPitch] = clamp(-Math.atan2(aim.y, Math.hypot(aim.x, aim.z)), -1, 0.8);
    // the shoulders turn after the eyes a little: a lot when there is nothing else to do
    const lookDeg = lookYaw / RAD;
    g[C.look] = phase === 'watch' ? clamp(lookDeg * 0.45, -38, 38) : phase === 'ready' || phase === 'cover' ? clamp(lookDeg * 0.18, -10, 10) : 0;
    // down from a leap: the knees take it, and give it back, as deep as he went up
    if (st.lift > 0) {
      this.leapM = Math.max(this.leapM, st.lift);
      this.landS = Infinity;
    } else if (this.lastLift > 0 && !snap) this.landS = 0;
    else this.landS += snap ? Infinity : dt;
    if (this.landS === Infinity && st.lift <= 0) this.leapM = 0;
    g[C.land] = smooth(this.leapM, 0.005, 0.05) * smooth(this.landS, 0, 0.07) * (1 - smooth(this.landS, 0.12, 0.42));
    for (let i = 0; i < NC; i++) c[i] = snap ? g[i] : c[i] + (g[i] - c[i]) * (1 - Math.exp(-dt / TAU[i]));

    // --- where he is in his stride: it goes by the ground covered, at the length of a stride for his pace
    const S = strideOf(c[C.speed]);
    const ran = st.runM - this.lastRunM;
    if (snap) this.stride = st.runM / S + STRIDE_AT;
    else if (ran > 0 && ran < 3) this.stride += ran / S;
    this.stride -= Math.floor(this.stride);

    // --- where the glove, or the throwing hand, has to be: he bends down or stretches up for it
    local(st.target[0], st.target[1], st.target[2], reach);
    const low = glove * (1 - smooth(reach.y, 0.35, 1.05));
    const high = glove * smooth(reach.y, 1.45, 1.9);

    // --- the layout of every phase he is in, blended by their weights
    const A = this.sum;
    const L = this.one;
    A.fill(0);
    let weight = 0;
    for (let i = 0; i < PHASES.length; i++) {
      const w = c[i];
      if (w < 1e-4) continue;
      L.fill(0);
      switch (PHASES[i]) {
        case 'ready': this.ready(L, alert); break;
        case 'run': this.run(L, low); break;
        case 'field': this.field(L, low, high, st); break;
        case 'throw': this.throw(L, st); break;
        case 'cover': this.cover(L, st); break;
        default: this.watch(L);
      }
      for (let k = 0; k < NK; k++) A[k] += w * L[k];
      weight += w;
    }
    for (let k = 0; k < NK; k++) A[k] /= weight;

    // --- over all of it: a leap and its landing, the bank of a turn, a start, the eyes, the breath
    const tuck = smooth(st.lift, 0, 0.05);
    A[K.ly] += 0.13 * tuck;
    A[K.ry] += 0.15 * tuck;
    A[K.lz] += 0.04 * tuck;
    A[K.rz] -= 0.1 * tuck;
    A[K.lp] += 40 * tuck;
    A[K.rp] += 45 * tuck;
    A[K.lean] -= 6 * tuck;
    const land = c[C.land] * (1 - tuck);
    A[K.py] -= 0.12 * land;
    A[K.lean] += 7 * land;
    A[K.knee] += 0.2 * land;
    A[K.roll] += c[C.bank];
    A[K.lean] += c[C.accel];
    A[K.cYaw] += c[C.look];
    A[K.pYaw] += 0.3 * c[C.look];
    const sway = breath * Math.sin(time * 2.1 + st.pos[0]) * (1 - c[C.amp]) * (1 - c[THROWING]);
    A[K.lean] += sway;
    A[K.py] += 0.006 * sway;

    // --- trunk
    j.pelvis.set(A[K.px], A[K.py], A[K.pz]);
    j.pelvisQ.setFromEuler(euler.set(A[K.lean] * PELVIS_LEAN * RAD, A[K.pYaw] * RAD, 0.7 * A[K.roll] * RAD, 'YXZ'));
    j.chest.set(0, 0.08, 0).applyQuaternion(j.pelvisQ).add(j.pelvis);
    j.chestQ.setFromEuler(euler.set(A[K.lean] * RAD, A[K.cYaw] * RAD, A[K.roll] * RAD, 'YXZ'));
    j.shoulderL.set(0.19, 0.42, -0.01).applyQuaternion(j.chestQ).add(j.chest);
    j.shoulderR.set(-0.19, 0.42, -0.01).applyQuaternion(j.chestQ).add(j.chest);
    j.neck.set(0, 0.47, 0).applyQuaternion(j.chestQ).add(j.chest);
    // reaching down for a ball, the shoulder girdle goes with the arms: forward and down
    if (low > 0) {
      j.shoulderL.add(tmp.set(0, -0.055, 0.07).multiplyScalar(low).applyQuaternion(j.chestQ));
      j.shoulderR.add(tmp.set(0, -0.025, 0.04).multiplyScalar(low).applyQuaternion(j.chestQ));
    }
    const chestYaw = A[K.cYaw] * RAD;
    j.headQ.setFromEuler(euler.set(c[C.headPitch], clamp(c[C.headYaw], chestYaw - 1.25, chestYaw + 1.25), 0, 'YXZ'));
    placeHead(j.neck, j.chestQ, j.headQ, j.head);

    // --- legs: the knees over the toes
    j.hipL.set(0.1, -0.04, 0).applyQuaternion(j.pelvisQ).add(j.pelvis);
    j.hipR.set(-0.1, -0.04, 0).applyQuaternion(j.pelvisQ).add(j.pelvis);
    this.leg('L', A[K.lx], Math.max(ANKLE_H, A[K.ly]), A[K.lz], A[K.lp], A[K.lw], A[K.knee]);
    this.leg('R', A[K.rx], Math.max(ANKLE_H, A[K.ry]), A[K.rz], A[K.rp], A[K.rw], A[K.knee]);

    // --- arms: the glove to the ball, the bare hand with it or to the ball for the throw
    j.handL.set(A[K.hlx], A[K.hly], A[K.hlz]).lerp(reach, glove);
    j.handR.set(A[K.hrx], A[K.hry], A[K.hrz]).lerp(reach, hand);
    j.handL.y = Math.max(0.02, j.handL.y);
    j.handR.y = Math.max(0.02, j.handR.y);
    // the glove arm reaching out has its elbow out and down
    pole.set(A[K.olx], A[K.oly], A[K.olz]);
    if (glove > 0) pole.lerp(tmp.set(0.75, -0.45, -0.2), glove);
    this.elbowPole(1, j.shoulderL, j.handL, pole);
    solveTwoBone(j.shoulderL, reach2.copy(j.handL), pole, SEG.upper, SEG.fore, j.elbowL, j.handL);
    this.elbowPole(-1, j.shoulderR, j.handR, pole.set(A[K.orx], A[K.ory], A[K.orz]));
    solveTwoBone(j.shoulderR, reach2.copy(j.handR), pole, SEG.upper, SEG.fore, j.elbowR, j.handR);

    // --- whatever changed all at once, the body takes a moment to follow
    if (snap) this.fade = 0;
    // (not into a pickup and out of it: there the weights of the phases do it, and the glove stays with the ball)
    else if ((phase !== this.lastPhase && !(glove > 0.3 && (phase === 'field' || phase === 'throw'))) || Math.abs(hand - this.lastHand) > 0.25 || Math.abs(glove - this.lastGlove) > 0.25) this.fade = 1;
    if (this.fade > 0.01) {
      blendJoints(this.prev, j, lerp(1, 1 - Math.exp(-dt / FADE_TAU), this.fade));
      copyJoints(this.prev, j);
      settleLimbs(j);
      this.fade *= Math.exp(-dt / FADE_FOR);
    }
    copyJoints(j, this.prev);

    this.fresh = false;
    this.lastRunM = st.runM;
    this.lastYaw = st.yawRad;
    this.lastSpeed = st.speed;
    this.lastLift = st.lift;
    this.lastPhase = phase;
    this.lastHand = hand;
    this.lastGlove = glove;
    return j;
  }

  /**
   * The point an elbow bends toward, from the way it points in the frame of the chest (`p`, written over): with the hand
   * up at or over the shoulder the elbow goes out and a little up and ahead, never down, where it would point along the
   * arm and could flip from one frame to the next. A throw has its own elbow.
   */
  private elbowPole(side: number, shoulder: THREE.Vector3, hand: THREE.Vector3, p: THREE.Vector3) {
    const up = smooth(hand.y - shoulder.y, -0.22, 0.1) * (1 - this.c[THROWING]);
    p.set(lerp(p.x, 0.8 * side, up), lerp(p.y, 0.25, up), lerp(p.z, 0.3, up));
    p.applyQuaternion(this.joints.chestQ).add(shoulder);
  }

  /** The chest of a layout: where it is and how it is turned, in his own frame. */
  private static chestOf(o: Float64Array) {
    pQ.setFromEuler(euler.set(o[K.lean] * PELVIS_LEAN * RAD, o[K.pYaw] * RAD, 0.7 * o[K.roll] * RAD, 'YXZ'));
    cPos.set(0, 0.08, 0).applyQuaternion(pQ).add(tmp.set(o[K.px], o[K.py], o[K.pz]));
    cQ.setFromEuler(euler.set(o[K.lean] * RAD, o[K.cYaw] * RAD, o[K.roll] * RAD, 'YXZ'));
  }
  /** Writes into `o[at..]` a point given in the frame of the chest of `o`, from a shoulder (`side` +1 left) or the chest. */
  private static fromChest(o: Float64Array, at: number, side: number, x: number, y: number, z: number) {
    FielderPoser.chestPoint(o, side, x, y, z, off);
    o[at] = off.x;
    o[at + 1] = off.y;
    o[at + 2] = off.z;
  }
  private static chestPoint(o: Float64Array, side: number, x: number, y: number, z: number, out: THREE.Vector3) {
    FielderPoser.chestOf(o);
    if (side !== 0) cPos.add(tmp.set(0.19 * side, 0.42, -0.01).applyQuaternion(cQ));
    return out.set(x, y, z).applyQuaternion(cQ).add(cPos);
  }
  private static feet(o: Float64Array, lx: number, lz: number, rx: number, rz: number, toes: number, out: number) {
    o[K.lx] = lx;
    o[K.lz] = lz;
    o[K.rx] = rx;
    o[K.rz] = rz;
    o[K.ly] = o[K.ry] = ANKLE_H + BALL_OF_FOOT * Math.sin(Math.max(0, toes) * RAD);
    o[K.lp] = o[K.rp] = toes;
    o[K.lw] = out;
    o[K.rw] = -out;
  }
  private static poles(o: Float64Array, lx: number, ly: number, lz: number, rx: number, ry: number, rz: number) {
    o[K.olx] = lx;
    o[K.oly] = ly;
    o[K.olz] = lz;
    o[K.orx] = rx;
    o[K.ory] = ry;
    o[K.orz] = rz;
  }

  /**
   * Set for the pitch: feet wider than the shoulders and turned out, knees bent over the toes, the trunk hinged at the
   * hips, the glove open low out front and the bare hand by it. As the pitch comes (`alert`) he takes the little prep
   * step of every infielder: in a touch, up off his heels, and down again onto the balls of his feet, lower.
   */
  private ready(o: Float64Array, alert: number) {
    const hop = bump(alert, 0.3, 0.85);
    o[K.py] = lerp(0.87, 0.77, alert) + 0.03 * hop;
    o[K.pz] = lerp(-0.04, -0.09, alert);
    o[K.lean] = lerp(16, 26, alert);
    FielderPoser.feet(o, 0.27 + 0.04 * alert, 0.07 + 0.04 * alert, -0.27 - 0.04 * alert, -0.03 + 0.04 * alert, 9 * alert, 14);
    o[K.ly] += 0.035 * hop;
    o[K.ry] += 0.035 * hop;
    o[K.hlx] = 0.2;
    o[K.hly] = o[K.py] - 0.05;
    o[K.hlz] = 0.44 + 0.03 * alert;
    o[K.hrx] = -0.07;
    o[K.hry] = o[K.py] - 0.01;
    o[K.hrz] = 0.37;
    FielderPoser.poles(o, 0.6, -0.5, -0.3, -0.6, -0.5, -0.3);
    o[K.knee] = 0.35;
  }

  /**
   * A run: the feet in their stride, a little bounce off every step, the hips turning with the legs and the shoulders
   * against them, the arms pumping from the shoulder, elbows bent at a right angle and close to the ribs, the opposite
   * arm to the leg. The faster, the longer the stride, the higher the knees and heels and the more he leans into it.
   */
  private run(o: Float64Array, low: number) {
    const { c } = this;
    const amp = c[C.amp];
    const v = c[C.speed];
    const sprint = smooth(v, 4, 7.4);
    const S = strideOf(v);
    const D = lerp(DUTY.jog, DUTY.sprint, sprint);
    const a = strideFoot(this.stride, S, D, sprint, foot);
    const b = strideFoot(this.stride + 0.5, S, D, sprint, footB);
    const sd = S * D;
    // + when the left leg is ahead
    const legs = clamp((a.z - b.z) / sd, -1, 1);
    const u = this.stride;
    o[K.py] = 0.94 - 0.03 * amp * sprint - 0.022 * amp * Math.cos(4 * Math.PI * (u - D / 2));
    // coming up on a ball on the ground he is already on his way down to it
    o[K.py] -= 0.2 * low;
    o[K.pz] = -0.04 * low;
    o[K.lean] = 3 + amp * lerp(6, 18, smooth(v, 2, 7.4)) + 24 * low;
    o[K.pYaw] = -9 * amp * legs;
    o[K.cYaw] = 7 * amp * legs;
    o[K.roll] = 2.5 * amp * legs;
    o[K.lx] = 0.09;
    o[K.lz] = a.z * amp;
    o[K.ly] = ANKLE_H + (a.y - ANKLE_H) * amp;
    o[K.lp] = a.pitch * amp;
    o[K.lw] = 4;
    o[K.rx] = -0.09;
    o[K.rz] = b.z * amp;
    o[K.ry] = ANKLE_H + (b.y - ANKLE_H) * amp;
    o[K.rp] = b.pitch * amp;
    o[K.rw] = -4;
    const range = amp * lerp(0.6, 1, sprint);
    this.pump(o, K.hlx, 1, -legs * range);
    this.pump(o, K.hrx, -1, legs * range);
    FielderPoser.poles(o, 0.35, -0.25, -1, -0.35, -0.25, -1);
    o[K.knee] = 0.1;
  }
  /**
   * A running arm, `swing` -1 (back, the hand by the hip) .. 1 (through, the hand up at the chest and in a little), its
   * hand from the shoulder along a curve through the middle where the elbow is bent at a right angle.
   */
  private pump(o: Float64Array, at: number, side: number, swing: number) {
    const s2 = swing * swing;
    FielderPoser.fromChest(o, at, side, -0.02 * side - 0.05 * side * swing, -0.31 + 0.17 * swing + 0.04 * s2, 0.17 + 0.25 * swing - 0.02 * s2);
  }

  /**
   * Fielding the ball. A grounder (`low`): over a staggered base, the glove foot well ahead and its knee bent over the
   * toes, the back foot up on its toe with the knee dropped behind it, the hips low and the back flat; the glove out in
   * front of the glove foot, on the ground, and the bare hand over it to trap the ball. His feet are down where he will
   * have the ball: he rides over them as he gathers himself (`leftM`), and up through it into the throw. A fly (`high`):
   * square to it, soft in the knees, the glove up at the eyes and the bare hand beside it for the transfer, and a give as
   * it comes down into the glove.
   */
  private field(o: Float64Array, low: number, high: number, st: FielderPoseState) {
    const absorb = st.glove * bump(reach.y, 1.2, 1.9) * (1 - low);
    const set = 1 - high;
    o[K.py] = lerp(lerp(0.85, 0.47, low), 0.92, high) - 0.04 * absorb;
    o[K.pz] = lerp(-0.07, -0.02, low) * set;
    o[K.px] = clamp(0.3 * reach.x, -0.14, 0.14) * low;
    o[K.lean] = lerp(lerp(20, 47, low), -4, high) + 5 * absorb;
    // a ball off to a side: the trunk turns down to it, across for a backhand
    const side = clamp(Math.atan2(reach.x, Math.max(0.05, reach.z)) / RAD, -75, 60);
    o[K.cYaw] = low * (-14 + 0.55 * side);
    o[K.pYaw] = low * (-10 + 0.25 * side);
    o[K.roll] = -12 * low;
    // the glove foot steps in over the first of it, the back foot stays under him
    const left = Math.min(st.leftM, 0.5) * (st.phase === 'field' ? 1 : 0);
    const down = smooth(st.progress, 0.1, 0.65);
    FielderPoser.feet(o,
      lerp(lerp(0.24, STANCE.lx, low), 0.17, high), lerp(lerp(0.08, STANCE.lz, low), 0.1, high) + left * down,
      lerp(lerp(-0.24, STANCE.rx, low), -0.17, high), lerp(lerp(-0.03, STANCE.rz, low), -0.1, high) + left * 0.6, 0, 8);
    if (left > 0) o[K.ly] += 0.07 * Math.sin(Math.PI * down) * smooth(left, 0, 0.12);
    // up on the toe of the back foot
    o[K.rp] = 34 * low;
    o[K.ry] = ANKLE_H + BALL_OF_FOOT * Math.sin(o[K.rp] * RAD);
    o[K.lw] = 10;
    o[K.rw] = lerp(-10, -34, low);
    o[K.hlx] = 0.2;
    o[K.hly] = o[K.py] + 0.02;
    o[K.hlz] = 0.45;
    // the bare hand: by the glove at the chest, over it on the ground, beside it overhead
    reach2.set(-0.12, 0.02, -0.04).lerp(tmp.set(-0.05, 0.13, -0.03), low).lerp(tmp.set(-0.15, -0.04, -0.02), high).add(reach);
    off.set(-0.08, o[K.py] + 0.02, 0.4).lerp(reach2, 0.9 * st.glove);
    o[K.hrx] = off.x;
    o[K.hry] = off.y;
    o[K.hrz] = off.z;
    FielderPoser.poles(o, 0.6, lerp(-0.5, -0.1, low), -0.35, lerp(-0.6, -0.8, high), lerp(lerp(-0.5, 0, low), 0.25, high), lerp(-0.3, 0.3, high));
    o[K.knee] = lerp(0.3, 0.34, low);
  }

  /**
   * A throw, through `progress` 0 .. THROW_RELEASE (the ball leaves the hand) .. 1. The gather: the hands break at the
   * chest, a crow hop of the back foot, the glove side closed and the glove arm pointed at the target, the hips and
   * shoulders coiled back, the front leg striding at it. Then the front foot plants and braces, the hips open ahead of the
   * shoulders, the elbow leads at the height of the shoulder and the glove tucks into the ribs; the ball goes from over
   * the shoulder. After it the arm comes down across the left thigh, the trunk bows through and the back foot comes off
   * its toe and round. The feet stay where they are planted while the step carries him on (`legM`).
   */
  private throw(o: Float64Array, st: FielderPoseState) {
    const p = st.progress;
    const H = st.legM;
    /** metres the step has carried him by `q` of it */
    const by = (q: number) => H * stepShare(q);
    const went = by(p);
    const hop = bump(p, 0.1, 0.3);
    // he comes up out of his crouch through the gather, not at once: as deep as he had to go for the ball
    const crouch = 1 - smooth(st.tookZ, 0.35, 1.05);
    const rise = 1 - smooth(p, 0.01, 0.25);
    o[K.py] = 0.9 - 0.38 * rise * crouch + 0.035 * hop - 0.07 * smooth(p, 0.26, 0.38) + 0.04 * smooth(p, 0.62, 1);
    o[K.pz] = 0.06 * smooth(p, 0.3, 0.5);
    o[K.lean] = 8 + 34 * rise * crouch - 6 * smooth(p, 0.1, 0.3) + 18 * smooth(p, 0.33, 0.47) + 16 * smooth(p, 0.45, 0.7) - 12 * smooth(p, 0.82, 1);
    o[K.cYaw] = -62 * smooth(p, 0.04, 0.28) + 97 * smooth(p, 0.33, 0.53) - 12 * smooth(p, 0.72, 1);
    o[K.pYaw] = -36 * smooth(p, 0.04, 0.25) + 56 * smooth(p, 0.27, 0.42) - 6 * smooth(p, 0.72, 1);
    o[K.roll] = 8 * smooth(p, 0.1, 0.3) - 20 * smooth(p, 0.33, 0.5) + 12 * smooth(p, 0.6, 1);

    // the front foot: planted, then up and out at the target, planted again
    const stride = smooth(p, 0.12, 0.3);
    o[K.lx] = lerp(STANCE.lx, 0.05, stride);
    o[K.lz] = p < 0.12 ? STANCE.lz - went : p < 0.3 ? lerp(STANCE.lz - by(0.12), 0.55, stride) : 0.55 - (went - by(0.3));
    o[K.ly] = ANKLE_H + 0.1 * Math.sin(Math.PI * stride);
    o[K.lp] = 10 * Math.sin(Math.PI * stride);
    o[K.lw] = lerp(14, 8, stride);
    // the back foot: hops in behind, turned across the line, pivots on its toe as the hips open, comes off it and round
    const hopIn = smooth(p, 0.1, 0.24);
    const after = smooth(p, 0.47, 0.92);
    const landAt = 0.55 - (by(0.92) - by(0.3)) - 0.05;
    const pivot = 25 * smooth(p, 0.36, 0.47);
    o[K.rx] = lerp(lerp(STANCE.rx, -0.14, hopIn), -0.2, after);
    if (p < 0.47) {
      o[K.rz] = p < 0.1 ? STANCE.rz - went : p < 0.24 ? lerp(STANCE.rz - by(0.1), -0.18, hopIn) : -0.18 - (went - by(0.24));
      o[K.ry] = ANKLE_H + 0.07 * Math.sin(Math.PI * hopIn) + BALL_OF_FOOT * Math.sin(pivot * RAD);
      o[K.rp] = pivot;
    } else {
      const from = -0.18 - (by(0.47) - by(0.24));
      o[K.rz] = p < 0.92 ? lerp(from, landAt, after) : landAt - (went - by(0.92));
      const trail = lerp(pivot, 0, smooth(p, 0.75, 0.95)) + 25 * bump(p, 0.47, 0.8);
      o[K.ry] = ANKLE_H + 0.2 * bump(p, 0.5, 0.92) + BALL_OF_FOOT * Math.sin(Math.max(0, trail) * RAD) * (1 - smooth(p, 0.85, 0.95));
      o[K.rp] = trail;
    }
    o[K.rw] = -70 * hopIn * (1 - after) - 12 * after;

    // the throwing hand: with the glove at the chest, then the ball has it (the hand follows the ball to the release),
    // then down across the body
    if (p < THROW_RELEASE) {
      // the same swing as the ball's, for as long as the hand is not on it yet
      off.set(-0.04, 1.14, 0.32).lerp(tmp.set(-0.05, 0.1, -0.03).add(reach), 0.95 * st.glove).lerp(tmp.set(-0.3, 0.88, 0.04), smooth(p, 0.18, 0.25)).lerp(tmp.set(-0.42, 1.1, -0.42), smooth(p, 0.23, 0.31))
        .lerp(tmp.set(-0.34, 1.72, -0.4), smooth(p, 0.29, 0.39)).lerp(tmp.set(-0.3, 1.85, 0.25), smooth(p, 0.38, THROW_RELEASE));
    } else {
      // out long ahead of the shoulder, then down across to the outside of the left thigh, from where the ball left: the
      // way round the shoulder, at the length of the arm, so that it never folds up on the way
      const f = 1 - (1 - clamp((p - THROW_RELEASE) / (0.85 - THROW_RELEASE), 0, 1)) ** 2.2;
      const f1 = 1 - f;
      const sh = FielderPoser.chestPoint(o, -1, 0, 0, 0, aim3);
      const a0 = aim2.set(-0.3, 1.85, 0.25).sub(sh);
      const a1 = FielderPoser.chestPoint(o, -1, -0.04, -0.2, 0.56, reach2).sub(sh);
      const a2 = FielderPoser.chestPoint(o, -1, 0.3, -0.46, 0.22, pole).sub(sh);
      const len = f1 * f1 * a0.length() + 2 * f * f1 * a1.length() + f * f * a2.length();
      off.copy(a0).multiplyScalar(f1 * f1).addScaledVector(a1, 2 * f * f1).addScaledVector(a2, f * f).setLength(len)
        .lerp(FielderPoser.chestPoint(o, -1, 0.18, -0.48, 0.24, reach2).sub(sh), 0.6 * smooth(p, 0.85, 1)).add(sh);
    }
    o[K.hrx] = off.x;
    o[K.hry] = off.y;
    o[K.hrz] = off.z;
    // the glove: at the chest, out at the target, tucked in to the ribs
    FielderPoser.fromChest(o, K.hlx, 0, 0.2, 0.16, 0.16);
    const point = smooth(p, 0.2, 0.34) * (1 - smooth(p, 0.38, 0.5));
    off.set(0.06, 1.16, 0.34).lerp(tmp.set(0.12, 1.42, 0.6), smooth(p, 0.2, 0.34));
    const tucked = smooth(p, 0.38, 0.5);
    o[K.hlx] = lerp(off.x, o[K.hlx], tucked);
    o[K.hly] = lerp(off.y, o[K.hly], tucked);
    o[K.hlz] = lerp(off.z, o[K.hlz], tucked);
    // the elbows: the throwing one out and up behind, then high and leading, never under the shoulder
    // (where it is wanted, from the shoulder in the frame of the chest: square to where the hand goes, so never in line)
    pole.set(-0.5, -0.8, 0).lerp(tmp.set(-0.8, -0.2, -0.5), smooth(p, 0.17, 0.24)).lerp(tmp.set(-0.6, 0.75, -0.2), smooth(p, 0.25, 0.31))
      .lerp(tmp.set(-1, 0.25, -0.2), smooth(p, 0.33, 0.39)).lerp(tmp.set(-0.8, 0.4, 0.4), smooth(p, 0.38, 0.44))
      .lerp(tmp.set(-0.6, 0.5, 0.3), smooth(p, 0.5, 0.72));
    FielderPoser.poles(o, 0.5, lerp(-0.6, -0.4, point), -0.25, pole.x, pole.y, pole.z);
    o[K.oly] = lerp(o[K.oly], -0.85, tucked);
    o[K.knee] = 0.3;
  }

  /**
   * On a bag for a throw: square to the thrower, knees bent, the glove up at the chest for a target. As the ball comes
   * he stretches for it: the foot on the bag stays, on its toe, the glove foot strides out at the ball, the hips drop
   * and the trunk goes out over the knee, the glove arm long to the ball and the bare arm back to balance; he comes back
   * up as the ball comes in to the chest.
   */
  private cover(o: Float64Array, st: FielderPoseState) {
    const out = Math.hypot(reach.x, reach.z);
    const s = st.glove * smooth(out, 0.3, 0.55);
    const dx = out > 1e-6 ? reach.x / out : 0;
    const dz = out > 1e-6 ? Math.max(0.3, reach.z / out) : 1;
    const n = Math.hypot(dx, dz);
    const bagX = -0.12;
    const bagZ = -0.3;
    o[K.px] = 0.16 * s * (dx / n);
    o[K.py] = lerp(0.86, 0.74, s);
    o[K.pz] = lerp(-0.03, 0.16 * (dz / n), s);
    o[K.lean] = lerp(14, 30, s);
    o[K.cYaw] = -12 * s;
    o[K.roll] = -5 * s;
    FielderPoser.feet(o, lerp(0.22, bagX + 0.98 * (dx / n) + 0.12, s), lerp(0.1, bagZ + 0.98 * (dz / n), s), lerp(-0.16, bagX, s), lerp(-0.18, bagZ, s), 0, 12);
    o[K.rp] = 18 * s;
    o[K.ry] = ANKLE_H + BALL_OF_FOOT * Math.sin(o[K.rp] * RAD);
    o[K.hlx] = 0.12;
    o[K.hly] = 1.13;
    o[K.hlz] = 0.43;
    o[K.hrx] = lerp(-0.08, -0.32, s);
    o[K.hry] = lerp(1.05, 0.98, s);
    o[K.hrz] = lerp(0.38, -0.12, s);
    FielderPoser.poles(o, 0.4, -0.8, -0.2, -0.4, -0.8, -0.3);
    o[K.knee] = lerp(0.3, 0.4, s);
  }

  /** Nothing to do but watch: up, easy in the knees, the hands loose, the shoulders turning after the eyes. */
  private watch(o: Float64Array) {
    o[K.py] = 0.92;
    o[K.pz] = -0.02;
    o[K.lean] = 7;
    FielderPoser.feet(o, 0.19, 0.05, -0.19, -0.04, 0, 10);
    o[K.hlx] = 0.23;
    o[K.hly] = 0.95;
    o[K.hlz] = 0.2;
    o[K.hrx] = -0.22;
    o[K.hry] = 0.9;
    o[K.hrz] = 0.14;
    FielderPoser.poles(o, 0.6, -0.5, -0.3, -0.6, -0.5, -0.3);
    o[K.knee] = 0.25;
  }

  private leg(side: 'L' | 'R', x: number, y: number, z: number, toes: number, out: number, knee: number) {
    const j = this.joints;
    const hip = j[`hip${side}`];
    const s = side === 'L' ? 1 : -1;
    reach2.set(x, y, z);
    // the knee goes the way the toes point, and out over them in a squat
    const yaw = out * RAD;
    pole.set(Math.sin(yaw) + s * knee, 0.15, Math.cos(yaw)).add(hip);
    solveTwoBone(hip, reach2, pole, SEG.thigh, SEG.shin, j[`knee${side}`], j[`ankle${side}`]);
    j[`foot${side}Q`].setFromEuler(euler.set(toes * RAD, yaw, 0, 'YXZ'));
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// On the field
// ---------------------------------------------------------------------------------------------------------------------

/**
 * They are never seen as close as the pitcher: fewer sides to every shape, and smaller sheets. On a phone the lens of a
 * play brings them to about 80 CSS px to the metre at the most, where their outline is still true to half a pixel.
 */
export const FIELDER_DETAIL = 0.5;
const FIELDER_SHEET = 512;

const Y= new THREE.Vector3(0, 1, 0);
const SHADOW_Y = 0.02;

/** The ring where a fly comes down: its radius when the ball is hit, and when it lands (m); its rim (m). */
const RING = { from: 5, to: 1.5, rim: 1 } as const;

export interface FieldersFrame {
  /** null between two plays: everybody goes back to his place */
  play: FieldingPlay | null;
  /** seconds off the bat, on the clock of the play */
  t: number;
  /** what they watch: the ball, or the plate (scene frame) */
  look: THREE.Vector3;
  /** 0 at ease .. 1 on their toes for the pitch */
  alert: number;
  dt: number;
  time: number;
  /** 0 keeps still between plays */
  breath: number;
  /** metres per CSS px, for one metre of distance */
  px: number;
}

export class FieldersRig {
  readonly root = new THREE.Group();
  readonly states: readonly FielderPoseState[] = FIELDER_IDS.map(() => createFielderState());
  readonly posers: readonly FielderPoser[] = FIELDER_IDS.map(() => new FielderPoser());
  readonly ring = new THREE.Group();
  private readonly body = new PlayerBody({
    team: ROAD, build: FIELD_BUILD, hands: 'glove', count: FIELDER_IDS.length, detail: FIELDER_DETAIL, sheet: FIELDER_SHEET, roster: true,
  });
  private readonly shadows: THREE.InstancedMesh;
  private readonly ringMat: THREE.ShaderMaterial;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  /** the way back between two plays: where from, how far, how long it takes and how long he has been at it (s) */
  private readonly backFrom = new Float64Array(2 * FIELDER_IDS.length);
  private readonly backM = new Float64Array(FIELDER_IDS.length);
  private readonly backS = new Float64Array(FIELDER_IDS.length);
  private readonly backT = new Float64Array(FIELDER_IDS.length);
  private last: FieldingPlay | null = null;

  constructor() {
    this.root.add(this.body.cloth, this.body.gear);
    this.shadows = new THREE.InstancedMesh(
      new THREE.CircleGeometry(1, 20).rotateX(-Math.PI / 2),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        vertexShader: 'varying vec2 vP; void main(){ vP = position.xz; gl_Position = projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.); }',
        fragmentShader: 'varying vec2 vP; void main(){ float r = length(vP); gl_FragColor = vec4(0.,0.,0., .6*exp(-r*r*3.)*(1.-smoothstep(.8,1.,r))); }',
      }),
      FIELDER_IDS.length,
    );
    this.shadows.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // they are all over the field: there is nothing to cull
    this.shadows.frustumCulled = false;
    this.shadows.renderOrder = -5;
    this.geometries.push(this.shadows.geometry);
    this.materials.push(this.shadows.material as THREE.Material);
    this.root.add(this.shadows);

    // the ring on the grass, and a low rim of light on it: from behind the plate the grass is seen almost edge on
    this.ringMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { uA: { value: 0 }, uK: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec3 vP; varying vec3 vN; varying vec3 vView;
        void main(){
          vP = position;
          vec4 mv = modelViewMatrix * vec4(position, 1.);
          vN = normalMatrix * normal;
          vView = -mv.xyz;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vP; varying vec3 vN; varying vec3 vView; uniform float uA, uK;
        void main(){
          float r = length(vP.xz);
          // the outer ring, a thinner one inside it, and the bullseye: it tightens and fills in as the ball comes down
          float edge = smoothstep(.74, .8, r) * (1. - smoothstep(.95, .99, r));
          float inner = (smoothstep(.43, .47, r) * (1. - smoothstep(.51, .55, r))) * (.45 + .55 * uK);
          float bull = 1. - smoothstep(mix(.16, .1, uK), mix(.2, .13, uK), r);
          float disc = .14 * (1. - smoothstep(.9, 1., r));
          // the wall of light: soft where it turns away from the eye (no hard left and right edges), fading in off
          // the grass and out toward its top, like a hologram standing on the turf
          float facing = pow(abs(dot(normalize(vN), normalize(vView))), 1.2);
          float rim = facing * smoothstep(0., .06, vP.y) * pow(max(0., 1. - vP.y), 2.2);
          float a = vP.y > .001 ? rim * .9 : max(max(edge, inner), max(disc, bull * (.5 + .45 * uK)));
          // white, to gold as the ball comes down
          vec3 c = mix(vec3(.95, .95, .9), vec3(1., .74, .2), uK);
          gl_FragColor = vec4(c, a * uA);
        }`,
    });
    this.materials.push(this.ringMat);
    const disc = new THREE.CircleGeometry(1, 48).rotateX(-Math.PI / 2);
    const rim = new THREE.CylinderGeometry(1, 1, 1, 48, 1, true).translate(0, 0.5, 0);
    this.geometries.push(disc, rim);
    this.ring.add(new THREE.Mesh(disc, this.ringMat), new THREE.Mesh(rim, this.ringMat));
    this.ring.children.forEach((m) => (m.renderOrder = -4));
    this.ring.visible = false;

    this.root.add(this.ring);

    FIELDER_IDS.forEach((id, i) => {
      const st = this.states[i];
      const home = FIELDER_HOME[id];
      st.pos[0] = home[0];
      st.pos[1] = home[1];
      st.yawRad = Math.atan2(-home[0], -home[1]);
    });
  }

  update(f: FieldersFrame) {
    const { play, t } = f;
    if (play !== this.last) {
      if (play) {
        if (play.landingSpot) this.ring.position.set(play.landingSpot[0], 0.04, -play.landingSpot[1]);
      } else {
        // he is back in time for the next pitch, however far he ran
        FIELDER_IDS.forEach((id, i) => {
          const { pos } = this.states[i];
          const d = Math.hypot(pos[0] - FIELDER_HOME[id][0], pos[1] - FIELDER_HOME[id][1]);
          this.backFrom[2 * i] = pos[0];
          this.backFrom[2 * i + 1] = pos[1];
          this.backM[i] = d;
          // a jog that gets up to speed and pulls up, back in time for the next pitch however far he ran
          this.backS[i] = d < 0.05 ? 0 : clamp((1.6 * d) / BACK_MS, 0.45, BACK_S);
          this.backT[i] = 0;
        });
      }
      this.last = play;
    }
    for (let i = 0; i < FIELDER_IDS.length; i++) {
      const st = this.states[i];
      if (play) fielderStateAt(play, FIELDER_IDS[i], t, st);
      else this.goBack(i, f.dt);
      this.put(i, st, this.posers[i].pose(st, f.look, f.alert, f.dt, f.time, f.breath));
    }
    this.shadows.instanceMatrix.needsUpdate = true;

    const ring = play?.landingSpot
      ? smooth(t, 0.1, 0.45) * (1 - smooth(t, play.landingT, play.landingT + 0.45)) : 0;
    this.ring.visible = ring > 0.005;
    if (play && this.ring.visible) {
      const k = clamp(t / play.landingT, 0, 1);
      const r = lerp(RING.from, RING.to, k);
      this.ring.scale.set(r, RING.rim, r);
      this.ringMat.uniforms.uA.value = 0.9 * ring;
      this.ringMat.uniforms.uK.value = smooth(k, 0.35, 0.95);
    }
  }

  /**
   * One step of the way back to his place: he gets going, jogs, pulls up on the spot and turns round to face the plate.
   * A man a few steps away does not turn his back on the plate for them: he shuffles back facing it.
   */
  private goBack(i: number, dt: number) {
    const st = this.states[i];
    const home = FIELDER_HOME[FIELDER_IDS[i]];
    const fx = this.backFrom[2 * i];
    const fy = this.backFrom[2 * i + 1];
    const D = this.backM[i];
    const T = this.backS[i];
    this.backT[i] += dt;
    const u = T > 0 ? clamp(this.backT[i] / T, 0, 1) : 1;
    // smootherstep: at rest at both ends, and no jerk into or out of it
    const e = u * u * u * (u * (6 * u - 15) + 10);
    const pace = T > 0 ? (D * 30 * u * u * (1 - u) * (1 - u)) / T : 0;
    const was0 = st.pos[0];
    const was1 = st.pos[1];
    st.pos[0] = fx + (home[0] - fx) * e;
    st.pos[1] = fy + (home[1] - fy) * e;
    const running = u < 1;
    st.phase = running ? 'run' : 'ready';
    st.speed = running ? Math.min(pace, BACK_STRIDE_MS) : 0;
    // the feet do not have to keep up when he is far away
    st.runM += Math.min(Math.hypot(st.pos[0] - was0, st.pos[1] - was1), BACK_STRIDE_MS * dt);
    st.progress = 1;
    st.glove = st.hand = st.lift = st.legM = st.leftM = 0;
    const plate = Math.atan2(-home[0], -home[1]);
    const travel = Math.atan2(home[0] - fx, home[1] - fy);
    const yaw = D > 2.5 ? travel + wrap(plate - travel) * smooth(u, 0.72, 1) : plate;
    st.yawRad += wrap(yaw - st.yawRad) * (1 - Math.exp(-dt * 10));
  }

  /** Writes one body into the instances. */
  private put(f: number, st: FielderPoseState, j: PitcherJoints) {
    q.setFromAxisAngle(Y, Math.PI - st.yawRad);
    this.body.place(f, part.compose(v.set(st.pos[0], st.lift, -st.pos[1]), q, ONE));
    this.body.pose(f, j);
    // smaller while he is off the ground
    part.makeScale(0.7 - 0.2 * Math.min(1, st.lift), 1, 0.7 - 0.2 * Math.min(1, st.lift));
    part.setPosition(st.pos[0], SHADOW_Y, -st.pos[1]);
    part.toArray(this.shadows.instanceMatrix.array, f * 16);
  }

  dispose() {
    this.body.dispose();
    this.shadows.dispose();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
  }
}

const q = new THREE.Quaternion();
const v = new THREE.Vector3();
const ONE = new THREE.Vector3(1, 1, 1);
const part = new THREE.Matrix4();
