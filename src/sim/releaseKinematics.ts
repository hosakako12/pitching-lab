import * as THREE from 'three';
import { BALL_RADIUS_M } from './physics';
import {
  activePress, resolveGripStyle, resolveSeam, type GripStyleId, type PitchSimulationResult, type SeamGripId, type SeamOrientationId,
} from './pitchModel';
import { clamp } from './rng';

export type FingerId = 'thumb' | 'index' | 'middle' | 'ring' | 'pinky';

export interface FingerMeta {
  id: FingerId;
  nameJa: string;
  shortJa: string;
  color: string;
}

export const FINGER_META: Record<FingerId, FingerMeta> = {
  thumb: { id: 'thumb', nameJa: '親指', shortJa: '親', color: '#22c55e' },
  index: { id: 'index', nameJa: '人差し指', shortJa: '人', color: '#38bdf8' },
  middle: { id: 'middle', nameJa: '中指', shortJa: '中', color: '#fb923c' },
  ring: { id: 'ring', nameJa: '薬指', shortJa: '薬', color: '#a855f7' },
  pinky: { id: 'pinky', nameJa: '小指', shortJa: '小', color: '#94a3b8' },
};

export const FINGER_ORDER: FingerId[] = ['thumb', 'index', 'middle', 'ring', 'pinky'];

interface GripReleaseSpec {
  /** Base release times in ms (0 = last finger to leave ball) */
  tOff: Record<FingerId, number>;
  /** Impulse weights used in torque decomposition M = sum w_i (I - n_i n_i^T) */
  weights: Record<FingerId, number>;
  /** Contact spherical angles (azDeg, elDeg) on the ball in Pitcher-View Right-Hand frame (+X=right, +Y=up, +Z=back/pitcher) */
  contacts: Record<FingerId, { azDeg: number; elDeg: number }>;
  /** Finger curl posture offsets when gripping (mcpFlex, pipFlex, dipFlex, splayDeg) */
  splayDeg: Record<FingerId, number>;
}

/**
 * Per-grip release timing, contact locations on the ball surface, and impulse weights.
 * In Pitcher-View Right-Hand coordinates around ball center:
 *   +X = pitcher's right (pinky/outside for RHP)
 *   +Y = up (toward fingertips)
 *   +Z = back (toward pitcher / palm back-side); -Z = forward (toward home plate)
 * Spherical mapping on the pitcher-facing hemisphere:
 *   n(az, el) = (cos el * sin az, sin el, cos el * cos az)
 *   az = 0 -> straight back (+Z); az > 0 -> outside/pinky (+X); az < 0 -> inside/thumb (-X)
 *   el > 0 -> upper hemisphere (+Y); el < 0 -> lower hemisphere (-Y)
 */
