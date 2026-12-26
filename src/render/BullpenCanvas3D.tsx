import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { stadiumAudio } from '../audio/pitchAudio';
import { arrivalHeight, MAX_THROWS, TARGET_HOME, type BullpenThrow } from '../sim/bullpen';
import { BALL_RADIUS_M, sampleAtTime, STRIKE_ZONE, Y_PLATE } from '../sim/physics';
import type { PitchSimulationResult } from '../sim/pitchModel';
import { usePitchStore } from '../store/usePitchStore';
import { createBaseball } from './baseballMesh';
import { bullpenLandmarks, fitBullpenShot, flightWarp, releaseArc, screenFlight, type BullpenShot } from './bullpenView';
import { mittRecoil } from './cameraRig';
import { Hairlines, loadMitt, loop } from './catcherStage';
import { GlNotice } from './GlNotice';
import { useGlStage } from './glStage';
import { createContactUniforms, createMittMaterial, Ribbon } from './shaders';
import { resample, toThree, worldSpin } from './statcastScene';
import { createBackdrop, createSoftboxEnvironment, createStudioPost } from './studio';

const s = THREE.MathUtils.smoothstep;
const N = 90;
/** Seconds the caught ball stays in the glove before the next one is ready at the hand. */
const HOLD = 1.5;
/** Sizes on screen (CSS px): least ball radius, numbered marker radius, distance and height of its number. */
const BALL_PX = 4.5;
const MARK_PX = 5;
const LABEL_AT_PX = 15;
const LABEL_PX = 17;
/** A finger that starts this close to the glove (CSS px) carries it along; elsewhere the glove jumps to the finger. */
const GRAB_PX = 44;
const TAP_PX = 6;

const KEYS: Record<string, [number, number]> = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

/** One flight on the ground's terms: a pitch that would pass below it takes a hop. */
const hop = (p: THREE.Vector3) => p.setY(arrivalHeight(p.y));
const path = (points: THREE.Vector3[]) => points.map(hop);

/** Numbered ring where a pitch arrived. Every number of a session sits in its own direction, so they never pile up. */
class Marker {
  readonly ring = new THREE.Mesh(
    new THREE.RingGeometry(0.72, 1, 40),
    new THREE.MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide }),
  );
  readonly label: THREE.Sprite;
  private readonly canvas = document.createElement('canvas');
  private readonly texture: THREE.CanvasTexture;
  private angle = 0;

  constructor() {
    this.canvas.width = this.canvas.height = 64;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.label = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.texture, transparent: true, depthTest: false, depthWrite: false }));
    this.ring.renderOrder = 12;
    this.label.renderOrder = 13;
    this.show(false);
  }
  show(on: boolean) {
    this.ring.visible = this.label.visible = on;
  }
  set(t: BullpenThrow, opacity: number) {
    this.ring.position.set(t.arrivalX, t.arrivalZ, -Y_PLATE);
    this.ring.material.color.set(t.result.pitchColor);
    this.ring.material.opacity = this.label.material.opacity = opacity;
    this.angle = Math.PI / 3 - ((t.n - 1) % MAX_THROWS) * (Math.PI / 3);
    const g = this.canvas.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, 64, 64);
    g.font = '600 40px -apple-system, "Hiragino Sans", sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 9;
    g.lineJoin = 'round';
    g.strokeStyle = 'rgba(8, 9, 10, 0.85)';
    g.strokeText(String(t.n), 32, 34);
    g.fillStyle = '#f4f4f2';
    g.fillText(String(t.n), 32, 34);
    this.texture.needsUpdate = true;
  }
  /** `px` = metres per CSS px at the plate */
  update(px: number, camera: THREE.Camera, scale: number) {
    this.ring.scale.setScalar(MARK_PX * px * scale);
    this.ring.quaternion.copy(camera.quaternion);
    this.label.position.copy(this.ring.position);
    this.label.position.x -= Math.cos(this.angle) * LABEL_AT_PX * px;
    this.label.position.y += Math.sin(this.angle) * LABEL_AT_PX * px;
    this.label.scale.setScalar(LABEL_PX * px);
  }
  dispose() {
    this.ring.geometry.dispose();
    this.ring.material.dispose();
    this.label.material.dispose();
    this.texture.dispose();
  }
}

