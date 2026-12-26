import * as THREE from 'three';

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const ss = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * Time-warping playback table that NEVER modifies RK4 trajectory coordinates.
 * In slow/dramatic mode, smoothly slows right around batter decision point (y = 7.2m)
 * so the late break pops visually, then snaps back to full speed into the catcher's mitt!
 */
export function buildWarp(T: number, tDecide: number, realtime = true) {
  const N = 256;
  const real = new Float32Array(N + 1);
  const safeT = Math.max(0.12, T);

  const rate = (s: number) => {
    if (realtime) return 0.92; // Crisp broadcast pace
    const u = s / safeT;
    const g = Math.exp(-Math.pow((u - tDecide / safeT) / 0.13, 2));
    return lerp(lerp(0.32, 0.15, g), 0.95, ss(0.86, 0.96, u));
  };

  for (let i = 0; i < N; i++) {
    real[i + 1] = real[i] + safeT / N / rate(((i + 0.5) * safeT) / N);
  }

  return {
    duration: real[N],
    rate,
    simAt(t: number) {
      if (t <= 0) return 0;
      if (t >= real[N]) return safeT;
      let lo = 0;
      let hi = N;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (real[m] <= t) lo = m;
        else hi = m;
      }
      return ((lo + (t - real[lo]) / (real[hi] - real[lo])) * safeT) / N;
    },
  };
}

export interface DirectorFrame {
  simTime: number;
  simRate: number;
  hitAge: number;
  inFlight: boolean;
  isCinematic: boolean;
  fovKick: number;
  shake: number;
  breathOffset: THREE.Vector3;
  lookOffsetWeight: number;
}

/**
 * Choreographed pitch playback director (breath -> windup -> release FOV kick -> flight -> impact shake).
 * Snappy mobile pacing: 0.24s subtle windup gather so tapping "投げる" feels responsive yet cinematic!
 */
export class PitchDirector {
  private mode: 'design' | 'cinematic' = 'design';
  private startPerfSec = 0;
  private relDelay = 0.22;
  private tailSec = 0.95;
  private warp = buildWarp(0.42, 0.24, true);

  startPitch(T: number, tDecide: number, slowMo: boolean, startPerfSec: number): {
    relDelay: number;
    flightDuration: number;
  } {
    this.relDelay = slowMo ? 0.34 : 0.18;
    this.warp = buildWarp(T, tDecide, !slowMo);
    this.startPerfSec = startPerfSec;
    this.mode = 'cinematic';
    return { relDelay: this.relDelay, flightDuration: this.warp.duration };
  }

  cancel(): void {
    this.mode = 'design';
  }

  update(nowSec: number): DirectorFrame {
    // Organic subtle pitcher breathing sway
    const breathOffset = new THREE.Vector3(
      0.004 * Math.sin(nowSec * 1.15) + 0.002 * Math.sin(nowSec * 2.65),
      0.007 * Math.sin(nowSec * 1.6),
      0,
    );

    if (this.mode !== 'cinematic') {
      return {
        simTime: this.warp.simAt(this.warp.duration),
        simRate: 0,
        hitAge: -1,
        inFlight: false,
        isCinematic: false,
        fovKick: 0,
        shake: 0,
        breathOffset,
        lookOffsetWeight: 0,
      };
    }

    const t = nowSec - this.startPerfSec;
    const f = t - this.relDelay;
    const c = f - this.warp.duration;

    if (c > this.tailSec) {
      this.mode = 'design';
      return {
        simTime: this.warp.simAt(this.warp.duration),
        simRate: 0,
        hitAge: -1,
        inFlight: false,
        isCinematic: false,
        fovKick: 0,
        shake: 0,
        breathOffset,
        lookOffsetWeight: 0,
      };
    }

    const simTime = f <= 0 ? 0 : this.warp.simAt(f);
    const simRate = f > 0 && c < 0 ? this.warp.rate(simTime) : 0;

    // Choreographed FOV kick (slight tighten on gather, crisp +2.4° pop at release, subtle +0.8° punch at mitt impact)
    let fovKick = -0.65 * ss(0, this.relDelay, t);
    if (f > 0) fovKick += 2.4 * Math.exp(-f * 11.0);
    if (c > 0) fovKick += 0.9 * Math.exp(-c * 16.0);

    // Subtle catcher-mitt slam micro-shake
    const shake = c > 0 ? Math.exp(-c * 14.0) : 0;

    // Modest camera follow (max 0.22 weight so pitch break stays unmistakably clear!)
    const lookOffsetWeight = f > 0 ? 0.22 * (1 - ss(0.15, this.tailSec, Math.max(0, c))) : 0;

    return {
      simTime,
      simRate,
      hitAge: c,
      inFlight: f >= 0 && c <= 0,
      isCinematic: true,
      fovKick,
      shake,
      breathOffset,
      lookOffsetWeight,
    };
  }
}
