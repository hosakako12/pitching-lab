import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { stadiumAudio } from '../audio/pitchAudio';
import {
  AIM_MODE_COPY, arrivalHeight, insideSign, MAX_THROWS, TARGET_HOME, TIMING, timingWindow, WINDUP_MS, type BreakPreview,
  type BullpenThrow, type TimingResult,
} from '../sim/bullpen';
import { BALL_RADIUS_M, sampleAtTime, STRIKE_ZONE, Y_PLATE } from '../sim/physics';
import { toRelease, type PitcherInput, type PitcherBaseProfile, type PitchSimulationResult } from '../sim/pitchModel';
import { bullpenClock, selectBreakPreview, selectGhostPreview, usePitchStore, type BullpenPhase } from '../store/usePitchStore';
import { createBaseball } from './baseballMesh';
import { createBullpenField } from './bullpenField';
import { BullpenPlayers } from './bullpenPlayers';
import {
  bullpenBandPx, bullpenLandmarks, captionOffset, fitBullpenShot, flightWarp, placeLabels, RING_PX, RING_SPAN, ringRadius,
  screenFlight, traceArrow, type ArrowTrace, type BullpenShot, type LabelBox, type ScreenPoint,
} from './bullpenView';
import { mittRecoil } from './cameraRig';
import { Hairlines, loadMitt, loop } from './catcherStage';
import { GlNotice } from './GlNotice';
import { useGlStage } from './glStage';
import { DELIVERY, PitcherRig } from './pitcherRig';
import { createContactUniforms, createMittMaterial, Ribbon } from './shaders';
import { resample, toThree, worldSpin } from './statcastScene';
import { createSoftboxEnvironment, createStudioPost } from './studio';

const s = THREE.MathUtils.smoothstep;
const N = 90;
/** Seconds the caught ball stays in the glove before the next one is ready. */
const HOLD = 1.5;
/** Sizes on screen (CSS px): least ball radius, numbered marker radius, gap from ring to number, font of the number. */
const BALL_PX = 4.5;
const MARK_PX = 5;
const LABEL_GAP_PX = 2;
const LABEL_FONT_PX = 12;
/** Radius of the aiming cursor (CSS px). */
const CURSOR_PX = 11;
/** A finger that moves less than this (CSS px) taps; more, it drags the cursor along from where it was. */
const TAP_PX = 6;

const RING_MAX_PX = RING_PX * (RING_SPAN + 1.6);
/** Colours of a grade. */
const GRADE_COLOR: Record<TimingResult['grade'], string> = { best: '#ffd34d', nice: '#7fd8ff', miss: '#ff5a3c' };

const KEYS: Record<string, [number, number]> = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

/** One flight on the ground's terms: a pitch that would pass below it takes a hop. */
const hop = (p: THREE.Vector3) => p.setY(arrivalHeight(p.y));
const path = (points: THREE.Vector3[]) => points.map(hop);

/** Canvas px per CSS px of a tag, and its fixed canvas: a texture never changes size once it is on the GPU. */
const TAG_K = 3;
const TAG_W = 256;
const TAG_H = 64;

/** A line of text that keeps its size on screen. */
class Tag {
  readonly sprite: THREE.Sprite;
  private readonly canvas = document.createElement('canvas');
  private readonly texture: THREE.CanvasTexture;
  private text = '';
  /** width of the text (CSS px) */
  width = 0;

  private readonly font: number;
  private readonly weight: number;
  private readonly color: string;

