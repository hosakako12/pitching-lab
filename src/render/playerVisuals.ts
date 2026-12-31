import * as THREE from 'three';
import {
  CLOTH, GEAR, HEAD_Y, hairline, headTheta, paint, paintBat, paintBatFinish, paintCloth, paintClothFinish, paintClothRelief,
  paintGear, paintGearFinish, SHEET, type Region, type Team,
} from './playerTextures';

/**
 * The figure shared by the pitcher, the batter and the fielders: one body sculpted in a standing pose, bent by the joints
 * the solvers give. The solvers own every position; nothing here moves a joint.
 *
 * A body is two meshes, its cloth and its gear, each drawn once for any number of players: the bones of all of them sit
 * in a small float texture, and the vertex shader bends the body with them. Elbows and knees carry a bone of their own,
 * turned half way, so that a deep bend keeps its thickness; so do the neck (between the chest and the head), the
 * shoulders (between the chest and the upper arms) and the hips (between the pelvis and the thighs), so that the head,
 * the arms and the legs stay grown into the trunk however far they turn.
 *
 * Standing pose: origin at the pelvis, +y up, +z ahead, +x his left, arms and legs hanging straight down.
 */

type V3 = [number, number, number];
const { lerp, clamp } = THREE.MathUtils;
const TAU = Math.PI * 2;
/** 0 at `from`, 1 at `to`, eased; `from` may be the larger one. */
const smooth = (x: number, from: number, to: number) => {
  const t = clamp((x - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Lengths of a body (m): the limbs, the shoulder joints from the chest, and the foot of the neck over the chest. */
export interface Build {
  thigh: number;
  shin: number;
  upper: number;
  fore: number;
  shoulder: readonly [number, number];
  neck: number;
}

/** What the solvers give: every one of them has these joints. */
export interface BodyJoints {
  pelvis: THREE.Vector3; chest: THREE.Vector3; neck: THREE.Vector3; head: THREE.Vector3;
  hipL: THREE.Vector3; hipR: THREE.Vector3; kneeL: THREE.Vector3; kneeR: THREE.Vector3; ankleL: THREE.Vector3; ankleR: THREE.Vector3;
  shoulderL: THREE.Vector3; shoulderR: THREE.Vector3; elbowL: THREE.Vector3; elbowR: THREE.Vector3; handL: THREE.Vector3; handR: THREE.Vector3;
  pelvisQ: THREE.Quaternion; chestQ: THREE.Quaternion; headQ: THREE.Quaternion; footLQ: THREE.Quaternion; footRQ: THREE.Quaternion;
}

/** Optional throwing-hand wrist snap (deg, -extension / +flexion) and forearm pronation (deg). */
export interface WristSnap {
  flex: number;
  pronate: number;
}

// ---------------------------------------------------------------------------------------------------------------------
// Bones
// ---------------------------------------------------------------------------------------------------------------------

const PELVIS = 0;
const CHEST = 1;
/** turned half way from the chest to the head, at the foot of the neck */
const NECK = 2;
const HEAD = 3;
/** first bone of the left side, and how many a side has */
const SIDE = 4;
const PER_SIDE = 10;
const UPPER = 0;
const ELBOW = 1;
const FORE = 2;
const HAND = 3;
const THIGH = 4;
const KNEE = 5;
const SHIN = 6;
const FOOT = 7;
/** turned half way from the chest to the upper arm, at the shoulder: the cap of the deltoid */
const DELT = 8;
/** turned half way from the pelvis to the thigh, at the hip: the top of the thigh and the seat */
const HAUNCH = 9;
export const BONES = SIDE + 2 * PER_SIDE;
/** Where each bone is in a player's row, for whoever reads the bones back. */
export const BONE = {
  PELVIS, CHEST, NECK, HEAD, SIDE, PER_SIDE, UPPER, ELBOW, FORE, HAND, THIGH, KNEE, SHIN, FOOT, DELT, HAUNCH,
} as const;
/** Texels of a bone: the three rows of its matrix. */
const ROWS = 3;

/**
 * The head on the neck (m): the centre of the head over the foot of the neck, and how far up the neck the head turns
 * (the top of the spine, under the skull). Below that the neck turns half way, with a bone of its own.
 */
const HEAD_UP = 0.115;
const HEAD_AHEAD = 0.02;
export const NECK_PIVOT = 0.072;

const hNeckQ = new THREE.Quaternion();
const hOff = new THREE.Vector3();
/** The neck turned half way from the chest to the head. */
export function neckTurn(chestQ: THREE.Quaternion, headQ: THREE.Quaternion, out: THREE.Quaternion): THREE.Quaternion {
  return out.copy(chestQ).slerp(headQ, 0.5);
}
/**
 * Where the centre of the head is, for every solver: the neck rises from `neck` half turned, the head turns on its top.
 * So the skull stays on the neck, whichever way the head turns against the trunk.
 */
export function placeHead(neck: THREE.Vector3, chestQ: THREE.Quaternion, headQ: THREE.Quaternion, out: THREE.Vector3): THREE.Vector3 {
  neckTurn(chestQ, headQ, hNeckQ);
  hOff.set(0, NECK_PIVOT, 0).applyQuaternion(hNeckQ);
  return out.set(0, HEAD_UP - NECK_PIVOT, HEAD_AHEAD).applyQuaternion(headQ).add(hOff).add(neck);
}

/** Where the joints are in the standing pose. */
interface Bind {
  chest: V3;
  /** the foot of the neck */
  neck: V3;
  head: V3;
  /** of the left side; the right one is mirrored */
  shoulder: V3;
  elbow: V3;
  hand: V3;
  hip: V3;
  knee: V3;
  ankle: V3;
}
const HIP = [0.1, -0.04] as const;
function bindOf(b: Build): Bind {
  const [sx, sy] = b.shoulder;
  const shoulder: V3 = [sx, 0.08 + sy, -0.01];
  const elbow: V3 = [sx, shoulder[1] - b.upper, -0.01];
  const hip: V3 = [HIP[0], HIP[1], 0];
  const knee: V3 = [hip[0], hip[1] - b.thigh, 0];
  return {
    chest: [0, 0.08, 0],
    neck: [0, 0.08 + b.neck, 0],
    head: [0, 0.08 + b.neck + HEAD_UP, HEAD_AHEAD],
    shoulder,
    elbow,
    hand: [sx, elbow[1] - b.fore, -0.01],
    hip,
    knee,
    ankle: [hip[0], knee[1] - b.shin, 0],
  };
}

const bX = new THREE.Vector3();
const bY = new THREE.Vector3();
const bZ = new THREE.Vector3();
const near = new THREE.Vector3();
const far = new THREE.Vector3();
const hinge = new THREE.Vector3();
const across = new THREE.Vector3();
const along = new THREE.Vector3();
const restArm = new THREE.Vector3();
const anat = new THREE.Vector3();
const hTmp = new THREE.Vector3();
const swing = new THREE.Quaternion();
const qa = new THREE.Quaternion();
const qb = new THREE.Quaternion();
const hDown = new THREE.Vector3();
const wristPos = new THREE.Vector3();
const wRot = new THREE.Quaternion();
const wEuler = new THREE.Euler();
const wFx = new THREE.Vector3();
const wFy = new THREE.Vector3();
const wFz = new THREE.Vector3();
const wLx = new THREE.Vector3();
const wLy = new THREE.Vector3();
const wLz = new THREE.Vector3();
const RAD = Math.PI / 180;

/**
 * The hinge of an elbow, square to the upper arm (`near`, shoulder to elbow) and turned toward the bend of the forearm
 * (`far`, elbow to hand). A bent elbow tells it by itself; a straight one does not, and there the hinge it would have
 * takes over: the chest's own across, carried along by the upper arm swung out from where it hangs at the side. The two
 * are blended by turning one into the other about the upper arm, never through nothing, so that the upper arm and the
 * forearm keep their roll as the elbow straightens at the release or in the extension of a swing. `side` = +1 left.
 */
export function armHinge(near: THREE.Vector3, far: THREE.Vector3, chestQ: THREE.Quaternion, side: number, out: THREE.Vector3): THREE.Vector3 {
  // hanging a little out and ahead: the upper arm never points the opposite way, where the swing could not be told
  restArm.set(0.4 * side, -1, 0.25).normalize().applyQuaternion(chestQ);
  swing.setFromUnitVectors(restArm, near);
  anat.set(1, 0, 0).applyQuaternion(chestQ).applyQuaternion(swing);
  anat.addScaledVector(near, -anat.dot(near)).normalize();
  out.crossVectors(far, near);
  const s = out.length();
  // from about 1 to 30 degrees of bend, so that even a hinge turned right round rolls over gently
  const w = smooth(s, 0.02, 0.5);
  if (w <= 0) return out.copy(anat);
  out.multiplyScalar(1 / s);
  if (w >= 1) return out;
  const phi = Math.atan2(hTmp.crossVectors(anat, out).dot(near), anat.dot(out));
  return out.copy(anat).applyAxisAngle(near, phi * w);
}

const inX = new THREE.Vector3();
const inY = new THREE.Vector3();
const inZ = new THREE.Vector3();
const inFar = new THREE.Vector3();
const inEuler = new THREE.Euler();
/**
 * Where the ball in the throwing hand is: on the forearm's own line with the wrist straight (`hand`, from the `elbow`),
 * and round the wrist with the hand as that lays back and snaps through. The same turn the hand itself is drawn with.
 */
export function ballInThrowingHand(j: BodyJoints, wrist: WristSnap, out: THREE.Vector3): THREE.Vector3 {
  inFar.subVectors(j.handR, j.elbowR);
  const held = inFar.length() - WRIST.glove;
  inFar.normalize();
  armHinge(inX.subVectors(j.elbowR, j.shoulderR).normalize(), inFar, j.chestQ, -1, inZ);
  inY.copy(inFar).negate();
  inX.copy(inZ).addScaledVector(inY, -inZ.dot(inY)).normalize();
  inZ.crossVectors(inX, inY);
  out.set(0, -held, 0).applyEuler(inEuler.set(wrist.flex * RAD, -wrist.pronate * RAD, 0, 'YXZ'));
  const { x, y, z } = out;
  return out.copy(j.elbowR).addScaledVector(inFar, WRIST.glove).addScaledVector(inX, x).addScaledVector(inY, y).addScaledVector(inZ, z);
}

/** Writes the bones of one body as rows of matrices. */
class BoneWriter {
  private readonly out: Float32Array;
  private readonly bind: Bind;
  constructor(out: Float32Array, bind: Bind) {
    this.out = out;
    this.bind = bind;
  }

  /** The bone turned to bX, bY, bZ, its joint at `at`, sculpted around `from` (`side` mirrors that). */
  private put(o: number, at: THREE.Vector3, from: V3, side: number) {
    const { out } = this;
    const fx = from[0] * side;
    const [, fy, fz] = from;
    out[o] = bX.x; out[o + 1] = bY.x; out[o + 2] = bZ.x; out[o + 3] = at.x - bX.x * fx - bY.x * fy - bZ.x * fz;
    out[o + 4] = bX.y; out[o + 5] = bY.y; out[o + 6] = bZ.y; out[o + 7] = at.y - bX.y * fx - bY.y * fy - bZ.y * fz;
    out[o + 8] = bX.z; out[o + 9] = bY.z; out[o + 10] = bZ.z; out[o + 11] = at.z - bX.z * fx - bY.z * fy - bZ.z * fz;
  }
  private turned(o: number, q: THREE.Quaternion, at: THREE.Vector3, from: V3, side = 1) {
    bX.set(1, 0, 0).applyQuaternion(q);
    bY.set(0, 1, 0).applyQuaternion(q);
    bZ.set(0, 0, 1).applyQuaternion(q);
    this.put(o, at, from, side);
  }
  /** A bone that hangs along `dir` (unit), its hinge as near to `x` as that allows. */
  private hung(o: number, dir: THREE.Vector3, x: THREE.Vector3, at: THREE.Vector3, from: V3, side: number) {
    bY.copy(dir).negate();
    bX.copy(x).addScaledVector(bY, -x.dot(bY)).normalize();
    bZ.crossVectors(bX, bY);
    this.put(o, at, from, side);
  }
  /**
   * A bone turned half way from the frame `q` toward a limb hanging from it along `dir` (unit), its joint at `at`: half
   * the swing that takes the way the limb hangs in the standing pose (down `q`) onto `dir`, and none of the limb's roll.
   * The cap of a shoulder or the top of a thigh follows where the limb points, never how it is twisted, so that it cannot
   * flip however far the forearm lays back or the thigh turns in.
   */
  private half(o: number, q: THREE.Quaternion, dir: THREE.Vector3, at: THREE.Vector3, from: V3, side: number) {
    hDown.set(0, -1, 0).applyQuaternion(q);
    qb.setFromUnitVectors(hDown, dir);
    qa.identity().slerp(qb, 0.5).multiply(q);
    this.turned(o, qa, at, from, side);
  }

  /** `bat` = the way the bat points, for hands that hold one; `wrist` = optional throwing wrist snap. */
  write(row: number, j: BodyJoints, bat: THREE.Vector3 | null, wrist: WristSnap | null = null) {
    const base = row * BONES * ROWS * 4;
    const { bind } = this;
    const at = (bone: number) => base + bone * ROWS * 4;
    this.turned(at(PELVIS), j.pelvisQ, j.pelvis, [0, 0, 0]);
    this.turned(at(CHEST), j.chestQ, j.chest, bind.chest);
    this.turned(at(NECK), neckTurn(j.chestQ, j.headQ, qa), j.neck, bind.neck);
    this.turned(at(HEAD), j.headQ, j.head, bind.head);
    for (const side of [1, -1]) {
      const left = side > 0;
      const first = SIDE + (left ? 0 : PER_SIDE);

      // the arm: its hinge is square to the bend of the elbow, and keeps its roll where the elbow straightens
      const shoulder = left ? j.shoulderL : j.shoulderR;
      const elbow = left ? j.elbowL : j.elbowR;
      const hand = left ? j.handL : j.handR;
      near.subVectors(elbow, shoulder).normalize();
      far.subVectors(hand, elbow).normalize();
      armHinge(near, far, j.chestQ, side, hinge);
      this.hung(at(first + UPPER), near, hinge, shoulder, bind.shoulder, side);
      this.half(at(first + DELT), j.chestQ, near, shoulder, bind.shoulder, side);
      this.hung(at(first + FORE), far, hinge, elbow, bind.elbow, side);
      if (bat) {
        // the fist closes around the handle, the back of the hand toward the forearm
        bY.copy(bat);
        bZ.copy(far).addScaledVector(bY, -far.dot(bY)).normalize();
        bX.crossVectors(bY, bZ);
        this.put(at(first + HAND), hand, bind.hand, side);
      } else if (!left && wrist && (wrist.flex || wrist.pronate)) {
        wFx.copy(bX);
        wFy.copy(bY);
        wFz.copy(bZ);
        wRot.setFromEuler(wEuler.set(wrist.flex * RAD, -wrist.pronate * RAD, 0, 'YXZ'));
        wLx.set(1, 0, 0).applyQuaternion(wRot);
        wLy.set(0, 1, 0).applyQuaternion(wRot);
        wLz.set(0, 0, 1).applyQuaternion(wRot);
        bX.set(0, 0, 0).addScaledVector(wFx, wLx.x).addScaledVector(wFy, wLx.y).addScaledVector(wFz, wLx.z);
        bY.set(0, 0, 0).addScaledVector(wFx, wLy.x).addScaledVector(wFy, wLy.y).addScaledVector(wFz, wLy.z);
        bZ.set(0, 0, 0).addScaledVector(wFx, wLz.x).addScaledVector(wFy, wLz.y).addScaledVector(wFz, wLz.z);
        wristPos.copy(elbow).addScaledVector(far, WRIST.glove);
        this.put(at(first + HAND), wristPos, [bind.elbow[0], bind.elbow[1] - WRIST.glove, bind.elbow[2]], side);
      } else {
        wristPos.copy(elbow).addScaledVector(far, WRIST.glove);
        this.put(at(first + HAND), wristPos, [bind.elbow[0], bind.elbow[1] - WRIST.glove, bind.elbow[2]], side);
      }
      along.addVectors(near, far).normalize();
      this.hung(at(first + ELBOW), along, hinge, elbow, bind.elbow, side);

      // the leg: the knee bends the other way
      const hip = left ? j.hipL : j.hipR;
      const knee = left ? j.kneeL : j.kneeR;
      const ankle = left ? j.ankleL : j.ankleR;
      near.subVectors(knee, hip).normalize();
      far.subVectors(ankle, knee).normalize();
      across.set(1, 0, 0).applyQuaternion(j.pelvisQ);
      hinge.crossVectors(near, far).multiplyScalar(2.5).add(across);
      this.hung(at(first + THIGH), near, hinge, hip, bind.hip, side);
      this.half(at(first + HAUNCH), j.pelvisQ, near, hip, bind.hip, side);
      this.hung(at(first + SHIN), far, hinge, knee, bind.knee, side);
      along.addVectors(near, far).normalize();
      this.hung(at(first + KNEE), along, hinge, knee, bind.knee, side);
      this.turned(at(first + FOOT), left ? j.footLQ : j.footRQ, ankle, bind.ankle, side);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Sculpting
// ---------------------------------------------------------------------------------------------------------------------

/** Two bones and the share of the second one. */
type Weights = readonly [number, number, number];
/** The surface at u, v in 0..1; u may run a little over to close on itself. */
type Surface = (u: number, v: number) => V3;

interface Skin {
  region: Region;
  /** place on the region, 0..1, y down; the surface's own u, v unless given */
  uv?: (u: number, v: number, p: V3) => readonly [number, number];
  rig: Weights | ((p: V3) => Weights);
  /** a point on the inner side, for a piece too flat to tell by itself */
  inside?: V3;
  /** lettering, which has to read the right way round on a mirrored player too */
  letters?: boolean;
  /** the cell of the lettering follows the player */
  roster?: boolean;
}

/** Collects the surfaces of a body into one geometry. */
class Sculpt {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly uv: number[] = [];
  private readonly rig: number[] = [];
  private readonly idx: number[] = [];
  /** first vertex, columns and rows of every piece of lettering */
  readonly letters: Array<readonly [number, number, number]> = [];

  add(nu: number, nv: number, at: Surface, skin: Skin) {
    const first = this.pos.length / 3;
    const E = 1e-3;
    const du = new THREE.Vector3();
    const dv = new THREE.Vector3();
    const n = new THREE.Vector3();
    const normal = (u: number, v: number) => {
      const slope = (w: number) => {
        du.fromArray(at(u + E, w)).sub(dv.fromArray(at(u - E, w)));
        const hi = at(u, Math.min(1, w + E));
        const lo = at(u, Math.max(0, w - E));
        dv.set(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
        return n.crossVectors(dv, du).length();
      };
      // where a surface closes to a point there is no way across it: take it a step further in
      if (slope(v) < 1e-10) slope(v < 0.5 ? v + 0.012 : v - 0.012);
      return n.normalize();
    };
    const [rx, ry, rw, rh] = skin.region;
    const pad = Math.min(4, rw / 16, rh / 16);
    const mid = new THREE.Vector3();
    for (let j = 0; j <= nv; j++) {
      for (let i = 0; i <= nu; i++) {
        const u = i / nu;
        const v = j / nv;
        const p = at(u, v);
        normal(u, v);
        this.pos.push(...p);
        this.nor.push(n.x, n.y, n.z);
        mid.x += p[0];
        mid.y += p[1];
        mid.z += p[2];
        const [s, t] = skin.uv ? skin.uv(u, v, p) : [u, v];
        this.uv.push((rx + pad + s * (rw - 2 * pad)) / SHEET, 1 - (ry + pad + t * (rh - 2 * pad)) / SHEET);
        const [a, b, w] = typeof skin.rig === 'function' ? skin.rig(p) : skin.rig;
        this.rig.push(a, b, w, skin.roster ? 1 : 0);
      }
    }
    // which side is out: away from the middle of the piece
    const count = (nu + 1) * (nv + 1);
    if (skin.inside) mid.fromArray(skin.inside);
    else mid.multiplyScalar(1 / count);
    let out = 0;
    for (let k = first; k < first + count; k++) {
      for (let c = 0; c < 3; c++) out += this.nor[3 * k + c] * (this.pos[3 * k + c] - mid.getComponent(c));
    }
    const flip = out < 0;
    if (flip) for (let k = 3 * first; k < 3 * (first + count); k++) this.nor[k] *= -1;
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const a = first + j * (nu + 1) + i;
        const c = a + nu + 1;
        if (flip) this.idx.push(a, a + 1, c, a + 1, c + 1, c);
        else this.idx.push(a, c, a + 1, a + 1, c, c + 1);
      }
    }
    if (skin.letters) this.letters.push([first, nu + 1, nv + 1]);
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('rig', new THREE.Float32BufferAttribute(this.rig, 4));
    g.setIndex(this.idx);
    return g;
  }
}

/** A smooth way through rows of measures, the first at 0 and the last at 1. */
function profile(rows: ReadonlyArray<readonly number[]>): (t: number) => number[] {
  const n = rows.length - 1;
  return (t) => {
    const f = clamp(t, 0, 1) * n;
    const i = Math.min(n - 1, Math.floor(f));
    const k = f - i;
    const [p0, p1, p2, p3] = [rows[Math.max(0, i - 1)], rows[i], rows[i + 1], rows[Math.min(n, i + 2)]];
    return p1.map((b, c) => {
      const [a, d, e] = [p0[c], p2[c], p3[c]];
      return b + 0.5 * k * (d - a + k * (2 * a - 5 * b + 4 * d - e + k * (3 * (b - d) + e - a)));
    });
  };
}

const bump = (x: number, at: number, width: number) => Math.exp(-(((x - at) / width) ** 2));
/** sin and cos of a rounded square: `e` = 2 a circle, more is boxier. */
const box = (c: number, e: number) => Math.sign(c) * Math.abs(c) ** (2 / e);

/**
 * A limb seen from above: from the inner side round the front to the outer side and the back.
 * Rows: [how far down, outer, inner, front, back half width].
 */
const limb = (rows: ReadonlyArray<readonly number[]>, [x, y, z]: V3, side: number, down: (s: number) => number = (s) => s): Surface => {
  const p = profile(rows);
  return (u, v) => {
    const a = TAU * u - Math.PI / 2;
    const [s, outer, inner, front, back] = p(v);
    const sin = Math.sin(a);
    const cos = Math.cos(a);
    return [side * (x + sin * (sin > 0 ? outer : inner)), y - down(s), z + cos * (cos > 0 ? front : back)];
  };
};
/** The same on its region, laid out by its real length. */
const byLength = (top: number, bottom: number) => (u: number, _: number, p: V3) => [u, clamp((top - p[1]) / (top - bottom), 0, 1)] as const;

/** A closed egg around a point. */
const egg = ([x, y, z]: V3, [rx, ry, rz]: V3, e = 2): Surface => (u, v) => {
  const a = TAU * u;
  const b = Math.PI * v;
  const r = Math.sin(b);
  return [x + rx * r * box(Math.sin(a), e), y + ry * box(Math.cos(b), e), z + rz * r * box(Math.cos(a), e)];
};

/** A round tube along points, closed at both ends. */
function tube(points: readonly V3[], radius: (t: number) => number, closed = false): Surface {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), closed);
  const c = new THREE.Vector3();
  const t = new THREE.Vector3();
  const n = new THREE.Vector3();
  const b = new THREE.Vector3();
  // square to the plane the points lie in, more or less
  const up = new THREE.Vector3();
  const o = new THREE.Vector3(...points[0]);
  for (let i = 1; i < points.length - 1; i++) up.add(n.fromArray(points[i]).sub(o).cross(t.fromArray(points[i + 1]).sub(o)));
  if (up.lengthSq() < 1e-14) up.set(1, 0, 0);
  up.normalize();
  return (u, v) => {
    curve.getPoint(clamp(v, 0, 1), c);
    curve.getTangent(clamp(v, 0, 1), t);
    n.crossVectors(up, t).normalize();
    b.crossVectors(t, n);
    const r = radius(v);
    const a = TAU * u;
    return [
      c.x + r * (n.x * Math.cos(a) + b.x * Math.sin(a)),
      c.y + r * (n.y * Math.cos(a) + b.y * Math.sin(a)),
      c.z + r * (n.z * Math.cos(a) + b.z * Math.sin(a)),
    ];
  };
}
/** Full along the way, round at the tips. */
const finger = (r: number) => (t: number) => r * Math.sqrt(Math.max(0, 1 - Math.abs(2 * t - 1) ** 7)) * (1.06 - 0.16 * t);

// --- trunk

/** From the collar down into the belt: [height over the chest joint, half width, front, back, middle]. */
const TORSO = profile([
  [0.503, 0.06, 0.056, 0.06, -0.012], [0.493, 0.074, 0.061, 0.068, -0.012], [0.482, 0.112, 0.068, 0.078, -0.012],
  [0.472, 0.16, 0.078, 0.088, -0.01], [0.451, 0.193, 0.091, 0.1, -0.009], [0.4, 0.202, 0.11, 0.118, -0.007],
  [0.34, 0.196, 0.123, 0.124, -0.003], [0.28, 0.184, 0.124, 0.12, -0.001], [0.21, 0.168, 0.116, 0.11, 0],
  [0.14, 0.154, 0.108, 0.101, 0.001], [0.08, 0.149, 0.106, 0.099, 0.002], [0.035, 0.152, 0.108, 0.101, 0.002],
  [0.008, 0.148, 0.104, 0.097, 0.001], [-0.012, 0.137, 0.094, 0.088, 0],
]);
const TORSO_TOP = 0.503;
const TORSO_BOTTOM = -0.012;
const TORSO_E = 2.3;
/** The V of the neck. */
const vee = (a: number, y: number) => 0.036 * bump(a, 0, 0.42) * smooth(y, 0.4, 0.5);

/** The jersey: `a` = turn off the front (rad), `t` = 0 collar .. 1 belt; `lift` = off its surface (m). In the chest's frame. */
function jersey(a: number, t: number, lift = 0): V3 {
  const [y, rx, front, back, mid] = TORSO(t);
  const sin = Math.sin(a);
  const cos = Math.cos(a);
  const turn = Math.atan2(sin, cos);
  const behind = Math.PI - Math.abs(turn);
  let r = lift;
  // chest, shoulder blades and the furrow of the spine, the wide muscles under the arms; the blousing over the belt
  if (cos > 0) r += 0.009 * bump(Math.abs(turn), 0.55, 0.4) * bump(y, 0.32, 0.07) - 0.003 * bump(turn, 0, 0.16) * bump(y, 0.32, 0.09);
  else {
    r += 0.009 * bump(behind, 0.62, 0.34) * bump(y, 0.345, 0.075);
    r -= 0.008 * bump(behind, 0, 0.2) * smooth(y, 0.03, 0.14) * (1 - smooth(y, 0.38, 0.46));
    r += 0.004 * bump(behind, 1.05, 0.35) * bump(y, 0.26, 0.09);
  }
  // its folds die out over the belt: a ripple where the cloth tucks in would tear the belt's edge into waves
  r += (0.0032 * Math.sin(turn * 13 + 1) + 0.002 * Math.sin(turn * 8)) * bump(y, 0.07, 0.045) * smooth(y, 0.035, 0.075);
  const depth = cos > 0 ? front : back;
  return [box(sin, TORSO_E) * rx + r * sin, y - (cos > 0 ? vee(turn, y) : 0), mid + box(cos, TORSO_E) * depth + r * cos];
}
/** The share of the way down the jersey at a height. */
function jerseyAt(y: number): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 30; i++) {
    const m = (lo + hi) / 2;
    if (TORSO(m)[0] > y) lo = m;
    else hi = m;
  }
  return lo;
}
/**
 * How far a point of the chest's frame stands off the jersey (m), less than nothing inside it: what an arm has to clear.
 * Over the collar it is the neck.
 */
export function trunkGap(p: THREE.Vector3): number {
  const [, rx, front, back, mid] = TORSO(p.y > TORSO_TOP ? 0 : jerseyAt(p.y));
  const z = p.z - mid;
  const r = Math.hypot(p.x, z);
  if (r < 1e-6) return -Math.min(rx, front, back);
  const f = (Math.abs(p.x) / rx) ** TORSO_E + (Math.abs(z) / (z > 0 ? front : back)) ** TORSO_E;
  return r - r * f ** (-1 / TORSO_E);
}
/** Half width of the chest under the shoulders, from where the stripes run on straight. */
const CHEST_WIDE = TORSO(jerseyAt(0.36))[1];
/** Place on the cloth: over the shoulders the stripes run on straight instead of closing in on the neck. */
function jerseyUv(a: number, t: number): readonly [number, number] {
  const [y, rx] = TORSO(t);
  const wide = CHEST_WIDE;
  const behind = Math.cos(a) < -1e-9;
  let turn = Math.atan2(Math.sin(a), Math.abs(Math.cos(a)));
  if (y > 0.36 && rx < wide) turn = Math.asin(clamp(Math.sin(turn) * (rx / wide) ** (TORSO_E / 2), -1, 1));
  const v = clamp((TORSO_TOP - y) / (TORSO_TOP - TORSO_BOTTOM), 0, 1);
  return [behind ? 0.75 - turn / TAU : 0.25 + turn / TAU, v];
}

const HIPS = profile([
  [0.1, 0.139, 0.096, 0.091, 0], [0.085, 0.146, 0.103, 0.098, 0], [0.05, 0.154, 0.107, 0.107, -0.001], [0.01, 0.161, 0.107, 0.116, -0.002],
  [-0.035, 0.164, 0.103, 0.12, -0.003], [-0.075, 0.158, 0.094, 0.114, -0.003], [-0.11, 0.133, 0.077, 0.093, -0.002],
  [-0.135, 0.086, 0.05, 0.061, 0], [-0.146, 0, 0, 0, 0],
]);

// --- head

/** From the crown to under the chin: [height, half width, front, back, middle]. */
const SKULL = profile([
  [0.118, 0, 0, 0, -0.012], [0.114, 0.026, 0.028, 0.032, -0.012], [0.1, 0.051, 0.057, 0.067, -0.01], [0.078, 0.068, 0.079, 0.09, -0.008],
  [0.052, 0.074, 0.092, 0.098, -0.006], [0.03, 0.0748, 0.095, 0.1, -0.006], [0.015, 0.0738, 0.0935, 0.1, -0.006],
  [0, 0.0725, 0.092, 0.098, -0.005], [-0.015, 0.0712, 0.091, 0.095, -0.004], [-0.03, 0.069, 0.0895, 0.089, -0.002],
  [-0.045, 0.0652, 0.0865, 0.08, 0.001], [-0.058, 0.0607, 0.0825, 0.07, 0.005], [-0.07, 0.0545, 0.076, 0.06, 0.01],
  [-0.082, 0.0465, 0.066, 0.048, 0.019], [-0.093, 0.0365, 0.053, 0.036, 0.03], [-0.102, 0.026, 0.038, 0.026, 0.042],
  [-0.109, 0.0135, 0.02, 0.014, 0.05], [-0.112, 0, 0, 0, 0.053],
]);

const skull: Surface = (u, v) => {
  const a = headTheta(u);
  const [y, rx, front, back, mid] = SKULL(v);
  const sin = Math.sin(a);
  const cos = Math.cos(a);
  let x = box(sin, 2.15) * rx;
  let z = mid + box(cos, 2.15) * (cos > 0 ? front : back);
  if (cos > 0) {
    const s = Math.abs(x);
    // the nose, a straight bridge to a firm tip, and its wings
    const bridge = smooth(y, 0.018, -0.031) * smooth(y, -0.044, -0.032);
    z += (0.0035 + 0.0175 * smooth(y, 0.012, -0.031)) * bridge * bump(x, 0, lerp(0.0062, 0.0092, smooth(y, 0.005, -0.031)));
    z += 0.0065 * bump(s, 0.0105, 0.0052) * bump(y, -0.0335, 0.0062);
    // the sockets under the ridge of the brow, the cheekbones
    z -= 0.0072 * bump(s, 0.0295, 0.0135) * bump(y, 0.003, 0.0105);
    z += 0.0036 * bump(s, 0.027, 0.02) * bump(y, 0.0205, 0.0065);
    z += 0.0034 * bump(s, 0.047, 0.016) * bump(y, -0.02, 0.012);
    z -= 0.003 * bump(s, 0.047, 0.014) * bump(y, -0.052, 0.014);
    // the lips, the hollow under them, the chin
    z += 0.0036 * bump(x, 0, 0.017) * (bump(y, -0.0545, 0.0036) + bump(y, -0.0645, 0.0042));
    z -= 0.0028 * bump(x, 0, 0.015) * bump(y, -0.0735, 0.0045);
    z += 0.0045 * bump(x, 0, 0.017) * bump(y, -0.089, 0.0095);
  }
  // the corners of the jaw
  const jaw = 0.003 * bump(Math.abs(a), 1.45, 0.4) * bump(y, -0.052, 0.014);
  // hair stands off the skin
  const hair = 0.0045 * smooth(y, hairline(a) - 0.002, hairline(a) + 0.007) * smooth(Math.abs(a), 0.95, 1.15);
  x += (jaw + hair) * sin;
  z += (jaw + hair) * cos;
  return [x, y, z];
};
const skullV = (p: V3) => (HEAD_Y.top - p[1]) / (HEAD_Y.top - HEAD_Y.bottom);

// --- cap and helmet, in the frame of the head

/** Top of the cap and of the helmet over the middle of the head (m): the lens is fitted to this. */
export const CROWN_TOP = 0.1345;
const CAP = profile([
  [CROWN_TOP, 0, 0, 0], [0.1328, 0.018, 0.017, 0.022], [0.126, 0.041, 0.045, 0.054], [0.112, 0.062, 0.073, 0.082], [0.09, 0.0765, 0.091, 0.099],
  [0.06, 0.083, 0.0985, 0.107], [0.03, 0.0845, 0.099, 0.109], [0.021, 0.0842, 0.098, 0.108], [0.019, 0.081, 0.094, 0.104], [0.032, 0.0745, 0.088, 0.096],
]);
const cap = (a: number, v: number, lift = 0): V3 => {
  const [y, rx, front, back] = CAP(v);
  const sin = Math.sin(a);
  const cos = Math.cos(a);
  return [box(sin, 2.1) * (rx + lift), y, -0.004 + box(cos, 2.1) * ((cos > 0 ? front : back) + lift)];
};

/** The rim of the helmet at a turn off the front: down over the ear on his left, which faces the pitcher. */
function helmetRim(a: number): number {
  const turn = Math.atan2(Math.sin(a), Math.cos(a));
  const back = lerp(0.021, -0.027,smooth(Math.abs(turn), 1.75, 2.4));
  if (turn < 0) return back;
  const flap = smooth(turn, 0.86, 1.2) * (1 - smooth(turn, 2.05, 2.45));
  return lerp(back, -0.066, flap);
}
const HELMET_TOP = 0.1345;
const HELMET_LOW = -0.07;
/** The shell: `v` = 0 at the top .. 1 at the rim; `lift` = off its surface (m). */
const helmet = (a: number, v: number, lift = 0): V3 => {
  const DOME = 0.68;
  const BASE = 0.024;
  const k = Math.min(1, v / DOME) * (Math.PI / 2);
  const y = v < DOME ? BASE + (HELMET_TOP - BASE) * Math.cos(k) : lerp(BASE, helmetRim(a), (v - DOME) / (1 - DOME));
  const r = v < DOME ? Math.sin(k) ** 0.92 : 1;
  const sin = Math.sin(a);
  const cos = Math.cos(a);
  // it closes in a little under the ear and at the nape
  const tuck = 0.012 * smooth(y, 0.01, -0.07);
  return [box(sin, 2.15) * (0.0915 * r - tuck + lift), y, -0.005 + box(cos, 2.15) * ((cos > 0 ? 0.106 : 0.113) * r - tuck + lift)];
};
/** Surfaces of a crown are laid out with the front at a quarter of the way, his left at half. */
const crownTurn = (u: number) => TAU * u - Math.PI / 2;

/** The bill: over its top and back under it. It bends down to both sides and dips toward its edge. */
const bill = (length: number, rx: number, rz: number, y0: number): Surface => (u, v) => {
  const a = 2 * u - 1;
  const top = v < 0.5;
  const out = top ? 2 * v : 2 - 2 * v;
  const turn = a * 1.22;
  const reach = length * Math.sqrt(Math.max(0, 1 - Math.abs(a) ** 2.6)) * out;
  const drop = 0.021 * a * a * (0.3 + 0.7 * out) + 0.1 * reach;
  const thick = top ? 0 : 0.0042 * Math.sin(Math.PI * clamp(out * 0.94 + 0.02, 0, 1)) ** 0.3;
  return [Math.sin(turn) * rx * (1 + 0.05 * out), y0 - drop - thick, -0.006 + Math.cos(turn) * rz + reach];
};

// ---------------------------------------------------------------------------------------------------------------------
// The whole body
// ---------------------------------------------------------------------------------------------------------------------

/** What the hands do: hold a bat, or a glove on the left and nothing on the right. */
type Hands = 'bat' | 'glove';

interface Look {
  build: Build;
  hands: Hands;
  helmet: boolean;
  /** 1 = seen close up; less takes sides off everything */
  detail: number;
  /** every player a number of his own */
  roster: boolean;
}

/** How far from the elbow the wrist is: the ball, or the middle of the fist, sits past it (m). */
const WRIST = { glove: 0.275, bat: 0.283 } as const;

/**
 * The jersey and what is sewn on it: the pelvis below, the chest above, and round each shoulder joint the cap of the
 * deltoid, so that the yoke and the armhole rise and turn with the arm instead of letting the sleeve slide out of them.
 */
function trunkRig(bind: Bind): (p: V3) => Weights {
  const chest = bind.chest[1];
  const [sx, sy, sz] = bind.shoulder;
  return (p) => {
    const side = p[0] >= 0 ? 1 : -1;
    const d = Math.hypot(p[0] - side * sx, p[1] - sy, p[2] - sz);
    const k = 0.55 * (1 - smooth(d, 0.035, 0.115));
    if (k > 0) return [CHEST, SIDE + (side > 0 ? 0 : PER_SIDE) + DELT, k];
    return [PELVIS, CHEST, smooth(p[1], chest - 0.01, chest + 0.2)];
  };
}

/** Into the wrist: the end of the forearm goes over to the hand, so that a cocked wrist bends instead of breaking. */
const wristRig = (first: number, elbow: number, wrist: number) => (p: V3): Weights =>
  [first + FORE, first + HAND, 0.9 * smooth(elbow - p[1], wrist - 0.05, wrist + 0.03)];

function sculptCloth({ build: b, hands, detail }: Look): Sculpt {
  const s = new Sculpt();
  const bind = bindOf(b);
  const n = (k: number, least = 4) => Math.max(least, Math.round(k * detail));
  const chest = bind.chest[1];
  const trunk = trunkRig(bind);

  // the jersey in two panels: the shoulder and the flank are seams of the cloth
  for (const from of [-0.5, 0.5]) {
    const turn = (u: number) => (from + u) * Math.PI;
    s.add(n(18, 8), n(30, 13), (u, v) => {
      const p = jersey(turn(u), v);
      p[1] += chest;
      return p;
    }, {
      region: CLOTH.torso, rig: trunk, inside: [0, chest + 0.2, 0],
      // a hair inside the seam, so that each panel keeps to its own half
      uv: (u, v) => jerseyUv((from + clamp(u, 0.0005, 0.9995)) * Math.PI, v),
    });
  }
  // the collar follows the V
  s.add(n(28, 12), 4, (u, v) => {
    const a = TAU * u;
    const p = jersey(a, 0.012 + 0.055 * v, 0.0028 * Math.sin(Math.PI * v) + 0.0006);
    p[1] += chest;
    return p;
  }, { region: CLOTH.trim, rig: [CHEST, CHEST, 0], inside: [0, chest + 0.46, 0] });

  // hips and belt
  const hips: Surface = (u, v) => {
    const a = crownTurn(u);
    const [y, rx, front, back, mid] = HIPS(v);
    const sin = Math.sin(a);
    const cos = Math.cos(a);
    const seat = cos < 0 ? 0.007 * bump(Math.abs(sin), 0.5, 0.3) * bump(y, -0.045, 0.05) - 0.006 * bump(sin, 0, 0.14) * smooth(y, 0.05, -0.03) : 0;
    return [box(sin, 2.3) * rx + seat * sin, y, mid + box(cos, 2.3) * (cos > 0 ? front : back) + seat * cos];
  };
  // the seat and the sides of the hips go a little way with the thighs, never at the fly
  const seat = (p: V3): Weights => {
    const k = 0.32 * smooth(-p[1], 0.045, 0.13) * smooth(Math.abs(p[0]), 0.025, 0.09);
    return [PELVIS, SIDE + (p[0] >= 0 ? 0 : PER_SIDE) + HAUNCH, k];
  };
  s.add(n(32, 14), n(16, 8), hips, { region: CLOTH.hips, rig: seat, uv: byLength(0.1, -0.146) });
  s.add(n(36, 16), 4, (u, v) => {
    const a = crownTurn(u);
    const sin = Math.sin(a);
    const cos = Math.cos(a);
    const r = 0.0035 * Math.sin(Math.PI * v) ** 0.35 - 0.002;
    return [box(sin, 2.3) * (0.1495 + r), 0.108 - 0.041 * v, 0.001 + box(cos, 2.3) * ((cos > 0 ? 0.1065 : 0.1025) + r)];
  }, { region: CLOTH.belt, rig: [PELVIS, PELVIS, 0], inside: [0, 0.09, 0] });

  for (const side of [1, -1]) {
    const first = SIDE + (side > 0 ? 0 : PER_SIDE);
    /** down a limb: the upper bone, the half-turned one around the joint, the lower bone */
    const bent = (joint: number, reach: number, upper: number, mid: number, lower: number) => (p: V3): Weights => {
      const d = joint - p[1];
      return d < 0 ? [first + upper, first + mid, smooth(d, -reach, 0)] : [first + mid, first + lower, smooth(d, 0, reach)];
    };
    const [shoulder, elbow, hip, knee] = [bind.shoulder[1], bind.elbow[1], bind.hip[1], bind.knee[1]];

    // the short sleeve over a round deltoid, open at the hem
    s.add(n(20, 9), n(16, 8), limb([
      [-0.036, 0, 0, 0, 0], [-0.034, 0.018, 0.03, 0.024, 0.024], [-0.025, 0.037, 0.05, 0.043, 0.044], [-0.007, 0.0515, 0.056, 0.054, 0.056],
      [0.02, 0.0595, 0.054, 0.0585, 0.0605], [0.055, 0.0605, 0.052, 0.059, 0.0605], [0.09, 0.059, 0.052, 0.0585, 0.059],
      [0.13, 0.058, 0.0525, 0.059, 0.059], [0.162, 0.059, 0.0535, 0.0605, 0.0605], [0.166, 0.056, 0.0505, 0.057, 0.057], [0.15, 0.046, 0.044, 0.047, 0.047],
    ], bind.shoulder, side), {
      region: CLOTH.sleeve, uv: byLength(shoulder + 0.036, shoulder - 0.166),
      // the cap is the deltoid, half turned between the chest and the arm; under it the arm takes over
      rig: (p) => [first + DELT, first + UPPER, smooth(shoulder - p[1], -0.012, 0.095)],
    });

    // the undersleeve: the end of the biceps, the elbow, the forearm and the wrist
    const L = b.upper;
    const wrist = WRIST[hands];
    const arm = bent(elbow, 0.055, UPPER, ELBOW, FORE);
    const toHand = wristRig(first, elbow, wrist);
    s.add(n(18, 9), n(26, 13), limb([
      [0.13, 0.046, 0.044, 0.05, 0.047], [0.18, 0.045, 0.043, 0.0505, 0.047], [0.225, 0.042, 0.04, 0.047, 0.045], [L - 0.03, 0.0405, 0.039, 0.042, 0.043],
      [L, 0.041, 0.04, 0.04, 0.0425], [L + 0.03, 0.044, 0.041, 0.041, 0.042], [L + 0.07, 0.046, 0.041, 0.0425, 0.042],
      [L + 0.115, 0.043, 0.0385, 0.04, 0.039], [L + 0.165, 0.0365, 0.034, 0.034, 0.033], [L + 0.215, 0.0305, 0.029, 0.0275, 0.027],
      [L + wrist - 0.018, 0.0288, 0.0275, 0.0245, 0.0245], [L + wrist, 0.028, 0.027, 0.0238, 0.0238],
    ], bind.shoulder, side), {
      region: CLOTH.under, uv: byLength(shoulder - 0.13, shoulder - L - wrist),
      rig: (p) => (elbow - p[1] > wrist - 0.05 ? toHand(p) : arm(p)),
    });

    // the pants: a round hip that turns inside the seat, the thigh, the knee, a loose drape gathered under it
    const T = b.thigh;
    const hem = T + 0.215;
    const leg = bent(knee, 0.085, THIGH, KNEE, SHIN);
    s.add(n(24, 11), n(40, 18), limb([
      [-0.078, 0, 0, 0, 0], [-0.074, 0.028, 0.03, 0.03, 0.032], [-0.055, 0.054, 0.058, 0.058, 0.061], [-0.025, 0.072, 0.072, 0.078, 0.081],
      [0.02, 0.08, 0.077, 0.089, 0.0905], [0.075, 0.0815, 0.077, 0.0925, 0.092], [0.15, 0.081, 0.0745, 0.0915, 0.087],
      [0.23, 0.0765, 0.071, 0.086, 0.079], [0.31, 0.07, 0.067, 0.0775, 0.071], [T - 0.065, 0.0665, 0.0635, 0.0705, 0.066],
      [T - 0.02, 0.0645, 0.062, 0.0685, 0.0625], [T + 0.02, 0.063, 0.061, 0.0665, 0.0625], [T + 0.065, 0.0615, 0.0605, 0.061, 0.0665],
      [T + 0.115, 0.063, 0.0615, 0.058, 0.0725], [T + 0.16, 0.0635, 0.0615, 0.0575, 0.0735], [T + 0.195, 0.0605, 0.0585, 0.055, 0.0685],
      [hem, 0.0545, 0.053, 0.05, 0.0605], [hem + 0.003, 0.05, 0.049, 0.046, 0.056], [hem - 0.015, 0.042, 0.042, 0.04, 0.046],
    ], bind.hip, side), {
      region: CLOTH.leg, uv: byLength(hip + 0.078, hip - hem - 0.003),
      // the top of the thigh turns inside the seat: from the pelvis through the half-turned hip into the thigh
      rig: (p) => {
        const d = hip - p[1];
        if (d < 0) return [PELVIS, first + HAUNCH, smooth(d, -0.075, 0)];
        if (d < 0.15) return [first + HAUNCH, first + THIGH, smooth(d, 0, 0.15)];
        return leg(p);
      },
    });

    // the sock over the calf
    s.add(n(18, 9), n(14, 7), limb([
      [0.17, 0.05, 0.05, 0.043, 0.057], [0.215, 0.0495, 0.0505, 0.0425, 0.0585], [0.255, 0.0465, 0.0475, 0.041, 0.054], [0.3, 0.041, 0.0415, 0.0385, 0.0465],
      [0.345, 0.0355, 0.0355, 0.0365, 0.04], [0.385, 0.0335, 0.0335, 0.0365, 0.0375], [b.shin - 0.012, 0.0355, 0.0355, 0.039, 0.039], [b.shin + 0.02, 0.036, 0.036, 0.042, 0.042],
    ], bind.knee, side), { region: CLOTH.sock, rig: [first + SHIN, first + SHIN, 0], uv: byLength(knee - 0.17, knee - b.shin - 0.02) });
  }
  return s;
}

/** Half widths and heights of a shoe from the heel to the toe: [along, half width, top over the ground]. */
const SHOE = profile([
  [-0.074, 0.004, 0.046], [-0.071, 0.02, 0.07], [-0.058, 0.0305, 0.09], [-0.035, 0.0355, 0.0985], [-0.005, 0.037, 0.0985], [0.028, 0.0375, 0.0905],
  [0.062, 0.0405, 0.0745], [0.1, 0.0455, 0.059], [0.14, 0.0485, 0.0495], [0.172, 0.0455, 0.0435], [0.196, 0.0355, 0.0375], [0.209, 0.022, 0.031], [0.215, 0.004, 0.022],
]);
const GROUND = -0.08;

function sculptGear({ build: b, hands, helmet: hard, detail, roster }: Look): Sculpt {
  const s = new Sculpt();
  const bind = bindOf(b);
  const n = (k: number, least = 4) => Math.max(least, Math.round(k * detail));
  const chest = bind.chest[1];
  const trunk = trunkRig(bind);
  const onHead = (at: Surface): Surface => (u, v) => {
    const p = at(u, v);
    return [p[0], p[1] + bind.head[1], p[2] + bind.head[2]];
  };
  const inHead: V3 = [0, bind.head[1], 0];
  const head: Weights = [HEAD, HEAD, 0];

  // --- head, ears and neck
  s.add(n(46, 22), n(50, 24), onHead(skull), { region: GEAR.head, rig: head, uv: (u, _, p) => [u, skullV([0, p[1] - bind.head[1], 0])] });
  for (const side of [1, -1]) {
    s.add(n(14, 7), n(12, 7), onHead((u, v) => {
      const [x, y, z] = egg([0, 0, 0], [0.0085, 0.0305, 0.0175])(u, v);
      // the hollow of the ear inside its rim, narrower at the lobe, turned out from the head
      const dent = x > 0 ? 0.0085 * bump(y, 0.003, 0.0165) * bump(z, 0.002, 0.0085) : 0;
      const w = z * (1 - 0.28 * smooth(y, 0, -0.03));
      return [side * (0.0745 + (x - dent) * 0.94 - w * 0.34), y - 0.009, -0.009 + w * 0.94 + x * 0.34];
    }), {
      region: GEAR.skin, rig: head,
      // the hollow is in the shade
      uv: (u, _, p) => [u, 0.3 + (u < 0.5 ? 0.6 * bump(p[1] - bind.head[1], -0.006, 0.014) * bump(p[2] - bind.head[2], -0.006, 0.0095) : 0)],
    });
  }
  // the neck, from well up inside the skull down into the collar: [over the foot of the neck, half width, front, back, middle].
  // Its top leans forward into the base of the skull; it widens to the trapezius at its foot
  const neck = profile([
    [0.128, 0.05, 0.048, 0.05, 0.004], [0.105, 0.053, 0.051, 0.054, -0.004], [0.078, 0.0555, 0.0525, 0.057, -0.011], [0.05, 0.0575, 0.054, 0.059, -0.014],
    [0.025, 0.062, 0.056, 0.062, -0.013], [-0.002, 0.071, 0.06, 0.068, -0.01], [-0.02, 0.08, 0.064, 0.074, -0.008],
  ]);
  const neckFoot = bind.neck[1];
  s.add(n(20, 10), n(10, 6), (u, v) => {
    const a = TAU * u;
    const [y, rx, front, back, mid] = neck(v);
    // the cords of the neck run from behind the ears to the pit of the throat
    const cord = 0.0025 * bump(Math.abs(Math.atan2(Math.sin(a), Math.cos(a))), lerp(1.35, 0.4, v), 0.22);
    return [Math.sin(a) * (rx + cord), neckFoot + y, mid + Math.cos(a) * ((Math.cos(a) > 0 ? front : back) + cord)];
  }, {
    region: GEAR.skin, uv: (u, v) => [u, 0.75 - 0.5 * v],
    // the chest, the half-turned neck, the head: never two bones further apart than half the turn of the head
    rig: (p) => {
      const d = p[1] - neckFoot;
      return d < 0.048 ? [CHEST, NECK, smooth(d, 0.012, 0.048)] : [NECK, HEAD, smooth(d, 0.048, NECK_PIVOT + 0.03)];
    },
  });

  // --- cap or helmet
  if (hard) {
    s.add(n(52, 26), n(26, 14), onHead((u, v) => helmet(crownTurn(u), v)), {
      region: GEAR.crown, rig: head, uv: (u, _, p) => [u, (HELMET_TOP - p[1] + bind.head[1]) / (HELMET_TOP - HELMET_LOW)],
    });
    // the edge turned in, and the dark padding behind it
    s.add(n(52, 26), 4, onHead((u, v) => {
      const p = helmet(crownTurn(u), 1, -0.012 * smooth(v, 0, 0.5));
      p[1] += 0.045 * smooth(v, 0.4, 1);
      return p;
    }), { region: GEAR.lining, rig: head, inside: [0, bind.head[1] - 1, 0] });
    s.add(n(26, 12), 8, onHead(bill(0.058, 0.0905, 0.1035, 0.031)), {
      region: GEAR.visor, rig: head, uv: (u, v) => [u, v < 0.5 ? 2 * v : 0.96],
    });
  } else {
    s.add(n(36, 18), n(20, 10), onHead((u, v) => cap(crownTurn(u), v)), {
      region: GEAR.crown, rig: head, uv: (u, _, p) => [u, clamp((CROWN_TOP - p[1] + bind.head[1]) / 0.1135, 0, 1)],
    });
    // the button
    s.add(8, 4, onHead(egg([0, 0.1328, -0.004], [0.0075, 0.0022, 0.0075])), { region: GEAR.visor, rig: head, uv: () => [0.5, 0.06] });
    const brim = bill(0.07, 0.083, 0.0975, 0.027);
    // two pieces: the underside is dark, so that it does not light the face
    s.add(n(26, 12), 5, onHead((u, v) => brim(u, v * 0.5)), { region: GEAR.visor, rig: head, inside: [0, bind.head[1] - 1, 0.1] });
    s.add(n(26, 12), 5, onHead((u, v) => brim(u, 0.5 + v * 0.5)), { region: GEAR.visorUnder, rig: head, inside: [0, bind.head[1] + 1, 0.1] });
  }
  // the emblem over the bill
  s.add(8, 6, onHead((u, v) => {
    const a = (u - 0.5) * 0.74;
    return hard ? helmet(a, 0.42 + 0.28 * v, 0.0012) : cap(a, 0.39 + 0.22 * v, 0.0012);
  }), { region: GEAR.emblem, rig: head, inside: inHead, letters: true });

  // --- lettering on the jersey
  const sewn = (middle: number, y0: number, y1: number, half: number, region: Region, cell: boolean) => {
    const way = Math.cos(middle) > 0 ? 1 : -1;
    s.add(n(14, 8), n(8, 6), (u, v) => {
      const t = jerseyAt(lerp(y0, y1, v));
      const x = clamp((way * (2 * u - 1) * half) / TORSO(t)[1], -1, 1);
      const turn = Math.asin(Math.sign(x) * Math.abs(x) ** (TORSO_E / 2));
      const p = jersey(way > 0 ? turn : Math.PI - turn, t, 0.0032);
      p[1] += chest;
      return p;
    }, {
      region: cell ? [region[0], region[1], 128, 128] : region,
      rig: trunk,
      inside: [0, chest + 0.25, 0], letters: true, roster: cell,
    });
  };
  sewn(0, 0.37, 0.25, 0.12, GEAR.word, false);
  sewn(Math.PI, 0.385, 0.155, 0.115, roster ? GEAR.roster : GEAR.number, roster);

  for (const side of [1, -1]) {
    const first = SIDE + (side > 0 ? 0 : PER_SIDE);

    // --- spikes: a shaped upper on a white midsole
    const foot = (at: Surface): Surface => (u, v) => {
      const p = at(u, v);
      return [side * (bind.ankle[0] + p[0]), bind.ankle[1] + p[1], p[2]];
    };
    const onFoot: Weights = [first + FOOT, first + FOOT, 0];
    /** the foot is straighter on its inner side, and the toe box leans that way */
    const lean = (z: number) => -0.007 * smooth(z, 0.02, 0.19);
    s.add(n(16, 8), n(24, 12), foot((u, v) => {
      const [z, w, top] = SHOE(v);
      const a = Math.PI * u;
      return [lean(z) + w * box(Math.cos(a), 2.6), GROUND + 0.012 + (top - 0.012) * box(Math.max(0, Math.sin(a)), 2.3), z];
    }), { region: GEAR.shoe, rig: onFoot, inside: [side * bind.ankle[0], bind.ankle[1] - 0.06, 0.05] });
    s.add(n(14, 8), n(24, 12), foot((u, v) => {
      const [z, w] = SHOE(v);
      const a = TAU * u;
      return [lean(z) + (w + 0.0035) * box(Math.sin(a), 5), GROUND + 0.0095 + 0.0095 * box(Math.cos(a), 5), z * 1.012];
    }), { region: GEAR.sole, rig: onFoot, uv: (_, v, p) => [v, clamp((bind.ankle[1] + GROUND + 0.019 - p[1]) / 0.019, 0, 1)] });

    if (hands === 'bat') sculptGrip(s, side, first, bind, n);
    else if (side > 0) sculptGlove(s, first, bind, n);
    else sculptHand(s, side, first, bind, n);
  }
  return s;
}

type Sides = (k: number, least?: number) => number;

/** A batting glove closed around the handle: the bat runs along y through the origin of the hand, the forearm comes from -z. */
function sculptGrip(s: Sculpt, side: number, first: number, bind: Bind, n: Sides) {
  const [hx, hy, hz] = bind.hand;
  const hand = (at: Surface): Surface => (u, v) => {
    const p = at(u, v);
    return [side * (hx + p[0]), hy + p[1], hz + p[2]];
  };
  const rig: Weights = [first + HAND, first + HAND, 0];
  // the back of the hand
  s.add(n(18, 10), n(12, 8), hand((u, v) => {
    const [x, y, z] = egg([0, 0, 0], [0.03, 0.0425, 0.0205], 2.5)(u, v);
    return [x + 0.006, y, z - 0.0265 + 0.1 * Math.abs(x)];
  }), { region: GEAR.grip, rig, uv: (u, v) => [u, 0.51 + 0.23 * v] });
  // four fingers one over the other, from the knuckles round the handle
  for (let f = 0; f < 4; f++) {
    const y = 0.0305 - f * 0.0203;
    const r = f === 3 ? 0.0098 : 0.0112;
    const way: V3[] = [];
    for (let k = 0; k <= 7; k++) {
      const a = lerp(2.55, -2.2, k / 7);
      const R = 0.0148 + r + 0.006 * (1 - smooth(k, 0, 2));
      way.push([Math.sin(a) * R * 1.04, y + 0.003 * (k / 7), Math.cos(a) * R]);
    }
    s.add(n(9, 6), n(16, 9), hand(tube(way, finger(r))), { region: GEAR.grip, rig, uv: (u, v) => [v, 0.02 + 0.08 * f + 0.07 * u] });
  }
  // the thumb laid over them from the other side
  s.add(n(9, 6), n(12, 7), hand(tube([
    [-0.022, 0.012, -0.026], [-0.031, 0.026, -0.008], [-0.026, 0.037, 0.014], [-0.008, 0.041, 0.027], [0.006, 0.04, 0.028],
  ], finger(0.0125))), { region: GEAR.grip, rig, uv: (u, v) => [v, 0.36 + 0.1 * u] });
  // the cuff with its strap, on the wrist
  const [ex, ey, ez] = bind.elbow;
  const w = WRIST.bat;
  s.add(n(18, 10), n(8, 5), limb([
    [w - 0.05, 0.03, 0.0285, 0.0255, 0.0255], [w - 0.048, 0.0325, 0.031, 0.028, 0.028], [w - 0.02, 0.0325, 0.031, 0.028, 0.028],
    [w + 0.004, 0.0335, 0.032, 0.029, 0.029], [w + 0.022, 0.03, 0.03, 0.026, 0.026], [w + 0.03, 0, 0, 0, 0],
  ], [ex, ey, ez], side), { region: GEAR.grip, rig: wristRig(first, ey, w), uv: (u, v) => [u, 0.77 + 0.21 * v] });
}

/** The fielder's glove on the left hand: a dish of leather, its fingers away from the wrist, its pocket ahead. */
function sculptGlove(s: Sculpt, first: number, bind: Bind, n: Sides) {
  const [ex, ey, ez] = bind.elbow;
  const middle = ey - WRIST.glove - 0.098;
  const rig: Weights = [first + FORE, first + FORE, 0];
  /** the outline, `a` = 0 at the finger tips, toward the thumb with it */
  const outline = (a: number) => {
    const t = Math.atan2(Math.sin(a), Math.cos(a));
    const tips = 0.075 * Math.cos((t + 0.1) * 11) * (1 - smooth(Math.abs(t + 0.12), 0.72, 0.95));
    const crotch = -0.05 * bump(t, 0.98, 0.17) + 0.05 * bump(t, 1.42, 0.3) + 0.03 * bump(t, -1.2, 0.4);
    return 1 + tips + crotch;
  };
  const sheet = (r: number, a: number, back: number): V3 => {
    const k = outline(a) * r;
    const x = Math.sin(a) * k * 0.099;
    const y = Math.cos(a) * k * (Math.cos(a) > 0 ? 0.13 : 0.1);
    // the pocket: deep in the middle, the fingers and the thumb closing over it
    const dish = -0.018 + 0.036 * r * r + 0.018 * r ** 4 * Math.max(0, Math.cos(a));
    const stall = 0.0055 * Math.cos((a + 0.1) * 11) * smooth(r, 0.3, 0.7) * (1 - smooth(Math.abs(Math.atan2(Math.sin(a), Math.cos(a)) + 0.12), 0.72, 0.95));
    const thick = 0.03 * (1 - r * r) + 0.009 + stall;
    return [ex + x, middle - y, ez + dish - back * thick];
  };
  const flat = (_u: number, _v: number, p: V3) => [0.5 + (p[0] - ex) / 0.232, 0.5 + (p[1] - middle) / 0.284] as const;
  s.add(n(44, 24), n(9, 6), (u, v) => sheet(v, TAU * u, 0), { region: GEAR.palm, rig, uv: flat, inside: [ex, middle, -1] });
  s.add(n(44, 24), n(9, 6), (u, v) => sheet(v, TAU * u, 1), { region: GEAR.back, rig, uv: flat, inside: [ex, middle, 1] });
  // the rolled and laced edge
  s.add(n(6, 5), n(48, 26), (u, v) => {
    const a = TAU * v;
    const p = sheet(1, a, 0.5);
    const r = 0.0066;
    return [p[0] + Math.sin(a) * r * Math.cos(TAU * u), p[1] - Math.cos(a) * r * Math.cos(TAU * u), p[2] + r * Math.sin(TAU * u)];
  }, { region: GEAR.back, rig, uv: (_, v) => [0.5 + 0.45 * Math.sin(TAU * v), 0.5 - 0.45 * Math.cos(TAU * v)], inside: [ex, middle, ez] });
  // the hand going in, and the strap around the wrist
  const w = WRIST.glove;
  s.add(n(16, 9), n(8, 5), limb([
    [w - 0.024, 0.03, 0.03, 0.026, 0.026], [w - 0.022, 0.036, 0.036, 0.031, 0.031], [w, 0.041, 0.041, 0.032, 0.033], [w + 0.022, 0.05, 0.05, 0.03, 0.034], [w + 0.05, 0.05, 0.05, 0.012, 0.03],
  ], [ex, ey, ez], 1), { region: GEAR.back, rig, uv: (u, v) => [0.24 + 0.17 * u, 0.735 + 0.09 * v] });
}

/** The bare hand: two fingers over the back of a ball, the thumb in front of it, the others curled beside. */
function sculptHand(s: Sculpt, side: number, first: number, bind: Bind, n: Sides) {
  const [ex, ey, ez] = bind.elbow;
  const wristY = ey - WRIST.glove;
  const at = (surface: Surface): Surface => (u, v) => {
    const p = surface(u, v);
    return [side * (ex + p[0]), ey - p[1], ez + p[2]];
  };
  const skin: Omit<Skin, 'region'> = {
    rig: (p) => [first + FORE, first + HAND, smooth(wristY - p[1], -0.025, 0.025)],
    uv: (u, v) => [u, 0.12 + 0.4 * v],
  };
  s.add(n(16, 9), n(12, 7), at(egg([0, 0.302, -0.011], [0.0375, 0.045, 0.0165], 2.4)), { region: GEAR.skin, ...skin });
  s.add(n(12, 8), 3, at((u, v) => [0.027 * Math.sin(TAU * u), 0.255 + 0.035 * v, -0.004 + 0.022 * Math.cos(TAU * u)]), { region: GEAR.skin, ...skin });
  const fingers: ReadonlyArray<readonly [number, readonly V3[]]> = [
    [0.0092, [[0.023, 0.325, -0.016], [0.02, 0.35, -0.038], [0.016, 0.378, -0.04], [0.013, 0.4, -0.022]]],
    [0.0096, [[0.003, 0.33, -0.017], [0.001, 0.355, -0.041], [-0.002, 0.384, -0.042], [-0.004, 0.407, -0.02]]],
    [0.0092, [[-0.016, 0.327, -0.016], [-0.024, 0.35, -0.033], [-0.034, 0.37, -0.026], [-0.035, 0.38, -0.008]]],
    [0.008, [[-0.029, 0.318, -0.012], [-0.038, 0.336, -0.022], [-0.045, 0.352, -0.014], [-0.043, 0.36, 0.001]]],
    [0.0108, [[0.027, 0.285, -0.004], [0.039, 0.31, 0.012], [0.037, 0.337, 0.029], [0.023, 0.358, 0.04]]],
  ];
  for (const [r, way] of fingers) s.add(n(9, 6), n(12, 6), at(tube(way, finger(r))), { region: GEAR.skin, ...skin });
}

// ---------------------------------------------------------------------------------------------------------------------
// Drawing it
// ---------------------------------------------------------------------------------------------------------------------

/** The glow of the banks over the outfield along the edge of a body: it parts the players from the dark behind them. */
const RIM = /* glsl */ `
  float edge = 1. - saturate(dot(normal, normalize(vViewPosition)));
  float above = smoothstep(-.35, .7, (vec4(normal, 0.) * viewMatrix).y);
  totalEmissiveRadiance += (diffuseColor.rgb * .55 + .02) * vec3(.72, .82, 1.) * edge * edge * edge * above;`;

function bend(material: THREE.MeshStandardMaterial, bones: THREE.DataTexture) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uBones = { value: bones };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', /* glsl */ `#include <common>
        attribute vec4 rig;
        uniform highp sampler2D uBones;
        vec4 boneRow(float bone, int row){ return texelFetch(uBones, ivec2(int(bone + .5) * ${ROWS} + row, gl_InstanceID), 0); }`)
      .replace('#include <uv_vertex>', /* glsl */ `#include <uv_vertex>
        #ifdef USE_MAP
          vMapUv += rig.w * vec2(float(gl_InstanceID % 4), -float(gl_InstanceID / 4)) * .125;
        #endif`)
      .replace('#include <beginnormal_vertex>', /* glsl */ `
        vec4 row0 = mix(boneRow(rig.x, 0), boneRow(rig.y, 0), rig.z);
        vec4 row1 = mix(boneRow(rig.x, 1), boneRow(rig.y, 1), rig.z);
        vec4 row2 = mix(boneRow(rig.x, 2), boneRow(rig.y, 2), rig.z);
        vec3 objectNormal = vec3(dot(row0.xyz, normal), dot(row1.xyz, normal), dot(row2.xyz, normal));`)
      .replace('#include <begin_vertex>', /* glsl */ `
        vec4 standing = vec4(position, 1.);
        vec3 transformed = vec3(dot(row0, standing), dot(row1, standing), dot(row2, standing));`);
    shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${RIM}`);
  };
  material.customProgramCacheKey = () => 'player';
}

export interface PlayerBodyOptions {
  team: Team;
  build: Build;
  hands: Hands;
  helmet?: boolean;
  /** how many of them are drawn at once */
  count?: number;
  /** 1 = seen close up */
  detail?: number;
  /** px of the painted sheets */
  sheet?: number;
  roster?: boolean;
}

/** One or more players in the same kit, drawn in two calls. */
export class PlayerBody {
  readonly cloth: THREE.InstancedMesh;
  readonly gear: THREE.InstancedMesh;
  /** the bones as they are sent to the GPU: rows of matrices, BONES to a player */
  readonly bones: Float32Array;
  private readonly boneMap: THREE.DataTexture;
  private readonly writer: BoneWriter;
  private readonly textures: THREE.Texture[] = [];
  private readonly letters: ReadonlyArray<readonly [number, number, number]>;
  private mirrored = false;

  constructor(o: PlayerBodyOptions) {
    const { team, build, hands, helmet: hard = false, count = 1, detail = 1, sheet = SHEET, roster = false } = o;
    this.bones = new Float32Array(BONES * ROWS * 4 * count);
    this.boneMap = new THREE.DataTexture(this.bones, BONES * ROWS, count, THREE.RGBAFormat, THREE.FloatType);
    this.writer = new BoneWriter(this.bones, bindOf(build));
    const look: Look = { build, hands, helmet: hard, detail, roster };
    const gear = sculptGear(look);
    this.letters = gear.letters;

    const keep = <T extends THREE.Texture | null>(t: T): T => {
      if (t) this.textures.push(t);
      return t;
    };
    const k = sheet / SHEET;
    const fine = sheet / 4;
    const clothFinish = keep(paint(fine, fine, (g) => paintClothFinish(g, k / 4), { data: true }));
    const gearFinish = keep(paint(fine, fine, (g) => paintGearFinish(g, k / 4, hard), { data: true }));
    // the finish sheets carry the numbers; without a page to paint them on, plain cloth
    const material = (map: THREE.Texture | null, finish: THREE.Texture | null, extra: THREE.MeshStandardMaterialParameters) => {
      const m = new THREE.MeshStandardMaterial({
        map, roughnessMap: finish, metalnessMap: finish, roughness: finish ? 1 : 0.8, metalness: finish ? 1 : 0, ...extra,
      });
      bend(m, this.boneMap);
      return m;
    };
    const physical = (map: THREE.Texture | null, finish: THREE.Texture, extra: THREE.MeshPhysicalMaterialParameters) => {
      const m = new THREE.MeshPhysicalMaterial({
        map, roughnessMap: finish, metalnessMap: finish, roughness: 1, metalness: 1,
        clearcoat: 1, clearcoatMap: finish, clearcoatRoughness: 0.06, ...extra,
      });
      bend(m, this.boneMap);
      return m;
    };
    const relief = detail < 1 ? null : keep(paint(sheet / 2, sheet / 2, (g) => paintClothRelief(g, k / 2), { data: true }));
    const cloth = material(
      keep(paint(sheet, sheet, (g) => paintCloth(g, team, k), { anisotropy: 8 })), clothFinish, relief ? { bumpMap: relief, bumpScale: 1.6 } : {},
    );
    // the lettering is cut out of its sheet; its edge is as smooth as the picture's
    const gearMap = keep(paint(sheet, sheet, (g) => paintGear(g, team, k, hard), { anisotropy: 8 }));
    // a batting helmet is lacquered polycarbonate: a clear coat over its paint (and the patent of the spikes), where the
    // red of the finish sheet says so; caps stay matte cloth, and the fielders keep the cheaper material
    const kit = hard && gearFinish
      ? physical(gearMap, gearFinish, { alphaTest: 0.5, alphaToCoverage: true })
      : material(gearMap, gearFinish, { alphaTest: 0.5, alphaToCoverage: true });
    const mesh = (geometry: THREE.BufferGeometry, m: THREE.Material) => {
      const out = new THREE.InstancedMesh(geometry, m, count);
      out.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      // the geometry stands where it was sculpted, not where the bones put it
      out.frustumCulled = false;
      return out;
    };
    this.cloth = mesh(sculptCloth(look).build(), cloth);
    this.gear = mesh(gear.build(), kit);
  }

  /** Bends player `i` to his joints; `bat` = the way the bat in his hands points (unit); `wrist` = optional throwing wrist snap. */
  pose(i: number, j: BodyJoints, bat: THREE.Vector3 | null = null, wrist: WristSnap | null = null) {
    this.writer.write(i, j, bat, wrist);
    this.boneMap.needsUpdate = true;
  }

  /** Puts player `i` somewhere; the joints are in his own frame. */
  place(i: number, m: THREE.Matrix4) {
    for (const mesh of [this.cloth, this.gear]) {
      m.toArray(mesh.instanceMatrix.array, i * 16);
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  /** Turns the lettering round, so that it reads on a figure mirrored by its parent. */
  mirror(on: boolean) {
    if (on === this.mirrored) return;
    this.mirrored = on;
    const uv = this.gear.geometry.attributes.uv;
    for (const [first, columns, rows] of this.letters) {
      for (let r = 0; r < rows; r++) {
        const a = first + r * columns;
        for (let l = a, b = a + columns - 1; l < b; l++, b--) {
          const left = uv.getX(l);
          uv.setX(l, uv.getX(b));
          uv.setX(b, left);
        }
      }
    }
    uv.needsUpdate = true;
  }

  dispose() {
    for (const mesh of [this.cloth, this.gear]) {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
    }
    this.boneMap.dispose();
    for (const t of this.textures) t.dispose();
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The bat
// ---------------------------------------------------------------------------------------------------------------------

export interface BatModel {
  mesh: THREE.Mesh;
  dispose: () => void;
}

/** A turned bat, its knob at the origin and its tip up. `rows` = [radius, height] from the knob to the tip (m). */
export function createBat(rows: ReadonlyArray<readonly [number, number]>): BatModel {
  const length = rows[rows.length - 1][1];
  const geometry = new THREE.LatheGeometry(rows.map(([r, y]) => new THREE.Vector2(r, y)), 28);
  // the wood by its real length, not by the rows of the profile
  const { position, uv } = geometry.attributes;
  for (let i = 0; i < position.count; i++) uv.setY(i, position.getY(i) / length);
  const map = paint(256, 1024, (g) => paintBat(g, 256, 1024), { anisotropy: 8 });
  const finish = paint(16, 256, (g) => paintBatFinish(g, 16, 256), { data: true });
  // the flame of the grain stands in the lacquer a little: the dark late wood is the low part of the relief
  const material = new THREE.MeshStandardMaterial({
    map, roughnessMap: finish, metalnessMap: finish, roughness: finish ? 1 : 0.4, metalness: finish ? 1 : 0, color: map ? '#ffffff' : '#b07a42',
    bumpMap: map, bumpScale: map ? 0.35 : 1,
  });
  return {
    mesh: new THREE.Mesh(geometry, material),
    dispose: () => {
      geometry.dispose();
      material.dispose();
      map?.dispose();
      finish?.dispose();
    },
  };
}
