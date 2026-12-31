import React, { useEffect, useRef } from 'react';
import CameraControls from 'camera-controls';
import * as THREE from 'three';
import { stadiumAudio } from '../audio/pitchAudio';
import { STRIKE_ZONE, Y_DECISION, Y_PLATE, sampleAtTime, sampleAtY } from '../sim/physics';
import { resolveSeam, type PitchSimulationResult } from '../sim/pitchModel';
import { selectBaseResult, usePitchStore } from '../store/usePitchStore';
import { createBaseball } from './baseballMesh';
import { PitchDirector } from './director';
import { createFlightLab } from './flightLab';
import { fitFlightShot, type FlightShot } from './flightView';
import { GlNotice } from './GlNotice';
import { useGlStage } from './glStage';
import { createContactUniforms, Ribbon } from './shaders';
import { resample, toThree, worldSpin } from './statcastScene';
import { createBackdrop, createSoftboxEnvironment, createStudioPost } from './studio';

CameraControls.install({ THREE });

const BALL_SCALE = 0.075;
/** Half width of the two paths (m) */
const TRAIL_M = 0.022;
const GHOST_M = 0.011;
/** Smallest size on screen (CSS px): half width of the two paths, radius of the ball and of the arrival ring */
const TRAIL_PX = 1.15;
const GHOST_PX = 0.7;
const BALL_PX = 4.5;
const N = 90;