/** Bullpen seen from behind the mound: aim the glove by hand, throw, and compare the pitches of the session. */
export const BullpenCanvas3D: React.FC = () => {
  const ref = useRef<HTMLDivElement>(null);
  const { state, generation, open, rebuild } = useGlStage();
  const sound = usePitchStore((st) => st.soundEnabled);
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

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(10, 1, 0.5, 140);
    const backdrop = createBackdrop();
    scene.add(backdrop);
    // the studio is lit for a lens that looks along -z; this one looks along +z
    const env = createSoftboxEnvironment(renderer);
    scene.environment = env.texture;
    scene.environmentRotation.set(0, Math.PI, 0);
    scene.environmentIntensity = 0.7;
    const key = new THREE.DirectionalLight('#fff1e2', 1.6);
    key.position.set(5, 8, -12);
    const spot = new THREE.SpotLight('#fff0df', 11, 7, 0.24, 1, 2);
    scene.add(key, spot, spot.target);

    // --- floor, plate, strike zone
    const v3 = (x: number, y: number, z = -Y_PLATE) => new THREE.Vector3(x, y, z);
    const { halfWidth: hw, zBottom: z0, zTop: z1 } = STRIKE_ZONE;
    const ticks = new Hairlines(1, '#aab4bf');
    ticks.set(Array.from({ length: 17 }, (_, i) => i + 1).flatMap((y) => {
      const w = y % 5 === 0 ? 0.42 : 0.13;
      return [v3(-w, 0, -y), v3(w, 0, -y)];
    }));
    ticks.alpha(0.24);
    const plate = new Hairlines(1.4, '#eef1f4');
    plate.set(loop([v3(-hw, 0), v3(hw, 0), v3(hw, 0, -hw), v3(0, 0, 0), v3(-hw, 0, -hw)]));
    plate.alpha(0.6);
    const zone = new Hairlines(1.4, '#ffffff');
    zone.set(loop([v3(-hw, z0), v3(hw, z0), v3(hw, z1), v3(-hw, z1)]));
    zone.alpha(0.8);
    const cells = new Hairlines(1, '#ffffff');
    cells.set([1, 2].flatMap((i) => {
      const x = -hw + (2 * hw * i) / 3;
      const y = z0 + ((z1 - z0) * i) / 3;
      return [v3(x, z0), v3(x, z1), v3(-hw, y), v3(hw, y)];
    }));
    cells.alpha(0.2);

    // --- the hand: every arm slot as a faint arc, the current one as a ring that holds the next ball
    const slots = new Hairlines(1, '#aab4bf');
    slots.alpha(0.3);
    const origin = new Hairlines(1.3, '#ff5a3c');
    const circle = (r: number, n = 40) =>
      loop(Array.from({ length: n }, (_, i) => v3(r * Math.cos((i / n) * 2 * Math.PI), r * Math.sin((i / n) * 2 * Math.PI), 0)));
    origin.set(circle(0.062));

    // --- the cursor: crosshair in the pocket
    const cursor = new Hairlines(1.4, '#ffffff', false);
    cursor.set([
      ...circle(0.052),
      ...[[1, 0], [-1, 0], [0, 1], [0, -1]].flatMap(([x, y]) => [v3(x * 0.03, y * 0.03, 0), v3(x * 0.082, y * 0.082, 0)]),
    ]);
    cursor.mesh.renderOrder = 10;

    // --- the pitches of the session: newest first
    const trails = Array.from({ length: MAX_THROWS }, () => new Ribbon(N, '#ff5a3c', 0));
    const ghost = new Ribbon(N, '#c9d6e2', 0);
    for (const r of [...trails, ghost]) {
      r.mesh.material.uniforms.uFlat.value = 0.55;
      r.mesh.visible = false;
    }
    const marks = Array.from({ length: MAX_THROWS }, () => new Marker());
    const spinless = new THREE.Mesh(
      new THREE.RingGeometry(0.034, 0.0369, 48),
      new THREE.MeshBasicMaterial({ color: '#c9d6e2', transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide }),
    );
    spinless.renderOrder = 11;
    const link = new Hairlines(1.6, '#ffffff', false);
    link.mesh.renderOrder = 11;
    scene.add(
      ticks.mesh, plate.mesh, zone.mesh, cells.mesh, slots.mesh, origin.mesh, cursor.mesh, link.mesh, spinless, ghost.mesh,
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
    }).catch(() => el.setAttribute('data-error', 'ミットのモデルを読み込めませんでした'));
    const ball = createBaseball(BALL_RADIUS_M, createContactUniforms());
    scene.add(ball.group);
    ball.ready.catch(() => el.setAttribute('data-error', 'ボールのモデルを読み込めませんでした'));

    const post = createStudioPost(renderer, scene, camera, 0.16);
    let viewHeight = 1;
    const resize = () => {
      const w = Math.max(1, el.clientWidth);
      const h = Math.max(1, el.clientHeight);
      viewHeight = h;
      camera.aspect = w / h;
      renderer.setSize(w, h);
      post.resize(w, h, dpr);
      (backdrop.material as THREE.ShaderMaterial).uniforms.uAspect.value = w / h;
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();

    // --- aiming: the finger is projected onto the front of the plate, through a lens without sway
    const lens = new THREE.PerspectiveCamera(10, 1, 0.5, 140);
    const ray = new THREE.Raycaster();
    const front = new THREE.Plane(new THREE.Vector3(0, 0, 1), Y_PLATE);
    const hit = new THREE.Vector3();
    const cast = (e: { clientX: number; clientY: number }): [number, number] | null => {
      const b = el.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - b.left) / b.width) * 2 - 1, 1 - ((e.clientY - b.top) / b.height) * 2), lens);
      return ray.ray.intersectPlane(front, hit) ? [hit.x, hit.y] : null;
    };
    const aim = (x: number, z: number) => usePitchStore.getState().setTarget(x, z);
    let drag: { x: number; y: number; dx: number; dz: number; moved: boolean } | null = null;
    const down = (e: PointerEvent) => {
      if (!e.isPrimary || e.button !== 0) return;
      const p = cast(e);
      if (!p) return;
      const { targetX, targetZ } = usePitchStore.getState();
      const m = v3(targetX, targetZ).project(lens);
      const b = el.getBoundingClientRect();
      const off = Math.hypot(((m.x + 1) / 2) * b.width - (e.clientX - b.left), ((1 - m.y) / 2) * b.height - (e.clientY - b.top));
      const carry = off < GRAB_PX;
      drag = { x: e.clientX, y: e.clientY, dx: carry ? targetX - p[0] : 0, dz: carry ? targetZ - p[1] : 0, moved: false };
      if (!carry) aim(...p);
      el.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!drag || !e.isPrimary) return;
      drag.moved ||= Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > TAP_PX;
      const p = drag.moved && cast(e);
      if (p) aim(p[0] + drag.dx, p[1] + drag.dz);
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
    /** the pitch in the air or in the glove, and the seconds since it left the hand */
    let live: BullpenThrow | null = null;
    let age = 0;
    let caught = false;
    /** the setup on screen when the pitch was caught: changing it brings the next ball at once */
    let heldWith: PitchSimulationResult | null = null;
    let spinFor: PitchSimulationResult | null = null;
    let omega = 0;
    let turn = 0;
    let ready = 1;
    const axis = new THREE.Vector3(1, 0, 0);
    const q0 = new THREE.Quaternion();
    const release = new THREE.Vector3();
    const goal = new THREE.Vector3();
    const glove = new THREE.Vector3(TARGET_HOME[0], TARGET_HOME[1], -Y_PLATE);
    let arcFor: boolean | null = null;
    let shot!: BullpenShot;
    let shotFor = '';
    const cam: BullpenShot = { pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 0 };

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
        r.mesh.material.uniforms.uA.value = i === 0 ? 1.5 : 0.62 - 0.07 * i;
        r.mesh.material.uniforms.uHead.value = 1;
        marks[i].set(t, i === 0 ? 1 : 0.85 - 0.07 * i);
      });
      const top = throws[0];
      ghost.mesh.visible = spinless.visible = !!top;
      link.alpha(top ? 0.8 : 0);
      if (!top) return;
      const g = path(resample(top.result.noSpinTrajectory, N));
      ghost.update((k, _, out) => out.copy(g[k]));
      const from = v3(top.result.ghostPlateX, arrivalHeight(top.result.ghostPlateZ));
      const to = v3(top.arrivalX, top.arrivalZ);
      spinless.position.copy(from);
      // from the rim of the spinless ring to the arrival
      const d = to.clone().sub(from);
      link.set(d.length() > 0.05 ? [from.clone().addScaledVector(d.normalize(), 0.037), to] : [from, to]);
    };

    let raf = 0;
    let last = performance.now();
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (gl.lost()) return;
      const st = usePitchStore.getState();
      const res = st.currentResult;

      // --- a new pitch, or a cleared session
      if (st.bullpenThrows !== listed) {
        const first = listed === null;
        const top = st.bullpenThrows[0] ?? null;
        list(st.bullpenThrows);
        live = first ? null : top;
        age = 0;
        caught = false;
      }

      // --- clock
      const dur = live ? screenFlight(live.result.flightTimeMs) : 1;
      if (live) age += dt;
      const u = live ? Math.min(1, age / dur) : 0;
      const w = flightWarp(u);
      const flying = !!live && u < 1;
      const since = live && !flying ? age - dur : -1;
      if (live && !flying && !caught) {
        caught = true;
        heldWith = res;
        if (st.soundEnabled) stadiumAudio.playCatch(live.result.release.kmh);
      }
      if (live && (since > HOLD || (since > 0.4 && (drag?.moved || res !== heldWith)))) {
        live = null;
        ready = 0;
      }
      ready = Math.min(1, ready + dt * 5);

      // --- lens
      const { lefty } = res.input;
      const hands = [...new Set([lefty, ...st.bullpenThrows.map((t) => t.result.input.lefty)])];
      const want = [hands.join(), camera.aspect, viewHeight, ...st.bullpenThrows.map((t) => t.n)].join();
      if (want !== shotFor) {
        shotFor = want;
        shot = fitBullpenShot(
          bullpenLandmarks(hands, st.bullpenThrows.map((t) => [t.arrivalX, t.arrivalZ])), camera.aspect, viewHeight,
        );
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
      const breath = calm ? 0 : 0.005;
      camera.position.copy(cam.pos);
      camera.fov = cam.fov * (1 - 0.012 * kick);
      goal.copy(cam.look);
      goal.x += breath * Math.sin(now * 0.0009);
      goal.y += breath * Math.sin(now * 0.0013 + 1) - 0.018 * knock;
      camera.lookAt(goal);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      /** metres per CSS px, for one metre of distance */
      const px = (2 * Math.tan((camera.fov * Math.PI) / 360)) / viewHeight;
      const plateM = px * (-Y_PLATE - cam.pos.z);

      // --- release point
      if (arcFor !== lefty) {
        arcFor = lefty;
        const arc = releaseArc(lefty, 25);
        slots.set(arc.slice(1).flatMap((p, i) => [arc[i], p]));
      }
      goal.copy(toThree(res.release.posWorld));
      if (release.z === 0) release.copy(goal);
      release.lerp(goal, 1 - Math.exp(-dt * 18));
      origin.mesh.position.copy(release);
      origin.alpha(0.9);

      // --- glove: waits on the cursor, reads the break, gives with the ball
      const read = live ? s(w, 0.5, 0.97) : 0;
      if (live) goal.set(live.targetX, live.targetZ, -Y_PLATE).lerp(v3(live.arrivalX, live.arrivalZ), read);
      else goal.set(st.targetX, st.targetZ, -Y_PLATE);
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

      cursor.mesh.position.set(st.targetX, st.targetZ, -Y_PLATE);
      cursor.mat.color.set(drag ? '#ff5a3c' : '#ffffff');
      cursor.alpha(drag ? 1 : live ? 0.4 : 0.85);

      // --- ball
      const shown = live?.result ?? res;
      if (shown !== spinFor) {
        spinFor = shown;
        omega = worldSpin(shown, axis, q0);
        turn = 0;
      }
      if (flying && live) {
        const T = live.result.flightTimeMs / 1000;
        ball.group.position.copy(hop(toThree(sampleAtTime(live.result.trajectory, T * w).p)));
        turn = omega * T * w * 0.25;
      } else if (live) ball.group.position.copy(stand.position);
      else {
        ball.group.position.copy(release);
        turn += dt * 1.2;
      }
      ball.group.quaternion.setFromAxisAngle(axis, turn).multiply(q0);
      const least = (BALL_PX * px * cam.pos.distanceTo(ball.group.position)) / BALL_RADIUS_M;
      ball.group.scale.setScalar(Math.max(1, least) * (live ? 1 : s(ready, 0, 1)));

      // --- paths and arrivals
      trails.forEach((r, i) => {
        r.mesh.material.uniforms.uPx.value = (i === 0 ? 1.5 : 1) * px;
      });
      ghost.mesh.material.uniforms.uPx.value = 0.9 * px;
      ghost.mesh.material.uniforms.uA.value = 0.7;
      trails[0].mesh.material.uniforms.uHead.value = ghost.mesh.material.uniforms.uHead.value = live ? w : 1;
      const top = listed?.[0];
      if (top) {
        const land = live ? s(w, 0.95, 1) : 1;
        marks[0].show(land > 0.01);
        spinless.visible = land > 0.01;
        spinless.material.opacity = 0.75 * land;
        link.alpha(0.8 * land);
      }
      spinless.quaternion.copy(camera.quaternion);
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
      for (const o of [ticks, plate, zone, cells, slots, origin, cursor, link, ghost, ...trails, ...marks, ball]) o.dispose();
      spinless.geometry.dispose();
      spinless.material.dispose();
      mitt.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
      mittMaterial.dispose();
      spot.dispose();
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
        aria-label="投球練習の3Dビュー。ドラッグか矢印キーでコースを狙い、スペースキーで投げます"
      />
      <GlNotice state={state} onRetry={rebuild} />
    </>
  );
};
