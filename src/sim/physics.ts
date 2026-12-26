import type { TrajectoryPoint, V3 } from './types';

/**
 * Physical constants (Statcast right-handed coordinates):
 * Origin: rear tip of home plate
 * +x: catcher's right (pitcher's left)
 * +y: toward pitcher's mound (rubber at 18.44m)
 * +z: upward
 */
export const BALL_MASS_KG = 0.1453;
export const BALL_RADIUS_M = 0.0369;
export const BALL_AREA_M2 = Math.PI * BALL_RADIUS_M * BALL_RADIUS_M; // ~0.004278
export const AIR_DENSITY_KG_M3 = 1.20;
export const DRAG_K = (AIR_DENSITY_KG_M3 * BALL_AREA_M2) / (2 * BALL_MASS_KG); // ~0.01767 m^-1
export const GRAVITY_MS2 = 9.81;
/** Share of vertical speed a baseball keeps on dirt. */
export const RESTITUTION = 0.5;

export const MOUND_RUBBER_Y = 18.44;
export const Y_PLATE = 0.4318; // Front edge of home plate (17 inches)
export const Y_DECISION = 7.2; // Batter swing decision point (~23.6 ft from plate)

export const STRIKE_ZONE = {
  halfWidth: 0.2159, // 8.5 in (half of 17 in plate)
  ballRadius: BALL_RADIUS_M,
  zBottom: 0.48,
  zTop: 1.08,
};

export const v3Add = (a: V3, b: V3, s = 1): V3 => [
  a[0] + b[0] * s,
  a[1] + b[1] * s,
  a[2] + b[2] * s,
];

export const v3Sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

export const v3Scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];

export const v3Dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export const v3Cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

export const v3Len = (a: V3): number => Math.hypot(a[0], a[1], a[2]);

export const v3Norm = (a: V3): V3 => {
  const l = v3Len(a);
  if (l < 1e-9) return [0, 0, 0];
  return [a[0] / l, a[1] / l, a[2] / l];
};

export interface PhysicsEnv {
  K: number;
  Cs: number;
  n: V3;
  spinOn: boolean;
  /** Multiplier on the Magnus lift coefficient (default 1) */
  lift?: number;
}

/**
 * Construct angular velocity vector omega (rad/s) from:
 * - rpm: total spin rate
 * - tiltDeg: pitcher-view clock angle (0 = 12:00 up, 30 = 1:00, 90 = 3:00 pitcher's right = -x)
 * - gyroDeg: gyro angle (-90..90, 0 = 100% spin efficiency, 90 = pure bullet/rifle spin)
 * - vDir: unit initial velocity vector
 */
export function buildSpinVector(
  rpm: number,
  tiltDeg: number,
  gyroDeg: number,
  vDir: V3,
): V3 {
  const omegaTotal = (rpm * 2 * Math.PI) / 60;
  const theta = (tiltDeg * Math.PI) / 180;
  const g = (gyroDeg * Math.PI) / 180;

  // Desired Magnus direction in world coordinates (pitcher's view clock)
  // Pitcher looks in -y: up=+z (12:00), pitcher's right=-x (3:00)
  const d: V3 = [-Math.sin(theta), 0, Math.cos(theta)];
  const vHat = v3Norm(vDir);
  const dDotV = v3Dot(d, vHat);
  const dPrime = v3Norm(v3Add(d, vHat, -dDotV));

  // Transverse spin axis tHat = vHat x dPrime so that (tHat x vHat) points along dPrime
  const tHat = v3Norm(v3Cross(vHat, dPrime));

  const cosG = Math.cos(g);
  const sinG = Math.sin(g);

  return [
    omegaTotal * (cosG * tHat[0] + sinG * vHat[0]),
    omegaTotal * (cosG * tHat[1] + sinG * vHat[1]),
    omegaTotal * (cosG * tHat[2] + sinG * vHat[2]),
  ];
}

/**
 * Build SSW normal direction perpendicular to initial velocity.
 */
export function buildSswDirection(sswDirDeg: number, vDir: V3): V3 {
  const theta = (sswDirDeg * Math.PI) / 180;
  const raw: V3 = [-Math.sin(theta), 0, Math.cos(theta)];
  const vHat = v3Norm(vDir);
  const proj = v3Dot(raw, vHat);
  return v3Norm(v3Add(raw, vHat, -proj));
}

