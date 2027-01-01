import * as THREE from 'three';
import { PARK, type Contact, type HitOutcome, type SwingResult } from '../sim/batting';
import { wallCrossS, type FieldingPlay } from '../sim/fielding';
import { BALL_RADIUS_M, Y_PLATE } from '../sim/physics';

/**
 * Authentic ProSpi A-style batted-ball visual effects:
 *  - Crisp, brief white motion-blur wake directly behind the flying baseball (no persistent sky parabola)
 *  - Clean white contact flash, subtle shockwave ring, and tight silver-white sparks at impact
 *  - Height-reactive ground shadow projected directly beneath the ball, batted or thrown
 *  - Ground bounce dirt / turf puffs and restrained cool-white wall glint on home runs
 *  - Screen-adaptive crisp white ball visibility halo and physically consistent batted-ball spin
 *
 * Pre-allocated buffers only — zero per-frame heap allocations during animation.
 */

export type BattedTier = 'hr' | 'hard' | 'fair' | 'foul';

/** Shared ribbon parameters: zero persistent trajectory arc (`arcFloor: 0`) and short motion-blur wake only. */
export const BATTED_TRAIL_CONFIG = {
  coreTailSpan: 0.045,
  auraTailSpan: 0.075,
  arcFloor: 0,
} as const;

export interface BattedStyle {
  tier: BattedTier;
  coreColor: string;
  auraColor: string;
  haloColor: string;
  sparkColor: string;
  coreIntensity: number;
  auraIntensity: number;
  haloIntensity: number;
  corePx: number;
  auraPx: number;
  sparkCount: number;
  ringScale: number;
  impactKick: number;
}

const STYLES: Readonly<Record<BattedTier, BattedStyle>> = {
  hr: {
    tier: 'hr',
    coreColor: '#ffffff',
    auraColor: '#dbeafe',
    haloColor: '#ffffff',
    sparkColor: '#f1f5f9',
    coreIntensity: 1.35,
    auraIntensity: 0.55,
    haloIntensity: 1.15,
    corePx: 1.15,
    auraPx: 2.2,
    sparkCount: 16,
    ringScale: 0.52,
    impactKick: 0.85,
  },
  hard: {
    tier: 'hard',
    coreColor: '#ffffff',
    auraColor: '#e2ecf8',
    haloColor: '#f8fbff',
    sparkColor: '#e8f0f8',
    coreIntensity: 1.15,
    auraIntensity: 0.42,
    haloIntensity: 0.95,
    corePx: 1.0,
    auraPx: 1.9,
    sparkCount: 12,
    ringScale: 0.42,
    impactKick: 0.6,
  },
  fair: {
    tier: 'fair',
    coreColor: '#ffffff',
    auraColor: '#d4e0ee',
    haloColor: '#f1f6fc',
    sparkColor: '#e2e8f0',
    coreIntensity: 0.9,
    auraIntensity: 0.28,
    haloIntensity: 0.75,
    corePx: 0.85,
    auraPx: 1.5,
    sparkCount: 8,
    ringScale: 0.32,
    impactKick: 0.3,
  },
  foul: {
    tier: 'foul',
    coreColor: '#e6edf5',
    auraColor: '#cbd5e1',
    haloColor: '#e2e8f0',
    sparkColor: '#dbe4ee',
    coreIntensity: 0.65,
    auraIntensity: 0.18,
    haloIntensity: 0.55,
    corePx: 0.75,
    auraPx: 1.2,
    sparkCount: 6,
    ringScale: 0.26,
    impactKick: 0.15,
  },
};

export function battedStyleOf(result: SwingResult): BattedStyle {
  const { outcome, contact } = result;
  if (outcome === 'foul') return STYLES.foul;
  if (outcome === 'hr') return STYLES.hr;
  if (outcome === 'double' || contact?.sweet || (contact && contact.exitKmh >= 145)) return STYLES.hard;
  return STYLES.fair;
}

export interface BounceEvent {
  /** seconds off the bat */
  t: number;
  /** scene coordinates (x, z) */
  x: number;
  z: number;
  /** 0.25 .. 1 relative vertical impact energy */
  strength: number;
  /** true when landing on infield dirt or warning track */
  onDirt: boolean;
}

const INFIELD_SKIN_R = 29;
const WARNING_TRACK_R = PARK.wallR - 5;

function isDirtSpot(x: number, y: number): boolean {
  const r = Math.hypot(x, y);
  if (r >= WARNING_TRACK_R) return true;
  if (r <= 4.2) return true;
  // mound and infield skin arc
  if (r <= INFIELD_SKIN_R && r >= 18) return true;
  return Math.hypot(x, y - 18) <= 2.9;
}

