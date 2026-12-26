import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { stadiumAudio } from '../audio/pitchAudio';
import { STRIKE_ZONE, Y_DECISION, Y_PLATE, sampleAtTime, sampleAtY } from '../sim/physics';
import { resolveSeam, type PitchSimulationResult } from '../sim/pitchModel';
import type { TrajectoryPoint, V3 } from '../sim/types';
import { usePitchStore } from '../store/usePitchStore';
import { createBaseball } from './baseballMesh';
import { PitchDirector } from './director';
import { fitFlightShot, type FlightShot } from './flightView';
import { GlNotice } from './GlNotice';
import { useGlStage } from './glStage';
import { gripOrientation, mirrorBallAxis, ReleaseClip } from './releaseClip';
import { createContactUniforms, Ribbon } from './shaders';
import { createBackdrop, createSoftboxEnvironment, createStudioPost } from './studio';

/** Statcast (x catcher's right, y toward the mound, z up) -> three.js */
const toThree = (p: V3) => new THREE.Vector3(p[0], p[2], -p[1]);
const BALL_SCALE = 0.075;
/** Half width of the two paths (m) */
const TRAIL_M = 0.022;
const GHOST_M = 0.011;
/** Smallest size on screen (CSS px): half width of the two paths, radius of the ball and of the arrival ring */
const TRAIL_PX = 1.15;
const GHOST_PX = 0.7;
const BALL_PX = 4.5;
const N = 90;

function resample(path: TrajectoryPoint[]): THREE.Vector3[] {
  const T = path[path.length - 1].t;
  return Array.from({ length: N }, (_, i) => toThree(sampleAtTime(path, (T * i) / (N - 1)).p));
}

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
    scene.add(key);
    const camera = new THREE.PerspectiveCamera(20, 1, 0.1, 140);

    // graduated ground line: one short tick per metre, a longer one every five
    const pts: number[] = [0, 0, 0, 0, 0, -18];
    for (let i = 0; i <= 18; i++) {
      const w = i % 5 === 0 ? 0.5 : 0.16;
      pts.push(-w, 0, -i, w, 0, -i);
    }
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const ground = new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({ color: '#8a929b', transparent: true, opacity: 0.34 }));
    const { halfWidth: hw, zBottom: z0, zTop: z1 } = STRIKE_ZONE;
    const zone = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints([[-hw, z0], [hw, z0], [hw, z1], [-hw, z1]].map(([x, y]) => new THREE.Vector3(x, y, -Y_PLATE))),
      new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.8 }),
    );
    scene.add(ground, zone);

    const trail = new Ribbon(N, '#ff5a3c', TRAIL_M, 0.95);
    const ghost = new Ribbon(N, '#c9d2da', GHOST_M, 0.34);
    for (const r of [trail, ghost]) {
      r.mesh.material.uniforms.uFlat.value = 1;
      scene.add(r.mesh);
    }
    // break at the plate: from where the spinless ball arrives to where this one does
    const gap = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.85 }));
    const dot = new THREE.Mesh(new THREE.RingGeometry(0.030, 0.037, 40), new THREE.MeshBasicMaterial({ color: '#c9d2da', side: THREE.DoubleSide }));
    gap.frustumCulled = false;
    scene.add(gap, dot);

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
      renderer.setSize(w, h);
      post.resize(w, h, dpr);
      (backdrop.material as THREE.ShaderMaterial).uniforms.uAspect.value = w / h;
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();

    const director = new PitchDirector();
    let built: PitchSimulationResult | null = null;
    let seenThrow = -1;
    const q0 = new THREE.Quaternion();
    const axis = new THREE.Vector3(1, 0, 0);
    let omega = 0;
    let shot!: FlightShot;
    let shotFor = '';
    const cam = { pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 0 };
    let raf = 0;
    let last = performance.now();

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (gl.lost()) return;
      const st = usePitchStore.getState();
      const res = st.currentResult;
      const T = Math.max(0.25, res.flightTimeMs / 1000);
      if (res !== built) {
        built = res;
        const a = resample(res.trajectory);
        const b = resample(res.noSpinTrajectory);
        trail.update((i, _, out) => out.copy(a[i]));
        ghost.update((i, _, out) => out.copy(b[i]));
        const g = new THREE.Vector3(res.ghostPlateX, res.ghostPlateZ, -Y_PLATE);
        dot.position.copy(g);
        gap.geometry.dispose();
        gap.geometry = new THREE.BufferGeometry().setFromPoints([g, new THREE.Vector3(res.plateX, res.plateZ, -Y_PLATE)]);
        axis.set(res.omegaWorld[0], res.omegaWorld[2], -res.omegaWorld[1]);
        omega = axis.length();
        if (omega > 1e-3) axis.multiplyScalar(1 / omega);
        // same seam-to-axis relation as in the hand; the clip is a right-hander's, a left-hander's ball is its mirror image
        const clip = new ReleaseClip(res);
        const inBall = clip.axis.clone().applyQuaternion(clip.sample(0, clip.createPose()).ballQ.clone().invert());
        q0.setFromUnitVectors(res.input.lefty ? mirrorBallAxis(inBall) : inBall, axis);
        if (!Number.isFinite(q0.x)) q0.copy(gripOrientation(res.input.seam, res.input.gripStyle));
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

      const want = [st.cameraView, res.input.lefty, res.input.alpha, camera.aspect, viewHeight].join();
      if (want !== shotFor) {
        shotFor = want;
        shot = fitFlightShot(st.cameraView, res.input.lefty, toThree(res.trajectory[0].p), camera.aspect, viewHeight);
      }
      const k = cam.fov === 0 ? 1 : 1 - Math.exp(-dt * 6);
      cam.pos.lerp(shot.pos, k);
      cam.look.lerp(shot.look, k);
      cam.fov += (shot.fov - cam.fov) * k;
      camera.position.copy(cam.pos);
      camera.fov = cam.fov;
      camera.updateProjectionMatrix();
      camera.lookAt(cam.look);
      dot.quaternion.copy(camera.quaternion);

      // seen from far away the lines and the ball keep a readable size
      const px = (2 * Math.tan((cam.fov * Math.PI) / 360)) / viewHeight;
      const away = cam.pos.distanceTo(cam.look);
      const least = (p: THREE.Vector3, radius: number) => Math.max(1, (BALL_PX * px * cam.pos.distanceTo(p)) / radius);
      trail.mesh.material.uniforms.uPx.value = Math.max(0, TRAIL_PX * px - TRAIL_M / away);
      ghost.mesh.material.uniforms.uPx.value = Math.max(0, GHOST_PX * px - GHOST_M / away);
      ball.group.scale.setScalar(least(ball.group.position, BALL_SCALE));
      dot.scale.setScalar(least(dot.position, 0.037));
      post.render(now / 1000);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      stadiumAudio.stopPitch();
      trail.dispose();
      ghost.dispose();
      for (const o of [ground, zone, gap, dot]) {
        o.geometry.dispose();
        o.material.dispose();
      }
      ball.dispose();
      post.dispose();
      env.dispose();
      gl.close();
    };
  }, [generation, open]);

  return (
    <>
      <div ref={ref} className="canvas-root still" aria-label="弾道の3Dビュー" role="img" onDoubleClick={() => usePitchStore.getState().throwCurrentPitch(false)} />
      <GlNotice state={state} onRetry={rebuild} />
    </>
  );
};