/**
 * Instantaneous aerodynamic acceleration:
 * Gravity + Drag + Nathan-calibrated Magnus + Simplified Seam-Shifted Wake (SSW)
 */
export function computeAccel(v: V3, omega: V3, env: PhysicsEnv): V3 {
  const speed = v3Len(v);
  if (speed < 1e-6) return [0, 0, -GRAVITY_MS2];

  const rpm = (v3Len(omega) * 60) / (2 * Math.PI);
  const Cd = 0.29 + 0.01 * (rpm / 1000);

  let a: V3 = v3Add([0, 0, -GRAVITY_MS2], v, -env.K * Cd * speed);
  if (!env.spinOn) return a;

  const wCrossV = v3Cross(omega, v);
  const crossLen = v3Len(wCrossV);
  if (crossLen > 1e-6) {
    // Active transverse spin component omega_active = |omega x vHat| = |omega x v| / speed
    const omegaActive = crossLen / speed;
    const S = (BALL_RADIUS_M * omegaActive) / speed;
    const CL = ((env.lift ?? 1) * 1.04 * S) / (0.583 + 2.333 * S);
    a = v3Add(a, wCrossV, (env.K * CL * speed * speed) / crossLen);
  }

  if (env.Cs > 0) {
    a = v3Add(a, env.n, env.K * env.Cs * speed * speed);
  }

  return a;
}

/**
 * 4th-order Runge-Kutta trajectory integration from release to home plate.
 */
export function simulateTrajectory(
  p0: V3,
  v0: V3,
  omega: V3,
  env: PhysicsEnv,
  dt = 0.002,
): TrajectoryPoint[] {
  let p: V3 = [p0[0], p0[1], p0[2]];
  let v: V3 = [v0[0], v0[1], v0[2]];
  const path: TrajectoryPoint[] = [{ t: 0, p: [...p] as V3, v: [...v] as V3 }];

  let t = 0;
  // Integrate all the way to Y_PLATE even if a steep curveball drops below z=0 in same-launch mode
  // so IVB/HB comparisons at home plate always evaluate at identical Y_PLATE!
  while (p[1] > Y_PLATE && t < 2.0) {
    const k1 = computeAccel(v, omega, env);
    const v2 = v3Add(v, k1, dt * 0.5);
    const k2 = computeAccel(v2, omega, env);
    const v3 = v3Add(v, k2, dt * 0.5);
    const k3 = computeAccel(v3, omega, env);
    const v4 = v3Add(v, k3, dt);
    const k4 = computeAccel(v4, omega, env);

    p = [
      p[0] + (dt / 6) * (v[0] + 2 * v2[0] + 2 * v3[0] + v4[0]),
      p[1] + (dt / 6) * (v[1] + 2 * v2[1] + 2 * v3[1] + v4[1]),
      p[2] + (dt / 6) * (v[2] + 2 * v2[2] + 2 * v3[2] + v4[2]),
    ];
    v = [
      v[0] + (dt / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]),
      v[1] + (dt / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]),
      v[2] + (dt / 6) * (k1[2] + 2 * k2[2] + 2 * k3[2] + k4[2]),
    ];
    t += dt;
    path.push({ t, p: [...p] as V3, v: [...v] as V3 });
  }

  return path;
}

/**
 * Linearly interpolate trajectory state at a specific y-plane (e.g., Y_PLATE or Y_DECISION).
 */
export function sampleAtY(path: TrajectoryPoint[], targetY: number): TrajectoryPoint {
  for (let i = 1; i < path.length; i++) {
    const prev = path[i - 1];
    const curr = path[i];
    if (prev.p[1] >= targetY && curr.p[1] <= targetY) {
      const denom = prev.p[1] - curr.p[1];
      const frac = denom > 1e-9 ? (prev.p[1] - targetY) / denom : 0;
      return {
        t: prev.t + frac * (curr.t - prev.t),
        p: [
          prev.p[0] + frac * (curr.p[0] - prev.p[0]),
          targetY,
          prev.p[2] + frac * (curr.p[2] - prev.p[2]),
        ],
        v: [
          prev.v[0] + frac * (curr.v[0] - prev.v[0]),
          prev.v[1] + frac * (curr.v[1] - prev.v[1]),
          prev.v[2] + frac * (curr.v[2] - prev.v[2]),
        ],
      };
    }
  }
  return path[path.length - 1];
}

