import React, { useEffect, useRef } from 'react';
import CameraControls from 'camera-controls';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { BALL_RADIUS_M } from '../sim/physics';
import type { PitchSimulationResult } from '../sim/pitchModel';
import { FINGER_ORDER, type FingerId } from '../sim/releaseKinematics';
import { usePitchStore, type ReleaseCameraAngle } from '../store/usePitchStore';
import { createBaseball } from './baseballMesh';
import { stadiumAudio } from '../audio/pitchAudio';
import {
  FLIGHT_RIGS,
  FOV,
  openDist,
  playbackRate,
  RIGS,
  Take,
  trackAim,
} from './cameraRig';
import { CatcherStage } from './catcherStage';
import { GlNotice } from './GlNotice';
import { useGlStage } from './glStage';
import { FlightTrack, HAND_GONE, quantizeMs, settleHand } from './flightTrack';
import {
  fingerDistalSegment,
  fingerRotations,
  releaseClip,
  type ReleaseClip,
  T_MAX,
  T_MIN,
  type ReleasePose,
} from './releaseClip';
import { PixelBudget } from './pixelBudget';
import { createContactUniforms, createSkinMaterial, HairArrow, Ribbon } from './shaders';
import { createBackdrop, createSoftboxEnvironment, createStudioPost } from './studio';

CameraControls.install({ THREE });

const ACCENT = '#ff5a3c';
/** Seconds the caught ball is held before the next loop, and the dip to black that hides the cut. */
const CATCH_HOLD = 0.95;
const DIP = 0.16;

/** Drives the glTF skeleton: every bone is addressed in hand space, independent of its roll. */
class HandRig {
  private readonly root: THREE.Object3D;
  private readonly twist1: THREE.Object3D;
  private readonly twist2: THREE.Object3D;
  private readonly hand: THREE.Object3D;
  private readonly digits = {} as Record<FingerId, THREE.Object3D[]>;
  private readonly rest = new Map<THREE.Object3D, THREE.Quaternion>();
  private readonly q = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()];
  private readonly I = new THREE.Quaternion();
  private readonly a = new THREE.Quaternion();
  private readonly b = new THREE.Quaternion();
  private static readonly Y = new THREE.Vector3(0, 1, 0);

  constructor(scene: THREE.Object3D) {
    this.root = scene;
    scene.updateMatrixWorld(true);
    const inv = scene.getWorldQuaternion(new THREE.Quaternion()).invert();
    const reg = (o: THREE.Object3D | undefined, label: string) => {
      if (!o) throw new Error(`hand.glb: bone "${label}" missing`);
      this.rest.set(o, inv.clone().multiply(o.getWorldQuaternion(new THREE.Quaternion())));
      return o;
    };
    const get = (n: string) => {
      let o: THREE.Object3D | undefined;
      scene.traverse((c) => {
        if ((c as THREE.Bone).isBone && c.name === n) o = c;
      });
      return reg(o, n);
    };
    get('forearm');
    this.twist1 = get('twist1');
    this.twist2 = get('twist2');
    // GLTFLoader renames the "hand" bone when the SkinnedMesh shares the same name ("hand" -> "hand_1"),
    // so resolve the wrist bone structurally as the Bone child of twist2.
    const handBone = this.twist2.children.find((c) => (c as THREE.Bone).isBone);
    this.hand = reg(handBone, 'hand');
    for (const id of FINGER_ORDER) this.digits[id] = [get(`${id}_1`), get(`${id}_2`), get(`${id}_3`)];
  }

  /** local = (Rp · restP)⁻¹ · (R · rest) */
  private put(o: THREE.Object3D, parent: THREE.Object3D, R: THREE.Quaternion, Rp: THREE.Quaternion) {
    this.a.copy(Rp).multiply(this.rest.get(parent)!).invert();
    o.quaternion.copy(this.a.multiply(this.b.copy(R).multiply(this.rest.get(o)!)));
  }

  apply(p: ReleasePose) {
    this.root.position.copy(p.wristPos);
    this.root.quaternion.copy(p.forearmQ);
    const s = (p.supinationDeg * Math.PI) / 180;
    const t1 = this.q[0].setFromAxisAngle(HandRig.Y, s * 0.34);
    const t2 = this.q[1].setFromAxisAngle(HandRig.Y, s * 0.78);
    this.put(this.twist1, this.twist1.parent!, t1, this.I);
    this.put(this.twist2, this.twist1, t2, t1);
    this.put(this.hand, this.twist2, p.handR, t2);
    for (const id of FINGER_ORDER) {
      const [b1, b2, b3] = this.digits[id];
      fingerRotations(id, p.joints[id], this.q);
      this.put(b1, this.hand, this.q[0], this.I);
      this.put(b2, b1, this.q[1], this.q[0]);
      this.put(b3, b2, this.q[2], this.q[1]);
    }
  }
}