/**
 * Extracts up to 3 visible ground-bounce events along the batted ball's live path (before pickup).
 * Flyouts caught in the air and home runs over the wall produce 0 ground bounces.
 */
export function detectBounces(play: FieldingPlay): BounceEvent[] {
  if (play.ball.overWall) return [];
  const { path, durationS } = play.ball;
  if (path.length < 3) return [];
  const step = durationS / (path.length - 1);
  const cutoff = Math.min(durationS, play.pickupT);
  const out: BounceEvent[] = [];
  let prevZ = path[0][2];
  let falling = false;
  let lastT = -1;

  for (let i = 1; i < path.length; i++) {
    const t = i * step;
    if (t > cutoff + 1e-4) break;
    const z = path[i][2];
    const dz = z - prevZ;
    if (dz < -0.002) falling = true;
    const hitGround = falling && z <= BALL_RADIUS_M + 0.08 && (i === path.length - 1 || path[i + 1][2] >= z - 0.004);
    if (hitGround && t - lastT > 0.14) {
      const dropSpeed = Math.abs(dz) / Math.max(step, 1e-4);
      const strength = THREE.MathUtils.clamp(dropSpeed / 14, 0.25, 1);
      const [px, py] = path[i];
      out.push({ t, x: px, z: -py, strength, onDirt: isDirtSpot(px, py) });
      lastT = t;
      falling = false;
      if (out.length >= 3) break;
    }
    prevZ = z;
  }
  return out;
}

/**
 * Seconds off the bat when a ball that stays in the park reaches the outfield wall before anyone picks it up
 * (Infinity when it never does): the moment of the padded thump.
 */
export function fenceHitTime(play: FieldingPlay): number {
  if (play.ball.overWall) return Infinity;
  const { path, durationS } = play.ball;
  const step = durationS / Math.max(1, path.length - 1);
  const cutoff = Math.min(durationS, play.pickupT);
  for (let i = 1; i < path.length; i++) {
    const t = i * step;
    if (t > cutoff + 1e-4) break;
    if (Math.hypot(path[i][0], path[i][1]) >= PARK.wallR - 0.3) return t;
  }
  return Infinity;
}

/** Seconds off the bat when an over-the-wall home run crosses the fence radius (Infinity otherwise). */
export const hrWallCrossTime = (play: FieldingPlay): number => wallCrossS(play.ball);

/**
 * Physically consistent spin axis (Three.js scene space) & angular velocity (rad/s) for a batted ball:
 *  - High launch / fly / HR: brisk backspin about the horizontal axis perpendicular to spray direction
 *  - Grounders (launch < 4 deg): rolling topspin
 *  - Pull / opposite-field spray adds realistic sidespin tilt
 */
export function battedSpin(contact: Contact, outAxis: THREE.Vector3): number {
  const rad = Math.PI / 180;
  const spray = contact.sprayDeg * rad;
  // forward unit vector in Three.js scene (x = right, z = -center)
  const fx = Math.sin(spray);
  const fz = -Math.cos(spray);
  // right-hand backspin axis = right vector (forward x up): (-fz, 0, fx) = (cos, 0, sin)
  const dir = contact.launchDeg < 4 ? -1 : 1;
  const sliceTilt = THREE.MathUtils.clamp(contact.sprayDeg / 50, -0.45, 0.45) * 0.42;
  outAxis.set(dir * -fz, sliceTilt, dir * fx).normalize();
  const rpm = contact.launchDeg < 4
    ? 1400 + contact.exitKmh * 6
    : 1850 + contact.exitKmh * 7 + (contact.sweet ? 320 : 0);
  return (rpm * 2 * Math.PI) / 60;
}

/** Backspin of a thrown ball (rad/s): 1800 rpm. */
export const THROW_SPIN = (1800 * 2 * Math.PI) / 60;
/**
 * Spin axis of a throw (scene frame): level, square across the way it flies, turning the top of the ball back at the
 * man who threw it. Returns its spin (rad/s), 0 without a throw.
 */
export function throwSpin(play: Pick<FieldingPlay, 'throwFrom' | 'throwTo' | 'throwStartT'>, outAxis: THREE.Vector3): number {
  const { throwFrom: a, throwTo: b, throwStartT } = play;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const d = Math.hypot(dx, dy);
  if (throwStartT === Infinity || d < 1e-6) return 0;
  // forward x up, forward being (dx, 0, -dy) in the scene
  outAxis.set(dy / d, 0, dx / d);
  return THROW_SPIN;
}

// ---------------------------------------------------------------------------------------------------------------------
// GPU primitives
// ---------------------------------------------------------------------------------------------------------------------

