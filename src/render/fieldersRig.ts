import * as THREE from 'three';
import {
  createFielderState, FIELDER_HOME, FIELDER_IDS, fielderStateAt, THROW_RELEASE, type FielderPoseState, type FieldingPlay,
} from '../sim/fielding';
import { GRAVITY_MS2 } from '../sim/physics';
import { createJoints, HEAD_TOP, SEG, solveTwoBone, type PitcherJoints } from './pitcherRig';
import { Ribbon } from './shaders';

/**
 * The seven fielders behind the pitcher, at their real size in their real places, in the road greys of the pitcher.
 * They are posed from the plan of the play; every body is made of the same two shapes, drawn as instances, so that all
 * of them together cost three draw calls. Nothing is allocated while they move.
 *
 * A fielder is posed in his own frame: origin on the ground between his feet, +z ahead, +y up, +x his left (the glove).
 */

const RAD = Math.PI / 180;
const { clamp, lerp, smoothstep: smooth } = THREE.MathUtils;
const ANKLE_H = 0.08;
/** Metres over the ground of one full stride, left and right. */
const STRIDE_M = 3.7;
/** Seconds for a body to change from one attitude to the next. */
const POSE_TAU = 0.07;
/** Pace of the jog back to his place between two plays (m/s), and the longest it takes (s). */
const BACK_MS = 6;
const BACK_S = 0.9;

// ---------------------------------------------------------------------------------------------------------------------
// The pose of one fielder
// ---------------------------------------------------------------------------------------------------------------------

/** Attitudes a body eases between. Head angles in rad. */
const C = { run: 0, crouch: 1, hands: 2, throw: 3, headYaw: 4, headPitch: 5 } as const;
const NC = 6;

const euler = new THREE.Euler();
const aim = new THREE.Vector3();
const reach = new THREE.Vector3();
const pole = new THREE.Vector3();

export class FielderPoser {
  readonly joints: PitcherJoints = createJoints();
  private readonly c = new Float64Array(NC);
  private readonly goal = new Float64Array(NC);
  private fresh = true;

