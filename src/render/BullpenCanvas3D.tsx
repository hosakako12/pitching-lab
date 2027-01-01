import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { commentary } from '../audio/commentary';
import { seamsPerRevOf, stadiumAudio, type CrowdMood } from '../audio/pitchAudio';
import {
  approachCue, battingBreakW, CORE_RADIUS_M, MEET_RADIUS_M, readShare, SWING_LEAD_MS, SWING_STYLES, type ApproachCue, type SwingStyle,
} from '../sim/batting';
import {
  AIM_MODE_COPY, arrivalHeight, insideSign, MAX_THROWS, sampleZoneBreak, TARGET_HOME, WINDUP_MS, zoneBreakPath,
  type BreakPreview, type BullpenThrow, type ZoneBreakPath,
} from '../sim/bullpen';
import { careerBatterModifiers } from '../sim/career';
import { createFielderState, createPlayBall, fielderStateAt, fieldingPlayOf, playBallAt, type FieldingPlay } from '../sim/fielding';
import { BALL_RADIUS_M, sampleAtTime, STRIKE_ZONE, Y_PLATE } from '../sim/physics';
import { resolveSeam, toRelease, type PitcherInput, type PitcherBaseProfile, type PitchSimulationResult } from '../sim/pitchModel';
import { topspinShare } from '../sim/releaseKinematics';
import {
  BATTED_PACE, battedShowMs, bullpenClock, selectBreakPreview, selectCourseSecret, selectGhostPreview, usePitchStore,
  type BattingOutcome, type BattingSwing, type BullpenPhase, type BullpenRole, type PracticeSwing,
} from '../store/usePitchStore';
import { createBaseball } from './baseballMesh';
import {
  BattedBallFx, battedSpin, battedStyleOf, detectBounces, fenceHitTime, impactPulse, throwSpin, type BounceEvent,
} from './battedBallFx';
import {
  BatterRig, FOLLOW_MS, loadMoment, PRACTICE_LOAD_MS, PRACTICE_SWING_MS, practiceSwingMoment, SWING, swingMoment,
} from './batterRig';
import { createBullpenField } from './bullpenField';
import {
  CAMERA_FROM_PLATE_M, captionOffset, fitBattingShot, fitBullpenShot, flightWarp, followLook, keepInView, pinToView, placeLabels,
  platePpm, playShot, screenFlight, traceArrow, viewBoxPx, viewInsets, type ArrowTrace, type BullpenShot, type LabelBox,
  type ScreenPoint, type ViewInsets,
} from './bullpenView';
import { mittRecoil } from './cameraRig';
import { Hairlines, loadMitt, loop } from './catcherStage';
import { addSample, dragGain, liftSpot, type DragSample } from './dragAim';
import { FieldersRig, type FieldersFrame } from './fieldersRig';
import { GlNotice } from './GlNotice';
import { useGlStage } from './glStage';
import { DELIVERY, PitcherRig } from './pitcherRig';
import { PixelBudget } from './pixelBudget';
import { createContactUniforms, createMittMaterial, Ribbon } from './shaders';
import { resample, toThree, worldSpin } from './statcastScene';
import { createStadiumEnvironment, createStudioPost } from './studio';

const s = THREE.MathUtils.smoothstep;
const N = 90;
/** Seconds the caught ball stays in the glove before the next one is ready. */
const HOLD = 1.5;
/**
 * Sizes on screen (CSS px): least ball radius (needed only out by the mound, the ball is drawn at its real size from
 * there on), numbered marker radius, gap from ring to number, font of the number.
 */
const BALL_PX = 2.3;
/** The same for a ball hit out over the field, for one thrown across it (big enough for its seams), and in a glove. */
const BATTED_PX = 3.6;
const THROWN_PX = 3.2;
const HELD_PX = 1.6;
/** Share of its spin a ball in play is drawn with: all of it would only flicker at 60 frames a second. */
const SPIN_SHOWN = 0.35;
/** The axis of the ball round which all four seams come by: the one a thrown ball turns about. */
const SEAM_AXIS = new THREE.Vector3(0, 1, 0);
/** How fast the lens goes after a ball in play, and back to the plate (1/s); without motion it moves once, slowly. */
const CHASE_RATE = 5;
const BACK_RATE = 6;
const CALM_RATE = 1.6;
const MARK_PX = 5;
const LABEL_GAP_PX = 2;
const LABEL_FONT_PX = 12;
/** Radius of the aiming cursor (CSS px). */
const CURSOR_PX = 11;
/** A finger that moves less than this (CSS px) taps; more, it drags the cursor along from where it was. */
const TAP_PX = 6;
/** Longest a lift is dated back for reaching the page late (ms). */
const MAX_HELD_BACK_MS = 50;
/** The softest the view gets on a phone that cannot keep up (canvas px per CSS px): the players stay crisp. */
const LEAST_DPR = 1.5;
/** The glove waits this far behind the front of the plate (m), see-through until the ball is in it. */
const MITT_BACK_M = 0.14;
const MITT_CLEAR = 0.3;
const MITT_SOLID = 0.94;
/** Seconds after the follow-through, or after a pitch let go, before the batter takes his stance again. */
const POSE_HOLD = 0.28;
const PRACTICE_HOLD_MS = 120;
/** The whoosh of a swing is loudest about this long after it starts (ms). */
const WHOOSH_LEAD_MS = 130;
const TAKE_HOLD = 0.25;

const KEYS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