const SEAM_SPECS: Record<SeamOrientationId, GripReleaseSpec> = {
  four: {
    tOff: { thumb: -1.1, index: -0.6, middle: 0.0, ring: -2.2, pinky: -2.8 },
    weights: { thumb: 0.28, index: 0.85, middle: 1.0, ring: 0.0, pinky: 0.0 },
    contacts: {
      thumb: { azDeg: -14, elDeg: -56 },
      index: { azDeg: -14, elDeg: 24 },
      middle: { azDeg: 14, elDeg: 28 },
      ring: { azDeg: 48, elDeg: -12 },
      pinky: { azDeg: 68, elDeg: -34 },
    },
    splayDeg: { thumb: 0, index: -6, middle: 6, ring: 14, pinky: 20 },
  },
  two: {
    tOff: { thumb: -1.1, index: 0.0, middle: -0.5, ring: -2.2, pinky: -2.8 },
    weights: { thumb: 0.28, index: 1.0, middle: 0.78, ring: 0.0, pinky: 0.0 },
    contacts: {
      thumb: { azDeg: -12, elDeg: -56 },
      index: { azDeg: -10, elDeg: 24 },
      middle: { azDeg: 11, elDeg: 26 },
      ring: { azDeg: 46, elDeg: -12 },
      pinky: { azDeg: 66, elDeg: -34 },
    },
    splayDeg: { thumb: 0, index: -3, middle: 3, ring: 12, pinky: 18 },
  },
  index: {
    tOff: { thumb: -1.1, index: 0.0, middle: -0.6, ring: -2.2, pinky: -2.8 },
    weights: { thumb: 0.28, index: 1.0, middle: 0.58, ring: 0.0, pinky: 0.0 },
    contacts: {
      thumb: { azDeg: -10, elDeg: -56 },
      index: { azDeg: -12, elDeg: 26 },
      middle: { azDeg: 14, elDeg: 22 },
      ring: { azDeg: 48, elDeg: -14 },
      pinky: { azDeg: 68, elDeg: -34 },
    },
    splayDeg: { thumb: 0, index: -4, middle: 6, ring: 14, pinky: 20 },
  },
  slider: {
    tOff: { thumb: -1.1, index: -0.6, middle: 0.0, ring: -2.1, pinky: -2.8 },
    weights: { thumb: 0.32, index: 0.48, middle: 1.0, ring: 0.0, pinky: 0.0 },
    contacts: {
      thumb: { azDeg: -18, elDeg: -54 },
      index: { azDeg: 6, elDeg: 24 },
      middle: { azDeg: 28, elDeg: 26 },
      ring: { azDeg: 56, elDeg: -8 },
      pinky: { azDeg: 72, elDeg: -30 },
    },
    splayDeg: { thumb: 0, index: -2, middle: 8, ring: 15, pinky: 20 },
  },
  middle: {
    tOff: { thumb: -1.1, index: -0.6, middle: 0.0, ring: -2.0, pinky: -2.6 },
    weights: { thumb: 0.34, index: 0.32, middle: 1.0, ring: 0.0, pinky: 0.0 },
    contacts: {
      thumb: { azDeg: -22, elDeg: -52 },
      index: { azDeg: 10, elDeg: 22 },
      middle: { azDeg: 34, elDeg: 24 },
      ring: { azDeg: 60, elDeg: -8 },
      pinky: { azDeg: 75, elDeg: -28 },
    },
    splayDeg: { thumb: 0, index: 0, middle: 10, ring: 16, pinky: 22 },
  },
};

/** Grips whose fingers sit elsewhere on the ball: the same for every seam placement (only the ball turns). */
const STYLE_SPECS: Record<'split' | 'circle' | 'threeFinger', GripReleaseSpec> = {
  split: {
    tOff: { thumb: -1.1, index: -0.1, middle: 0.0, ring: -2.1, pinky: -2.7 },
    weights: { thumb: 0.36, index: 0.80, middle: 0.80, ring: 0.0, pinky: 0.0 },
    contacts: {
      thumb: { azDeg: -6, elDeg: -58 },
      index: { azDeg: -42, elDeg: 20 },
      middle: { azDeg: 42, elDeg: 20 },
      ring: { azDeg: 64, elDeg: -12 },
      pinky: { azDeg: 78, elDeg: -32 },
    },
    splayDeg: { thumb: 0, index: -24, middle: 24, ring: 22, pinky: 24 },
  },
  circle: {
    tOff: { thumb: -1.1, index: -0.9, middle: -0.5, ring: 0.0, pinky: -1.4 },
    weights: { thumb: 0.28, index: 0.22, middle: 0.78, ring: 1.0, pinky: 0.0 },
    contacts: {
      thumb: { azDeg: -34, elDeg: -44 },
      index: { azDeg: -44, elDeg: 4 },
      middle: { azDeg: -4, elDeg: 28 },
      ring: { azDeg: 24, elDeg: 22 },
      pinky: { azDeg: 58, elDeg: -14 },
    },
    splayDeg: { thumb: 6, index: -22, middle: -4, ring: 6, pinky: 16 },
  },
  threeFinger: {
    tOff: { thumb: -1.1, index: -0.8, middle: 0.0, ring: -0.5, pinky: -1.8 },
    weights: { thumb: 0.32, index: 0.68, middle: 1.0, ring: 0.72, pinky: 0.0 },
    contacts: {
      thumb: { azDeg: -10, elDeg: -56 },
      index: { azDeg: -38, elDeg: 22 },
      middle: { azDeg: 0, elDeg: 30 },
      ring: { azDeg: 38, elDeg: 22 },
      pinky: { azDeg: 70, elDeg: -14 },
    },
    splayDeg: { thumb: 0, index: -16, middle: 0, ring: 12, pinky: 20 },
  },
};