/** Trajectory in empty space: the pitch, and the same pitch with its spin removed. Nothing else. */
export const TrajectoryCanvas3D: React.FC = () => {
  const ref = useRef<HTMLDivElement>(null);
  const { state, generation, open, rebuild } = useGlStage();
  const sound = usePitchStore((s) => s.soundEnabled);
  useEffect(() => stadiumAudio.setEnabled(sound), [sound]);
  useEffect(() => {
    stadiumAudio.setCrowd(true);
    return () => stadiumAudio.setCrowd(false);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const gl = open(el);
    if (!gl) return;
    const { renderer } = gl;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.toneMapping = THREE.NoToneMapping;
    const scene = new THREE.Scene();
    const backdrop = createBackdrop();
    scene.add(backdrop);
    const env = createSoftboxEnvironment(renderer);
    scene.environment = env.texture;
    scene.environmentIntensity = 0.8;
    const key = new THREE.DirectionalLight('#fff1e2', 2.4);
    key.position.set(-4, 8, -12);
    // a cool light from high behind the plate: the seams and the relief of the leather read from all three cameras
    const rim = new THREE.DirectionalLight('#bcd2ff', 1.7);
    rim.position.set(3, 6, 10);
    scene.add(key, rim);
    const camera = new THREE.PerspectiveCamera(20, 1, 0.1, 140);

    // the lane from the rubber to the plate with its metres, the rubber, the plate, the zone's glass, the decision plane
    const lab = createFlightLab();
    scene.add(lab.group);
    const { halfWidth: hw, zBottom: z0, zTop: z1 } = STRIKE_ZONE;
    const zone = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints([[-hw, z0], [hw, z0], [hw, z1], [-hw, z1]].map(([x, y]) => new THREE.Vector3(x, y, -Y_PLATE))),
      new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.8 }),
    );
    scene.add(zone);

    const trail = new Ribbon(N, '#ff5a3c', TRAIL_M, 0.95);
    const ghost = new Ribbon(N, '#c9d2da', GHOST_M, 0.34);
    // the pitch it is compared with, tied to it where the batter has to decide and at the plate
    const compared = new Ribbon(N, '#d8c48c', GHOST_M, 0.95);
    for (const r of [trail, ghost, compared]) {
      r.mesh.material.uniforms.uFlat.value = 1;
      scene.add(r.mesh);
    }
    // break at the plate: from where the spinless ball arrives to where this one does
    const gap = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.85 }));
    const dot = new THREE.Mesh(new THREE.RingGeometry(0.030, 0.037, 40), new THREE.MeshBasicMaterial({ color: '#c9d2da', side: THREE.DoubleSide }));
    gap.frustumCulled = false;
    const ties = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: '#d8c48c', transparent: true, opacity: 0.9 }));
    ties.frustumCulled = false;
    scene.add(gap, dot, ties);

    const ball = createBaseball(BALL_SCALE, createContactUniforms());
    scene.add(ball.group);
    ball.ready.catch(() => el.setAttribute('data-error', 'ボールのモデルを読み込めませんでした'));
    const post = createStudioPost(renderer, scene, camera, 0.18);
    let viewHeight = 1;
    const resize = () => {
      const w = Math.max(1, el.clientWidth);
      const h = Math.max(1, el.clientHeight);
      viewHeight = h;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      post.resize(w, h, dpr);
      (backdrop.material as THREE.ShaderMaterial).uniforms.uAspect.value = w / h;
    };
    // sizing a canvas empties it: do it in the frame that draws it again, or the view blinks
    let stale = false;
    const ro = new ResizeObserver(() => {
      stale = true;
    });
    ro.observe(el);
    resize();

    const controls = new CameraControls(camera, el);
    controls.smoothTime = 0.18;
    controls.draggingSmoothTime = 0.08;
    controls.dollySpeed = 0.7;
    controls.azimuthRotateSpeed = 0.7;
    controls.polarRotateSpeed = 0.7;
    controls.minDistance = 2.5;
    controls.maxDistance = 85;
    controls.minPolarAngle = 0.12;
    controls.maxPolarAngle = Math.PI * 0.62;
    controls.mouseButtons.right = CameraControls.ACTION.NONE;
    controls.touches.two = CameraControls.ACTION.TOUCH_DOLLY_ROTATE;
    controls.touches.three = CameraControls.ACTION.NONE;

    let userControlled = false;
    let forceShot = false;
    const onControlStart = () => {
      userControlled = true;
    };
    const onWheel = () => {
      userControlled = true;
    };
    const onDblClick = () => {
      const wasUser = userControlled;
      userControlled = false;
      forceShot = true;
      if (!wasUser) usePitchStore.getState().throwCurrentPitch(false);
    };
    controls.addEventListener('controlstart', onControlStart);
    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('dblclick', onDblClick);

    const director = new PitchDirector();
    let built: PitchSimulationResult | null = null;
    let builtRef: PitchSimulationResult | null = null;
    let seenThrow = -1;
    const q0 = new THREE.Quaternion();
    const axis = new THREE.Vector3(1, 0, 0);
    let omega = 0;
    let shot!: FlightShot;
    let shotFor = '';
    let initialized = false;
    let camFov = 0;
    let lastView = usePitchStore.getState().cameraView;
    let lastLefty = usePitchStore.getState().currentResult.input.lefty;
    const camTarget = new THREE.Vector3();
    let raf = 0;
    let last = performance.now();

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (gl.lost()) return;
      if (stale) {
        stale = false;
        resize();
      }
      const st = usePitchStore.getState();
      const res = st.currentResult;
      const T = Math.max(0.25, res.flightTimeMs / 1000);
      const base = selectBaseResult(st);
      if (res !== built || base !== builtRef) {
        builtRef = base;
        compared.mesh.visible = ties.visible = lab.decision.visible = base !== null;
        if (base) {
          const c = resample(base.trajectory, N);
          compared.update((i, _, out) => out.copy(c[i]));
          ties.geometry.dispose();
          ties.geometry = new THREE.BufferGeometry().setFromPoints(
            [Y_DECISION, Y_PLATE].flatMap((y) => [toThree(sampleAtY(base.trajectory, y).p), toThree(sampleAtY(res.trajectory, y).p)]),
          );
        }
      }
      if (res !== built) {
        built = res;
        const a = resample(res.trajectory, N);
        const b = resample(res.noSpinTrajectory, N);
        trail.update((i, _, out) => out.copy(a[i]));
        ghost.update((i, _, out) => out.copy(b[i]));
        const g = new THREE.Vector3(res.ghostPlateX, res.ghostPlateZ, -Y_PLATE);
        dot.position.copy(g);
        gap.geometry.dispose();
        gap.geometry = new THREE.BufferGeometry().setFromPoints([g, new THREE.Vector3(res.plateX, res.plateZ, -Y_PLATE)]);
        omega = worldSpin(res, axis, q0);
      }
      if (st.throwId !== seenThrow) {
        const initial = seenThrow === -1;
        seenThrow = st.throwId;
        if (!st.isDragging) {
          const d = director.startPitch(T, sampleAtY(res.trajectory, Y_DECISION).t, true, now / 1000);
          if (st.soundEnabled && !initial) {
            stadiumAudio.schedulePitch({
              relDelaySec: d.relDelay, flightDurSec: d.flightDuration, kmh: res.release.kmh, rpm: res.release.rpm,
              seamsPerRev: resolveSeam(res.input.seam) === 'two' ? 2 : 4,
            });
          }
        }
      }
      if (st.isDragging) {
        director.cancel();
        stadiumAudio.stopPitch();
      }
      const f = director.update(now / 1000);
      const t = st.isDragging || !f.isCinematic ? T : f.simTime;
      ball.group.position.copy(toThree(sampleAtTime(res.trajectory, t).p));
      ball.group.quaternion.setFromAxisAngle(axis, f.isCinematic ? omega * t * 0.25 : now * 0.0012).multiply(q0);
      trail.mesh.material.uniforms.uHead.value = f.isCinematic ? t / T : 1;

      if (st.cameraView !== lastView || res.input.lefty !== lastLefty) {
        lastView = st.cameraView;
        lastLefty = res.input.lefty;
        userControlled = false;
        forceShot = true;
      }
      const want = [st.cameraView, res.input.lefty, res.input.alpha, camera.aspect, viewHeight].join();
      const shotChanged = want !== shotFor;
      if (shotChanged) {
        shotFor = want;
        shot = fitFlightShot(st.cameraView, res.input.lefty, toThree(res.trajectory[0].p), camera.aspect, viewHeight);
      }
      if (!initialized) {
        initialized = true;
        forceShot = false;
        camFov = shot.fov;
        camera.fov = camFov;
        camera.updateProjectionMatrix();
        void controls.setLookAt(
          shot.pos.x, shot.pos.y, shot.pos.z,
          shot.look.x, shot.look.y, shot.look.z,
          false,
        );
        controls.update(0);
      } else {
        if (forceShot || (shotChanged && !userControlled)) {
          forceShot = false;
          void controls.setLookAt(
            shot.pos.x, shot.pos.y, shot.pos.z,
            shot.look.x, shot.look.y, shot.look.z,
            true,
          );
        }
        if (Math.abs(shot.fov - camFov) > 1e-4) {
          camFov += (shot.fov - camFov) * (1 - Math.exp(-dt * 6));
          camera.fov = camFov;
          camera.updateProjectionMatrix();
        }
        controls.update(dt);
      }
      dot.quaternion.copy(camera.quaternion);

      // seen from far away the lines and the ball keep a readable size
      controls.getTarget(camTarget, false);
      const px = (2 * Math.tan((camera.fov * Math.PI) / 360)) / viewHeight;
      const away = Math.max(0.5, camera.position.distanceTo(camTarget));
      const least = (p: THREE.Vector3, radius: number) => Math.max(1, (BALL_PX * px * camera.position.distanceTo(p)) / radius);
      trail.mesh.material.uniforms.uPx.value = Math.max(0, TRAIL_PX * px - TRAIL_M / away);
      compared.mesh.material.uniforms.uPx.value = ghost.mesh.material.uniforms.uPx.value = Math.max(0, GHOST_PX * px - GHOST_M / away);
      ball.group.scale.setScalar(least(ball.group.position, BALL_SCALE));
      dot.scale.setScalar(least(dot.position, 0.037));
      post.render(now / 1000);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.removeEventListener('controlstart', onControlStart);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('dblclick', onDblClick);
      controls.dispose();
      gl.forget(scene);
      stadiumAudio.stopPitch();
      trail.dispose();
      ghost.dispose();
      compared.dispose();
      for (const o of [zone, gap, dot, ties]) {
        o.geometry.dispose();
        o.material.dispose();
      }
      lab.dispose();
      backdrop.geometry.dispose();
      (backdrop.material as THREE.Material).dispose();
      key.dispose();
      rim.dispose();
      ball.dispose();
      post.dispose();
      env.dispose();
      gl.close();
    };
  }, [generation, open]);

  return (
    <>
      <div ref={ref} className="canvas-root" aria-label="弾道の3Dビュー" role="img" />
      <GlNotice state={state} onRetry={rebuild} />
    </>
  );
};