  constructor(font: number, weight = 600, color = '#f4f4f2') {
    this.font = font;
    this.weight = weight;
    this.color = color;
    this.canvas.width = TAG_W;
    this.canvas.height = TAG_H;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.texture, transparent: true, depthTest: false, depthWrite: false }));
    this.sprite.renderOrder = 13;
  }
  set(text: string) {
    if (text === this.text) return;
    this.text = text;
    const g = this.canvas.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, TAG_W, TAG_H);
    g.font = `${this.weight} ${this.font * TAG_K}px -apple-system, "Hiragino Sans", sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 2.6 * TAG_K;
    g.lineJoin = 'round';
    g.strokeStyle = 'rgba(8, 9, 10, 0.85)';
    g.strokeText(text, TAG_W / 2, TAG_H / 2 + TAG_K);
    g.fillStyle = this.color;
    g.fillText(text, TAG_W / 2, TAG_H / 2 + TAG_K);
    this.width = g.measureText(text).width / TAG_K;
    this.texture.needsUpdate = true;
  }
  /** `px` = metres per CSS px where the tag stands */
  scale(px: number) {
    this.sprite.scale.set((TAG_W / TAG_K) * px, (TAG_H / TAG_K) * px, 1);
  }
  box(at: ScreenPoint): LabelBox {
    return { x: at.x, y: at.y, w: this.width + 4, h: this.font + 2 };
  }
  dispose() {
    this.sprite.material.dispose();
    this.texture.dispose();
  }
}

/** Numbered ring where a pitch arrived; its number sits wherever the others leave room. */
class Marker {
  readonly ring = new THREE.Mesh(
    new THREE.RingGeometry(0.72, 1, 40),
    new THREE.MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide }),
  );
  readonly tag = new Tag(LABEL_FONT_PX);
  /** from the ring to the centre of its number (CSS px, y up) */
  offset: ScreenPoint = { x: 0, y: LABEL_FONT_PX };

  constructor() {
    this.ring.renderOrder = 12;
    this.show(false);
  }
  get label() {
    return this.tag.sprite;
  }
  show(on: boolean) {
    this.ring.visible = this.label.visible = on;
  }
  set(t: BullpenThrow, opacity: number) {
    this.ring.position.set(t.arrivalX, t.arrivalZ, -Y_PLATE);
    this.ring.material.color.set(t.result.pitchColor);
    this.ring.material.opacity = this.label.material.opacity = opacity;
    this.tag.set(String(t.n));
  }
  /** `px` = metres per CSS px at the plate. The screen's right is the world's -x. */
  update(px: number, camera: THREE.Camera, scale: number) {
    this.ring.scale.setScalar(MARK_PX * px * scale);
    this.ring.quaternion.copy(camera.quaternion);
    this.label.position.copy(this.ring.position);
    this.label.position.x -= this.offset.x * px;
    this.label.position.y += this.offset.y * px;
    this.tag.scale(px);
  }
  dispose() {
    this.ring.geometry.dispose();
    this.ring.material.dispose();
    this.tag.dispose();
  }
}

/** Points along the shaft of a preview arrow, and around its tail dot. */
const SHAFT_N = 28;
const DOT_N = 14;
/** Seconds for the arrow to follow a change of pitch, grip or slider (about 140 ms to settle). */
const ARROW_TAU = 0.045;

/** One flat arrow on the plate: a curved shaft, a head and a dot at the tail, rebuilt in place every frame. */
class ArrowMesh {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly pos = new Float32Array((2 * SHAFT_N + 3 + DOT_N + 1) * 3);
  private readonly fade = new Float32Array(2 * SHAFT_N + 3 + DOT_N + 1);
  private readonly posAttr: THREE.BufferAttribute;
  private readonly fadeAttr: THREE.BufferAttribute;

  constructor(color: THREE.ColorRepresentation, order: number) {
    const idx: number[] = [];
    for (let i = 0; i < SHAFT_N - 1; i++) idx.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
    const head = 2 * SHAFT_N;
    idx.push(head, head + 1, head + 2);
    const dot = head + 3;
    for (let i = 0; i < DOT_N; i++) idx.push(dot, dot + 1 + i, dot + 1 + ((i + 1) % DOT_N));
    const g = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.fadeAttr = new THREE.BufferAttribute(this.fade, 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.posAttr);
    g.setAttribute('fade', this.fadeAttr);
    g.setIndex(idx);
    const m = new THREE.ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { uC: { value: new THREE.Color(color) }, uA: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute float fade; varying float vF;
        void main(){ vF = fade; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uC; uniform float uA; varying float vF;
        void main(){ gl_FragColor = vec4(uC, uA*vF); }`,
    });
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
    this.mesh.visible = false;
  }

  private put(i: number, x: number, z: number, fade: number) {
    this.pos[3 * i] = x;
    this.pos[3 * i + 1] = z;
    this.pos[3 * i + 2] = -Y_PLATE;
    this.fade[i] = fade;
  }

  /**
   * `shaft` = x, z pairs from tail to the base of the head; sizes in metres on the plate. A shortened arrow fades out
   * toward its tail and has no dot there: its real start is out of view.
   */
  build(shaft: Float32Array, t: ArrowTrace, size: { half: number; head: number; headHalf: number; dot: number }, faded: boolean) {
    for (let i = 0; i < SHAFT_N; i++) {
      const a = Math.max(0, i - 1);
      const b = Math.min(SHAFT_N - 1, i + 1);
      let nx = -(shaft[2 * b + 1] - shaft[2 * a + 1]);
      let nz = shaft[2 * b] - shaft[2 * a];
      const l = Math.hypot(nx, nz) || 1;
      nx /= l;
      nz /= l;
      const u = i / (SHAFT_N - 1);
      // tapered at the tail, full at the head
      const w = size.half * (0.55 + 0.45 * u);
      const f = faded ? s(u, 0, 0.7) : 0.7 + 0.3 * u;
      this.put(2 * i, shaft[2 * i] + nx * w, shaft[2 * i + 1] + nz * w, f);
      this.put(2 * i + 1, shaft[2 * i] - nx * w, shaft[2 * i + 1] - nz * w, f);
    }
    const head = 2 * SHAFT_N;
    const bx = t.tipX - t.dirX * size.head;
    const bz = t.tipZ - t.dirZ * size.head;
    this.put(head, t.tipX, t.tipZ, 1);
    this.put(head + 1, bx - t.dirZ * size.headHalf, bz + t.dirX * size.headHalf, 1);
    this.put(head + 2, bx + t.dirZ * size.headHalf, bz - t.dirX * size.headHalf, 1);
    const dot = head + 3;
    const r = faded ? 0 : size.dot;
    this.put(dot, shaft[0], shaft[1], 0.9);
    for (let i = 0; i < DOT_N; i++) {
      const a = (i / DOT_N) * 2 * Math.PI;
      this.put(dot + 1 + i, shaft[0] + r * Math.cos(a), shaft[1] + r * Math.sin(a), 0.9);
    }
    this.posAttr.needsUpdate = true;
    this.fadeAttr.needsUpdate = true;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

/** The lerped shape of a preview arrow: tail, bend and head relative to the cursor (m). */
type ArrowRel = [number, number, number, number, number, number];
const relOf = (p: BreakPreview, tx: number, tz: number, out: ArrowRel): ArrowRel => {
  out[0] = p.from[0] - tx;
  out[1] = p.from[1] - tz;
  out[2] = p.bend[0] - tx;
  out[3] = p.bend[1] - tz;
  out[4] = p.to[0] - tx;
  out[5] = p.to[1] - tz;
  return out;
};

/** A preview arrow with its dark edge, following its goal smoothly. */
class BreakArrow {
  readonly halo: ArrowMesh | null;
  readonly core: ArrowMesh;
  readonly rel: ArrowRel = [0, 0, 0, 0, 0, 0];
  private readonly goal: ArrowRel = [0, 0, 0, 0, 0, 0];
  private readonly shaft = new Float32Array(SHAFT_N * 2);
  private readonly from: [number, number] = [0, 0];
  private readonly bend: [number, number] = [0, 0];
  private readonly to: [number, number] = [0, 0];
  readonly trace: ArrowTrace = { visible: false, tipX: 0, tipZ: 0, dirX: 0, dirZ: 1, length: 0 };
  /** shown share, 0..1 */
  shown = 0;
  fresh = true;
  clipped = false;

  constructor(color: THREE.ColorRepresentation, order: number, halo: boolean) {
    this.core = new ArrowMesh(color, order);
    this.halo = halo ? new ArrowMesh('#08090a', order - 1) : null;
  }
  get meshes() {
    return this.halo ? [this.halo.mesh, this.core.mesh] : [this.core.mesh];
  }
  /** Moves toward `p` (k = share of the way this frame); `null` fades it out where it is. */
  follow(p: BreakPreview | null, tx: number, tz: number, k: number, fadeK: number, on: boolean) {
    if (p) {
      relOf(p, tx, tz, this.goal);
      for (let i = 0; i < 6; i++) this.rel[i] = this.fresh ? this.goal[i] : this.rel[i] + (this.goal[i] - this.rel[i]) * k;
      this.fresh = false;
      this.clipped = p.clipped;
    }
    this.shown += ((p && on ? 1 : 0) - this.shown) * fadeK;
    if (!p && this.shown < 0.01) this.fresh = true;
  }
  /** Lays the arrow out at the cursor; `px` = metres per CSS px at the plate. */
  draw(
    tx: number, tz: number, px: number, gaps: { startGap: number; endGap: number },
    look: { width: number; head: number; headHalf: number; dot: number; alpha: number; haloAlpha: number },
  ) {
    const r = this.rel;
    this.from[0] = tx + r[0];
    this.from[1] = tz + r[1];
    this.bend[0] = tx + r[2];
    this.bend[1] = tz + r[3];
    this.to[0] = tx + r[4];
    this.to[1] = tz + r[5];
    const g = this.gaps;
    g.startGap = gaps.startGap;
    g.endGap = gaps.endGap;
    g.head = look.head * px;
    g.least = 4 * px;
    const t = traceArrow(this.from, this.bend, this.to, g, this.shaft, this.trace);
    const on = t.visible && this.shown > 0.01;
    this.core.mesh.visible = on;
    if (this.halo) this.halo.mesh.visible = on;
    if (!on) return;
    const size = this.size;
    size.half = (look.width / 2) * px;
    size.head = look.head * px;
    size.headHalf = look.headHalf * px;
    size.dot = look.dot * px;
    this.core.build(this.shaft, t, size, this.clipped);
    this.core.mesh.material.uniforms.uA.value = look.alpha * this.shown;
    if (this.halo) {
      const edge = 1.6 * px;
      const h = this.haloSize;
      h.half = size.half + edge;
      h.head = size.head + edge * 1.6;
      h.headHalf = size.headHalf + edge * 1.6;
      h.dot = size.dot + edge;
      this.halo.build(this.shaft, t, h, this.clipped);
      this.halo.mesh.material.uniforms.uA.value = look.haloAlpha * this.shown;
    }
  }
  private readonly gaps = { startGap: 0, endGap: 0, head: 0, least: 0 };
  private readonly size = { half: 0, head: 0, headHalf: 0, dot: 0 };
  private readonly haloSize = { half: 0, head: 0, headHalf: 0, dot: 0 };
  dispose() {
    this.core.dispose();
    this.halo?.dispose();
  }
}

/**
 * The ProSpi timing ring at the target: a fixed white ring with a golden sweet band, and an outer ring that closes in
 * on it with the delivery. Drawn in CSS px on a quad that faces the lens.
 */
class TimingRing {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  constructor() {
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        transparent: true, depthTest: false, depthWrite: false,
        uniforms: {
          uMax: { value: RING_MAX_PX }, uR0: { value: RING_PX }, uR: { value: RING_MAX_PX },
          uBest: { value: new THREE.Vector2(RING_PX - 2, RING_PX + 2) }, uNice: { value: new THREE.Vector2(RING_PX - 6, RING_PX + 6) },
          uOuter: { value: new THREE.Color('#ffffff') }, uA: { value: 0 },
          uFlashR: { value: 0 }, uFlashA: { value: 0 }, uFlash: { value: new THREE.Color('#ffd34d') },
        },
        vertexShader: 'varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
        fragmentShader: /* glsl */ `
          varying vec2 vP;
          uniform float uMax, uR0, uR, uA, uFlashR, uFlashA;
          uniform vec2 uBest, uNice; uniform vec3 uOuter, uFlash;
          float band(float d, float r, float w){ return 1. - smoothstep(w*.5 - .75, w*.5 + .75, abs(d - r)); }
          void main(){
            float d = length(vP) * uMax;
            vec4 c = vec4(0.);
            // sweet spots: the nice band faint, the best band gold
            float nice = smoothstep(uNice.x - 1., uNice.x, d) * (1. - smoothstep(uNice.y, uNice.y + 1., d));
            float best = smoothstep(uBest.x - 1., uBest.x, d) * (1. - smoothstep(uBest.y, uBest.y + 1., d));
            c = mix(c, vec4(1., 1., 1., .1), nice);
            c = mix(c, vec4(1., .83, .3, .42), best);
            // dark halos under the rings, then the rings
            float halo = max(band(d, uR0, 6.), band(d, uR, 6.5));
            c = mix(c, vec4(.03, .035, .04, .55), halo * (1. - best * .6));
            c = mix(c, vec4(1., 1., 1., .96), band(d, uR0, 2.2));
            c = mix(c, vec4(uOuter, 1.), band(d, uR, 3.) * step(.5, uR));
            c = mix(c, vec4(uFlash, uFlashA), band(d, uFlashR, 4.) * step(.001, uFlashA));
            gl_FragColor = vec4(c.rgb, c.a * uA);
          }`,
      }),
    );
    this.mesh.renderOrder = 14;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }
  get u() {
    return this.mesh.material.uniforms;
  }
  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