const specCache = new Map<string, GripReleaseSpec>();
/** Release timing, contacts and load of a grip style on a seam placement. */
export function gripReleaseSpec(seamId: SeamGripId, style: GripStyleId = resolveGripStyle({ seam: seamId })): GripReleaseSpec {
  if (style === 'split' || style === 'circle' || style === 'threeFinger') return STYLE_SPECS[style];
  const seam = resolveSeam(seamId);
  const base = SEAM_SPECS[seam];
  if (style === 'standard') return base;
  const key = `${style}/${seam}`;
  const hit = specCache.get(key);
  if (hit) return hit;
  const { index, middle } = base.contacts;
  const shift = (d: number) => ({
    ...base.contacts,
    index: { ...index, elDeg: index.elDeg + d },
    middle: { ...middle, elDeg: middle.elDeg + d },
  });
  const spec: GripReleaseSpec =
    style === 'shallow' ? { ...base, contacts: shift(-4) }
      : style === 'deep' ? { ...base, contacts: shift(6) }
        // the folded index finger only steadies the ball and gets out of the way: the middle finger does the ripping
        : {
            ...base,
            tOff: { ...base.tOff, index: -1.2, middle: 0 },
            weights: { ...base.weights, thumb: 0.36, index: 0.26, middle: 1 },
            contacts: { ...base.contacts, index: { azDeg: index.azDeg - 4, elDeg: index.elDeg - 12 } },
          };
  specCache.set(key, spec);
  return spec;
}

export interface FingerReleaseInfo {
  id: FingerId;
  nameJa: string;
  shortJa: string;
  color: string;
  releaseMs: number;       // <= 0, last finger is strictly 0.0
  isLast: boolean;
  weight: number;
  inContact: boolean;
  justReleased: boolean;   // within [releaseMs, releaseMs + 1.2ms] for visual flash
  pressure: number;        // 0..1 normalized contact pressure at tMs
  /** Unit normal from ball center to contact point in scene space */
  contactNormal: THREE.Vector3;
  /** Exact 3D contact point on ball surface in scene space (ball centered at origin when t<=0) */
  contactPoint: THREE.Vector3;
  /** Fingertip tangential friction pull vector F_i (sum n_i x F_i === axisScene!) */
  pullForce: THREE.Vector3;
  /** Finger curl angles (radians) for driving articulated hand mesh */
  curl: { mcp: number; pip: number; dip: number; splay: number };
}

export interface ReleaseFrame {
  tMs: number;
  /** Wrist flexion in deg (negative = extension/layback, positive = flexion/snap) */
  wristFlexDeg: number;
  /** Forearm pronation/supination in deg (positive = supinated/cutting, negative = pronated) */
  forearmSupinationDeg: number;
  /** Wrist ulnar/radial tilt in deg */
  wristTiltDeg: number;
  /** Arm slot roll angle in deg (0 = overhand vertical, 90 = sidearm) */
  armRollDeg: number;
  /** Ball offset relative to hand release origin (m) — camera tracks ball, so hand pulls back after t>0! */
  ballPos: THREE.Vector3;
  /** Hand root offset relative to tracked ball (m) */
  handOffset: THREE.Vector3;
  /** Instantaneous spin angle (rad) accumulated up to tMs */
  spinAngleRad: number;
  /** Instantaneous angular speed ratio 0..1 */
  omegaFrac: number;
  /** Unit spin axis in Pitcher-View scene coordinates (+X=right, +Y=up, -Z=toward plate) */
  axisScene: THREE.Vector3;
  /** Fingers ordered from earliest release to LAST release (0.0ms) */
  releaseSequence: FingerReleaseInfo[];
  /** Lookup map of all 5 fingers */
  fingers: Record<FingerId, FingerReleaseInfo>;
  /** Last releasing finger */
  lastFinger: FingerReleaseInfo;
  /** Causal 1-line Japanese explanation of finger order + pull direction -> spin -> break */
  explanationJa: string;
  /** SSW supplemental note when seams add extra break */
  sswNoteJa: string | null;
}

const RAD = Math.PI / 180;

/**
 * Monotone piecewise cubic Hermite interpolation for smooth biomechanical joint curves.
 */