const TRAIL_N = 120;
/** Seconds of the play for the wake to go once the ball is in a glove. */
const TRAIL_GONE_S = 0.14;
/** Least radius of the shadow under a thrown ball (CSS px). */
const THROW_SHADOW_PX = 7;

/**
 * Camera-facing short white motion-blur wake directly behind the flying baseball (`arcFloor = 0` leaves no sky arc).
 */
class CometRibbon {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly p = new Float32Array(TRAIL_N * 6);
  private readonly d = new Float32Array(TRAIL_N * 6);

  constructor(renderOrder: number, tailSpan: number, arcFloor: number, edgePower: number) {
    const a = new Float32Array(TRAIL_N * 4);
    const idx: number[] = [];
    for (let i = 0; i < TRAIL_N; i++) {
      a.set([i / (TRAIL_N - 1), -1, i / (TRAIL_N - 1), 1], i * 4);
      if (i < TRAIL_N - 1) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.p, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('dir', new THREE.BufferAttribute(this.d, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('ts', new THREE.BufferAttribute(a, 2));
    g.setIndex(idx);

    const m = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uC: { value: new THREE.Color('#ffffff') },
        uA: { value: 1 },
        uHead: { value: 0 },
        uPx: { value: 0 },
        uMinW: { value: 0.015 },
        uTail: { value: tailSpan },
        uFloor: { value: arcFloor },
        uEdgePow: { value: edgePower },
      },
      vertexShader: /* glsl */ `
        attribute vec3 dir; attribute vec2 ts;
        uniform float uHead, uPx, uMinW, uTail;
        varying vec2 v;
        void main(){
          vec4 mv = modelViewMatrix * vec4(position, 1.);
          vec3 dv = (modelViewMatrix * vec4(dir, 0.)).xyz;
          vec3 s = cross(dv, mv.xyz);
          float l = length(s);
          float distBehind = max(0., uHead - ts.x);
          float comet = exp(-distBehind / max(uTail, 0.02));
          // taper slightly at the very head and broaden cleanly through the hot comet wake
          float tip = smoothstep(0., 0.03, uHead - ts.x);
          float w = (uMinW + uPx * abs(mv.z)) * (0.34 + 0.76 * comet) * (0.55 + 0.45 * tip);
          mv.xyz += (l > 1e-9 ? s / l : vec3(0.)) * ts.y * w;
          v = ts;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 v;
        uniform vec3 uC;
        uniform float uA, uHead, uTail, uFloor, uEdgePow;
        void main(){
          if (v.x > uHead || uHead <= 0.0005) discard;
          float behind = uHead - v.x;
          float cutoff = smoothstep(uTail * 4.2, uTail * 1.4, behind);
          if (uFloor <= 0.0001 && cutoff <= 0.001) discard;
          float e = pow(max(0., 1. - v.y * v.y), uEdgePow);
          float comet = exp(-behind / max(uTail, 0.015)) * (uFloor <= 0.0001 ? cutoff : 1.);
          float startFade = smoothstep(0., 0.03, v.x);
          float along = mix(uFloor * startFade, 1., comet);
          float a = e * along * uA;
          if (a < 0.003) discard;
          gl_FragColor = vec4(uC * a, a);
        }`,
    });
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    this.mesh.visible = false;
  }