/**
 * Linearly interpolate trajectory state at a specific elapsed time t (seconds).
 */
export function sampleAtTime(path: TrajectoryPoint[], targetT: number): TrajectoryPoint {
  if (targetT <= 0) return path[0];
  for (let i = 1; i < path.length; i++) {
    const prev = path[i - 1];
    const curr = path[i];
    if (curr.t >= targetT) {
      const denom = curr.t - prev.t;
      const frac = denom > 1e-9 ? (targetT - prev.t) / denom : 0;
      return {
        t: targetT,
        p: [
          prev.p[0] + frac * (curr.p[0] - prev.p[0]),
          prev.p[1] + frac * (curr.p[1] - prev.p[1]),
          prev.p[2] + frac * (curr.p[2] - prev.p[2]),
        ],
        v: [
          prev.v[0] + frac * (curr.v[0] - prev.v[0]),
          prev.v[1] + frac * (curr.v[1] - prev.v[1]),
          prev.v[2] + frac * (curr.v[2] - prev.v[2]),
        ],
      };
    }
  }
  return path[path.length - 1];
}

/**
 * Solve nominal initial velocity vector (yaw & pitch angles) so that a ball launched
 * from p0 at speedMs with given spin/SSW crosses y = Y_PLATE at (targetX, targetZ).
 * Uses fast damped fixed-point / secant refinement (4 iterations -> sub-millimeter precision).
 */
export function solveLaunchVelocity(params: {
  p0: V3;
  speedMs: number;
  rpm: number;
  tiltDeg: number;
  gyroDeg: number;
  Cs: number;
  sswDirDeg: number;
  targetX: number;
  targetZ: number;
}): { v0: V3; omega: V3; sswDir: V3 } {
  const { p0, speedMs, rpm, tiltDeg, gyroDeg, Cs, sswDirDeg, targetX, targetZ } = params;
  const distY = p0[1] - Y_PLATE;

  // Initial geometric guess with rough gravity compensation
  const approxT = distY / Math.max(10, speedMs);
  let aimX = targetX;
  let aimZ = targetZ + 0.5 * GRAVITY_MS2 * approxT * approxT * 0.7;

  let v0: V3 = [0, -speedMs, 0];
  let omega: V3 = [0, 0, 0];
  let sswDir: V3 = [0, 0, 1];

  for (let iter = 0; iter < 5; iter++) {
    const dir = v3Norm([aimX - p0[0], Y_PLATE - p0[1], aimZ - p0[2]]);
    v0 = v3Scale(dir, speedMs);
    omega = buildSpinVector(rpm, tiltDeg, gyroDeg, dir);
    sswDir = buildSswDirection(sswDirDeg, dir);

    const path = simulateTrajectory(
      p0,
      v0,
      omega,
      { K: DRAG_K, Cs, n: sswDir, spinOn: true },
      0.004,
    );
    const atPlate = sampleAtY(path, Y_PLATE);
    const errX = targetX - atPlate.p[0];
    const errZ = targetZ - atPlate.p[2];
    if (Math.hypot(errX, errZ) < 0.0015) break;

    aimX += errX * 0.92;
    aimZ += errZ * 0.92;
  }

  return { v0, omega, sswDir };
}

/**
 * Rotate a launch velocity vector by small yaw (horizontal, + = catcher right)
 * and pitch (vertical, + = upward) angular errors in degrees.
 */
export function applyAngularError(v0: V3, yawErrDeg: number, pitchErrDeg: number): V3 {
  const speed = v3Len(v0);
  const baseYaw = Math.atan2(v0[0], -v0[1]);
  const horiz = Math.hypot(v0[0], v0[1]);
  const basePitch = Math.atan2(v0[2], horiz);

  const yaw = baseYaw + (yawErrDeg * Math.PI) / 180;
  const pitch = basePitch + (pitchErrDeg * Math.PI) / 180;

  const cosP = Math.cos(pitch);
  return [
    speed * cosP * Math.sin(yaw),
    -speed * cosP * Math.cos(yaw),
    speed * Math.sin(pitch),
  ];
}