function evalCurve(keys: Array<[number, number]>, x: number): number {
  if (x <= keys[0][0]) return keys[0][1];
  if (x >= keys[keys.length - 1][0]) return keys[keys.length - 1][1];
  for (let i = 0; i < keys.length - 1; i++) {
    const [x0, y0] = keys[i];
    const [x1, y1] = keys[i + 1];
    if (x >= x0 && x <= x1) {
      const u = (x - x0) / (x1 - x0);
      const s = u * u * (3 - 2 * u);
      return y0 + (y1 - y0) * s;
    }
  }
  return keys[keys.length - 1][1];
}

const WRIST_FLEX_KEYS: Array<[number, number]> = [
  [-12, -34],
  [-6, -20],
  [0, -4],
  [6, 12],
  [15, 26],
];

const PRONATE_DELTA_KEYS: Array<[number, number]> = [
  [-12, -8],
  [-6, -5],
  [0, 0],
  [6, 10],
  [15, 28],
];

const ULNAR_DELTA_KEYS: Array<[number, number]> = [
  [-12, -4],
  [-6, -2],
  [0, 0],
  [6, 4],
  [15, 8],
];

/**
 * Opus 5.6 exact torque-consistent fingertip friction force solver:
 *   M = sum w_i (I - n_i n_i^T)
 *   u = M^{-1} * axisUnit
 *   F_i = w_i * (u x n_i)
 * Guarantees: sum (n_i x F_i) === axisUnit to machine precision (< 0.001 deg)!
 */
export function solveFingerForces(
  axisUnit: THREE.Vector3,
  contacts: Array<{ n: THREE.Vector3; w: number }>,
): THREE.Vector3[] {
  const e = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const { n, w } of contacts) {
    if (w <= 1e-6) continue;
    const v = [n.x, n.y, n.z];
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        e[i * 3 + j] += w * ((i === j ? 1 : 0) - v[i] * v[j]);
      }
    }
  }

  const M = new THREE.Matrix3().set(e[0], e[1], e[2], e[3], e[4], e[5], e[6], e[7], e[8]);
  const det = M.determinant();
  if (Math.abs(det) < 1e-7) {
    // Degenerate fallback: direct tangential projection
    return contacts.map(({ n, w }) => axisUnit.clone().cross(n).multiplyScalar(w));
  }
  const u = axisUnit.clone().applyMatrix3(M.invert());
  return contacts.map(({ n, w }) => (w > 1e-6 ? u.clone().cross(n).multiplyScalar(w) : new THREE.Vector3()));
}

function sphericalToNormal(azDeg: number, elDeg: number): THREE.Vector3 {
  const az = azDeg * RAD;
  const el = elDeg * RAD;
  return new THREE.Vector3(
    Math.cos(el) * Math.sin(az),
    Math.sin(el),
    Math.cos(el) * Math.cos(az),
  ).normalize();
}

/**
 * Describe pull vector direction in plain Japanese (Pitcher's POV: +X=右/外, +Y=上, -Z=前/ホーム方向).
 */
function describePullDirectionJa(f: THREE.Vector3, lefty: boolean): string {
  const x = lefty ? -f.x : f.x; // arm-side positive
  const y = f.y;
  const dirs: string[] = [];
  if (y < -0.25) dirs.push('下');
  else if (y > 0.25) dirs.push('上');
  if (x < -0.22) dirs.push(lefty ? '右（外）' : '左（外）');
  else if (x > 0.22) dirs.push(lefty ? '左（内）' : '右（内）');
  if (dirs.length === 0) {
    return f.z < 0 ? '前方へ押し出す' : '真後ろを切る';
  }
  return `${dirs.join('・')}方向へ擦り切る`;
}

const LEADING: [FingerId, FingerId] = ['index', 'middle'];
const LEADING_CIRCLE: [FingerId, FingerId] = ['middle', 'ring'];
/** The two fingers that share the load of a grip, thumb side first; null when only one of them can press. */
export const pressPair = (style: GripStyleId): [FingerId, FingerId] | null =>
  style === 'spike' ? null : style === 'circle' ? LEADING_CIRCLE : LEADING;

/** What finger pressure makes of a finger's share: an even 50:50 pair goes to 70:30 at either end. */
export function pressShare(id: FingerId, style: GripStyleId, press: number): number {
  const pair = press ? pressPair(style) : null;
  return pair?.[0] === id ? 1 - 0.4 * press : pair?.[1] === id ? 1 + 0.4 * press : 1;
}