  /**
   * `look` = what he keeps his eyes on (scene frame); `alert` = 0 at ease .. 1 on his toes for the pitch;
   * `dt`, `time` (s) ease the attitudes and drive the breathing.
   */
  pose(st: FielderPoseState, look: THREE.Vector3, alert: number, dt: number, time: number, breath: number): PitcherJoints {
    const { joints: j, c, goal: g } = this;
    const { phase, progress: p, glove, hand } = st;
    const sin = Math.sin(st.yawRad);
    const cos = Math.cos(st.yawRad);
    /** a point of the field, in his own frame */
    const local = (x: number, y: number, z: number, out: THREE.Vector3) => {
      const dx = x - st.pos[0];
      const dy = y - st.pos[1];
      return out.set(dy * sin - dx * cos, z - st.lift, dx * sin + dy * cos);
    };

    // --- the attitude he is in
    g[C.run] = phase === 'run' ? smooth(st.speed, 0.3, 3) : 0;
    g[C.crouch] = phase === 'ready' ? 0.55 + 0.45 * alert : phase === 'field' ? 0.4 : phase === 'cover' ? 0.3 : phase === 'throw' ? 0.15 : 0;
    g[C.hands] = phase === 'ready' ? 1 : phase === 'field' ? 0.8 : phase === 'cover' ? 0.7 : 0;
    g[C.throw] = phase === 'throw' ? 1 : 0;
    local(look.x, -look.z, look.y, aim);
    aim.y -= 1.6;
    g[C.headYaw] = clamp(Math.atan2(aim.x, aim.z), -1.25, 1.25);
    g[C.headPitch] = clamp(-Math.atan2(aim.y, Math.hypot(aim.x, aim.z)), -1, 0.8);
    const k = this.fresh ? 1 : 1 - Math.exp(-dt / POSE_TAU);
    this.fresh = false;
    for (let i = 0; i < NC; i++) c[i] += (g[i] - c[i]) * k;

    // --- where the glove, or the throwing hand, has to be: he bends down or stretches up for it
    local(st.target[0], st.target[1], st.target[2], reach);
    const low = glove * (1 - smooth(reach.y, 0.35, 1.05));
    const high = glove * smooth(reach.y, 1.45, 1.9);
    const run = c[C.run];
    const thr = c[C.throw];
    const crouch = Math.max(c[C.crouch], low) * (1 - high) * (1 - run);
    const stretch = phase === 'cover' ? glove * (1 - smooth(p, 0.9, 1) * 0.3) : 0;

    // --- trunk
    const cycle = (st.runM / STRIDE_M) * 2 * Math.PI;
    const s1 = Math.sin(cycle);
    const c1 = Math.cos(cycle);
    const sway = breath * Math.sin(time * 2.1 + st.pos[0]) * (1 - run);
    const py = 0.95 - 0.2 * crouch - 0.24 * low - 0.06 * run - 0.08 * thr - 0.1 * stretch + 0.03 * run * Math.abs(c1) + 0.006 * sway;
    const cocked = thr * smooth(p, 0.04, 0.22) * (1 - smooth(p, 0.32, THROW_RELEASE + 0.03));
    const through = thr * smooth(p, THROW_RELEASE - 0.05, 0.7) * (1 - smooth(p, 0.86, 1));
    const lean = (3 + 36 * crouch + 34 * low + 13 * run - 6 * high - 6 * cocked + 34 * through + 14 * stretch + sway) * RAD;
    const twist = (-72 * cocked + 32 * through + run * 9 * s1) * RAD;
    j.pelvis.set(0.02 * sway * crouch, py, -0.26 * Math.sin(lean) * (1 - run));
    j.pelvisQ.setFromEuler(euler.set(lean * 0.4, twist * 0.55, 0, 'YXZ'));
    j.chest.set(0, 0.08, 0).applyQuaternion(j.pelvisQ).add(j.pelvis);
    j.chestQ.setFromEuler(euler.set(lean, twist, 0, 'YXZ'));
    j.shoulderL.set(0.19, 0.42, -0.01).applyQuaternion(j.chestQ).add(j.chest);
    j.shoulderR.set(-0.19, 0.42, -0.01).applyQuaternion(j.chestQ).add(j.chest);
    j.neck.set(0, 0.47, 0).applyQuaternion(j.chestQ).add(j.chest);
    j.headQ.setFromEuler(euler.set(c[C.headPitch], c[C.headYaw], 0, 'YXZ'));
    j.head.set(0, 0.115, 0.02).applyQuaternion(j.headQ).add(j.neck);

    // --- legs: feet on the ground, and the stride of a run
    j.hipL.set(0.1, -0.04, 0).applyQuaternion(j.pelvisQ).add(j.pelvis);
    j.hipR.set(-0.1, -0.04, 0).applyQuaternion(j.pelvisQ).add(j.pelvis);
    const wide = lerp(0.13 + 0.18 * crouch, 0.08, run);
    const step = thr * smooth(p, 0.08, 0.38);
    this.leg('L', wide, 0.02 + 0.16 * low + 0.45 * step + 0.38 * stretch, run, s1, c1);
    this.leg('R', -wide, -0.02 - 0.12 * low - 0.36 * step * (1 - through) - 0.22 * stretch, run, -s1, -c1);

    // --- arms: over the knees, hanging, or pumping
    const up = c[C.hands] * (1 - run);
    this.arm('L', 0.27, up, run, -s1, thr);
    this.arm('R', -0.27, up, run, s1, thr);
    // the free hand comes to the glove for a ball on the ground
    j.handR.lerp(pole.copy(reach).setX(reach.x - 0.12), 0.75 * low);
    j.handL.lerp(reach, glove);
    j.handR.lerp(reach, hand);
    // out after the ball, down across the body
    if (thr > 0 && p >= THROW_RELEASE) {
      const f = smooth(p, THROW_RELEASE, 0.8);
      pole.set(lerp(-0.3, 0.12, f), lerp(1.85, 0.78, f), 0.25 + 0.5 * Math.sin(f * Math.PI * 0.75));
      j.handR.lerp(pole, thr * (1 - smooth(p, 0.86, 1)));
    }
    solveTwoBone(j.shoulderL, reach.copy(j.handL), pole.set(0.5, -0.5, -0.35).add(j.shoulderL), SEG.upper, SEG.fore, j.elbowL, j.handL);
    solveTwoBone(j.shoulderR, reach.copy(j.handR), pole.set(-0.5, -0.4, -0.35).add(j.shoulderR), SEG.upper, SEG.fore, j.elbowR, j.handR);
    return j;
  }

