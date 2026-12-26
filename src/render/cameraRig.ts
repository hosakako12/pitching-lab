import * as THREE from 'three';
import type { ReleaseCameraAngle } from '../store/usePitchStore';

export interface CameraRig {
  /** yaw 0 = behind the pitcher, -90 = thumb side of a right-hander */
  yaw: number;
  pitch: number;
  dist: number;
  /** aim point between wrist (0) and ball (1) */
  aim: number;
}

export const FOV = 21;

export const RIGS: Record<ReleaseCameraAngle, CameraRig> = {
  // Collinear POV: Camera -> Wrist -> Ball -> Catcher in one straight line (yaw = 0)!
  behind: { yaw: 0, pitch: 8, dist: 0.80, aim: 0.58 },
  fingers: { yaw: -62, pitch: 17, dist: 0.62, aim: 0.8 },
  side: { yaw: -92, pitch: 4, dist: 1.02, aim: 0.46 },
};

/** Unit vector from the aim point to the lens. */
export function lensDirection(yawDeg: number, pitchDeg: number, out: THREE.Vector3): THREE.Vector3 {
  const y = (yawDeg * Math.PI) / 180;
  const p = (THREE.MathUtils.clamp(pitchDeg, -80, 80) * Math.PI) / 180;
  return out.set(Math.sin(y) * Math.cos(p), Math.sin(p), Math.cos(y) * Math.cos(p));
}

/** The operator pulls out a little as the ball leaves. */
const openUp = (t: number) => THREE.MathUtils.smoothstep(t, 0, 10);
/** Lens distance and aim after the ball has gone: hand and ball share the frame. */
export const openDist = (dist: number, t: number) => dist * (1 + 0.36 * openUp(t));
export const openAim = (aim: number, t: number) => aim + (0.52 - aim) * openUp(t);

/** Where the lens waits: hand and ball at the instant of release (the ball is at the origin). */
const WINDOW = new THREE.Vector3(-0.045, -0.045, 0.012);
/** Share of the arm's travel the operator does not follow, so the hand is seen whipping through the frame. */
const LAG = 0.18;

/** Aim of a telephoto camera that is framed on the release window and pans with the arm, slightly behind it. */
export function trackAim(
  wrist: THREE.Vector3, ball: THREE.Vector3, aim: number, t: number, out: THREE.Vector3,
): THREE.Vector3 {
  out.copy(wrist).lerp(ball, openAim(aim, t));
  // sideways the lens stays on the line wrist -> ball -> catcher: the portrait frame has no room to spare
  const lag = LAG * (1 - THREE.MathUtils.smoothstep(t, 1, 7));
  out.y += (WINDOW.y - out.y) * lag;
  out.z += (WINDOW.z - out.z) * lag;
  return out;
}

/**
 * Replay speed (ms of real time per second on screen): quick entry, a slow crawl while the seam is ripped,
 * clean departure. Never stops, so the ball is always seen moving through the release.
 */
export function playbackRate(t: number, flightMs?: number): number {
  const s = THREE.MathUtils.smoothstep;
  const crawl = s(t, -5.5, -2.8) * (1 - s(t, 1.6, 4.4));
  const release = 11 - 9.4 * crawl;
  if (flightMs === undefined || t <= 12) return release;
  // flight: broadcast slow motion that lingers on the late break, then slams into the mitt
  const u = t / flightMs;
  const linger = Math.exp(-(((u - 0.64) / 0.12) ** 2));
  const flight = 375 - 160 * linger + 50 * s(u, 0.84, 1);
  return release + (flight - release) * s(t, 12, 40);
}
/** Height of the 3-D view the shot was composed for, and how much of it the read-outs cover (CSS px). */
const VIEW_PX = 465;
const READOUT_PX = 190;
/**
 * How far the lens steps back from the composed distance: for a narrow frame so nothing is lost at the sides, and for
 * a low one (a phone on its side) because the read-outs keep their size and leave less of the height to the subject.
 */
export const frameWidth = (aspect: number, viewHeight = VIEW_PX) => {
  const clear = 1 - READOUT_PX / Math.max(VIEW_PX * 0.5, viewHeight);
  const low = THREE.MathUtils.clamp((1 - READOUT_PX / VIEW_PX) / clear, 1, 1.4);
  return Math.max(1, 0.8 / aspect) * low;
};