/** How far ahead of the decisive finger (ms) the thumb and the partner fingers may let go. */
const THUMB_WINDOW: [number, number] = [-1.1, -0.9];
const PARTNER_WINDOW: [number, number] = [-0.5, -0.3];
/** A spiked index finger is already lifting while the middle finger still rips. */
const SPIKE_LIFT = -0.8;

const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
/**
 * How much of a topspin release this pitch is (0 = fastball ... 1 = curveball), from the twist of the hand.
 * A fastball is ripped down behind the ball, a slider/sweeper cuts around its outer side, and a curveball pulls
 * down over its top and far side.
 */
export const topspinShare = (psi: number) => smooth(96, 129, psi);
/** Side-cut share (cutter / gyro slider / sweeper): peaks around the outer-edge slice before turning over the top. */
export const sideCutShare = (psi: number) => smooth(42, 88, psi) * (1 - topspinShare(psi));
/** Pronated release share (changeup / sinker / splitter): turning the thumb down and palm out through release. */
export const pronationShare = (psi: number) => smooth(0, -24, psi);
/** Forearm rotation at release (deg): pronated fade, side-cut slice, and full karate-chop over a curveball. */
export const releaseSupination = (psi: number) =>
  (psi < 0 ? clamp(psi * 0.85, -34, 0) : clamp(psi * 0.54, 0, 74)) + 37 * topspinShare(psi);
/** Arm angles at release (deg): [fastball, curveball]. The curveball's wrist has come over the top of the ball. */
export const RELEASE_FLEX = [-18, 10] as const;
export const RELEASE_FOREARM = [6, 18] as const;
/** How far (deg) the fingers of a curveball reach further over the crown of the ball. */
export const CROWN_WRAP = 6;

const round1 = (x: number) => Math.round(x * 10) / 10;

/**
 * Release time of each finger (ms, 0 = the ball is free).
 * On 1000 fps footage the hand lets go inside two frames: thumb, partner finger, decisive finger.
 * Pronation keeps the index finger on a touch longer, supination the middle finger.
 */
export function fingerReleaseTimes(
  seam: SeamGripId, pronationAmt: number, style: GripStyleId = resolveGripStyle({ seam }),
): Record<FingerId, number> {
  const { tOff, weights } = gripReleaseSpec(seam, style);
  const raw: Record<FingerId, number> = {
    ...tOff,
    index: tOff.index + 0.2 * pronationAmt,
    middle: tOff.middle - 0.2 * pronationAmt,
  };
  const gripping = FINGER_ORDER.filter((id) => id !== 'thumb' && weights[id] > 0);
  const last = gripping.reduce((a, b) => (raw[b] > raw[a] ? b : a));
  const out: Record<FingerId, number> = { ...tOff, thumb: round1(clamp(raw.thumb, ...THUMB_WINDOW)) };
  for (const id of gripping) out[id] = id === last ? 0 : round1(clamp(raw[id] - raw[last], ...PARTNER_WINDOW));
  if (style === 'spike') out.index = SPIKE_LIFT;
  return out;
}

/**
 * Compute full 1000fps release kinematics frame at tMs ∈ [-12, +15].
 * Uses Pitcher-View Right-Handed coordinates (+X = pitcher right, +Y = up, -Z = forward toward home plate).
 */