  private leg(side: 'L' | 'R', x: number, z: number, run: number, s: number, c: number) {
    const j = this.joints;
    const swing = Math.max(0, c) * run;
    const pitch = swing * 40 * RAD;
    reach2.set(x, ANKLE_H + 0.32 * swing, z * (1 - run) + run * (0.06 + 0.44 * s));
    const hip = j[`hip${side}`];
    pole.set(hip.x + x * 1.4, hip.y, hip.z + 1);
    solveTwoBone(hip, reach2, pole, SEG.thigh, SEG.shin, j[`knee${side}`], j[`ankle${side}`]);
    j[`foot${side}Q`].setFromEuler(euler.set(pitch, x * 1.2 * (1 - run), 0, 'YXZ'));
  }

  private arm(side: 'L' | 'R', x: number, up: number, run: number, s: number, thr: number) {
    const out = this.joints[`hand${side}`];
    out.set(lerp(x, x * 0.62, up), lerp(0.8, 0.74, up), lerp(0.06, 0.42, up));
    // the arm he does not throw with points the way, then tucks in
    if (thr > 0) out.lerp(pole.set(x * 0.9, 1.2, 0.36), thr);
    if (run > 0) out.lerp(pole.set(x * 0.85, 1.08 + 0.14 * s, 0.14 + 0.32 * s), run);
  }
}
const reach2 = new THREE.Vector3();

// ---------------------------------------------------------------------------------------------------------------------
// The bodies: limbs and balls
// ---------------------------------------------------------------------------------------------------------------------

type Point = { [K in keyof PitcherJoints]: PitcherJoints[K] extends THREE.Vector3 ? K : never }[keyof PitcherJoints];
type Turn = Exclude<keyof PitcherJoints, Point>;

const GREY = '#9aa0a8';
const NAVY = '#18223a';
const SKIN = '#c28a68';
const CLEAT = '#0e0f12';
const LEATHER = '#8a4d26';

/** From joint to joint (a share of the way), a radius and a colour. */
const LIMBS: ReadonlyArray<readonly [Point, Point, number, number, number, string]> = [
  ['hipL', 'kneeL', 0, 1, 0.083, GREY], ['hipR', 'kneeR', 0, 1, 0.083, GREY],
  ['kneeL', 'ankleL', 0, 0.55, 0.062, GREY], ['kneeR', 'ankleR', 0, 0.55, 0.062, GREY],
  ['kneeL', 'ankleL', 0.5, 1, 0.049, NAVY], ['kneeR', 'ankleR', 0.5, 1, 0.049, NAVY],
  ['shoulderL', 'elbowL', 0, 0.5, 0.062, GREY], ['shoulderR', 'elbowR', 0, 0.5, 0.062, GREY],
  ['shoulderL', 'elbowL', 0.45, 1, 0.05, NAVY], ['shoulderR', 'elbowR', 0.45, 1, 0.05, NAVY],
  ['elbowL', 'handL', 0, 0.8, 0.043, NAVY], ['elbowR', 'handR', 0, 0.85, 0.043, NAVY],
  ['neck', 'head', -0.3, 0.9, 0.052, SKIN],
];
/** An ellipsoid at a joint, turned with a part of the body, off its centre, with its half axes. */
const BALLS: ReadonlyArray<readonly [Point, Turn, readonly [number, number, number], readonly [number, number, number], string]> = [
  ['pelvis', 'pelvisQ', [0, 0, 0], [0.17, 0.14, 0.125], GREY],
  ['pelvis', 'pelvisQ', [0, 0.095, 0], [0.163, 0.032, 0.122], NAVY],
  ['chest', 'chestQ', [0, 0.25, 0], [0.19, 0.26, 0.122], GREY],
  ['shoulderL', 'chestQ', [0, 0, 0], [0.07, 0.07, 0.07], GREY],
  ['shoulderR', 'chestQ', [0, 0, 0], [0.07, 0.07, 0.07], GREY],
  ['kneeL', 'footLQ', [0, 0, 0], [0.066, 0.066, 0.066], GREY],
  ['kneeR', 'footRQ', [0, 0, 0], [0.066, 0.066, 0.066], GREY],
  ['ankleL', 'footLQ', [0, -0.04, 0.07], [0.052, 0.042, 0.15], CLEAT],
  ['ankleR', 'footRQ', [0, -0.04, 0.07], [0.052, 0.042, 0.15], CLEAT],
  ['head', 'headQ', [0, 0, 0], [0.1, 0.112, 0.102], SKIN],
  ['head', 'headQ', [0, 0.05, -0.004], [0.107, HEAD_TOP - 0.05, 0.111], NAVY],
  ['head', 'headQ', [0, 0.036, 0.11], [0.078, 0.012, 0.078], NAVY],
  ['handL', 'chestQ', [0, 0, 0], [0.11, 0.13, 0.07], LEATHER],
  ['handR', 'chestQ', [0, 0, 0], [0.044, 0.05, 0.044], SKIN],
];