/** One flight on the ground's terms: a pitch that would pass below it takes a hop. */
const hop = (p: THREE.Vector3) => p.setY(arrivalHeight(p.y));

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
    this.ring.material.color.set(t.result.pitchColor);
    this.ring.material.opacity = this.label.material.opacity = opacity;
    this.tag.set(String(t.n));
  }
  at(x: number, z: number) {
    this.ring.position.set(x, z, -Y_PLATE);
  }
  /** `px` = metres per CSS px at the plate */
  update(px: number, camera: THREE.Camera, scale: number) {
    this.ring.scale.setScalar(MARK_PX * px * scale);
    this.ring.quaternion.copy(camera.quaternion);
    this.label.position.copy(this.ring.position);
    this.label.position.x += this.offset.x * px;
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
    let t = traceArrow(this.from, this.bend, this.to, g, this.shaft, this.trace);
    // a short break (or a zone made small by the sheet) gets a smaller arrow before it gets none
    let fit = 1;
    if (!t.visible) {
      fit = Math.max(0.5, Math.min(1, (t.length - g.startGap - g.endGap - g.least) / (g.head * 0.8) - 1e-3));
      g.head *= fit;
      t = traceArrow(this.from, this.bend, this.to, g, this.shaft, this.trace);
    }
    const on = t.visible && this.shown > 0.01;
    this.core.mesh.visible = on;
    if (this.halo) this.halo.mesh.visible = on;
    if (!on) return;
    const size = this.size;
    size.half = (look.width / 2) * px;
    size.head = look.head * px * fit;
    size.headHalf = look.headHalf * px * fit;
    size.dot = look.dot * px * fit;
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

/** Points of a circle on the front of the plate around the origin of its object (m). */
const ringPoints = (r: number, n = 48) =>
  Array.from({ length: n }, (_, i) => new THREE.Vector3(r * Math.cos((i / n) * 2 * Math.PI), r * Math.sin((i / n) * 2 * Math.PI), 0));
/** Every other pair of segments of a circle: a dashed ring. */
const dashed = (r: number) => loop(ringPoints(r)).filter((_, i) => i % 4 < 2);

/**
 * What batting practice draws on the front of the plate, all at its real size: the meet cursor with its sweet spot, and
 * after a pitch where the cursor stood, where the ball came through and the gap between them.
 */
class MeetCursor {
  readonly group = new THREE.Group();
  private readonly live = new THREE.Group();
  private readonly ghost = new THREE.Group();
  private readonly arrival = new THREE.Group();
  private readonly outer = new Hairlines(2, '#ffffff', false);
  private readonly core = new Hairlines(2, '#ff5a3c', false);
  private readonly glass = new THREE.Mesh(
    new THREE.CircleGeometry(MEET_RADIUS_M, 48),
    new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.1, depthTest: false, depthWrite: false }),
  );
  private readonly dot = new THREE.Mesh(
    new THREE.CircleGeometry(0.0055, 20),
    new THREE.MeshBasicMaterial({ color: '#ff5a3c', transparent: true, depthTest: false, depthWrite: false }),
  );
  private readonly ghostOuter = new Hairlines(1.8, '#ffffff', false);
  private readonly ghostCore = new Hairlines(1.6, '#ffffff', false);
  private readonly ball = new Hairlines(2.4, '#ffffff', false);
  private readonly link = new Hairlines(1.4, '#ffffff', false);
  /** the spot every pitch comes to in コース固定 */
  private readonly spot = new Hairlines(1.6, '#ffd25e', false);
  private last: BattingOutcome | null = null;

  constructor() {
    this.outer.set(loop(ringPoints(MEET_RADIUS_M)));
    this.core.set(loop(ringPoints(CORE_RADIUS_M, 36)));
    this.ghostOuter.set(dashed(MEET_RADIUS_M));
    this.ghostCore.set(dashed(CORE_RADIUS_M));
    this.ball.set(loop(ringPoints(BALL_RADIUS_M, 36)));
    this.spot.set(dashed(BALL_RADIUS_M));
    this.ghostOuter.alpha(0.75);
    this.ghostCore.alpha(0.75);
    this.link.alpha(0.8);
    this.spot.alpha(0.8);
    [this.glass, this.spot.mesh, this.ghostOuter.mesh, this.ghostCore.mesh, this.link.mesh, this.ball.mesh, this.outer.mesh, this.core.mesh, this.dot]
      .forEach((m, i) => (m.renderOrder = 8 + i * 0.1));
    this.live.add(this.glass, this.outer.mesh, this.core.mesh, this.dot);
    this.ghost.add(this.ghostOuter.mesh, this.ghostCore.mesh);
    this.arrival.add(this.ball.mesh);
    this.ghost.visible = this.arrival.visible = this.link.mesh.visible = false;
    this.group.add(this.live, this.ghost, this.arrival, this.link.mesh, this.spot.mesh);
  }

  /** `last` = the pitch to look back on, or null; `spot` = where a fixed course goes, or null. */
  update(
    cursor: readonly [number, number], held: boolean, style: SwingStyle,
    last: BattingOutcome | null, fresh: boolean, spot: readonly [number, number] | null,
    meetScale = 1,
  ) {
    const z = -Y_PLATE;
    const { ring, core } = SWING_STYLES[style];
    this.glass.scale.setScalar(ring * meetScale);
    this.outer.mesh.scale.setScalar(ring * meetScale);
    this.core.mesh.scale.setScalar(core * meetScale);
    this.live.position.set(cursor[0], cursor[1], z);
    // right after a swing only the place it was made at counts
    this.live.visible = !(fresh && last?.swing);
    // held: a brighter glass. Gold is kept for the one moment to let go
    this.glass.material.opacity = held ? 0.18 : 0.1;
    this.spot.mesh.visible = !!spot;
    if (spot) this.spot.mesh.position.set(spot[0], spot[1], z);
    if (last === this.last) return;
    this.last = last;
    const swing = last?.swing ?? null;
    this.ghost.visible = !!swing;
    this.arrival.visible = !!last;
    this.link.mesh.visible = !!swing;
    if (!last) return;
    const { arrivalX, arrivalZ, result } = last.pitch;
    this.arrival.position.set(arrivalX, arrivalZ, z);
    this.ball.mat.color.set(result.pitchColor);
    if (!swing) return;
    this.ghost.position.set(swing.cursor[0], swing.cursor[1], z);
    this.ghostOuter.mesh.scale.setScalar(SWING_STYLES[swing.style].ring * meetScale);
    this.ghostCore.mesh.scale.setScalar(SWING_STYLES[swing.style].core * meetScale);
    this.link.set([new THREE.Vector3(swing.cursor[0], swing.cursor[1], z), new THREE.Vector3(arrivalX, arrivalZ, z)]);
  }

  dispose() {
    for (const l of [this.outer, this.core, this.ghostOuter, this.ghostCore, this.ball, this.link, this.spot]) l.dispose();
    for (const m of [this.glass, this.dot]) {
      m.geometry.dispose();
      m.material.dispose();
    }
  }
}

const ZONE_TRAIL_N = 28;
/** The ball marker and its ring while letting go is ジャスト. */
const JUST_COLOR = '#ffd25e';

/**
 * ProSpi A-style in-flight strike-zone break indicator: shows where a pitch starts (初動), traces its real aerodynamic
 * curve across the strike zone as it approaches, and finishes right at home-plate arrival (終わり).
 */