export function computeReleaseFrame(
  res: PitchSimulationResult,
  tMs: number,
): ReleaseFrame {
  const t = clamp(tMs, -12, 15);
  const { input, release } = res;
  const style = resolveGripStyle(input);
  const spec = gripReleaseSpec(input.seam, style);

  // Map axisLocal (pitcher-view x=right, y=forward, z=up) -> scene (+X=right, +Y=up, -Z=forward)
  const axisScene = new THREE.Vector3(
    release.axisLocal[0],
    release.axisLocal[2],
    -release.axisLocal[1],
  ).normalize();

  // In pitchModel.ts: psi < 0 = pronate, psi > 0 = supinate/cut
  const releaseTimes = fingerReleaseTimes(input.seam, clamp(-input.psi / 60, -1, 1), style);

  // Joint angles across [-12, +15]ms
  const top = topspinShare(input.psi);
  const wristFlexDeg = evalCurve(WRIST_FLEX_KEYS, t) + (RELEASE_FLEX[1] - WRIST_FLEX_KEYS[2][1]) * top;
  const pronDelta = evalCurve(PRONATE_DELTA_KEYS, t);
  const ulnarDelta = evalCurve(ULNAR_DELTA_KEYS, t);

  // Supination at release driven by psi (0 -> 0°, 90 -> 57° cut, 130 -> 111° curve); after release every pitch pronates
  const baseSupination = releaseSupination(input.psi);
  const forearmSupinationDeg = baseSupination - pronDelta;
  const wristTiltDeg = clamp(input.tau * 0.55, -28, 32) + ulnarDelta;
  const armRollDeg = clamp((90 - input.alpha) * 0.45, 0, 52);

  // Build contact normals in canonical RHP space (then mirror X for LHP!)
  // Rotate base grip contacts gently by forearm supination & arm slot so fingers sit anatomically on the ball!
  const handOrientQ = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(
      (wristFlexDeg * 0.12) * RAD,
      -forearmSupinationDeg * 0.42 * RAD,
      -(armRollDeg * 0.35 + wristTiltDeg * 0.35) * RAD,
      'YXZ',
    ),
  );

  // a topspin hand is turned all the way: the contacts go where the arm really takes them, over the top and far side
  if (top > 0) {
    const turn = (x: number, y: number, z: number, deg: number) =>
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(x, y, z), deg * RAD);
    const overTop = turn(0, 0, 1, -clamp(release.phiArmDeg, 4, 78))
      .multiply(turn(1, 0, 0, -RELEASE_FOREARM[1]))
      .multiply(turn(0, 1, 0, forearmSupinationDeg))
      .multiply(turn(0, 0, 1, -wristTiltDeg))
      .multiply(turn(1, 0, 0, -wristFlexDeg));
    handOrientQ.slerp(overTop, top);
  }

  // Slight ball-roll shift up toward fingertips from -12ms -> 0ms
  const rollElShift = clamp((t + 12) / 12, 0, 1) * 8;

  const press = activePress(input);
  const loads = Object.fromEntries(
    FINGER_ORDER.map((id) => [id, spec.weights[id] * pressShare(id, style, press)]),
  ) as Record<FingerId, number>;

  const contactList: Array<{ id: FingerId; n: THREE.Vector3; w: number }> = FINGER_ORDER.map((id) => {
    const base = spec.contacts[id];
    const elAdj = id === 'thumb' ? base.elDeg : base.elDeg + rollElShift + CROWN_WRAP * top;
    const nLocal = sphericalToNormal(base.azDeg, elAdj).applyQuaternion(handOrientQ).normalize();
    if (input.lefty) {
      nLocal.x = -nLocal.x;
    }
    return {
      id,
      n: nLocal,
      w: loads[id],
    };
  });

  // Exact torque-consistent pull forces F_i such that sum (n_i x F_i) === axisScene!
  const solvedForces = solveFingerForces(axisScene, contactList);

  // Spin accumulation: omega(t) = omega0 * clamp((t + 8) / 8, 0, 1)
  const omega0RadPerMs = ((release.rpm * 2 * Math.PI) / 60) / 1000;
  const omegaFrac = clamp((t + 8) / 8, 0, 1);
  let spinAngleRad: number;
  if (t <= -8) {
    spinAngleRad = -4 * omega0RadPerMs;
  } else if (t <= 0) {
    // integral from 0 back to t of omega0*(s+8)/8 ds = omega0 * ((t+8)^2 / 16 - 4)
    spinAngleRad = omega0RadPerMs * (Math.pow(t + 8, 2) / 16 - 4);
  } else {
    spinAngleRad = omega0RadPerMs * t;
  }

  // Ball stays centered in camera view (0,0,0); after t=0, hand recedes backward (+Z) and slightly down (-Y)!
  // Before t=0, ball accelerates gently forward with hand; after t=0, relative separation speed ~ 35-42 m/s (scaled gently visually so hand stays visible in frame!)
  const ballPos = new THREE.Vector3(0, 0, 0);
  const sepSec = Math.max(0, t) / 1000;
  const speedMs = release.kmh / 3.6;
  // Soft visual compression after 6ms so hand remains visible in close-up frame while ball separates cleanly
  const sepDist = speedMs * sepSec * 0.42;
  const handOffset = new THREE.Vector3(0, -0.008 * Math.max(0, t / 15), sepDist);

  // Grip tightness slightly scales finger curl & pressure display
  const gripScale = 0.72 + 0.35 * input.grip;

  const fingers = {} as Record<FingerId, FingerReleaseInfo>;
  for (let i = 0; i < FINGER_ORDER.length; i++) {
    const id = FINGER_ORDER[i];
    const meta = FINGER_META[id];
    const tRel = releaseTimes[id];
    const inContact = t <= tRel + 0.001;
    const justReleased = t > tRel && t <= tRel + 1.4;
    const isLast = Math.abs(tRel) < 0.05;

    // Pressure peaks right before the finger peels off, then drops to 0 at release
    const preRatio = inContact ? clamp(1 - Math.abs(t - tRel) / 9.0, 0.25, 1.0) : 0;
    const pressure = inContact ? clamp(loads[id] * preRatio * gripScale, 0, 1) : 0;

    // Finger joint curl (radians): wrapped smoothly around ball during contact, extending/following-through after release
    const afterMs = Math.max(0, t - tRel);
    const followExt = clamp(afterMs / 6.0, 0, 1);
    const open = spec.weights.ring > 0;
    const spiked = style === 'spike' && id === 'index';
    const baseMcp = id === 'ring' || id === 'pinky' ? (open ? 0.55 : 1.05) : spiked ? -0.4 : 0.48;
    const basePip = id === 'ring' || id === 'pinky' ? (open ? 0.65 : 1.15) : spiked ? 1.4 : 0.62;
    const baseDip = id === 'ring' || id === 'pinky' ? 0.45 : 0.42;

    const curl = {
      mcp: (baseMcp + 0.14 * input.grip) * (1 - 0.35 * followExt) + (inContact ? 0 : 0.18 * followExt),
      pip: (basePip + 0.12 * input.grip) * (1 - 0.55 * followExt),
      dip: baseDip * (1 - 0.65 * followExt),
      splay: spec.splayDeg[id] * RAD,
    };

    const n = contactList[i].n;
    fingers[id] = {
      id,
      nameJa: meta.nameJa,
      shortJa: meta.shortJa,
      color: meta.color,
      releaseMs: tRel,
      isLast,
      weight: loads[id],
      inContact,
      justReleased,
      pressure,
      contactNormal: n,
      contactPoint: n.clone().multiplyScalar(BALL_RADIUS_M),
      pullForce: solvedForces[i],
      curl,
    };
  }

  // Ordered sequence of active gripping fingers (earliest -> last 0.0ms)
  const releaseSequence = FINGER_ORDER.map((id) => fingers[id])
    .filter((f) => f.weight > 0)
    .sort((a, b) => a.releaseMs - b.releaseMs);

  const lastFinger = releaseSequence[releaseSequence.length - 1] ?? fingers.middle;

  // Build plain-Japanese causal sentence: [last finger] + [pull direction] -> [break outcome]
  const pullDirJa = describePullDirectionJa(lastFinger.pullForce, input.lefty);
  const breakSummaryJa =
    Math.abs(res.hbCm) > Math.abs(res.ivbCm)
      ? `${res.hbCm > 0 ? (input.lefty ? '左' : '右') : input.lefty ? '右' : '左'}へ ${Math.abs(Math.round(res.hbCm))}cm 曲がる`
      : res.ivbCm >= 25
        ? `ホップ成分 +${Math.round(res.ivbCm)}cm で浮き上がる`
        : `縦に ${Math.round(res.ivbCm)}cm 鋭く落ちる`;

  const explanationJa = `${lastFinger.nameJa}が最後(0.0ms)まで残り${pullDirJa} → ${breakSummaryJa}`;

  const sswTotal = Math.hypot(res.hbSswCm, res.ivbSswCm);
  const sswNoteJa =
    sswTotal >= 4.0
      ? `離球後も縫い目が片側に居続け、空気剥離(SSW)で約${Math.round(sswTotal)}cmさらに変化`
      : null;

  return {
    tMs: t,
    wristFlexDeg,
    forearmSupinationDeg,
    wristTiltDeg,
    armRollDeg,
    ballPos,
    handOffset,
    spinAngleRad,
    omegaFrac,
    axisScene,
    releaseSequence,
    fingers,
    lastFinger,
    explanationJa,
    sswNoteJa,
  };
}