/** Where the one-take shot ends: the plate, the mitt and the break fill the frame. */
export interface FlightRig {
  yaw: number;
  pitch: number;
  dist: number;
  fov: number;
  /** ms after release at which the lens starts to leave the hand, and how long the pan onto the ball takes */
  leave: number;
  pan: number;
}
export const FLIGHT_RIGS: Record<ReleaseCameraAngle, FlightRig> = {
  behind: { yaw: 0, pitch: 5, dist: 8.6,fov: 12.5, leave: 10, pan: 32 },
  // seen from the side the ball crosses the frame within 8 ms: the pan has to go with it
  fingers: { yaw: -30, pitch: 11, dist: 7.8, fov: 14.4, leave: 1, pan: 10 },
  side: { yaw: -64, pitch: 7, dist: 7.4, fov: 15.5, leave: 1, pan: 12 },
};

/** 0 = still the release camera, 1 = locked on the ball. */
export const leaveHand = (t: number, leave: number, pan: number) => THREE.MathUtils.smoothstep(t, leave, leave + pan);
/** 0 = release lens, 1 = the framing at the plate. */
export const reachPlate = (t: number, leave: number, flightMs: number) =>
  THREE.MathUtils.smoothstep(t, leave, flightMs * 0.94);

/** In flight the lens looks between the ball and the straight line to the zone, so the ball is seen to break away. */
export function flightAim(
  ball: THREE.Vector3, zone: THREE.Vector3, reach: number, out: THREE.Vector3,
): THREE.Vector3 {
  const line = ball.z / zone.z;
  out.copy(ball);
  out.x += (zone.x * line - ball.x) * 0.5 * reach;
  // low pitches must stay above the read-out at the bottom of the screen
  out.y += (zone.y * line - ball.y) * 0.36 * reach;
  return out;
}

export interface TakeInput {
  t: number;
  flightMs: number;
  near: CameraRig;
  far: FlightRig;
  /** release aim from trackAim (scene) */
  aim: THREE.Vector3;
  ball: THREE.Vector3;
  zone: THREE.Vector3;
  aspect: number;
  /** height of the 3-D view (CSS px) */
  viewHeight?: number;
  /** -1 for a left-hander */
  mirror: number;
  orbitYaw?: number;
  orbitPitch?: number;
  /** 0..1 slow push-in after the catch */
  settle?: number;
}
export class Take {
  readonly pos = new THREE.Vector3();
  readonly view = new THREE.Vector3();
  /** unit vector from the view point to the lens */
  readonly toCam = new THREE.Vector3();
  fov = FOV;
  leave = 0;
  reach = 0;
  private readonly target = new THREE.Vector3();

  /** One take: the release lens lets go of the hand, rides behind the ball and settles on the plate. */
  set(i: TakeInput): this {
    const { near, far } = i;
    this.leave = leaveHand(i.t, far.leave, far.pan);
    this.reach = reachPlate(i.t, far.leave, i.flightMs);
    const mix = (a: number, b: number) => a + (b - a) * this.reach;
    this.view.copy(i.aim).lerp(flightAim(i.ball, i.zone, this.reach, this.target), this.leave);
    // the hand is off to one side of the plate: turn onto the line from release to zone, so the path runs up the frame
    const line = (Math.atan2(-i.zone.x, -i.zone.z) * 180) / Math.PI;
    lensDirection(mix(near.yaw, far.yaw) * i.mirror + line * this.reach + (i.orbitYaw ?? 0),mix(near.pitch, far.pitch) + (i.orbitPitch ?? 0), this.toCam);
    const dist = mix(near.dist, far.dist * (1 - 0.05 * (i.settle ?? 0)));
    this.pos.copy(this.view).addScaledVector(this.toCam, dist * frameWidth(i.aspect, i.viewHeight));
    this.fov = mix(FOV, far.fov);
    return this;
  }
}

/** Mitt travel after the catch (m, seconds since impact): driven back 12 cm, then a damped return. */
export const mittRecoil = (age: number) => (age <= 0 ? 0 : 0.2715 * Math.exp(-9 * age) * Math.sin(14 * age));