/** Where the simulation lets the ball go (scene frame), remembered per setup and per thrown pitch. */
const releaseMemo = new WeakMap<object, THREE.Vector3>();
function releaseOf(input: PitcherInput, profile: PitcherBaseProfile): THREE.Vector3 {
  let r = releaseMemo.get(input);
  if (!r) {
    r = toThree(toRelease(input, profile).posWorld);
    releaseMemo.set(input, r);
  }
  return r;
}
function releaseOfPitch(res: PitchSimulationResult): THREE.Vector3 {
  let r = releaseMemo.get(res);
  if (!r) {
    r = toThree(res.release.posWorld);
    releaseMemo.set(res, r);
  }
  return r;
}

/**
 * The bullpen as ProSpi shows it: from behind the pitcher on the mound, the catcher and the batter beyond. Aim the
 * glove, throw, release on the timing ring and compare the pitches of the session.
 */
export const BullpenCanvas3D: React.FC = () => {
  const ref = useRef<HTMLDivElement>(null);
  const { state, generation, open, rebuild } = useGlStage();
  const sound = usePitchStore((st) => st.soundEnabled);
  const phase = usePitchStore((st) => st.bullpenPhase);
  useEffect(() => stadiumAudio.setEnabled(sound), [sound]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const gl = open(el);
    if (!gl) return;
    const { renderer } = gl;
    let disposed = false;
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.toneMapping = THREE.NoToneMapping;
    const fail = (what: string) => el.setAttribute('data-error', what);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(16, 1, 0.3, 400);

    // --- the ballpark at night: field, mound, wall, stands and sky, lit by the banks of lights
    const field = createBullpenField();
    scene.add(field.group);
    const env = createSoftboxEnvironment(renderer);
    scene.environment = env.texture;
    scene.environmentRotation.set(0, Math.PI, 0);
    scene.environmentIntensity = 0.32;
    const sky = new THREE.HemisphereLight('#9fb4dc', '#26341f', 0.75);
    // lights behind the camera on the pitcher's back, and a rim from the bank over the plate
    const key = new THREE.DirectionalLight('#fff3e4', 2.1);
    key.position.set(-8, 20, -42);
    const rim = new THREE.DirectionalLight('#dfe8ff', 1.3);
    rim.position.set(9, 16, 24);
    const spot = new THREE.SpotLight('#fff0df', 11, 7, 0.24, 1, 2);
    scene.add(sky, key, rim, spot, spot.target);

    // --- the pitcher on the mound, the catcher and the batter
    const rig = new PitcherRig();
    scene.add(rig.root);
    const players = new BullpenPlayers(fail);
    scene.add(players.group);

    // --- plate and strike zone
    const v3 = (x: number, y: number, z = -Y_PLATE) => new THREE.Vector3(x, y, z);
    const { halfWidth: hw, zBottom: z0, zTop: z1 } = STRIKE_ZONE;
    const zone = new Hairlines(1.6, '#ffffff');
    zone.set(loop([v3(-hw, z0), v3(hw, z0), v3(hw, z1), v3(-hw, z1)]));
    zone.alpha(0.92);
    const cells = new Hairlines(1, '#ffffff');
    cells.set([1, 2].flatMap((i) => {
      const x = -hw + (2 * hw * i) / 3;
      const y = z0 + ((z1 - z0) * i) / 3;
      return [v3(x, z0), v3(x, z1), v3(-hw, y), v3(hw, y)];
    }));
    cells.alpha(0.4);
    // a faint glass over the zone so its grid reads against the catcher and the wall
    const pane = new THREE.Mesh(
      new THREE.PlaneGeometry(2 * hw, z1 - z0),
      new THREE.MeshBasicMaterial({ color: '#c8d4ff', transparent: true, opacity: 0.07, depthWrite: false }),
    );
    pane.position.set(0, (z0 + z1) / 2, -Y_PLATE);
    pane.rotation.y = Math.PI;
    pane.renderOrder = 4;

    // --- which side is inside for the batter, beside the plate
    const SIDE_X = hw + 0.15;
    const SIDE_Y = 0.07;
    const inside = new Tag(11, 500, 'rgba(244, 244, 242, 0.62)');
    const outside = new Tag(11, 500, 'rgba(244, 244, 242, 0.62)');
    inside.set('内角');
    outside.set('外角');

    // --- the cursor: crosshair in the pocket (unit radius, scaled to CURSOR_PX), with what it stands for
    const circle = (r: number, n = 40) =>
      loop(Array.from({ length: n }, (_, i) => v3(r * Math.cos((i / n) * 2 * Math.PI), r * Math.sin((i / n) * 2 * Math.PI), 0)));
    const cursor = new Hairlines(1.4, '#ffffff', false);
    cursor.set([
      ...circle(1),
      ...[[1, 0], [-1, 0], [0, 1], [0, -1]].flatMap(([x, y]) => [v3(x * 0.55, y * 0.55, 0), v3(x * 1.55, y * 1.55, 0)]),
    ]);
    cursor.mesh.renderOrder = 10;
    const caption = new Tag(11, 600);

    // --- the break preview: where the pitch on hand goes, and faintly where its recipe would go
    const arrow = new BreakArrow('#ffffff', 9, true);
    const ghost = new BreakArrow('#c9ced6', 7, false);
    /** dashed ring where the pitch is predicted to arrive in 同じ投げ出し */
    const landing = new Hairlines(1.6, '#ffffff', false);
    landing.set(circle(1, 24).filter((_, i) => i % 4 < 2));
    landing.mesh.renderOrder = 9;
    landing.alpha(0);
    let arrowColor = '';
    const ARROW_LOOK = { width: 3, head: 13, headHalf: 7, dot: 3.5, alpha: 0.95, haloAlpha: 0.5 };
    const GHOST_LOOK = { width: 1.8, head: 10, headHalf: 5.5, dot: 2.5, alpha: 0.4, haloAlpha: 0 };
    /** radius of the predicted-arrival ring (CSS px) */
    const LANDING_PX = 8;
    const arrowGaps = { startGap: 0, endGap: 0 };

    // --- the timing ring
    const ring = new TimingRing();

    // --- the pitches of the session: newest first
    const trails = Array.from({ length: MAX_THROWS }, () => new Ribbon(N, '#ff5a3c', 0));
    for (const r of trails) {
      r.mesh.material.uniforms.uFlat.value = 0.55;
      r.mesh.visible = false;
    }
    const marks = Array.from({ length: MAX_THROWS }, () => new Marker());
    scene.add(
      zone.mesh, cells.mesh, pane, cursor.mesh, inside.sprite, outside.sprite, caption.sprite, landing.mesh, ring.mesh,
      ...ghost.meshes, ...arrow.meshes,
      ...trails.map((r) => r.mesh), ...marks.flatMap((m) => [m.ring, m.label]),
    );

    // --- glove and ball. The glove model faces +z, the pitcher stands at -z
    const mittMaterial = createMittMaterial();
    const stand = new THREE.Group();
    stand.rotation.y = Math.PI;
    const mitt = new THREE.Group();
    stand.add(mitt);
    scene.add(stand);
    loadMitt(mittMaterial).then((o) => {
      if (!disposed) mitt.add(o);
    }).catch(() => fail('ミットのモデルを読み込めませんでした'));
    const ball = createBaseball(BALL_RADIUS_M, createContactUniforms());
    ball.group.visible = false;
    scene.add(ball.group);
    ball.ready.catch(() => fail('ボールのモデルを読み込めませんでした'));

    const post = createStudioPost(renderer, scene, camera, 0.24);
    let viewHeight = 1;
    let viewWidth = 1;
    const resize = () => {
      const w = Math.max(1, el.clientWidth);
      const h = Math.max(1, el.clientHeight);
      viewHeight = h;
      viewWidth = w;
      camera.aspect = w / h;
      renderer.setSize(w, h);
      post.resize(w, h, dpr);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();

    // --- aiming: the finger is projected onto the front of the plate, through a lens without sway
    const lens = new THREE.PerspectiveCamera(16, 1, 0.3, 400);
    const ray = new THREE.Raycaster();
    const front = new THREE.Plane(new THREE.Vector3(0, 0, 1), Y_PLATE);
    const hit = new THREE.Vector3();
    const ndc = new THREE.Vector2();
    const cast = (e: { clientX: number; clientY: number }): [number, number] | null => {
      const b = el.getBoundingClientRect();
      ray.setFromCamera(ndc.set(((e.clientX - b.left) / b.width) * 2 - 1, 1 - ((e.clientY - b.top) / b.height) * 2), lens);
      return ray.ray.intersectPlane(front, hit) ? [hit.x, hit.y] : null;
    };
    const aim = (x: number, z: number) => usePitchStore.getState().setTarget(x, z);
    /**
     * A tap puts the cursor where it lands; a drag carries the cursor along from where it was, so the finger never
     * hides the small zone. While the timing ring runs, any tap on the view is the release.
     */
    let drag: { x: number; y: number; from: [number, number]; at: [number, number]; moved: boolean } | null = null;
    const down = (e: PointerEvent) => {
      if (!e.isPrimary || e.button !== 0) return;
      const st = usePitchStore.getState();
      if (st.bullpenPhase === 'timing') {
        st.bullpenAction();
        return;
      }
      const p = cast(e);
      if (!p) return;
      drag = { x: e.clientX, y: e.clientY, from: [st.targetX, st.targetZ], at: p, moved: false };
      el.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!drag || !e.isPrimary) return;
      drag.moved ||= Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > TAP_PX;
      const p = drag.moved && cast(e);
      if (p) aim(drag.from[0] + p[0] - drag.at[0], drag.from[1] + p[1] - drag.at[1]);
    };
    const up = (e: PointerEvent) => {
      if (!drag || !e.isPrimary) return;
      const p = !drag.moved && cast(e);
      if (p) aim(...p);
      drag = null;
    };
    const cancel = (e: PointerEvent) => {
      if (e.isPrimary) drag = null;
    };
    const home = () => aim(...TARGET_HOME);
    const nudge = (e: KeyboardEvent) => {
      const d = KEYS[e.key];
      if (!d) return;
      e.preventDefault();
      const st = usePitchStore.getState();
      const k = e.shiftKey ? 0.1 : 0.02;
      aim(st.targetX + d[0] * k, st.targetZ + d[1] * k);
    };
    // browsers only start audio from inside a gesture
    const unlock = () => {
      if (usePitchStore.getState().soundEnabled) stadiumAudio.unlock();
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('dblclick', home);
    el.addEventListener('keydown', nudge);
    window.addEventListener('pointerup', unlock);
    window.addEventListener('keydown', unlock);

    // --- state of the show
    let listed: BullpenThrow[] | null = null;
    /** the pitch in the air or in the glove */
    let live: BullpenThrow | null = null;
    let caught = false;
    /** the setup on screen when the pitch was caught: changing it brings the next ball at once */
    let heldWith: PitchSimulationResult | null = null;
    let spinFor: PitchSimulationResult | null = null;
    let omega = 0;
    let turn = 0;
    const axis = new THREE.Vector3(1, 0, 0);
    const q0 = new THREE.Quaternion();
    const goal = new THREE.Vector3();
    const tmp = new THREE.Vector3();
    const glove = new THREE.Vector3(TARGET_HOME[0], TARGET_HOME[1], -Y_PLATE);
    let shot!: BullpenShot;
    let shotFor = '';
    /** the hand, cursor and mode the numbers were last laid out around */
    let layoutFor = '';
    const cam: BullpenShot = { pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 0 };
    /** the phase seen last frame, the moment of the delivery the pitcher was at, and the tap the ring last showed */
    let lastPhase: BullpenPhase | null = null;
    let pitcherU = 0;
    let shownTap: TimingResult | null = null;
    let flash = 1;
    let flashR = RING_PX;

    // --- numbers of the markers: laid out once per framing, on the screen the lens settles on
    const settled = new THREE.PerspectiveCamera(16, 1, 0.3, 400);
    const onScreen = (p: THREE.Vector3): ScreenPoint => {
      const q = p.clone().project(settled);
      return { x: (q.x * viewWidth) / 2, y: (q.y * viewHeight) / 2 };
    };
    /** where the caption sits around the cursor (CSS px, y up): clear of the top of the reach and of the arrow */
    let captionAt: ScreenPoint = { x: 0, y: 34 };
    const layout = (throws: BullpenThrow[], lefty: boolean, tx: number, tz: number) => {
      settled.aspect = camera.aspect;
      settled.fov = shot.fov;
      settled.position.copy(shot.pos);
      settled.lookAt(shot.look);
      settled.updateProjectionMatrix();
      settled.updateMatrixWorld();
      const sx = insideSign(lefty) * SIDE_X;
      const glovePt = onScreen(v3(tx, tz));
      const avoid = [
        inside.box(onScreen(v3(sx, SIDE_Y))), outside.box(onScreen(v3(-sx, SIDE_Y))),
        caption.box({ x: glovePt.x + captionAt.x, y: glovePt.y + captionAt.y }),
      ];
      const offsets = placeLabels(
        throws.map((t) => onScreen(v3(t.arrivalX, t.arrivalZ))),
        (i) => marks[i].tag.box({ x: 0, y: 0 }),
        { gap: LABEL_GAP_PX, ring: MARK_PX * 1.25, avoid, bounds: bullpenBandPx(viewWidth, viewHeight) },
      );
      offsets.forEach((o, i) => (marks[i].offset = o));
    };

    const list = (throws: BullpenThrow[]) => {
      listed = throws;
      trails.forEach((r, i) => {
        const t = throws[i];
        r.mesh.visible = !!t;
        marks[i].show(!!t);
        if (!t) return;
        const p = path(resample(t.result.trajectory, N));
        r.update((k, _, out) => out.copy(p[k]));
        r.mesh.material.uniforms.uC.value.set(t.result.pitchColor);
        // older paths stay faint: they cross the pitcher on their way in
        r.mesh.material.uniforms.uA.value = i === 0 ? 1.5 : 0.3 - 0.04 * i;
        r.mesh.material.uniforms.uHead.value = 1;
        marks[i].set(t, i === 0 ? 1 : 0.85 - 0.07 * i);
      });
    };

    let raf = 0;
    let last = performance.now();
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (gl.lost()) return;
      const clock = bullpenClock();
      const st = usePitchStore.getState();
      const res = st.currentResult;
      const { lefty } = res.input;
      const phaseNow = st.bullpenPhase;
      const lock = st.bullpenLock;

      // --- a new pitch, or a cleared session
      let relayout = false;
      if (st.bullpenThrows !== listed) {
        const first = listed === null;
        const top = st.bullpenThrows[0] ?? null;
        list(st.bullpenThrows);
        live = first || top === live ? live : top;
        caught = false;
        relayout = true;
      }

      // --- the delivery: set, windup and release on the store's clock, then the follow-through
      if (phaseNow !== lastPhase) {
        if (phaseNow === 'timing') {
          rig.crossfade(calm ? 0.06 : 0.16);
          live = null;
          shownTap = null;
          flash = 1;
        } else if (phaseNow === 'aiming' && lastPhase !== null && pitcherU > 0) {
          rig.crossfade(calm ? 0.15 : 0.55);
        }
        lastPhase = phaseNow;
      }
      if (phaseNow === 'timing') pitcherU = THREE.MathUtils.clamp((clock - st.bullpenWindupAt) / WINDUP_MS, 0, 1);
      else if (phaseNow === 'flight' || phaseNow === 'result') {
        pitcherU = Math.min(DELIVERY.finish, 1 + (clock - st.bullpenLaunchAt) / WINDUP_MS);
      } else pitcherU = 0;
      // the pitcher throws what the delivery locked; after the release, the pitch that left his hand
      const thrownInput = phaseNow === 'timing' && lock ? lock.input : live && phaseNow !== 'aiming' ? live.result.input : res.input;
      const release = phaseNow === 'timing' && lock
        ? releaseOf(lock.input, lock.profile)
        : live && phaseNow !== 'aiming' ? releaseOfPitch(live.result) : releaseOf(res.input, st.profile);
      rig.update(pitcherU, release, thrownInput.alpha, thrownInput.lefty, dt, now / 1000, calm ? 0 : 1);

      // --- clock of the flight: from the moment the ball left the hand
      const age = live ? Math.max(0, (clock - st.bullpenLaunchAt) / 1000) : 0;
      const dur = live ? screenFlight(live.result.flightTimeMs) : 1;
      const u = live ? Math.min(1, age / dur) : 0;
      const w = flightWarp(u);
      const flying = !!live && u < 1;
      const since = live && !flying ? age - dur : -1;
      if (live && !flying && !caught) {
        caught = true;
        heldWith = res;
        if (st.soundEnabled && since < 0.25) stadiumAudio.playCatch(live.result.release.kmh);
      }
      if (live && (since > HOLD || (since > 0.4 && (drag?.moved || res !== heldWith)))) live = null;

      // --- lens: behind the pitcher, framing the zone and what has been thrown
      const want = [camera.aspect, viewHeight, viewWidth, ...st.bullpenThrows.map((t) => t.n)].join();
      if (want !== shotFor) {
        shotFor = want;
        shot = fitBullpenShot(bullpenLandmarks(st.bullpenThrows.map((t) => [t.arrivalX, t.arrivalZ])), camera.aspect, viewHeight);
        relayout = true;
      }
      caption.set(AIM_MODE_COPY[st.bullpenAimMode].cursorJa);

      // --- break preview: follows the pitch, grip and sliders in about 140 ms, steps aside while a ball is out
      const ready = !live && phaseNow === 'aiming';
      const follow = calm ? 1 : 1 - Math.exp(-dt / ARROW_TAU);
      const fade = calm ? 1 : 1 - Math.exp(-dt * 12);
      arrow.follow(selectBreakPreview(st), st.targetX, st.targetZ, follow, fade, ready);
      ghost.follow(selectGhostPreview(st), st.targetX, st.targetZ, follow, fade, ready);
      // the caption keeps off the arrow where it meets the cursor (screen x is the world's -x)
      const rel = arrow.rel;
      const aimZone = st.bullpenAimMode === 'aim_zone';
      const nearX = aimZone ? rel[2] - rel[4] : rel[2] - rel[0];
      const nearZ = aimZone ? rel[3] - rel[5] : rel[3] - rel[1];
      const nl = Math.hypot(nearX, nearZ);
      captionAt = Math.hypot(rel[4] - rel[0], rel[5] - rel[1]) > 0.04 && arrow.shown > 0.5 && nl > 1e-6
        ? captionOffset(st.targetX, st.targetZ, -nearX / nl, nearZ / nl, caption.width + 4, lefty ? 1 : -1)
        : captionOffset(st.targetX, st.targetZ, 0, 0, caption.width + 4, lefty ? 1 : -1);

      const layoutKey = [lefty, st.targetX.toFixed(3), st.targetZ.toFixed(3), st.bullpenAimMode, captionAt.x, captionAt.y].join();
      if (relayout || layoutFor !== layoutKey) {
        layoutFor = layoutKey;
        layout(st.bullpenThrows, lefty, st.targetX, st.targetZ);
      }
      const k = cam.fov === 0 ? 1 : 1 - Math.exp(-dt * 6);
      cam.pos.lerp(shot.pos, k);
      cam.look.lerp(shot.look, k);
      cam.fov += (shot.fov - cam.fov) * k;
      lens.aspect = camera.aspect;
      lens.fov = cam.fov;
      lens.position.copy(cam.pos);
      lens.lookAt(cam.look);
      lens.updateProjectionMatrix();
      lens.updateMatrixWorld();
      // breath, a nudge at the release and a knock from the catch
      const kick = calm || !live ? 0 : Math.exp(-age * 9);
      const knock = calm || since < 0 ? 0 : Math.exp(-since * 11) * Math.sin(since * 55);
      const breath = calm ? 0 : 0.004;
      camera.position.copy(cam.pos);
      camera.fov = cam.fov * (1 - 0.012 * kick);
      goal.copy(cam.look);
      goal.x += breath * Math.sin(now * 0.0009);
      goal.y += breath * Math.sin(now * 0.0013 + 1) - 0.012 * knock;
      camera.lookAt(goal);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      /** metres per CSS px, for one metre of distance */
      const px = (2 * Math.tan((camera.fov * Math.PI) / 360)) / viewHeight;
      const plateM = px * (-Y_PLATE - cam.pos.z);

      // --- inside and outside for the batter on the pitcher's own side
      const sx = insideSign(lefty) * SIDE_X;
      inside.sprite.position.set(sx, SIDE_Y, -Y_PLATE);
      outside.sprite.position.set(-sx, SIDE_Y, -Y_PLATE);
      inside.scale(plateM);
      outside.scale(plateM);

      // --- glove: waits on the (locked) target, reads the break, gives with the ball
      const tx = phaseNow === 'timing' && lock ? lock.targetX : st.targetX;
      const tz = phaseNow === 'timing' && lock ? lock.targetZ : st.targetZ;
      const read = live ? s(w, 0.5, 0.97) : 0;
      if (live) goal.set(live.targetX, live.targetZ, -Y_PLATE).lerp(tmp.set(live.arrivalX, live.arrivalZ, -Y_PLATE), read);
      else goal.set(tx, tz, -Y_PLATE);
      const reach = live ? THREE.MathUtils.clamp(-(live.arrivalX - live.targetX), -0.8, 0.8) * read : 0;
      const low = (1 - s(goal.y, 0.04, 0.42)) * (live ? read : 1);
      if (!live && !calm) goal.y += 0.004 * Math.sin(now * 0.0019);
      glove.lerp(goal, Math.max(1 - Math.exp(-dt * (drag ? 40 : 16)), s(w, 0.6, 0.95)));
      const back = mittRecoil(since);
      stand.position.set(glove.x, glove.y - back * 0.18, glove.z + back);
      mitt.rotation.set(-0.7 * low - back * 1.3, reach * 0.25, -reach * 0.5 - back * 0.9);
      const grab = since >= 0 ? 1 - Math.exp(-since * 30) : 0;
      mitt.scale.set(1 - 0.06 * grab, 1, 1 + 0.05 * grab);
      spot.position.set(glove.x + 0.9, glove.y + 1.5, glove.z - 1.5);
      spot.target.position.copy(glove);
      players.update(stand.position, glove.x, cam.pos, lefty);

      cursor.mesh.position.set(tx, tz, -Y_PLATE);
      cursor.mesh.scale.setScalar(CURSOR_PX * plateM);
      cursor.mat.color.set(drag ? '#ff5a3c' : '#ffffff');
      cursor.alpha(drag ? 1 : live || phaseNow === 'timing' ? 0.4 : 0.9);
      // the caption rides beside the glove, off the top of the reach and off the arrow (screen right is the world's -x)
      caption.scale(plateM);
      caption.sprite.position.set(st.targetX - captionAt.x * plateM, st.targetZ + captionAt.y * plateM, -Y_PLATE);
      caption.sprite.material.opacity = drag ? 1 : 0.85;
      caption.sprite.visible = ready;

      // --- the timing ring: closes on the target from the stride to the release; a tap freezes and colours it
      const ringOn = phaseNow === 'timing' && !!lock?.timingOn;
      const tap = st.bullpenTap;
      if (ringOn && tap && tap !== shownTap) {
        shownTap = tap;
        flash = 0;
        flashR = ringRadius(TIMING.perfect + (tap.offset ?? 0));
      }
      if (!ringOn && phaseNow !== 'flight') shownTap = null;
      flash = Math.min(1, flash + dt / (calm ? 0.2 : 0.45));
      const appear = ringOn ? s(pitcherU, TIMING.open - 0.04, TIMING.open + 0.04) : 0;
      const after = shownTap ? 1 - s(flash, 0.35, 1) : 0;
      const ringA = Math.max(ringOn && !shownTap ? appear : 0, after);
      ring.mesh.visible = ringA > 0.004;
      if (ring.mesh.visible) {
        const grip = lock?.input.grip ?? res.input.grip;
        const effort = lock?.input.effort ?? res.input.effort;
        const win = timingWindow(grip, effort);
        const uR = ring.u;
        uR.uA.value = ringA;
        uR.uBest.value.set(ringRadius(TIMING.perfect + win.best), ringRadius(TIMING.perfect - win.best));
        uR.uNice.value.set(ringRadius(TIMING.perfect + win.nice), ringRadius(TIMING.perfect - win.nice));
        const r = shownTap ? flashR : ringRadius(pitcherU);
        uR.uR.value = r;
        const off = pitcherU - TIMING.perfect;
        uR.uOuter.value.set(shownTap ? GRADE_COLOR[shownTap.grade] : Math.abs(off) <= win.best ? GRADE_COLOR.best : off > win.nice ? GRADE_COLOR.miss : '#ffffff');
        uR.uFlash.value.set(shownTap ? GRADE_COLOR[shownTap.grade] : '#ffffff');
        uR.uFlashR.value = flashR + (shownTap ? flash * RING_PX * 1.4 : 0);
        uR.uFlashA.value = shownTap ? 1 - flash : 0;
        ring.mesh.position.set(tx, tz, -Y_PLATE);
        ring.mesh.quaternion.copy(camera.quaternion);
        ring.mesh.scale.setScalar(RING_MAX_PX * plateM);
      }

      // --- the preview arrows, laid out at the cursor in the pitch's colour
      if (res.pitchColor !== arrowColor) {
        arrowColor = res.pitchColor;
        arrow.core.mesh.material.uniforms.uC.value.set(arrowColor);
        landing.mat.color.set(arrowColor);
      }
      const cursorR = CURSOR_PX * plateM;
      // same_launch starts at the edge of the cursor ring and ends at the predicted-arrival ring; aim_zone ends at the mitt
      arrowGaps.startGap = aimZone ? 0 : cursorR + 2 * plateM;
      arrowGaps.endGap = aimZone ? cursorR + plateM : (LANDING_PX + 2) * plateM;
      ghost.draw(st.targetX, st.targetZ, plateM, arrowGaps, GHOST_LOOK);
      arrow.draw(st.targetX, st.targetZ, plateM, arrowGaps, ARROW_LOOK);
      const ringShown = !aimZone && !arrow.clipped && arrow.trace.length > cursorR ? arrow.shown : 0;
      landing.alpha(ringShown * 0.95);
      landing.mesh.position.set(st.targetX + rel[4], st.targetZ + rel[5], -Y_PLATE);
      landing.mesh.scale.setScalar(LANDING_PX * plateM);

      // --- ball: in the pitcher's hand through the delivery, then in the air and in the glove
      const inHand = phaseNow === 'timing';
      ball.group.visible = inHand || !!live;
      if (inHand) {
        ball.group.position.copy(rig.ball);
        ball.group.quaternion.copy(q0);
        ball.group.scale.setScalar(1);
      } else if (live) {
        if (live.result !== spinFor) {
          spinFor = live.result;
          omega = worldSpin(live.result, axis, q0);
          turn = 0;
        }
        if (flying) {
          const T = live.result.flightTimeMs / 1000;
          ball.group.position.copy(hop(toThree(sampleAtTime(live.result.trajectory, T * w).p)));
          turn = omega * T * w * 0.25;
        } else ball.group.position.copy(stand.position);
        ball.group.quaternion.setFromAxisAngle(axis, turn).multiply(q0);
        const least = (BALL_PX * px * cam.pos.distanceTo(ball.group.position)) / BALL_RADIUS_M;
        ball.group.scale.setScalar(Math.max(1, least));
      }

      // --- paths and arrivals
      trails.forEach((r, i) => {
        r.mesh.material.uniforms.uPx.value = (i === 0 ? 1.5 : 1) * px;
      });
      trails[0].mesh.material.uniforms.uHead.value = live ? w : 1;
      // the newest path is hidden while the next delivery is under way
      trails[0].mesh.visible = !!listed?.[0] && phaseNow !== 'timing';
      if (listed?.[0]) marks[0].show((live ? s(w, 0.95, 1) : 1) > 0.01);
      const pulse = since >= 0 ? Math.exp(-since * 7) : 0;
      marks.forEach((m, i) => m.update(plateM, camera, i === 0 ? 1.25 + pulse : 1));

      post.render(now / 1000);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', cancel);
      el.removeEventListener('dblclick', home);
      el.removeEventListener('keydown', nudge);
      window.removeEventListener('pointerup', unlock);
      window.removeEventListener('keydown', unlock);
      for (const o of [zone, cells, cursor, inside, outside, caption, landing, arrow, ghost, ring, ...trails, ...marks, ball, rig, players, field]) o.dispose();
      pane.geometry.dispose();
      pane.material.dispose();
      mitt.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
      mittMaterial.dispose();
      spot.dispose();
      key.dispose();
      rim.dispose();
      sky.dispose();
      post.dispose();
      env.dispose();
      gl.close();
    };
  }, [generation, open]);

  return (
    <>
      <div
        ref={ref}
        className={`canvas-root aim ${phase === 'timing' ? 'release' : ''}`}
        role="group"
        tabIndex={0}
        aria-label="投球練習の3Dビュー。タップかドラッグでミットを動かし、スペースキーで投げます。投球モーション中はタップかスペースキーでリリースします"
      />
      <GlNotice state={state} onRetry={rebuild} />
    </>
  );
};