class ZoneBreakTracker {
  readonly group = new THREE.Group();
  private readonly originGroup = new THREE.Group();
  private readonly originRing = new Hairlines(1.5, '#ffffff', false);
  private readonly originDot = new THREE.Mesh(
    new THREE.CircleGeometry(BALL_RADIUS_M * 0.16, 16),
    new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.72, depthTest: false, depthWrite: false }),
  );
  private readonly trailMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly pos = new Float32Array(ZONE_TRAIL_N * 2 * 3);
  private readonly fade = new Float32Array(ZONE_TRAIL_N * 2);
  private readonly pts = new Float32Array(ZONE_TRAIL_N * 2);
  private readonly posAttr: THREE.BufferAttribute;
  private readonly fadeAttr: THREE.BufferAttribute;
  private readonly ballGroup = new THREE.Group();
  private readonly ballFill = new THREE.Mesh(
    new THREE.CircleGeometry(BALL_RADIUS_M, 36),
    new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.24, depthTest: false, depthWrite: false }),
  );
  private readonly ballRing = new Hairlines(2.2, '#ffffff', false);
  private readonly ballDot = new THREE.Mesh(
    new THREE.CircleGeometry(0.006, 16),
    new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.95, depthTest: false, depthWrite: false }),
  );
  private readonly approachRing = new Hairlines(2, '#ffffff', false);

  constructor() {
    this.originRing.set(loop(ringPoints(BALL_RADIUS_M * 0.42, 24)));
    this.originRing.alpha(0.65);
    this.originGroup.add(this.originRing.mesh, this.originDot);

    const idx: number[] = [];
    for (let i = 0; i < ZONE_TRAIL_N - 1; i++) idx.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
    const g = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.fadeAttr = new THREE.BufferAttribute(this.fade, 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.posAttr);
    g.setAttribute('fade', this.fadeAttr);
    g.setIndex(idx);
    const m = new THREE.ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { uC: { value: new THREE.Color('#ffffff') }, uA: { value: 0.85 } },
      vertexShader: /* glsl */ `
        attribute float fade; varying float vF;
        void main(){ vF = fade; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uC; uniform float uA; varying float vF;
        void main(){ gl_FragColor = vec4(uC, uA*vF); }`,
    });
    this.trailMesh = new THREE.Mesh(g, m);
    this.trailMesh.frustumCulled = false;

    this.ballRing.set(loop(ringPoints(BALL_RADIUS_M, 36)));
    this.ballGroup.add(this.ballFill, this.ballRing.mesh, this.ballDot);
    this.approachRing.set(loop(ringPoints(1, 40)));

    // sit clearly over the strike zone grid and underneath/alongside the meet cursor
    this.trailMesh.renderOrder = 7.4;
    this.originRing.mesh.renderOrder = 7.5;
    this.originDot.renderOrder = 7.55;
    this.ballFill.renderOrder = 7.7;
    this.ballRing.mesh.renderOrder = 7.8;
    this.ballDot.renderOrder = 7.85;
    this.approachRing.mesh.renderOrder = 7.9;

    this.group.add(this.trailMesh, this.originGroup, this.ballGroup, this.approachRing.mesh);
    this.group.visible = false;
  }

  hide() {
    this.group.visible = false;
  }

  /**
   * Renders the strike-zone movement at progress `w` of its path (0 = 初動 .. 1 = 終わり); `flown` = share of the flight.
   * `plateM` = metres per CSS px on the plate plane; `approach` = the ring that tells when to let go, at bat only.
   */
  update(opts: {
    path: ZoneBreakPath;
    w: number;
    flown: number;
    plateM: number;
    color: string;
    trailAlpha: number;
    showBall: boolean;
    approach: ApproachCue | null;
  }) {
    const { path, w, flown, plateM, color, trailAlpha, showBall, approach } = opts;
    const z = -Y_PLATE;
    const clampedW = THREE.MathUtils.clamp(w, 0, 1);
    const fadeIn = showBall ? s(flown, 0, 0.07) : 1;
    this.group.visible = true;

    const showOrigin = path.lengthM > 0.025;
    this.originGroup.visible = showOrigin;
    if (showOrigin) {
      this.originGroup.position.set(path.start[0], path.start[1], z);
      this.originRing.mat.color.set(color);
      this.originRing.alpha((showBall ? 0.65 : 0.55) * fadeIn);
      this.originDot.material.color.set(color);
      this.originDot.material.opacity = (showBall ? 0.72 : 0.6) * fadeIn;
    }

    const head = sampleZoneBreak(path, clampedW);
    const distNow = Math.hypot(head[0] - path.start[0], head[1] - path.start[1]);
    this.trailMesh.visible = distNow > 0.004;
    if (this.trailMesh.visible) {
      for (let i = 0; i < ZONE_TRAIL_N; i++) {
        const u = i / (ZONE_TRAIL_N - 1);
        const pt = sampleZoneBreak(path, clampedW * u);
        this.pts[2 * i] = pt[0];
        this.pts[2 * i + 1] = pt[1];
      }
      for (let i = 0; i < ZONE_TRAIL_N; i++) {
        const a = Math.max(0, i - 1);
        const b = Math.min(ZONE_TRAIL_N - 1, i + 1);
        let nx = -(this.pts[2 * b + 1] - this.pts[2 * a + 1]);
        let nz = this.pts[2 * b] - this.pts[2 * a];
        const l = Math.hypot(nx, nz) || 1;
        nx /= l;
        nz /= l;
        const u = i / (ZONE_TRAIL_N - 1);
        const halfW = (0.7 + 1.15 * u) * plateM;
        const f = 0.25 + 0.75 * u;
        const i0 = 2 * i;
        const i1 = i0 + 1;
        this.pos[3 * i0] = this.pts[2 * i] + nx * halfW;
        this.pos[3 * i0 + 1] = this.pts[2 * i + 1] + nz * halfW;
        this.pos[3 * i0 + 2] = z;
        this.fade[i0] = f;
        this.pos[3 * i1] = this.pts[2 * i] - nx * halfW;
        this.pos[3 * i1 + 1] = this.pts[2 * i + 1] - nz * halfW;
        this.pos[3 * i1 + 2] = z;
        this.fade[i1] = f;
      }
      this.posAttr.needsUpdate = true;
      this.fadeAttr.needsUpdate = true;
      this.trailMesh.material.uniforms.uC.value.set(color);
      this.trailMesh.material.uniforms.uA.value = trailAlpha * fadeIn;
    }

    this.ballGroup.visible = showBall;
    if (showBall) {
      this.ballGroup.position.set(head[0], head[1], z);
      const lit = approach?.just ? JUST_COLOR : color;
      this.ballRing.mat.color.set(lit);
      this.ballRing.alpha(0.95 * fadeIn);
      this.ballFill.material.color.set(lit);
      this.ballFill.material.opacity = (approach?.just ? 0.6 : 0.24) * fadeIn;
      this.ballDot.material.color.set(color);
      this.ballDot.material.opacity = 0.95 * fadeIn;
    }

    this.approachRing.mesh.visible = showBall && !!approach;
    if (approach && showBall) {
      this.approachRing.mesh.position.set(head[0], head[1], z);
      this.approachRing.mesh.scale.setScalar(BALL_RADIUS_M * approach.scale);
      this.approachRing.mat.color.set(approach.just ? JUST_COLOR : '#ffffff');
      this.approachRing.alpha(approach.alpha * fadeIn);
    }
  }

  dispose() {
    this.originRing.dispose();
    this.originDot.geometry.dispose();
    this.originDot.material.dispose();
    this.trailMesh.geometry.dispose();
    this.trailMesh.material.dispose();
    this.ballFill.geometry.dispose();
    this.ballFill.material.dispose();
    this.ballRing.dispose();
    this.ballDot.geometry.dispose();
    this.ballDot.material.dispose();
    this.approachRing.dispose();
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

/** How the stands take a pitch at bat; nothing for a ball. */
const crowdMoodOf = (o: BattingOutcome): CrowdMood | null => {
  switch (o.result.outcome) {
    case 'hr': return 'homerun';
    case 'double':
    case 'single': return 'hit';
    case 'whiff': return 'whiff';
    case 'called_strike': return 'strike';
    case 'foul': return 'foul';
    case 'groundout':
    case 'flyout': return 'out';
    default: return null;
  }
};

/**
 * The bullpen as ProSpi shows it: from behind home plate, the pitcher on the mound beyond the strike zone and the batter
 * beside it, all at their real size. On the mound: aim the glove, throw with one tap and compare the pitches of the
 * session. At bat: track the pitch with the meet cursor and swing.
 */
export const BullpenCanvas3D: React.FC = () => {
  const ref = useRef<HTMLDivElement>(null);
  const { state, generation, open, rebuild } = useGlStage();
  const sound = usePitchStore((st) => st.soundEnabled);
  const atBat = usePitchStore((st) => st.bullpenRole === 'bat');
  const voice = usePitchStore((st) => st.commentaryEnabled);
  useEffect(() => stadiumAudio.setEnabled(sound), [sound]);
  useEffect(() => commentary.setEnabled(voice), [voice]);
  // the night-game crowd around the ballpark; the booth goes quiet the moment the ballpark is left
  useEffect(() => {
    stadiumAudio.setCrowd(true);
    return () => {
      stadiumAudio.setCrowd(false);
      commentary.cancel();
    };
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const gl = open(el);
    if (!gl) return;
    const { renderer } = gl;
    let disposed = false;
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const pixels = new PixelBudget(Math.min(window.devicePixelRatio || 1, 2), LEAST_DPR);
    renderer.setPixelRatio(pixels.dpr);
    renderer.toneMapping = THREE.NoToneMapping;
    const fail = (what: string) => el.setAttribute('data-error', what);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(16, 1, 0.3, 400);

    // --- the ballpark at night: field, mound, outfield wall, stands and sky, lit by the banks of lights
    const field = createBullpenField();
    scene.add(field.group);
    // the park itself, as light: floodlight banks all round, the night over them, the grass and the clay under them
    const env = createStadiumEnvironment(renderer);
    scene.environment = env.texture;
    // enough for the shine of the helmet, the bat and the leather; the whites stay under the read-outs
    scene.environmentIntensity = 0.5;
    const sky = new THREE.HemisphereLight('#a6bbe4', '#2a3a20', 0.62);
    // the banks behind the plate, warm white on the pitcher's front; the outfield towers, cool, along the players' edges
    const key = new THREE.DirectionalLight('#fff1e0', 2.15);
    key.position.set(-9, 18, 30);
    const rim = new THREE.DirectionalLight('#cfdcff', 2.0);
    rim.position.set(10, 15, -30);
    // what the lit clay and grass throw back up: under the brim, the chin and the arms
    const bounce = new THREE.DirectionalLight('#e8c9a6', 0.32);
    bounce.position.set(0, -6, 8);
    const spot = new THREE.SpotLight('#fff0df', 11, 7, 0.24, 1, 2);
    scene.add(sky, key, rim, bounce, spot, spot.target);

    // --- the pitcher on the mound and the batter in his box
    const rig = new PitcherRig();
    const batter = new BatterRig();
    const fielders = new FieldersRig();
    scene.add(rig.root, batter.root, fielders.root);

    // --- strike zone, drawn over the glove so that its nine cells can always be read
    const v3 = (x: number, y: number, z = -Y_PLATE) => new THREE.Vector3(x, y, z);
    const { halfWidth: hw, zBottom: z0, zTop: z1 } = STRIKE_ZONE;
    const zone = new Hairlines(1.6, '#ffffff', false);
    zone.mesh.renderOrder = 4;
    zone.set(loop([v3(-hw, z0), v3(hw, z0), v3(hw, z1), v3(-hw, z1)]));
    zone.alpha(0.92);
    const cells = new Hairlines(1, '#ffffff', false);
    cells.mesh.renderOrder = 4;
    cells.set([1, 2].flatMap((i) => {
      const x = -hw + (2 * hw * i) / 3;
      const y = z0 + ((z1 - z0) * i) / 3;
      return [v3(x, z0), v3(x, z1), v3(-hw, y), v3(hw, y)];
    }));
    cells.alpha(0.4);
    // a faint glass over the zone so its grid reads against the field
    const pane = new THREE.Mesh(
      new THREE.PlaneGeometry(2 * hw, z1 - z0),
      new THREE.MeshBasicMaterial({ color: '#c8d4ff', transparent: true, opacity: 0.07, depthWrite: false }),
    );
    pane.position.set(0, (z0 + z1) / 2, -Y_PLATE);
    pane.renderOrder = 1;

    // --- which side is inside for the batter, beside the lower corners of the zone and over the read-outs
    const SIDE_X = hw + 0.1;
    const SIDE_Y = z0 + 0.07;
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

    // --- the pitches of the session: newest first
    const trails = Array.from({ length: MAX_THROWS }, () => new Ribbon(N, '#ff5a3c', 0));
    for (const r of trails) {
      r.mesh.material.uniforms.uFlat.value = 0.55;
      r.mesh.visible = false;
      // before the glove, whose depth would cut the end of the path off
      r.mesh.renderOrder = 1;
    }
    const marks = Array.from({ length: MAX_THROWS }, () => new Marker());
    scene.add(zone.mesh, cells.mesh, pane);
    // what belongs to the pitcher's side only: the aim, the preview and the session
    const moundKit = new THREE.Group();
    moundKit.add(
      cursor.mesh, inside.sprite, outside.sprite, caption.sprite, landing.mesh,
      ...ghost.meshes, ...arrow.meshes,
      ...trails.map((r) => r.mesh), ...marks.flatMap((m) => [m.ring, m.label]),
    );

    // --- at bat: the meet cursor, the path of the last pitch and the ProSpi A batted-ball VFX rig
    const batKit = new THREE.Group();
    const meet = new MeetCursor();
    const pitchTrail = new Ribbon(N, '#ffffff', 0);
    pitchTrail.mesh.material.uniforms.uFlat.value = 0.55;
    pitchTrail.mesh.visible = false;
    pitchTrail.mesh.renderOrder = 1;
    const battedFx = new BattedBallFx();
    batKit.add(meet.group, pitchTrail.mesh, battedFx.group);
    const zoneTracker = new ZoneBreakTracker();
    scene.add(moundKit, batKit, zoneTracker.group);

    // --- glove and ball. The glove model faces +z, the pitcher stands at -z
    const mittMaterial = createMittMaterial();
    mittMaterial.transparent = true;
    mittMaterial.opacity = MITT_CLEAR;
    // see-through as one piece: its depth goes in first, so the far side of the glove never shows through the near one
    const mittDepth = new THREE.MeshBasicMaterial({
      colorWrite: false, transparent: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    });
    const stand = new THREE.Group();
    stand.rotation.y = Math.PI;
    const mitt = new THREE.Group();
    stand.add(mitt);
    scene.add(stand);
    loadMitt(mittMaterial).then((o) => {
      if (disposed) return;
      const meshes: THREE.Mesh[] = [];
      o.traverse((m) => {
        if (m instanceof THREE.Mesh) meshes.push(m);
      });
      for (const m of meshes) {
        m.renderOrder = 3;
        const depth = new THREE.Mesh(m.geometry, mittDepth);
        depth.renderOrder = 2;
        m.add(depth);
      }
      mitt.add(o);
    }).catch(() => fail('ミットのモデルを読み込めませんでした'));
    const ball = createBaseball(BALL_RADIUS_M, createContactUniforms());
    ball.group.visible = false;
    scene.add(ball.group);
    ball.ready.catch(() => fail('ボールのモデルを読み込めませんでした'));

    const post = createStudioPost(renderer, scene, camera, 0.24);
    let viewHeight = 1;
    let viewWidth = 1;
    /**
     * CSS px of the title over the top of the fullscreen view (under the notch too) and of the floating controls over its
     * foot (the pitch strip, 投球, the tuning sheet): the scene is framed between them. Measured from the header and from
     * the band that marks itself `data-reserve`, a few times a second.
     */
    let reserve: ViewInsets = viewInsets(1);
    let reserveAt = -Infinity;
    const measureReserve = (now: number, bat: boolean) => {
      if (now - reserveAt < 120) return;
      reserveAt = now;
      const fallback = viewInsets(viewHeight, bat ? 'bat' : 'pitch');
      const v = el.getBoundingClientRect();
      const band = el.parentElement?.querySelector<HTMLElement>('[data-reserve]');
      const head = el.parentElement?.querySelector<HTMLElement>('.top');
      let { top, bottom } = fallback;
      if (v.height > 0 && band) bottom = v.bottom - band.getBoundingClientRect().top;
      // never less than the usual room: the cap must not touch the title even where it is short
      if (v.height > 0 && head) top = Math.max(top, head.getBoundingClientRect().bottom - v.top + 4);
      // in steps, so the lens does not hunt after every pixel; never so much that the scene has no room left
      const step = (px: number, most: number) => THREE.MathUtils.clamp(Math.round(px / 8) * 8, 0, Math.round(most));
      const b = step(bottom, viewHeight * 0.52);
      const t = step(top, viewHeight * 0.3);
      if (b !== reserve.bottom || t !== reserve.top) reserve = { top: t, bottom: b };
    };
    const resize = () => {
      const w = Math.max(1, el.clientWidth);
      const h = Math.max(1, el.clientHeight);
      viewHeight = h;
      viewWidth = w;
      camera.aspect = w / h;
      renderer.setSize(w, h);
      post.resize(w, h, pixels.dpr);
    };
    // sizing a canvas empties it: do it in the frame that draws it again, or the view blinks
    let stale = false;
    const ro = new ResizeObserver(() => {
      stale = true;
    });
    ro.observe(el);
    resize();

    // --- aiming: the finger is projected onto the front of the plate, through a lens without sway
    const lens = new THREE.PerspectiveCamera(16, 1, 0.3, 400);
    const ray = new THREE.Raycaster();
    const front = new THREE.Plane(new THREE.Vector3(0, 0, 1), Y_PLATE);
    const hit = new THREE.Vector3();
    const ndc = new THREE.Vector2();
    const cast = (x: number, y: number): [number, number] | null => {
      const b = el.getBoundingClientRect();
      ray.setFromCamera(ndc.set(((x - b.left) / b.width) * 2 - 1, 1 - ((y - b.top) / b.height) * 2), lens);
      return ray.ray.intersectPlane(front, hit) ? [hit.x, hit.y] : null;
    };
    /** The glove on the mound's side, the meet cursor at bat. */
    const aim = (x: number, z: number) => {
      const st = usePitchStore.getState();
      if (st.bullpenRole === 'bat') st.setBattingCursor(x, z);
      else st.setTarget(x, z);
    };
    const aimedAt = (): [number, number] => {
      const st = usePitchStore.getState();
      return st.bullpenRole === 'bat' ? st.battingCursor : [st.targetX, st.targetZ];
    };
    /**
     * On the mound: a tap puts the glove where it lands, a drag carries it along from where it was.
     * At bat (ProSpi A style): pressing and dragging anywhere steers the meet cursor smoothly without obscuring the
     * zone, and lifting the finger while a pitch is in flight swings right where the cursor sits. Holding past arrival
     * takes the pitch.
     * The cursor goes step by step with the finger, never from where the drag began: it answers at once when the finger
     * turns back at the edge of the reach, and does not jump when it was put somewhere else meanwhile.
     */
    let drag: { id: number; x0: number; y0: number; x: number; y: number; moved: boolean; since: number; samples: DragSample[] } | null = null;
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || !e.isPrimary) return;
      const { clientX: x, clientY: y } = e;
      drag = {
        id: e.pointerId, x0: x, y0: y, x, y, moved: false, since: bullpenClock(), samples: [{ t: e.timeStamp, x, y, at: aimedAt() }],
      };
      el.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (drag?.id !== e.pointerId) return;
      const st = usePitchStore.getState();
      const bat = st.bullpenRole === 'bat';
      // (a ball still in play is watched out: the finger aims at nothing until it is told)
      const over = bat && (st.bullpenPhase === 'result' || st.bullpenPhase === 'play');
      const { clientX: x, clientY: y } = e;
      const { x: fromX, y: fromY } = drag;
      drag.x = x;
      drag.y = y;
      drag.moved ||= (bat && !over) || Math.hypot(x - drag.x0, y - drag.y0) > TAP_PX;
      // the finger that took the pitch, still down, does not aim at the next one; a new drag does, and ends the replay
      if (!drag.moved || (over && (drag.since <= st.battingResultAt || !st.battingReaim()))) return;
      const p = cast(x, y);
      const q = cast(fromX, fromY);
      if (!p || !q) return;
      const k = dragGain(e.pointerType, bat);
      const [cx, cz] = aimedAt();
      aim(cx + (p[0] - q[0]) * k, cz + (p[1] - q[1]) * k);
      addSample(drag.samples, { t: e.timeStamp, x, y, at: aimedAt() });
    };
    const up = (e: PointerEvent) => {
      if (drag?.id !== e.pointerId) return;
      const st = usePitchStore.getState();
      if (st.bullpenRole === 'bat') {
        const started = drag.since;
        // the point of the lift itself is not aimed at: a thumb rolls off the glass
        // (nor is anything undone if the cursor has been put elsewhere since the finger last moved it)
        const at = drag.samples.at(-1)?.at.every((v, i) => v === st.battingCursor[i]) ? liftSpot(drag.samples, e.timeStamp) : null;
        drag = null;
        if (st.bullpenPhase === 'flight') {
          if (st.battingSwing) return;
          if (at) aim(...at);
          // a frame that takes long holds the event back: the swing counts from when the finger really left
          const heldBack = THREE.MathUtils.clamp(performance.now() - e.timeStamp, 0, MAX_HELD_BACK_MS);
          st.triggerBattingSwing(bullpenClock() - heldBack);
          return;
        }
        // lifting a finger that was held down to take the pitch is not a practice swing
        if (st.bullpenPhase === 'result' || st.bullpenPhase === 'play') {
          if (started <= st.battingResultAt || !st.battingReaim()) return;
          st.triggerPracticeSwing();
          return;
        }
        if (at) aim(...at);
        st.triggerPracticeSwing();
        return;
      }
      const p = !drag.moved && cast(e.clientX, e.clientY);
      if (p) aim(...p);
      drag = null;
    };
    const cancel = (e: PointerEvent) => {
      if (drag?.id === e.pointerId) drag = null;
    };
    // with a mouse only: two quick taps of a finger are two places to be, not a way home
    const home = () => {
      if (usePitchStore.getState().bullpenRole === 'pitch') aim(...TARGET_HOME);
    };
    const nudge = (e: KeyboardEvent) => {
      const d = KEYS[e.key];
      if (!d) return;
      e.preventDefault();
      if (!usePitchStore.getState().battingReaim()) return;
      const [x, z] = aimedAt();
      const k = e.shiftKey ? 0.1 : 0.02;
      aim(x + d[0] * k, z + d[1] * k);
    };
    // browsers only start audio from inside a gesture
    const unlock = () => {
      const st = usePitchStore.getState();
      if (st.soundEnabled) stadiumAudio.unlock();
      if (st.commentaryEnabled) commentary.unlock();
    };
    // a thumb held on the view is steering: no loupe, no menu, no double-tap zoom, no click made up from the touch
    const mine = (e: Event) => {
      if (e.cancelable) e.preventDefault();
    };
    el.addEventListener('touchstart', mine, { passive: false });
    el.addEventListener('contextmenu', mine);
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
    const battedAxis = new THREE.Vector3(1, 0, 0);
    let battedOmega = 0;
    let battedKick = 0;
    const goal = new THREE.Vector3();
    const tmp = new THREE.Vector3();
    const glove = new THREE.Vector3(TARGET_HOME[0], TARGET_HOME[1], -Y_PLATE);
    let shot!: BullpenShot;
    let shotFor = '';
    /** the usual framing of a view of this size */
    let usual!: BullpenShot;
    /** CSS px per metre at the plate in the usual framing */
    let ppm = 1;
    let usualFor = '';
    /** the hand, cursor and mode the numbers were last laid out around */
    let layoutFor = '';
    const cam: BullpenShot = { pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 0 };
    /** the phase seen last frame, and the moment of the delivery the pitcher was at */
    let lastPhase: BullpenPhase | null = null;
    let pitcherU = 0;
    /** what the pitcher is throwing, and where he lets it go */
    let thrownInput = usePitchStore.getState().currentResult.input;
    let release = releaseOfPitch(usePitchStore.getState().currentResult);
    /** the side on screen, the pitch at bat its path was drawn for, and the swing already heard */
    let lastRole: BullpenRole | null = null;
    let batFor: BullpenThrow | null = null;
    let swingFor: BattingSwing | null = null;
    let practiceFor: PracticeSwing | null = null;
    /** the whoosh of the practice swing under way is still to come */
    let whooshDue = false;
    let zonePathFor: BullpenThrow | null = null;
    let zonePath: ZoneBreakPath | null = null;
    /** what the batter is doing: waiting in his stance, loading, or swinging */
    let batterDoes: 'rest' | 'load' | 'swing' = 'rest';
    const follow3 = new THREE.Vector3();
    /** the play on the ball that was hit, the time it was last drawn at, the ball in it and the man to keep in view */
    let playNow: FieldingPlay | null = null;
    let playT = -1;
    /** what is heard of the play: the hops of the ball, and the moment it reaches the wall */
    let playBounces: BounceEvent[] = [];
    let playFenceT = Infinity;
    /** backspin of the throw of the play: across the way it flies */
    const throwAxis = new THREE.Vector3(1, 0, 0);
    let throwOmega = 0;
    /** least size of the ball in play (CSS px), eased from the air to a glove, to a throw */
    let playPx = BATTED_PX;
    const throwQ = new THREE.Quaternion();
    /** the pitch at bat the booth and the stands have already reacted to */
    let heardLast: BattingOutcome | null = usePitchStore.getState().battingLast;
    const playBall = createPlayBall();
    const stillBall = createPlayBall();
    const batted3 = new THREE.Vector3();
    const manState = createFielderState();
    const receiverState = createFielderState();
    const man = new THREE.Vector3();
    const receiverAt = new THREE.Vector3();
    const playLens: BullpenShot = { pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 0 };
    const watched = new THREE.Vector3();
    const PLATE = v3(0, 0.8);
    const fieldersFrame: FieldersFrame = { play: null, t: 0, look: watched, alert: 0, dt: 0, time: 0, breath: 1, px: 0 };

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
      settled.fov = usual.fov;
      settled.position.copy(usual.pos);
      settled.lookAt(usual.look);
      settled.updateProjectionMatrix();
      settled.updateMatrixWorld();
      const sx = insideSign(lefty) * SIDE_X;
      const glovePt = onScreen(v3(tx, tz));
      const avoid = [
        inside.box(onScreen(v3(sx, SIDE_Y))), outside.box(onScreen(v3(-sx, SIDE_Y))),
        caption.box({ x: glovePt.x + captionAt.x, y: glovePt.y + captionAt.y }),
      ];
      const offsets = placeLabels(
        throws.map((t) => onScreen(v3(...pinToView(t.arrivalX, t.arrivalZ, viewWidth, viewHeight, reserve)))),
        (i) => marks[i].tag.box({ x: 0, y: 0 }),
        { gap: LABEL_GAP_PX, ring: MARK_PX * 1.25, avoid, bounds: viewBoxPx(viewWidth, viewHeight) },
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
        const p = resample(t.result.trajectory, N).map(hop);
        r.update((k, _, out) => out.copy(p[k]));
        r.mesh.material.uniforms.uC.value.set(t.result.pitchColor);
        // older paths stay faint: they start in front of the pitcher
        r.mesh.material.uniforms.uA.value = i === 0 ? 1.5 : 0.3 - 0.04 * i;
        r.mesh.material.uniforms.uHead.value = 1;
        marks[i].set(t, i === 0 ? 1 : 0.85 - 0.07 * i);
        marks[i].at(...pinToView(t.arrivalX, t.arrivalZ, viewWidth, viewHeight, reserve));
      });
    };

    let raf = 0;
    let last = performance.now();
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const raw = now - last;
      const dt = Math.min(0.05, raw / 1000);
      last = now;
      if (gl.lost()) return;
      const clock = bullpenClock();
      const st = usePitchStore.getState();
      const res = st.currentResult;
      const bat = st.bullpenRole === 'bat';
      const challengeSet = bat && st.battingPitchMode === 'challenge' ? (st.activeChallenge ?? st.myArsenal) : null;
      const lefty = challengeSet ? challengeSet.lefty : res.input.lefty;
      const phaseNow = st.bullpenPhase;
      const lock = st.bullpenLock;
      // keep it fluid on weaker phones, but never touch the picture while a ball is on its way
      if (pixels.frame(raw, phaseNow === 'aim')) {
        renderer.setPixelRatio(pixels.dpr);
        stale = true;
      }
      if (stale) {
        stale = false;
        resize();
      }

      // --- the other side of the plate: whatever was in the air is gone
      if (st.bullpenRole !== lastRole) {
        if (lastRole !== null) live = null;
        lastRole = st.bullpenRole;
        batFor = null;
        moundKit.visible = !bat;
        batKit.visible = bat;
        drag = null;
      }

      // --- a view of another size, or of the other side
      let relayout = false;
      // the controls over the foot of the view, re-measured only between pitches: the lens never moves under a thumb
      if (phaseNow === 'aim' || usualFor === '') measureReserve(now, bat);
      const sizeKey = `${viewWidth}x${viewHeight}`;
      // another band of controls is no new size: the lens glides to the new framing instead of jumping
      const insetKey = `${reserve.top}/${reserve.bottom}`;
      const frameKey = bat ? `${sizeKey} ${insetKey} bat ${lefty}` : `${sizeKey} ${insetKey}`;
      const resized = !usualFor.startsWith(`${sizeKey} `);
      if (frameKey !== usualFor) {
        usualFor = frameKey;
        usual = bat ? fitBattingShot(viewWidth, viewHeight, lefty, reserve) : fitBullpenShot(viewWidth, viewHeight, null, reserve);
        ppm = platePpm(viewWidth, viewHeight, reserve);
        if (listed) list(listed);
        relayout = true;
      }

      // --- a new pitch, or a cleared session
      if (st.bullpenThrows !== listed) {
        const first = listed === null;
        const top = st.bullpenThrows[0] ?? null;
        list(st.bullpenThrows);
        live = first || top === live || bat ? live : top;
        caught = false;
        relayout = true;
      }
      if (bat && st.battingPitch !== batFor) {
        batFor = live = st.battingPitch;
        caught = false;
        battedFx.hide();
        if (batFor) {
          const p = resample(batFor.result.trajectory, N).map(hop);
          pitchTrail.update((k, _, out) => out.copy(p[k]));
        }
      }
      // the swing at the pitch in the air, or a practice swing (素振り) before it
      const swing = bat ? st.battingSwing : null;
      const practice = bat ? st.battingPracticeSwing : null;
      const contact = swing?.result.contact ?? null;
      let restartSwing = false;
      if (swing !== swingFor) {
        swingFor = swing;
        if (swing) {
          restartSwing = true;
          if (st.soundEnabled) stadiumAudio.playSwingWhoosh(swing.style);
        }
      }
      if (practice !== practiceFor) {
        practiceFor = practice;
        whooshDue = !!practice;
        if (practice) restartSwing = true;
      }
      // the air is cut as the bat comes through, not while he strides
      if (whooshDue && practice && clock - practice.at >= PRACTICE_LOAD_MS + PRACTICE_SWING_MS - WHOOSH_LEAD_MS) {
        whooshDue = false;
        if (st.soundEnabled) stadiumAudio.playSwingWhoosh(st.battingStyle);
      }
      // --- the pitch at bat is over: the stands react and the booth makes the call
      const lastAtBat = bat ? st.battingLast : null;
      if (lastAtBat !== heardLast) {
        heardLast = lastAtBat;
        if (lastAtBat && phaseNow === 'result' && clock - st.battingResultAt < 400) {
          const mood = crowdMoodOf(lastAtBat);
          if (st.soundEnabled && mood) {
            stadiumAudio.swellCrowd(mood);
            if (mood === 'homerun') stadiumAudio.playHomeRunFanfare(0.35);
          }
          commentary.announceBattingOutcome(lastAtBat);
        }
      }

      // --- the delivery: set, windup and release on the store's clock, then the follow-through
      if (phaseNow !== lastPhase) {
        if (phaseNow === 'delivery') {
          // thrown again before he is back in the set: he gets there during the leg lift
          rig.crossfade(calm ? 0.06 : pitcherU > 0 || rig.fading ? 0.4 : 0.16);
          live = null;
          // a fresh pitch: the stands hush, and whatever the booth was still saying of the last one stops
          if (st.soundEnabled) stadiumAudio.duckCrowd((WINDUP_MS + 700) / 1000);
          commentary.cancel();
          if (bat) commentary.announcePitchStart(st.battingCount + 1);
        } else if (phaseNow === 'flight' && live) {
          // the ball leaves the hand: the air cut, hissing or humming with the spin
          const r = live.result;
          const flightSec = bat ? (st.battingArriveAt - st.bullpenLaunchAt) / 1000 : screenFlight(r.flightTimeMs);
          if (st.soundEnabled) stadiumAudio.playPitchWhoosh(r.release.kmh, r.release.rpm, seamsPerRevOf(resolveSeam(r.input.seam)), flightSec);
        } else if (phaseNow === 'aim' && lastPhase !== null && pitcherU > 0) {
          rig.crossfade(calm ? 0.15 : 0.7);
        }
        // the replay may have been cut short: the ball that was hit goes with it
        if (bat && phaseNow === 'aim') {
          live = null;
          battedFx.hide();
        }
        lastPhase = phaseNow;
      }
      if (phaseNow === 'delivery') pitcherU = THREE.MathUtils.clamp((clock - st.bullpenWindupAt) / WINDUP_MS, 0, 1);
      else if (phaseNow === 'flight' || phaseNow === 'play' || phaseNow === 'result') {
        pitcherU = Math.min(DELIVERY.finish, 1 + (clock - st.bullpenLaunchAt) / WINDUP_MS);
      } else pitcherU = 0;
      // the pitcher throws what the delivery locked; after the release, the pitch that left his hand. He finishes that
      // one whatever is dialled in meanwhile: a new setup counts from the set on
      if (phaseNow === 'delivery' && lock) {
        thrownInput = lock.input;
        release = releaseOf(lock.input, lock.profile);
      } else if (phaseNow === 'aim') {
        if (challengeSet && challengeSet.pitches.length > 0) {
          thrownInput = { ...challengeSet.pitches[0].input, lefty: challengeSet.lefty };
          release = releaseOf(thrownInput, challengeSet.profile);
        } else {
          thrownInput = res.input;
          release = releaseOf(res.input, st.profile);
        }
      } else if (live) {
        thrownInput = live.result.input;
        release = releaseOfPitch(live.result);
      }
      rig.update(pitcherU, release, thrownInput.alpha, thrownInput.lefty, dt, now / 1000, calm ? 0 : 1, topspinShare(thrownInput.psi));

      // --- clock of the flight: from the moment the ball left the hand
      const age = live ? Math.max(0, (clock - st.bullpenLaunchAt) / 1000) : 0;
      const dur = !live ? 1 : bat ? (st.battingArriveAt - st.bullpenLaunchAt) / 1000 : screenFlight(live.result.flightTimeMs);
      const u = live ? Math.min(1, age / dur) : 0;
      // at bat the ball keeps its own pace all the way: it is there to be timed
      const w = bat ? u : flightWarp(u);
      const flying = !!live && u < 1;
      /** seconds since the ball crossed the plate, and since it was caught: a ball that was hit never is */
      const since = live && !flying ? age - dur : -1;
      const inGlove = contact ? -1 : since;
      if (live && !flying && !caught) {
        caught = true;
        heldWith = res;
        playNow = swing && fieldingPlayOf(swing.result);
        playT = -1;
        if (playNow && swing) {
          const play = playNow;
          battedFx.start(play, swing.result, (sTime, out) => {
            const { pos } = playBallAt(play, sTime, playBall);
            out.set(pos[0], pos[2], -pos[1]);
          });
          battedKick = battedStyleOf(swing.result).impactKick;
          battedOmega = contact ? battedSpin(contact, battedAxis) : 0;
          playBounces = detectBounces(play);
          playFenceT = fenceHitTime(play);
          throwOmega = throwSpin(play, throwAxis);
          playPx = BATTED_PX;
        } else {
          battedFx.hide();
          battedKick = 0;
          battedOmega = 0;
          playBounces = [];
          playFenceT = Infinity;
        }
        if (since < 0.25) {
          if (st.soundEnabled) {
            if (contact) stadiumAudio.playBatCrack(contact.exitKmh, contact.sweet, swing?.result.outcome);
            else stadiumAudio.playCatch(live.result.release.kmh, true);
          }
          // on the mound the catch is the end of the pitch: the stands and the booth have their say
          if (!bat) {
            if (st.soundEnabled) stadiumAudio.swellCrowd(live.callJa === 'ストライク' ? 'strike' : 'foul');
            commentary.announceBullpenPitch(live);
          }
        }
      }
      if (bat) {
        if (live && since > (contact ? battedShowMs(swing!.result) / 1000 + 0.5 : HOLD)) live = null;
      } else if (live && (since > HOLD || (since > 0.4 && (drag?.moved || res !== heldWith)))) live = null;

      // --- the batter: loads with the delivery, swings on a pitch or practice swing (素振り), and takes his stance again
      let does: typeof batterDoes = 'rest';
      let batterV: number = SWING.stance;
      let swingCursor = st.battingCursor;
      let liveMeetsMs = SWING_LEAD_MS;
      let isPracticeSwing = false;
      if (swing && phaseNow !== 'aim') {
        const meets = (contact ? st.battingArriveAt : swing.contactAt) - swing.at;
        liveMeetsMs = meets;
        if (clock - swing.at < meets + FOLLOW_MS + POSE_HOLD * 1000) {
          does = 'swing';
          batterV = swingMoment(clock - swing.at, meets);
          swingCursor = swing.cursor;
        }
      } else if (practice && clock - practice.at < PRACTICE_LOAD_MS + PRACTICE_SWING_MS + FOLLOW_MS + PRACTICE_HOLD_MS) {
        does = 'swing';
        isPracticeSwing = true;
        batterV = practiceSwingMoment(clock - practice.at);
        swingCursor = practice.cursor;
      } else if (phaseNow === 'delivery' || phaseNow === 'flight' || (live && since < TAKE_HOLD)) {
        does = 'load';
        batterV = loadMoment(clock - (phaseNow === 'delivery' ? st.bullpenWindupAt + WINDUP_MS : st.bullpenLaunchAt));
      }
      if (does !== batterDoes || (restartSwing && does === 'swing')) {
        // live swings from a completed load need no fade; practice swings start smoothly from stance; return uses a lift arc
        if (does === 'swing') {
          if (isPracticeSwing) batter.crossfade(batterDoes === 'rest' ? 0.05 : 0.12, false);
          else batter.crossfade(batterDoes === 'load' ? Math.min(0.035, (liveMeetsMs / 1000) * 0.25) : 0.03, false);
        } else if (does === 'rest' && batterDoes === 'swing') {
          batter.crossfade(calm ? 0.15 : 0.65, true);
        } else if (batterDoes !== 'rest' || does === 'rest') {
          batter.crossfade(calm ? 0.15 : 0.4, false);
        }
        batterDoes = does;
      }
      const [swingX, swingZ] = swingCursor;
      batter.update(batterV, swingX, swingZ, thrownInput.lefty, dt, now / 1000, calm ? 0 : 1);

      // --- lens: over the catcher, opened for a pitch caught outside the frame while it is live
      const want = bat ? frameKey : `${frameKey} ${live?.n ?? ''}`;
      if (want !== shotFor) {
        shotFor = want;
        shot = live && !bat ? fitBullpenShot(viewWidth, viewHeight, [live.arrivalX, live.arrivalZ], reserve) : usual;
      }
      // --- the fielders' play on the ball off the bat, at its own pace
      const play = live && contact && since >= 0 ? playNow : null;
      const t = since * BATTED_PACE;
      /** where the ball off the bat is now: in the air, in a glove, in the throw */
      let batted: THREE.Vector3 | null = null;
      if (play) {
        const { pos } = playBallAt(play, t, playBall);
        batted = batted3.set(pos[0], pos[2], -pos[1]);
        // what the stands hear of the play: the hops, the wall, a pop of leather for the catch, the throw and its arrival
        const passed = (at: number) => playT >= 0 && playT < at && t >= at;
        if (st.soundEnabled) {
          for (const at of play.catches) if (passed(at)) stadiumAudio.playCatch(at === play.throwEndT ? 130 : 110);
          for (const b of playBounces) if (passed(b.t)) stadiumAudio.playBounce(b.strength);
          if (passed(playFenceT)) stadiumAudio.playFenceHit();
          if (passed(play.throwStartT)) stadiumAudio.playThrowWhoosh();
        }
        playT = t;
      }
      fieldersFrame.play = play;
      fieldersFrame.t = t;
      if (batted) watched.copy(batted);
      else watched.copy(PLATE);
      fieldersFrame.alert = phaseNow === 'delivery' ? s(pitcherU, 0.55, 0.95) : phaseNow === 'flight' ? 1 : 0;
      fieldersFrame.dt = dt;
      fieldersFrame.time = now / 1000;
      fieldersFrame.breath = calm ? 0 : 1;
      fieldersFrame.px = (2 * Math.tan((camera.fov * Math.PI) / 360)) / viewHeight;
      fielders.update(fieldersFrame);
      /** a foul is only looked after; a ball in play lifts the lens over the plate */
      const inPlay = !!play && play.outcome !== 'foul' && since > 0.06;
      const chase = !!play && !inPlay && !calm && since > 0.06;
      if (play && inPlay) {
        // without motion the lens settles once on the spot where the play is made and stays there
        const at = calm ? Math.min(play.pickupT, play.ball.hangS) : t;
        // from the man with the ball over to the man the throw goes to, a pan rather than a cut
        const { pos } = fielderStateAt(play, play.fielder, at, manState);
        man.set(pos[0], 1, -pos[1]);
        if (play.receiver) {
          const over = s(at, play.pickupT + 0.3, play.throwStartT + 0.3);
          if (over > 0) {
            const { pos: to } = fielderStateAt(play, play.receiver, at, receiverState);
            man.lerp(receiverAt.set(to[0], 1, -to[1]), over);
          }
        }
        if (calm) {
          const { pos: p } = playBallAt(play, at, stillBall);
          follow3.set(p[0], p[2], -p[1]);
        } else follow3.copy(batted!);
        playShot(follow3, man, usual, camera.aspect, playLens);
      }
      caption.set(AIM_MODE_COPY[st.bullpenAimMode].cursorJa);

      // --- break preview: follows the pitch, grip and sliders in about 140 ms, steps aside while a ball is out
      const ready = !bat && !live && phaseNow === 'aim';
      const follow = calm ? 1 : 1 - Math.exp(-dt / ARROW_TAU);
      const fade = calm ? 1 : 1 - Math.exp(-dt * 12);
      arrow.follow(selectBreakPreview(st), st.targetX, st.targetZ, follow, fade, ready);
      ghost.follow(selectGhostPreview(st), st.targetX, st.targetZ, follow, fade, ready);
      // the caption keeps off the arrow where it meets the cursor, and off the log
      const rel = arrow.rel;
      const aimZone = st.bullpenAimMode === 'aim_zone';
      const nearX = aimZone ? rel[2] - rel[4] : rel[2] - rel[0];
      const nearZ = aimZone ? rel[3] - rel[5] : rel[3] - rel[1];
      const nl = Math.hypot(nearX, nearZ);
      captionAt = Math.hypot(rel[4] - rel[0], rel[5] - rel[1]) > 0.04 && arrow.shown > 0.5 && nl > 1e-6
        ? captionOffset(st.targetX, st.targetZ, nearX / nl, nearZ / nl, caption.width + 4, lefty ? -1 : 1)
        : captionOffset(st.targetX, st.targetZ, 0, 0, caption.width + 4, lefty ? -1 : 1);
      captionAt.x = keepInView(captionAt.x, st.targetX * ppm, caption.width + 4, viewWidth);

      const layoutKey = [lefty, st.targetX.toFixed(3), st.targetZ.toFixed(3), st.bullpenAimMode, captionAt.x, captionAt.y].join();
      if (relayout || layoutFor !== layoutKey) {
        layoutFor = layoutKey;
        layout(st.bullpenThrows, lefty, st.targetX, st.targetZ);
      }
      const goTo = inPlay ? playLens : shot;
      const k = resized ? 1 : 1 - Math.exp(-dt * (inPlay ? (calm ? CALM_RATE : CHASE_RATE) : BACK_RATE));
      cam.pos.lerp(goTo.pos, k);
      // the lens goes after a ball that was hit, and comes back to the plate for the next one
      cam.look.lerp(chase ? followLook(batted!, usual, follow3) : goTo.look, k);
      cam.fov += (goTo.fov * (chase ? 1.15 : 1) - cam.fov) * k;
      // at bat the finger aims through the usual framing even while the lens is out over the field
      const aimed = bat ? shot : cam;
      lens.aspect = camera.aspect;
      lens.fov = aimed.fov;
      lens.position.copy(aimed.pos);
      lens.lookAt(aimed.look);
      lens.updateProjectionMatrix();
      lens.updateMatrixWorld();
      // breath, a nudge at the release, a crisp punch on bat-ball impact, and a knock from the catch
      const kick = calm || !live ? 0 : Math.exp(-age * 9);
      const hitPunch = calm || !contact ? 0 : impactPulse(since, battedKick);
      const knock = calm || since < 0 || contact ? 0 : Math.exp(-since * 11) * Math.sin(since * 55);
      const breath = calm ? 0 : 0.016;
      camera.position.copy(cam.pos);
      camera.fov = cam.fov * (1 - 0.012 * kick - 0.022 * Math.max(0, hitPunch));
      goal.copy(cam.look);
      goal.x += breath * Math.sin(now * 0.0009) + 0.05 * hitPunch;
      goal.y += breath * Math.sin(now * 0.0013 + 1) - 0.09 * knock + 0.07 * hitPunch;
      camera.lookAt(goal);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      /** metres per CSS px, for one metre of distance */
      const px = (2 * Math.tan((camera.fov * Math.PI) / 360)) / viewHeight;
      const plateM = px * CAMERA_FROM_PLATE_M;

      // --- inside and outside for the batter on the pitcher's own side
      const sx = insideSign(lefty) * SIDE_X;
      inside.sprite.position.set(sx, SIDE_Y, -Y_PLATE);
      outside.sprite.position.set(-sx, SIDE_Y, -Y_PLATE);
      inside.scale(plateM);
      outside.scale(plateM);

      // --- glove: waits on the (locked) target, reads the break, gives with the ball
      // at bat the catcher only shows the course when the player has fixed it himself
      const secret = bat && selectCourseSecret(st);
      const tx = secret ? TARGET_HOME[0] : phaseNow === 'delivery' && lock ? lock.targetX : st.targetX;
      const tz = secret ? TARGET_HOME[1] - 0.12 : phaseNow === 'delivery' && lock ? lock.targetZ : st.targetZ;
      const read = live ? (bat ? s(w, 0.8, 0.98) : s(w, 0.5, 0.97)) : 0;
      const setX = live && !secret ? live.targetX : tx;
      const setZ = live && !secret ? live.targetZ : tz;
      goal.set(setX, setZ, -Y_PLATE);
      if (live) goal.lerp(tmp.set(live.arrivalX, live.arrivalZ, -Y_PLATE), read);
      const reach = live ? THREE.MathUtils.clamp(-(live.arrivalX - setX), -0.8, 0.8) * read : 0;
      const low = (1 - s(goal.y, 0.04, 0.42)) * (live ? read : 1);
      if (!live && !calm) goal.y += 0.004 * Math.sin(now * 0.0019);
      glove.lerp(goal, Math.max(1 - Math.exp(-dt * (drag ? 40 : 16)), s(w, 0.6, 0.95)));
      const back = mittRecoil(inGlove);
      // set back from the front of the plate along the line of sight: it stays under the cursor
      stand.visible = !bat;
      if (!bat) {
        stand.position.copy(glove).lerp(cam.pos, MITT_BACK_M / CAMERA_FROM_PLATE_M);
        stand.position.y -= back * 0.18;
        stand.position.z += back;
        mittMaterial.opacity = live && !contact ? THREE.MathUtils.lerp(MITT_CLEAR, MITT_SOLID, s(age, dur - 0.03, dur + 0.05)) : MITT_CLEAR;
        mitt.rotation.set(-0.7 * low - back * 1.3, reach * 0.25, -reach * 0.5 - back * 0.9);
        const grab = inGlove >= 0 ? 1 - Math.exp(-inGlove * 30) : 0;
        mitt.scale.set(1 - 0.06 * grab, 1, 1 + 0.05 * grab);
      }
      spot.position.set(glove.x + 0.9, glove.y + 1.5, glove.z + 1.5);
      spot.target.position.copy(glove);

      // --- at bat: the meet cursor, and the pitch and the swing to look back on once it is over
      if (bat) {
        const last = phaseNow === 'aim' || phaseNow === 'result' ? st.battingLast : null;
        const runnersOn = st.duelState ? st.duelState.bases.some(Boolean) : false;
        const { meetScale } = careerBatterModifiers(st.career, { runnersOn });
        meet.update(st.battingCursor, !!drag, st.battingStyle, last, phaseNow === 'result', secret ? null : [st.targetX, st.targetZ], meetScale);
        const m = pitchTrail.mesh;
        m.visible = !!batFor && (phaseNow === 'flight' || phaseNow === 'play' || !!last);
        if (batFor) {
          // in the air, and while the ball that was hit is in play, its colour would give the pitch away
          m.material.uniforms.uC.value.set(last ? batFor.result.pitchColor : '#ffffff');
          m.material.uniforms.uA.value = last ? 1.3 : 0.35;
          m.material.uniforms.uHead.value = live ? w : 1;
          m.material.uniforms.uPx.value = 1.4 * px;
        }
        if (play && batted) {
          battedFx.update({
            play,
            t,
            since,
            ballPos: batted,
            caught: playBall.caught,
            inThrow: playBall.inThrow,
            camera,
            px,
            calm,
          });
        } else {
          battedFx.hide();
        }
      }

      // --- ProSpi A strike-zone break indicator (初動 → 終わり): live in flight in both modes, kept for review at bat
      const batLast = bat && (phaseNow === 'aim' || phaseNow === 'result') ? st.battingLast : null;
      const trackPitch = bat
        ? phaseNow === 'flight' || phaseNow === 'play' ? batFor : batLast?.pitch ?? null
        : live && flying ? live : null;
      if (trackPitch !== zonePathFor) {
        zonePathFor = trackPitch;
        zonePath = trackPitch ? zoneBreakPath(trackPitch) : null;
      }
      if (zonePath && trackPitch) {
        const liveTrack = !!live && flying;
        zoneTracker.update({
          path: zonePath,
          // at bat it is on the arrival spot when it is time to let go; on the mound it keeps the pace of the ball
          w: !liveTrack ? 1 : bat ? battingBreakW(w, readShare(dur)) : w,
          flown: w,
          plateM,
          // keep batting in-flight indicator bright white so ランダム never leaks the pitch type before swing
          // (and white while the ball that was hit is in play: the pitch is told with the play)
          color: bat && (liveTrack || phaseNow === 'play') ? '#ffffff' : trackPitch.result.pitchColor,
          trailAlpha: liveTrack ? (bat ? 0.85 : 0.82) : 0.58,
          showBall: liveTrack,
          // approach ring only in 打つ mode (never in 投げる mode); after a swing it stays as it was when the finger left
          approach: bat && liveTrack ? approachCue((swing ? swing.at : clock) - st.bullpenLaunchAt, dur) : null,
        });
      } else zoneTracker.hide();

      cursor.mesh.position.set(tx, tz, -Y_PLATE);
      cursor.mesh.scale.setScalar(CURSOR_PX * plateM);
      cursor.mat.color.set(drag ? '#ff5a3c' : '#ffffff');
      cursor.alpha(drag ? 1 : live || phaseNow === 'delivery' ? 0.4 : 0.9);
      // the caption rides beside the glove, off the top of the reach and off the arrow
      caption.scale(plateM);
      caption.sprite.position.set(st.targetX + captionAt.x * plateM, st.targetZ + captionAt.y * plateM, -Y_PLATE);
      caption.sprite.material.opacity = drag ? 1 : 0.85;
      caption.sprite.visible = ready;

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

      // --- ball: in the pitcher's hand through the delivery, then in the air and in the glove (exits behind home on an untouched take at bat)
      const inHand = phaseNow === 'delivery';
      ball.group.visible = inHand || (!!live && (!bat || flying || !!batted));
      if (inHand) {
        ball.group.position.copy(rig.ball);
        ball.group.quaternion.copy(q0);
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
          ball.group.quaternion.setFromAxisAngle(axis, turn).multiply(q0);
        } else if (batted) {
          ball.group.position.copy(batted);
          const thrown = !!play && playBall.inThrow;
          if (thrown && throwOmega > 0) {
            // out of the hand with four seams turning over: backspin across the line of the throw
            throwQ.setFromAxisAngle(throwAxis, throwOmega * (t - play.throwStartT) * SPIN_SHOWN);
            ball.group.quaternion.setFromUnitVectors(SEAM_AXIS, throwAxis).premultiply(throwQ);
          } else if (!playBall.caught && battedOmega > 0) {
            ball.group.quaternion.setFromAxisAngle(battedAxis, battedOmega * t * SPIN_SHOWN).multiply(q0);
          }
          // (in a glove or a hand it stays as it came)
          const wantPx = playBall.caught ? HELD_PX : thrown ? THROWN_PX : BATTED_PX;
          playPx += (wantPx - playPx) * (1 - Math.exp(-dt * 22));
        } else {
          ball.group.position.copy(stand.position);
          ball.group.quaternion.setFromAxisAngle(axis, turn).multiply(q0);
        }
      }
      // in a glove it needs no help to be seen
      const leastPx = batted ? playPx : BALL_PX;
      const least = (leastPx * px * cam.pos.distanceTo(ball.group.position)) / BALL_RADIUS_M;
      ball.group.scale.setScalar(Math.max(1, least));

      // --- paths and arrivals
      trails.forEach((r, i) => {
        r.mesh.material.uniforms.uPx.value = (i === 0 ? 1.5 : 1) * px;
      });
      trails[0].mesh.material.uniforms.uHead.value = live ? w : 1;
      // the newest path is hidden while the next delivery is under way
      trails[0].mesh.visible = !!listed?.[0] && phaseNow !== 'delivery';
      if (listed?.[0]) {
        const { arrivalX, arrivalZ } = listed[0];
        // while a wild pitch is live the lens is open for it: its ring is where it really arrived
        if (live) marks[0].at(arrivalX, arrivalZ);
        else marks[0].at(...pinToView(arrivalX, arrivalZ, viewWidth, viewHeight, reserve));
        marks[0].show((live ? s(w, 0.95, 1) : 1) > 0.01);
      }
      const pulse = since >= 0 ? Math.exp(-since * 7) : 0;
      marks.forEach((m, i) => m.update(plateM, camera, i === 0 ? 1.25 + pulse : 1));

      post.render(now / 1000);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      gl.forget(scene);
      el.removeEventListener('touchstart', mine);
      el.removeEventListener('contextmenu', mine);
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', cancel);
      el.removeEventListener('dblclick', home);
      el.removeEventListener('keydown', nudge);
      window.removeEventListener('pointerup', unlock);
      window.removeEventListener('keydown', unlock);
      for (const o of [zone, cells, cursor, inside, outside, caption, landing, arrow, ghost, ...trails, ...marks, meet, zoneTracker, pitchTrail, battedFx, ball, rig, batter, fielders, field]) o.dispose();
      pane.geometry.dispose();
      pane.material.dispose();
      mitt.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
      mittMaterial.dispose();
      mittDepth.dispose();
      spot.dispose();
      key.dispose();
      rim.dispose();
      bounce.dispose();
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
        className="canvas-root aim"
        role="group"
        tabIndex={0}
        aria-label={atBat
          ? '打撃練習の3Dビュー。画面を押さえてドラッグでミートカーソルを合わせ、指を離すとスイングします'
          : '投球練習の3Dビュー。タップかドラッグでミットを動かし、スペースキーで投げます'}
      />
      <GlNotice state={state} onRetry={rebuild} />
    </>
  );
};