const Y = new THREE.Vector3(0, 1, 0);
const SHADOW_Y = 0.02;

/** Points along the streak of a throw, and how long it stays once the ball has arrived (s of the play). */
const STREAK_N = 24;
const STREAK_S = 0.6;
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
  readonly streak = new Ribbon(STREAK_N, '#ffffff', 0.03);
  private readonly limbs: THREE.InstancedMesh;
  private readonly balls: THREE.InstancedMesh;
  private readonly shadows: THREE.InstancedMesh;
  private readonly ringMat: THREE.ShaderMaterial;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly backMs = new Float64Array(FIELDER_IDS.length);
  private last: FieldingPlay | null = null;

  constructor() {
    const n = FIELDER_IDS.length;
    const cloth = new THREE.MeshStandardMaterial({ roughness: 0.78, metalness: 0 });
    const instances = (geometry: THREE.BufferGeometry, material: THREE.Material, count: number) => {
      const m = new THREE.InstancedMesh(geometry, material, count);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      // they are all over the field: there is nothing to cull
      m.frustumCulled = false;
      this.geometries.push(geometry);
      this.materials.push(material);
      this.root.add(m);
      return m;
    };
    this.limbs = instances(new THREE.CylinderGeometry(0.8, 1, 1, 9, 1), cloth, n * LIMBS.length);
    this.balls = instances(new THREE.SphereGeometry(1, 12, 9), cloth, n * BALLS.length);
    const color = new THREE.Color();
    for (let f = 0; f < n; f++) {
      LIMBS.forEach((l, i) => this.limbs.setColorAt(f * LIMBS.length + i, color.set(l[5])));
      BALLS.forEach((b, i) => this.balls.setColorAt(f * BALLS.length + i, color.set(b[4])));
    }
    this.shadows = instances(
      new THREE.CircleGeometry(1, 20).rotateX(-Math.PI / 2),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        vertexShader: 'varying vec2 vP; void main(){ vP = position.xz; gl_Position = projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.); }',
        fragmentShader: 'varying vec2 vP; void main(){ float r = length(vP); gl_FragColor = vec4(0.,0.,0., .6*exp(-r*r*3.)*(1.-smoothstep(.8,1.,r))); }',
      }),
      n,
    );
    this.shadows.renderOrder = -5;

    // the ring on the grass, and a low rim of light on it: from behind the plate the grass is seen almost edge on
    this.ringMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { uA: { value: 0 }, uK: { value: 0 } },
      vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: /* glsl */ `
        varying vec3 vP; uniform float uA, uK;
        void main(){
          float r = length(vP.xz);
          float edge = smoothstep(.72, .8, r) * (1. - smoothstep(.97, 1., r));
          float disc = .16 * (1. - smoothstep(.9, 1., r)) + .5 * smoothstep(.2, .14, r);
          float rim = pow(max(0., 1. - vP.y), 2.);
          float a = vP.y > .001 ? rim * .75 : max(edge, disc);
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

    this.streak.mesh.visible = false;
    this.streak.mesh.material.uniforms.uFlat.value = 0.55;
    this.root.add(this.ring, this.streak.mesh);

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
      if (play) this.lay(play);
      else {
        // he is back in time for the next pitch, however far he ran
        FIELDER_IDS.forEach((id, i) => {
          const { pos } = this.states[i];
          this.backMs[i] = Math.max(BACK_MS, Math.hypot(pos[0] - FIELDER_HOME[id][0], pos[1] - FIELDER_HOME[id][1]) / BACK_S);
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
    this.limbs.instanceMatrix.needsUpdate = true;
    this.balls.instanceMatrix.needsUpdate = true;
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

    const thrown = !!play && t >= play.throwStartT && t < play.throwEndT + STREAK_S;
    this.streak.mesh.visible = thrown;
    if (play && thrown) {
      const u = this.streak.mesh.material.uniforms;
      u.uHead.value = Math.min(1, (t - play.throwStartT) / (play.throwEndT - play.throwStartT));
      u.uA.value = 2.1 * (1 - smooth(t, play.throwEndT, play.throwEndT + STREAK_S));
      u.uPx.value = 1.7 * f.px;
    }
  }

  /** What stays put for the whole play: the ring's place and the line of the throw. */
  private lay(play: FieldingPlay) {
    if (play.landingSpot) this.ring.position.set(play.landingSpot[0], 0.04, -play.landingSpot[1]);
    if (play.throwStartT === Infinity) return;
    const { throwFrom: a, throwTo: b } = play;
    const T = play.throwEndT - play.throwStartT;
    this.streak.update((_, k, out) =>
      out.set(lerp(a[0], b[0], k), lerp(a[2], b[2], k) + 0.5 * GRAVITY_MS2 * T * T * k * (1 - k), -lerp(a[1], b[1], k)));
  }

  /** One step of the way back to his place, and round to face the plate. */
  private goBack(i: number, dt: number) {
    const st = this.states[i];
    const home = FIELDER_HOME[FIELDER_IDS[i]];
    const dx = home[0] - st.pos[0];
    const dy = home[1] - st.pos[1];
    const d = Math.hypot(dx, dy);
    const step = Math.min(d, this.backMs[i] * dt);
    const running = d > 0.05;
    st.phase = running ? 'run' : 'ready';
    st.speed = running ? BACK_MS : 0;
    // the feet do not have to keep up when he is far away
    st.runM += Math.min(step, BACK_MS * dt);
    st.progress = 1;
    st.glove = st.hand = st.lift = 0;
    if (d > 0) {
      st.pos[0] += (dx * step) / d;
      st.pos[1] += (dy * step) / d;
    }
    const yaw = running ? Math.atan2(dx, dy) : Math.atan2(-home[0], -home[1]);
    const turn = yaw - st.yawRad;
    st.yawRad += Math.atan2(Math.sin(turn), Math.cos(turn)) * (1 - Math.exp(-dt * 9));
  }

  /** Writes one body into the instances. */
  private put(f: number, st: FielderPoseState, j: PitcherJoints) {
    q.setFromAxisAngle(Y, Math.PI - st.yawRad);
    body.compose(v.set(st.pos[0], st.lift, -st.pos[1]), q, scale.set(1, 1, 1));
    for (let i = 0; i < LIMBS.length; i++) {
      const l = LIMBS[i];
      const a = j[l[0]];
      dir.subVectors(j[l[1]], a);
      const length = Math.max(1e-4, dir.length());
      v.copy(a).addScaledVector(dir, (l[2] + l[3]) / 2);
      q.setFromUnitVectors(Y, dir.multiplyScalar(1 / length));
      part.compose(v, q, scale.set(l[4], length * (l[3] - l[2]), l[4])).premultiply(body);
      part.toArray(this.limbs.instanceMatrix.array, (f * LIMBS.length + i) * 16);
    }
    for (let i = 0; i < BALLS.length; i++) {
      const b = BALLS[i];
      const turn = j[b[1]];
      v.set(b[2][0], b[2][1], b[2][2]).applyQuaternion(turn).add(j[b[0]]);
      part.compose(v, turn, scale.set(b[3][0], b[3][1], b[3][2])).premultiply(body);
      part.toArray(this.balls.instanceMatrix.array, (f * BALLS.length + i) * 16);
    }
    // smaller while he is off the ground
    part.makeScale(0.7 - 0.2 * Math.min(1, st.lift), 1, 0.7 - 0.2 * Math.min(1, st.lift));
    part.setPosition(st.pos[0], SHADOW_Y, -st.pos[1]);
    part.toArray(this.shadows.instanceMatrix.array, f * 16);
  }

  dispose() {
    for (const m of [this.limbs, this.balls, this.shadows]) m.dispose();
    for (const g of this.geometries) g.dispose();
    for (const m of new Set(this.materials)) m.dispose();
    this.streak.dispose();
  }
}

const q = new THREE.Quaternion();
const v = new THREE.Vector3();
const dir = new THREE.Vector3();
const scale = new THREE.Vector3();
const part = new THREE.Matrix4();
const body = new THREE.Matrix4();
