import * as THREE from 'three';
import {
  createFielderState, FIELDER_HOME, FIELDER_IDS, fielderStateAt, THROW_RELEASE, type FielderPoseState, type FieldingPlay,
} from '../sim/fielding';
import { GRAVITY_MS2 } from '../sim/physics';
import { createJoints, FIELD_BUILD, SEG, solveTwoBone, type PitcherJoints } from './pitcherRig';
import { ROAD } from './playerTextures';
import { PlayerBody } from './playerVisuals';
import { Ribbon } from './shaders';

/**
 * The seven fielders behind the pitcher, at their real size in their real places, in the road greys of the pitcher.
 * They are posed from the plan of the play; all of them are instances of the pitcher's own body, so that together, with
 * their shadows, they cost three draw calls. Nothing is allocated while they move.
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
  private readonly body = new PlayerBody({
    team: ROAD, build: FIELD_BUILD, hands: 'glove', count: FIELDER_IDS.length, detail: FIELDER_DETAIL, sheet: FIELDER_SHEET, roster: true,
  });
  private readonly shadows: THREE.InstancedMesh;
  private readonly ringMat: THREE.ShaderMaterial;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly backMs = new Float64Array(FIELDER_IDS.length);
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
    this.streak.dispose();
  }
}

const q = new THREE.Quaternion();
const v = new THREE.Vector3();
const ONE = new THREE.Vector3(1, 1, 1);
const part = new THREE.Matrix4();