  setPoints(fill: (u: number, out: THREE.Vector3) => void) {
    const v = tmpV;
    for (let i = 0; i < TRAIL_N; i++) {
      fill(i / (TRAIL_N - 1), v);
      this.p.set([v.x, v.y, v.z, v.x, v.y, v.z], i * 6);
    }
    for (let i = 0; i < TRAIL_N; i++) {
      const a = Math.max(0, i - 1) * 6;
      const b = Math.min(TRAIL_N - 1, i + 1) * 6;
      const x = this.p[b] - this.p[a];
      const y = this.p[b + 1] - this.p[a + 1];
      const z = this.p[b + 2] - this.p[a + 2];
      this.d.set([x, y, z, x, y, z], i * 6);
    }
    this.mesh.geometry.attributes.position.needsUpdate = true;
    this.mesh.geometry.attributes.dir.needsUpdate = true;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

const MAX_SPARKS = 16;
const MAX_DUSTS = 3;

interface SparkSeed {
  vx: number;
  vy: number;
  vz: number;
  life: number;
  size: number;
}

/**
 * Complete ProSpi A batted-ball VFX rig:
 * attaches to `batKit` (or scene) and renders every batted-ball play with zero GC churn.
 */
export class BattedBallFx {
  readonly group = new THREE.Group();
  private readonly aura = new CometRibbon(4.2, BATTED_TRAIL_CONFIG.auraTailSpan, BATTED_TRAIL_CONFIG.arcFloor, 1.5);
  private readonly core = new CometRibbon(4.4, BATTED_TRAIL_CONFIG.coreTailSpan, BATTED_TRAIL_CONFIG.arcFloor, 2.2);
  private readonly halo: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly haloMat: THREE.ShaderMaterial;
  private readonly shadow: THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>;
  private readonly impactRing: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly impactFlash: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly flashMat: THREE.ShaderMaterial;
  private readonly sparks: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly sparkSeeds: SparkSeed[] = Array.from({ length: MAX_SPARKS }, () => ({
    vx: 0, vy: 0, vz: 0, life: 0.3, size: 1,
  }));
  private readonly dusts: Array<THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>> = [];
  private readonly hrGlow: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

  private style: BattedStyle = STYLES.fair;
  private spanS = 1;
  private bounces: BounceEvent[] = [];
  private hrCrossT = Infinity;
  private contactOrigin = new THREE.Vector3(0, 0.85, -Y_PLATE);
  private active = false;

  constructor() {
    // 1. Dual-layer comet trail
    this.group.add(this.aura.mesh, this.core.mesh);

    // 2. Luminous ball halo (tracks the flying batted ball so it reads crisply against night sky & stands)
    this.haloMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      uniforms: { uC: { value: new THREE.Color('#ffffff') }, uA: { value: 0 } },
      vertexShader: 'varying vec2 q; void main(){ q = uv * 2. - 1.; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: /* glsl */ `
        varying vec2 q; uniform vec3 uC; uniform float uA;
        void main(){
          float r2 = dot(q, q);
          if (r2 > 1.) discard;
          float g = exp(-r2 * 5.2) * 0.85 + exp(-r2 * 1.9) * 0.32 * (1. - r2);
          float a = g * uA;
          gl_FragColor = vec4(uC * a, a);
        }`,
    });
    // Camera-facing billboard mesh for custom HDR shader
    const haloGeo = new THREE.PlaneGeometry(1, 1);
    this.halo = new THREE.Mesh(haloGeo, this.haloMat);
    this.halo.renderOrder = 4.6;
    this.halo.visible = false;
    this.group.add(this.halo);

    // 3. Ground shadow directly beneath the batted ball
    this.shadow = new THREE.Mesh(
      new THREE.CircleGeometry(1, 28).rotateX(-Math.PI / 2),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: { uA: { value: 0 } },
        vertexShader: 'varying vec2 vP; void main(){ vP = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
        fragmentShader: /* glsl */ `
          varying vec2 vP; uniform float uA;
          void main(){
            float r = length(vP);
            float a = uA * exp(-r * r * 3.1) * (1. - smoothstep(0.75, 1., r));
            gl_FragColor = vec4(0., 0., 0., a);
          }`,
      }),
    );
    this.shadow.renderOrder = -4.5;
    this.shadow.visible = false;
    this.group.add(this.shadow);

    // 4. Bat-ball impact shockwave ring (crisp white)
    this.impactRing = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        depthTest: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        uniforms: { uC: { value: new THREE.Color('#ffffff') }, uA: { value: 0 }, uProg: { value: 0 } },
        vertexShader: 'varying vec2 q; void main(){ q = uv * 2. - 1.; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
        fragmentShader: /* glsl */ `
          varying vec2 q; uniform vec3 uC; uniform float uA, uProg;
          void main(){
            float r = length(q);
            float rad = 0.22 + 0.72 * uProg;
            float thick = mix(0.14, 0.035, uProg);
            float ring = exp(-pow((r - rad) / thick, 2.));
            float a = ring * uA;
            if (a < 0.005) discard;
            gl_FragColor = vec4(uC * a, a);
          }`,
      }),
    );
    this.impactRing.renderOrder = 11;
    this.impactRing.visible = false;
    this.group.add(this.impactRing);

    // 5. Starburst contact core flash (clean white)
    this.flashMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uC: { value: new THREE.Color('#ffffff') }, uA: { value: 0 } },
      vertexShader: 'varying vec2 q; void main(){ q = uv * 2. - 1.; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: /* glsl */ `
        varying vec2 q; uniform vec3 uC; uniform float uA;
        void main(){
          float r = length(q);
          if (r > 1.) discard;
          float core = exp(-r * r * 14.);
          float crossRay = exp(-abs(q.y) * 18.) * exp(-abs(q.x) * 3.5) + exp(-abs(q.x) * 18.) * exp(-abs(q.y) * 3.5);
          float diag = exp(-abs(q.x + q.y) * 16.) * exp(-r * 4.5) + exp(-abs(q.x - q.y) * 16.) * exp(-r * 4.5);
          float a = (core * 1.4 + crossRay * 0.55 + diag * 0.3) * (1. - r) * uA;
          gl_FragColor = vec4(uC * a, a);
        }`,
    });
    this.impactFlash = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.flashMat);
    this.impactFlash.renderOrder = 11.2;
    this.impactFlash.visible = false;
    this.group.add(this.impactFlash);

    // 6. Directional bat-ball impact sparks (tight silver-white streaks)
    const sparkGeo = new THREE.PlaneGeometry(0.016, 0.11);
    const sparkMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: { uC: { value: new THREE.Color('#f1f5f9') }, uA: { value: 1 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.); }',
      fragmentShader: /* glsl */ `
        varying vec2 vUv; uniform vec3 uC; uniform float uA;
        void main(){
          float x = abs(vUv.x - 0.5) * 2.;
          float y = vUv.y;
          // sharp diamond/teardrop spark needle: bright tip at y=1, tapered tail at y=0
          float w = mix(0.08, 1.0, pow(y, 0.7)) * (1. - smoothstep(0.75, 1.0, y) * 0.75);
          float core = 1. - smoothstep(0., max(0.04, w), x);
          float a = core * (0.25 + 0.75 * y) * uA;
          if (a < 0.01) discard;
          gl_FragColor = vec4(uC * (1.2 + 0.8 * y) * a, a);
        }`,
    });
    this.sparks = new THREE.InstancedMesh(sparkGeo, sparkMat, MAX_SPARKS);
    this.sparks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.sparks.frustumCulled = false;
    this.sparks.renderOrder = 11.1;
    this.sparks.visible = false;
    this.group.add(this.sparks);

    // 7. Ground bounce dust / turf splash puffs (up to 3 bounces)
    const dustGeo = new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2);
    for (let i = 0; i < MAX_DUSTS; i++) {
      const m = new THREE.Mesh(
        dustGeo,
        new THREE.ShaderMaterial({
          transparent: true,
          depthWrite: false,
          uniforms: {
            uC: { value: new THREE.Color('#c8a882') },
            uA: { value: 0 },
            uProg: { value: 0 },
          },
          vertexShader: 'varying vec2 vP; void main(){ vP = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
          fragmentShader: /* glsl */ `
            varying vec2 vP; uniform vec3 uC; uniform float uA, uProg;
            void main(){
              float r = length(vP);
              if (r > 1.) discard;
              float ring = exp(-pow((r - (0.28 + 0.58 * uProg)) / 0.24, 2.));
              float puff = (1. - smoothstep(0., 0.95, r)) * (1. - uProg * 0.65);
              float ang = atan(vP.y, vP.x);
              float wisp = 0.72 + 0.28 * sin(ang * 5. + uProg * 2.5) * cos(ang * 3. - 1.1);
              float a = max(ring * 0.85, puff * 0.5) * wisp * uA;
              gl_FragColor = vec4(uC, a);
            }`,
        }),
      );
      m.renderOrder = -3.8;
      m.visible = false;
      this.dusts.push(m);
      this.group.add(m);
    }

    // 8. Restrained cool-white fence glint when clearing the wall on a home run
    this.hrGlow = new THREE.Mesh(
      new THREE.PlaneGeometry(7, 3.5),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        uniforms: { uA: { value: 0 } },
        vertexShader: 'varying vec2 q; void main(){ q = uv * 2. - 1.; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
        fragmentShader: /* glsl */ `
          varying vec2 q; uniform float uA;
          void main(){
            float r2 = dot(q, q);
            if (r2 > 1.) discard;
            float g = pow(1. - r2, 3.0) * uA;
            gl_FragColor = vec4(vec3(0.95, 0.98, 1.05) * g, g);
          }`,
      }),
    );
    this.hrGlow.renderOrder = 3.5;
    this.hrGlow.visible = false;
    this.group.add(this.hrGlow);
  }

  /** Prepares all trail geometry, bounce dust spots, and spark velocities once when a ball is hit. */
  start(play: FieldingPlay, result: SwingResult, sampleBall: (t: number, out: THREE.Vector3) => void) {
    this.active = true;
    this.style = battedStyleOf(result);
    this.spanS = Math.max(0.05, Math.min(play.ball.durationS, play.pickupT, play.durationS));
    this.bounces = detectBounces(play);
    this.hrCrossT = hrWallCrossTime(play);

    const fill = (u: number, out: THREE.Vector3) => sampleBall(Math.min(this.spanS * u, this.spanS - 1e-4), out);
    this.aura.setPoints(fill);
    this.core.setPoints(fill);

    this.aura.mesh.material.uniforms.uC.value.set(this.style.auraColor);
    this.core.mesh.material.uniforms.uC.value.set(this.style.coreColor);
    this.haloMat.uniforms.uC.value.set(this.style.haloColor);
    this.impactRing.material.uniforms.uC.value.set(this.style.haloColor);
    this.flashMat.uniforms.uC.value.set(this.style.coreColor);
    this.sparks.material.uniforms.uC.value.set(this.style.sparkColor);

    const p0 = play.ball.path[0];
    this.contactOrigin.set(p0[0], p0[2], -p0[1]);

    // Deterministic radial-cone spark velocities around the batted-ball launch direction
    const contact = result.contact;
    const rad = Math.PI / 180;
    const spray = (contact?.sprayDeg ?? 0) * rad;
    const launch = THREE.MathUtils.clamp((contact?.launchDeg ?? 15) * rad, -0.35, 1.15);
    const dirX = Math.cos(launch) * Math.sin(spray);
    const dirY = Math.sin(launch);
    const dirZ = -Math.cos(launch) * Math.cos(spray);
    // build orthonormal basis around launch direction
    tmpFwd.set(dirX, dirY, dirZ).normalize();
    tmpRight.crossVectors(tmpFwd, UP).normalize();
    if (tmpRight.lengthSq() < 0.01) tmpRight.set(1, 0, 0);
    tmpUp.crossVectors(tmpRight, tmpFwd).normalize();

    const baseSpd = 3.4 + (contact ? (contact.exitKmh - 85) * 0.045 : 1.5);
    for (let i = 0; i < MAX_SPARKS; i++) {
      const a = (i / MAX_SPARKS) * Math.PI * 2 + (i % 3) * 0.21;
      const spread = 0.32 + 0.45 * ((i * 37) % 11) / 10;
      const fwdShare = 0.5 + 0.4 * ((i * 53) % 7) / 6;
      const spd = baseSpd * (0.55 + 0.65 * ((i * 29) % 9) / 8);
      const sx = tmpFwd.x * fwdShare + (tmpRight.x * Math.cos(a) + tmpUp.x * Math.sin(a)) * spread;
      const sy = tmpFwd.y * fwdShare + (tmpRight.y * Math.cos(a) + tmpUp.y * Math.sin(a)) * spread;
      const sz = tmpFwd.z * fwdShare + (tmpRight.z * Math.cos(a) + tmpUp.z * Math.sin(a)) * spread;
      const len = Math.hypot(sx, sy, sz) || 1;
      const seed = this.sparkSeeds[i];
      seed.vx = (sx / len) * spd;
      seed.vy = (sy / len) * spd;
      seed.vz = (sz / len) * spd;
      seed.life = 0.14 + 0.12 * ((i * 17) % 7) / 6;
      seed.size = 0.6 + 0.5 * ((i * 13) % 5) / 4;
    }

    // Position bounce dust meshes at detected bounce coordinates
    for (let i = 0; i < MAX_DUSTS; i++) {
      const b = this.bounces[i];
      const mesh = this.dusts[i];
      if (b) {
        mesh.position.set(b.x, 0.035, b.z);
        mesh.material.uniforms.uC.value.set(b.onDirt ? '#cca980' : '#b7d4a8');
      } else {
        mesh.visible = false;
      }
    }

    // Position HR celebration glow at the outfield fence crossing point
    if (this.hrCrossT < Infinity) {
      sampleBall(Math.min(this.hrCrossT, this.spanS), tmpV);
      this.hrGlow.position.set(tmpV.x, Math.max(PARK.wallH + 1.5, tmpV.y), tmpV.z);
    }
  }

  hide() {
    this.active = false;
    this.aura.mesh.visible = false;
    this.core.mesh.visible = false;
    this.halo.visible = false;
    this.shadow.visible = false;
    this.impactRing.visible = false;
    this.impactFlash.visible = false;
    this.sparks.visible = false;
    this.hrGlow.visible = false;
    for (const d of this.dusts) d.visible = false;
  }

  /**
   * Updates all batted-ball VFX for play time `t` (seconds off the bat).
   * `since` = real elapsed wall seconds since contact (for crisp real-time impact flash & sparks).
   * `px` = metres per CSS px per metre of camera distance.
   */
  update(opts: {
    play: FieldingPlay;
    t: number;
    since: number;
    ballPos: THREE.Vector3;
    caught: boolean;
    inThrow: boolean;
    camera: THREE.Camera;
    px: number;
    calm: boolean;
  }) {
    if (!this.active) return;
    const { play, t, since, ballPos, caught, inThrow, camera, px, calm } = opts;
    const st = this.style;

    // --- 1. Brief white motion-blur wake directly behind the flying baseball (vanishes cleanly on catch or roll)
    const head = Math.min(1, t / this.spanS);
    // the ball is in a glove: its wake vanishes at once
    const afterPickup = play.pickupT < Infinity ? 1 - THREE.MathUtils.smoothstep(t, play.pickupT, play.pickupT + TRAIL_GONE_S) : 1;
    const afterRoll = play.ball.overWall ? 1 : 1 - THREE.MathUtils.smoothstep(t, play.ball.hangS + 0.35, play.ball.hangS + 1.15);
    const fadeOut = play.outcome === 'foul' ? 1 - 0.75 * THREE.MathUtils.smoothstep(t, 1.4, 2.8) : 1;
    const trailGain = afterPickup * afterRoll * fadeOut;

    const showTrail = head > 0.002 && trailGain > 0.01;
    this.aura.mesh.visible = showTrail;
    this.core.mesh.visible = showTrail;
    if (showTrail) {
      const au = this.aura.mesh.material.uniforms;
      au.uHead.value = head;
      au.uA.value = st.auraIntensity * trailGain;
      au.uPx.value = st.auraPx * px;
      au.uMinW.value = st.tier === 'hr' ? 0.022 : st.tier === 'hard' ? 0.018 : 0.014;

      const cu = this.core.mesh.material.uniforms;
      cu.uHead.value = head;
      cu.uA.value = st.coreIntensity * trailGain;
      cu.uPx.value = st.corePx * px;
      cu.uMinW.value = st.tier === 'hr' ? 0.012 : 0.009;
    }

    // --- 2. Subtle crisp white ball visibility halo (keeps ball legible against night sky, never a fireball)
    const liveBall = !caught && !inThrow && t >= 0;
    this.halo.visible = liveBall;
    if (liveBall) {
      this.halo.position.copy(ballPos);
      this.halo.quaternion.copy(camera.quaternion);
      const dist = camera.position.distanceTo(ballPos);
      const radiusM = Math.max(BALL_RADIUS_M * 3.1, (st.tier === 'hr' ? 8.5 : st.tier === 'hard' ? 7.5 : 6.5) * px * dist);
      this.halo.scale.setScalar(radiusM);
      const late = play.ball.overWall ? 1 : 1 - 0.55 * THREE.MathUtils.smoothstep(t, play.ball.hangS + 0.9, play.ball.durationS + 0.3);
      this.haloMat.uniforms.uA.value = st.haloIntensity * late;
    }

    // --- 3. Ground shadow directly underneath the ball, off the bat and in a throw
    const rField = Math.hypot(ballPos.x, ballPos.z);
    const showShadow = !caught && (!play.ball.overWall || rField < PARK.wallR) && ballPos.y >= 0;
    this.shadow.visible = showShadow;
    if (showShadow) {
      const h = Math.max(0, ballPos.y);
      this.shadow.position.set(ballPos.x, 0.025, ballPos.z);
      // tight dark shadow near grass, wider & softer high up
      // (under a throw, which skims the infield, dark and never so small as to be lost from behind the plate)
      const far = inThrow ? THROW_SHADOW_PX * px * camera.position.distanceTo(this.shadow.position) : 0;
      const rad = Math.max(0.3 + Math.min(2.3, h * 0.075), far);
      this.shadow.scale.setScalar(rad);
      const alpha = inThrow ? 0.9 : THREE.MathUtils.lerp(0.68, 0.24, THREE.MathUtils.clamp(h / 24, 0, 1));
      this.shadow.material.uniforms.uA.value = alpha;
    }

    // --- 4. Brief crisp white bat-crack flash, shockwave ring & tight sparks
    const ringDur = 0.16;
    const showRing = !calm && since >= 0 && since < ringDur;
    this.impactRing.visible = showRing;
    if (showRing) {
      const p = since / ringDur;
      const ease = 1 - (1 - p) ** 2;
      this.impactRing.position.copy(this.contactOrigin);
      this.impactRing.quaternion.copy(camera.quaternion);
      this.impactRing.scale.setScalar(st.ringScale * (0.28 + 0.82 * ease));
      this.impactRing.material.uniforms.uProg.value = ease;
      this.impactRing.material.uniforms.uA.value = (1 - p) * (1 - p) * st.haloIntensity * 0.95;
    }

    const flashDur = st.tier === 'hr' ? 0.11 : 0.09;
    const showFlash = !calm && since >= 0 && since < flashDur;
    this.impactFlash.visible = showFlash;
    if (showFlash) {
      const p = since / flashDur;
      this.impactFlash.position.copy(this.contactOrigin);
      this.impactFlash.quaternion.copy(camera.quaternion);
      const scale = st.ringScale * (0.48 + 0.65 * p);
      this.impactFlash.scale.setScalar(scale);
      this.flashMat.uniforms.uA.value = (1 - p) ** 1.6 * st.coreIntensity;
    }

    const showSparks = !calm && since >= 0 && since < 0.26;
    this.sparks.visible = showSparks;
    if (showSparks) {
      const count = st.sparkCount;
      this.sparks.count = count;
      this.sparks.material.uniforms.uA.value = Math.max(0, 1 - since / 0.26);
      for (let i = 0; i < count; i++) {
        const s = this.sparkSeeds[i];
        const u = since / s.life;
        if (u >= 1) {
          tmpMat.makeScale(0, 0, 0);
        } else {
          const drag = Math.exp(-since * 3.4);
          const travel = (1 - drag) / 3.4;
          const x = this.contactOrigin.x + s.vx * travel;
          const y = this.contactOrigin.y + s.vy * travel - 3.6 * since * since;
          const z = this.contactOrigin.z + s.vz * travel;
          tmpV.set(s.vx * drag, s.vy * drag - 7.2 * since, s.vz * drag);
          const spd = tmpV.length();
          if (spd > 1e-4) tmpV.multiplyScalar(1 / spd);
          else tmpV.copy(UP);
          tmpQ.setFromUnitVectors(UP, tmpV);
          const shrink = (1 - u) * s.size;
          const stretch = shrink * (0.6 + spd * 0.14);
          tmpPos.set(x, y, z);
          tmpScale.set(shrink, stretch, shrink);
          tmpMat.compose(tmpPos, tmpQ, tmpScale);
        }
        this.sparks.setMatrixAt(i, tmpMat);
      }
      this.sparks.instanceMatrix.needsUpdate = true;
    }

    // --- 5. Ground bounce dust / turf splash puffs
    for (let i = 0; i < MAX_DUSTS; i++) {
      const b = this.bounces[i];
      const mesh = this.dusts[i];
      if (!b) {
        mesh.visible = false;
        continue;
      }
      const age = t - b.t;
      const dur = 0.58;
      if (age < 0 || age > dur) {
        mesh.visible = false;
        continue;
      }
      mesh.visible = true;
      const p = age / dur;
      const ease = 1 - (1 - p) ** 2.2;
      const rad = (0.55 + 1.95 * ease) * (0.7 + 0.5 * b.strength);
      mesh.scale.setScalar(rad);
      mesh.material.uniforms.uProg.value = ease;
      mesh.material.uniforms.uA.value = (1 - p) * (1 - p) * (0.48 + 0.34 * b.strength);
    }

    // --- 6. Subtle cool-white stadium glint when clearing the wall on a home run
    const hrAge = t - this.hrCrossT;
    const showHr = !calm && this.hrCrossT < Infinity && hrAge >= -0.04 && hrAge < 0.42;
    this.hrGlow.visible = showHr;
    if (showHr) {
      const p = THREE.MathUtils.clamp((hrAge + 0.04) / 0.46, 0, 1);
      this.hrGlow.quaternion.copy(camera.quaternion);
      this.hrGlow.scale.setScalar(0.6 + 0.65 * p);
      this.hrGlow.material.uniforms.uA.value = Math.sin(p * Math.PI) * 0.38;
    }
  }

  dispose() {
    this.aura.dispose();
    this.core.dispose();
    this.halo.geometry.dispose();
    this.haloMat.dispose();
    this.shadow.geometry.dispose();
    this.shadow.material.dispose();
    this.impactRing.geometry.dispose();
    this.impactRing.material.dispose();
    this.impactFlash.geometry.dispose();
    this.flashMat.dispose();
    this.sparks.geometry.dispose();
    this.sparks.material.dispose();
    this.dusts[0]?.geometry.dispose();
    for (const d of this.dusts) d.material.dispose();
    this.hrGlow.geometry.dispose();
    this.hrGlow.material.dispose();
  }
}

/** Hit-impact impulse strength (0..1) for the camera punch right at contact. */
export function impactPulse(since: number, strength: number): number {
  if (since < 0 || since > 0.24 || strength <= 0) return 0;
  return strength * Math.exp(-since * 16) * Math.sin(since * 38);
}

const UP = new THREE.Vector3(0, 1, 0);
const tmpV = new THREE.Vector3();
const tmpFwd = new THREE.Vector3();
const tmpRight = new THREE.Vector3();
const tmpUp = new THREE.Vector3();
const tmpPos = new THREE.Vector3();
const tmpScale = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const tmpMat = new THREE.Matrix4();

export type { HitOutcome };