export const ReleaseLabCanvas3D: React.FC = () => {
  const containerRef = useRef<HTMLDivElement>(null);
  const { state, generation, open, rebuild } = useGlStage();
  const sound = usePitchStore((s) => s.soundEnabled);
  useEffect(() => stadiumAudio.setEnabled(sound), [sound]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const gl = open(container);
    if (!gl) return;
    const { renderer } = gl;
    let disposed = false;

    const coarse = window.matchMedia?.('(pointer:coarse)').matches;
    const pixels = new PixelBudget(Math.min(window.devicePixelRatio || 1, 2), 1.25);
    renderer.setPixelRatio(pixels.dpr);
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 45);
    const backdrop = createBackdrop();
    scene.add(backdrop);
    const env = createSoftboxEnvironment(renderer);
    scene.environment = env.texture;
    scene.environmentIntensity = 0.62;

    // key softbox (shadow caster) + cool strip from behind; both ride with the camera rig
    const key = new THREE.DirectionalLight('#fff1e2', 2.5);
    key.castShadow = true;
    key.shadow.mapSize.setScalar(coarse ? 1024 : 2048);
    Object.assign(key.shadow.camera, { left: -0.2, right: 0.2, top: 0.2, bottom: -0.2, near: 0.1, far: 2 });
    key.shadow.radius = 5;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.0012;
    const rim = new THREE.DirectionalLight('#cfe0ff', 2.6);
    const fill = new THREE.DirectionalLight('#ffe9d8', 0.28);
    scene.add(key, key.target, rim, rim.target, fill, fill.target);
    const keyV = { value: new THREE.Vector3() };

    // everything physical lives in a right-hander's world; left-handers are its mirror image
    const world = new THREE.Group();
    scene.add(world);

    const contacts = createContactUniforms();
    contacts.uAccent.value.set(ACCENT);
    const ball = createBaseball(BALL_RADIUS_M, contacts);
    world.add(ball.group);

    const stage = new CatcherStage();
    scene.add(stage.group);
    stage.ready.catch(() => container.setAttribute('data-error', 'ミットのモデルを読み込めませんでした'));

    let hand: HandRig | null = null;
    let handPivot: THREE.Group | null = null;
    new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}assets/hand.glb`).then((g) => {
      if (disposed) return;
      const pivot = new THREE.Group();
      pivot.add(g.scene);
      hand = new HandRig(g.scene);
      g.scene.traverse((o) => {
        if (o instanceof THREE.SkinnedMesh) {
          o.material = createSkinMaterial(o.material as THREE.MeshStandardMaterial, contacts, keyV);
          o.castShadow = o.receiveShadow = true;
          o.frustumCulled = false;
        }
      });
      handPivot = pivot;
      world.add(pivot);
    }).catch(() => container.setAttribute('data-error', '手のモデルを読み込めませんでした'));
    ball.ready.catch(() => container.setAttribute('data-error', 'ボールのモデルを読み込めませんでした'));

    // instrumentation: fingertip arcs, wrist arc, friction + axis hairlines (the flight path belongs to the stage)
    const tipArcs = [new Ribbon(30, '#ffffff', 0.00075, 0.42), new Ribbon(30, '#ffffff', 0.00075, 0.42)];
    const wristArc = new Ribbon(40, '#9fb4c8', 0.0006, 0.3);
    const pulls = Array.from({ length: 5 }, () => new HairArrow('#ffffff'));
    const axisA = new HairArrow('#ffffff', 0.00026, true);
    const axisB = new HairArrow('#ffffff', 0.00026, true);
    const force = new HairArrow(ACCENT, 0.0004);
    world.add(...tipArcs.map((r) => r.mesh), wristArc.mesh);
    world.add(...pulls.map((p) => p.group), axisA.group, axisB.group, force.group);

    const post = createStudioPost(renderer, scene, camera, 0.14);
    let viewHeight = 1;
    const resize = () => {
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      viewHeight = h;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      post.resize(w, h, pixels.dpr);
      (backdrop.material as THREE.ShaderMaterial).uniforms.uAspect.value = w / h;
    };
    // sizing a canvas empties it: do it in the frame that draws it again, or the view blinks
    let stale = false;
    const ro = new ResizeObserver(() => {
      stale = true;
    });
    ro.observe(container);
    resize();

    // smooth cinema orbit & pinch-to-zoom controls; double tap returns to the active preset
    const controls = new CameraControls(camera, container);
    controls.smoothTime = 0.16;
    controls.draggingSmoothTime = 0.08;
    controls.dollySpeed = 0.65;
    controls.azimuthRotateSpeed = 0.7;
    controls.polarRotateSpeed = 0.7;
    controls.minDistance = 0.24;
    controls.maxDistance = 1.45;
    controls.minPolarAngle = 0.18;
    controls.maxPolarAngle = Math.PI - 0.18;
    controls.mouseButtons.right = CameraControls.ACTION.NONE;
    controls.touches.two = CameraControls.ACTION.TOUCH_DOLLY_ROTATE;
    controls.touches.three = CameraControls.ACTION.NONE;

    let userControlled = false;
    let resetRequested = false;
    let hasSavedSpherical = false;
    const savedSpherical = new THREE.Spherical();
    const onControlStart = () => {
      userControlled = true;
    };
    const onWheel = () => {
      userControlled = true;
    };
    const reset = () => {
      userControlled = false;
      hasSavedSpherical = false;
      resetRequested = true;
    };
    controls.addEventListener('controlstart', onControlStart);
    container.addEventListener('wheel', onWheel, { passive: true });
    container.addEventListener('dblclick', reset);
    // browsers only start audio from inside a gesture
    const unlock = () => {
      if (usePitchStore.getState().soundEnabled) stadiumAudio.unlock();
    };
    window.addEventListener('pointerup', unlock);

    let clip!: ReleaseClip;
    let track!: FlightTrack;
    let clipFor: PitchSimulationResult | null = null;
    let pose!: ReleasePose;
    let probe!: ReleasePose;
    let clock = usePitchStore.getState().releaseTimeMs;
    let synced = clock;
    let hold = 0;
    /** seconds since the loop restarted (dip back up from black) */
    let sinceCut = 1;
    let catchAge = -1;
    let angle: ReleaseCameraAngle = usePitchStore.getState().releaseCamAngle;
    const rig = { ...RIGS[angle] };
    const far = { ...FLIGHT_RIGS[angle] };
    const q0 = new THREE.Quaternion();
    const spin = new THREE.Quaternion();
    const ballAt = new THREE.Vector3();
    const aim = new THREE.Vector3();
    const aimTarget = new THREE.Vector3();
    let first = true;
    let shown = clock;
    let lastMirror = 1;
    let wasInFlight = false;
    let flightBlend = 1;
    const flightStartPos = new THREE.Vector3();
    const flightStartTarget = new THREE.Vector3();
    const flightPos = new THREE.Vector3();
    const flightTarget = new THREE.Vector3();
    const camTarget = new THREE.Vector3();
    const camDir = new THREE.Vector3();

    const v = new THREE.Vector3();
    const w = new THREE.Vector3();
    const n = new THREE.Vector3();
    const right = new THREE.Vector3();
    const segA = new THREE.Vector3();
    const segB = new THREE.Vector3();
    const mag = new THREE.Vector3();
    const take = new Take();
    const lit = new THREE.Vector3();

    let raf = 0;
    let last = performance.now();
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const raw = now - last;
      last = now;
      if (gl.lost()) return;
      const dt = Math.min(0.05, raw / 1000);
      // keep it fluid on weaker phones
      if (pixels.frame(raw)) {
        renderer.setPixelRatio(pixels.dpr);
        stale = true;
      }
      if (stale) {
        stale = false;
        resize();
      }

      const st = usePitchStore.getState();
      const res = st.currentResult;
      if (res !== clipFor) {
        if (clipFor && clock > T_MAX) {
          // a new pitch: replay it from the hand; a paused catch stays a catch
          if (st.releasePlaying) clock = T_MIN;
          else if (clock >= track.flightMs) clock = res.flightTimeMs;
          else clock = Math.min(clock, res.flightTimeMs);
          hold = 0;
        }
        clip = releaseClip(res);
        track = new FlightTrack(res);
        stage.setTrack(track);
        clipFor = res;
        pose = clip.createPose();
        probe = clip.createPose();
        q0.copy(clip.sample(0, probe).ballQ);
        world.scale.x = res.input.lefty ? -1 : 1;
        mag.set(
          (res.input.lefty ? -1 : 1) * res.netAccelLocal[0],
          res.netAccelLocal[2],
          -res.netAccelLocal[1],
        );
      }

      // --- time
      const T = track.flightMs;
      if (Math.abs(st.releaseTimeMs - synced) > 0.05) {
        clock = synced = st.releaseTimeMs;
        hold = 0;
        sinceCut = 1;
      }
      sinceCut += dt;
      if (st.releasePlaying && !st.isDragging) {
        if (clock >= T) {
          if (hold <= 0) hold = CATCH_HOLD;
          hold -= dt;
          if (hold <= 0) {
            clock = T_MIN;
            sinceCut = 0;
          }
        } else {
          clock = Math.min(T, clock + dt * playbackRate(clock, T));
          if (clock >= T) {
            hold = CATCH_HOLD;
            if (st.soundEnabled) stadiumAudio.playCatch(res.release.kmh);
          }
        }
      } else hold = 0;
      const snap = quantizeMs(clock <= T_MAX ? Math.round(clock * 5) / 5 : clock, T);
      if (st.releasePlaying ? !st.isDragging && snap !== synced : clock > T_MAX && snap !== synced) {
        st.setReleaseTimeMs(snap);
        synced = usePitchStore.getState().releaseTimeMs;
      }
      // while a parameter is being dragged, freeze on the release so the change is readable
      const t = st.isDragging ? 0 : clock;
      catchAge = t >= T ? (catchAge < 0 ? 0 : catchAge + dt) : -1;
      const dip = hold > 0 && hold < DIP ? hold / DIP : Math.min(1, sinceCut / DIP);
      renderer.domElement.style.opacity = dip < 1 ? dip.toFixed(3) : '';

      const mirror = world.scale.x;
      clip.sample(t, pose);
      settleHand(pose, t);
      hand?.apply(pose);
      if (handPivot) handPivot.visible = t < HAND_GONE;
      // release framing follows the eased ball of the clip; everything visible follows the simulated one
      trackAim(pose.wristPos, pose.ballPos, rig.aim, t, aimTarget);
      aimTarget.x *= mirror;
      if (t > 0) {
        track.shown(t, ballAt);
        pose.ballPos.set(ballAt.x * mirror, ballAt.y, ballAt.z);
        // one uninterrupted rotation from the fingertips until the mitt stops it
        pose.ballQ.copy(spin.setFromAxisAngle(clip.axis, clip.spinAngle(Math.min(t, T)))).multiply(q0);
      } else ballAt.set(pose.ballPos.x * mirror, pose.ballPos.y, pose.ballPos.z);

      // --- camera
      if (st.releaseCamAngle !== angle) {
        angle = st.releaseCamAngle;
        reset();
      }
      if (mirror !== lastMirror) {
        lastMirror = mirror;
        if (!first) reset();
      }
      const inFlight = t > T_MAX;
      const goal = RIGS[angle];
      const goalFar = FLIGHT_RIGS[angle];
      if (first || resetRequested) {
        rig.yaw = goal.yaw;
        rig.pitch = goal.pitch;
        rig.aim = goal.aim;
        rig.dist = openDist(goal.dist, t);
        for (const p of ['yaw', 'pitch', 'dist', 'fov', 'leave', 'pan'] as const) far[p] = goalFar[p];
      } else {
        const k = 1 - Math.exp(-dt * 6);
        rig.yaw += (goal.yaw - rig.yaw) * k;
        rig.pitch += (goal.pitch - rig.pitch) * k;
        rig.aim += (goal.aim - rig.aim) * k;
        rig.dist += (openDist(goal.dist, t) - rig.dist) * k;
        for (const p of ['yaw', 'pitch', 'dist', 'fov', 'leave', 'pan'] as const) far[p] += (goalFar[p] - far[p]) * k;
      }
      // a new loop is a cut, not a pan back
      const cut = first || t < shown - 5;
      shown = t;
      aim.lerp(aimTarget, cut ? 1 : 1 - Math.exp(-dt * 14));
      take.set({
        t, flightMs: T, near: rig, far, aim, ball: ballAt, zone: stage.zoneCentre, aspect: camera.aspect, viewHeight, mirror,
        settle: catchAge >= 0 ? 1 - Math.exp(-catchAge * 2.6) : 0,
      });
      const { leave, reach } = take;
      if (inFlight) {
        controls.enabled = false;
        if (!wasInFlight) {
          if (userControlled) {
            controls.getSpherical(savedSpherical, true);
            hasSavedSpherical = true;
            flightStartPos.copy(camera.position);
            controls.getTarget(flightStartTarget, false);
            flightBlend = 0;
          } else {
            flightBlend = 1;
          }
        } else if (resetRequested) {
          flightStartPos.copy(camera.position);
          controls.getTarget(flightStartTarget, false);
          flightBlend = 0;
        }
        resetRequested = false;
        if (flightBlend < 1) {
          flightBlend = Math.min(1, flightBlend + (1 - flightBlend) * (1 - Math.exp(-dt * 10)));
          if (flightBlend > 0.999) flightBlend = 1;
          flightPos.lerpVectors(flightStartPos, take.pos, flightBlend);
          flightTarget.lerpVectors(flightStartTarget, take.view, flightBlend);
        } else {
          flightPos.copy(take.pos);
          flightTarget.copy(take.view);
        }
        void controls.setLookAt(
          flightPos.x, flightPos.y, flightPos.z,
          flightTarget.x, flightTarget.y, flightTarget.z,
          false,
        );
        controls.update(0);
      } else {
        controls.enabled = true;
        if (first) {
          resetRequested = false;
          void controls.setLookAt(
            take.pos.x, take.pos.y, take.pos.z,
            take.view.x, take.view.y, take.view.z,
            false,
          );
          controls.update(0);
        } else if (resetRequested) {
          resetRequested = false;
          void controls.setLookAt(
            take.pos.x, take.pos.y, take.pos.z,
            take.view.x, take.view.y, take.view.z,
            true,
          );
          controls.update(dt);
        } else if (wasInFlight) {
          if (userControlled && hasSavedSpherical) {
            void controls.moveTo(aim.x, aim.y, aim.z, !cut);
            void controls.rotateTo(savedSpherical.theta, savedSpherical.phi, !cut);
            void controls.dollyTo(savedSpherical.radius, !cut);
          } else {
            void controls.setLookAt(
              take.pos.x, take.pos.y, take.pos.z,
              take.view.x, take.view.y, take.view.z,
              !cut,
            );
          }
          controls.update(cut ? 0 : dt);
        } else if (userControlled) {
          void controls.moveTo(aim.x, aim.y, aim.z, false);
          controls.update(dt);
        } else {
          void controls.setLookAt(
            take.pos.x, take.pos.y, take.pos.z,
            take.view.x, take.view.y, take.view.z,
            !cut,
          );
          controls.update(cut ? 0 : dt);
        }
      }
      wasInFlight = inFlight;
      const targetFov = inFlight || !userControlled ? take.fov : FOV;
      if (Math.abs(camera.fov - targetFov) > 1e-4) {
        camera.fov = first || cut ? targetFov : camera.fov + (targetFov - camera.fov) * (1 - Math.exp(-dt * 10));
        camera.updateProjectionMatrix();
      }
      camera.updateMatrixWorld();
      first = false;

      stage.update({
        t, catchAge, now: now / 1000, camera, viewHeight, target: [st.targetX, st.targetZ],
      });
      if (t >= T) {
        pose.ballPos.x += stage.give.x * mirror;
        pose.ballPos.y += stage.give.y;
        pose.ballPos.z += stage.give.z;
        ballAt.add(stage.give);
      }
      ball.group.position.copy(pose.ballPos);
      ball.group.quaternion.copy(pose.ballQ);

      // --- lights stay in studio positions relative to the lens
      right.setFromMatrixColumn(camera.matrixWorld, 0);
      controls.getTarget(camTarget, false);
      camDir.subVectors(camera.position, camTarget);
      if (camDir.lengthSq() > 1e-8) camDir.normalize();
      else camDir.copy(take.toCam);
      lit.copy(aim).lerp(ballAt, leave);
      // the shadow frame opens from hand size to mitt size
      const half = 0.2 + 0.1 * reach;
      if (key.shadow.camera.right !== half) {
        Object.assign(key.shadow.camera, { left: -half, right: half, top: half, bottom: -half });
        key.shadow.camera.updateProjectionMatrix();
      }
      const setLight = (l: THREE.DirectionalLight, x: number, y: number, z: number) => {
        l.position.copy(lit).addScaledVector(right, x).addScaledVector(camDir, z);
        l.position.y += y;
        l.target.position.copy(lit);
        l.target.updateMatrixWorld();
      };
      setLight(key, -0.55, 0.72, 0.42);
      setLight(rim, 0.62, 0.30, -0.72);
      setLight(fill, 0.7, -0.2, 0.6);
      keyV.value.subVectors(key.position, lit).normalize().transformDirection(camera.matrixWorldInverse);

      // --- contact occlusion + fingerprints
      world.updateMatrixWorld();
      const toView = camera.matrixWorldInverse;
      v.copy(pose.ballPos).applyMatrix4(world.matrixWorld).applyMatrix4(toView);
      contacts.uBall.value.set(v.x, v.y, v.z, BALL_RADIUS_M);
      FINGER_ORDER.forEach((id, i) => {
        fingerDistalSegment(id, pose.joints[id], segA, segB);
        const put = (p: THREE.Vector3, out: THREE.Vector3) =>
          out.copy(p).applyQuaternion(pose.handW).add(pose.wristPos)
            .applyMatrix4(world.matrixWorld).applyMatrix4(toView);
        put(segA, contacts.uSegA.value[i]);
        put(segB, contacts.uSegB.value[i]);
        const c = clip.contacts.find((x) => x.id === id);
        const age = c ? t - c.releaseMs : -1;
        const m = contacts.uMark.value[i];
        if (!c || age < 0 || c.weight <= 0) m.w = 0;
        else {
          m.set(c.mark.x, c.mark.y, c.mark.z,
            Math.min(1, (c.isLast ? 0.95 : 0.34) * c.press) * Math.min(1, age / 0.25) * Math.exp(-age / (c.isLast ? 9 : 4)));
        }
      });

      // --- motion arcs: where the fingertips and the wrist have just been
      const span = 6.5;
      const fade = THREE.MathUtils.smoothstep(t, T_MIN + 1, T_MIN + 5) * (1 - THREE.MathUtils.smoothstep(t, 13, 19));
      const pair: FingerId[] = clip.last.id === 'ring' ? ['middle', 'ring'] : ['index', 'middle'];
      tipArcs.forEach((r, j) => {
        r.mesh.material.uniforms.uA.value = (clip.last.id === pair[j] ? 0.62 : 0.26) * fade;
        r.mesh.material.uniforms.uC.value.set(clip.last.id === pair[j] ? ACCENT : '#ffffff');
        r.update((_, u, out) => {
          clip.sample(Math.max(T_MIN, t - span * (1 - u)), probe);
          clip.padWorld(pair[j], probe, out);
          // draw on the nail side, clear of the ball
          out.addScaledVector(n.subVectors(out, probe.ballPos).normalize(), t > 0.2 ? 0.002 : 0.013);
        });
      });
      wristArc.mesh.material.uniforms.uA.value = 0.30 * fade * (angle === 'side' ? 1 : 0.5);
      wristArc.update((_, u, out) => {
        clip.sample(Math.max(T_MIN, t - 13 * (1 - u)), probe);
        out.set(0, 0.075, 0.034).applyQuaternion(probe.handW).add(probe.wristPos);
      });

      // --- friction hairlines: appear with each finger's own release
      clip.contacts.forEach((c, i) => {
        const x = t - c.releaseMs;
        const a = THREE.MathUtils.smoothstep(x, -2.2, -0.3) * (1 - THREE.MathUtils.smoothstep(x, 1.2, 3.4));
        const len = c.weight > 0 ? 0.012 + 0.030 * c.force.length() : 0;
        v.copy(c.mark).applyQuaternion(pose.ballQ).multiplyScalar(BALL_RADIUS_M * 1.03).add(pose.ballPos);
        pulls[i].material.color.set(c.isLast ? ACCENT : '#ffffff');
        pulls[i].set(v, w.copy(c.force).normalize(), len, a * (c.isLast ? 1 : 0.55));
      });
      for (let i = clip.contacts.length; i < pulls.length; i++) pulls[i].group.visible = false;

      // --- just out of the hand: spin axis and aerodynamic force, gone once the path itself tells the story
      const free = THREE.MathUtils.smoothstep(t, 0.4, 3.2) * (1 - THREE.MathUtils.smoothstep(t, 24, 80));
      v.copy(pose.ballPos).addScaledVector(clip.axis, BALL_RADIUS_M * 1.01);
      axisA.set(v, clip.axis, 0.026, 0.75 * free);
      n.copy(clip.axis).negate();
      v.copy(pose.ballPos).addScaledVector(n, BALL_RADIUS_M * 1.01);
      axisB.set(v, n, 0.013, 0.4 * free);
      const g = mag.length();
      if (g > 0.4) {
        n.copy(mag).normalize();
        v.copy(pose.ballPos).addScaledVector(n, BALL_RADIUS_M * 1.10);
        force.set(v, n, Math.min(0.055, 0.012 + g * 0.0042), free);
      } else force.group.visible = false;

      post.render(now / 1000);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      gl.forget(scene);
      controls.removeEventListener('controlstart', onControlStart);
      container.removeEventListener('wheel', onWheel);
      container.removeEventListener('dblclick', reset);
      controls.dispose();
      window.removeEventListener('pointerup', unlock);
      stage.dispose();
      [...tipArcs, wristArc].forEach((r) => r.dispose());
      [...pulls, axisA, axisB, force].forEach((a) => a.dispose());
      ball.dispose();
      backdrop.geometry.dispose();
      (backdrop.material as THREE.Material).dispose();
      for (const l of [key, rim, fill]) l.dispose();
      post.dispose();
      env.dispose();
      gl.close();
    };
  }, [generation, open]);

  return (
    <>
      <div ref={containerRef} className="canvas-root" aria-label="リリース瞬間の3Dビュー" role="img" />
      <GlNotice state={state} onRetry={rebuild} />
    </>
  );
};
