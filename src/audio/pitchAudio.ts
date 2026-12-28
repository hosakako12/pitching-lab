/**
 * 100% Procedural Stadium WebAudio Engine (Opus 5.6 spec — zero audio files!):
 * - Procedural 2.6s Stadium Convolution Reverb (early wall reflections + air absorption)
 * - Subtle Night-Game Crowd Bed (ducks during pitch gather, swells softly on impact)
 * - RPM & Seam-Count AM-Modulated Pitch Whoosh + Doppler pitch drop
 * - Multi-Layer Leather Catcher's Mitt Slam (crack + pocket resonance + chest punch)
 */
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

class StadiumPitchAudio {
  private ctx: AudioContext | null = null;
  private out: DynamicsCompressorNode | null = null;
  private rev: ConvolverNode | null = null;
  private crowd: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private live: AudioScheduledSourceNode[] = [];
  private ambientStarted = false;
  private enabled = true;
  private master: GainNode | null = null;
  private crowdOn = false;

  private ensureInit(ambience = true): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      const ctx = new Ctor({ latencyHint: 'interactive' });
      this.ctx = ctx;

      const out = ctx.createDynamicsCompressor();
      out.threshold.value = -10;
      out.ratio.value = 5;
      const master = ctx.createGain();
      master.gain.value = this.enabled ? 1 : 0;
      out.connect(master).connect(ctx.destination);
      this.master = master;
      this.out = out;
      // the crowd must not keep murmuring from a tab nobody is looking at
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) ctx.suspend().catch(() => {});
        else ctx.resume().catch(() => {});
      });

      const rev = ctx.createConvolver();
      rev.buffer = this.makeStadiumIR(ctx);
      const wet = ctx.createGain();
      wet.gain.value = 0.42;
      rev.connect(wet).connect(out);
      this.rev = rev;

      const crowd = ctx.createGain();
      crowd.gain.value = this.crowdOn ? 0.032 : 0;
      crowd.connect(out);
      this.crowd = crowd;

      this.noise = this.makeNoise(ctx, 4);
    }
    // iOS also reports 'interrupted' after a phone call
    if (this.ctx.state !== 'running' && this.ctx.state !== 'closed') {
      this.ctx.resume().catch(() => {});
    }
    if (ambience && !this.ambientStarted && this.enabled) {
      this.ambientStarted = true;
      this.startAmbience();
    }
    return this.ctx;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    // muted at the very end of the chain: reverb tails and already scheduled swells fall silent too
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(enabled ? 1 : 0, this.ctx.currentTime, 0.015);
    if (!enabled) this.stopPitch();
  }

  /** The crowd belongs to the trajectory view; the release is watched in a quiet studio. */
  setCrowd(on: boolean): void {
    this.crowdOn = on;
    if (!this.crowd || !this.ctx) return;
    const now = this.ctx.currentTime;
    this.crowd.gain.cancelScheduledValues(now);
    this.crowd.gain.setTargetAtTime(on ? 0.032 : 0, now, 0.15);
  }

  private makeNoise(ctx: AudioContext, sec: number): AudioBuffer {
    const b = ctx.createBuffer(2, Math.floor(sec * ctx.sampleRate), ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    return b;
  }

  private makeStadiumIR(ctx: AudioContext): AudioBuffer {
    const sr = ctx.sampleRate;
    const n = Math.floor(sr * 2.4);
    const b = ctx.createBuffer(2, n, sr);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c);
      let lp = 0;
      for (let i = 0; i < n; i++) {
        const t = i / sr;
        const k = 0.05 + 0.5 * Math.exp(-t * 2.3);
        lp += k * (Math.random() * 2 - 1 - lp);
        d[i] = t < 0.04 ? 0 : lp * Math.exp(-t * 2.6) * 0.45;
      }
      const taps: Array<[number, number]> = [
        [0.095, 0.52],
        [0.168, 0.36],
        [0.255, 0.25],
        [0.375, 0.15],
      ];
      for (const [t, g] of taps) {
        const s = Math.floor((t + c * 0.007) * sr);
        for (let i = 0; i < 200 && s + i < n; i++) {
          d[s + i] += (Math.random() * 2 - 1) * g * Math.exp(-i / 48);
        }
      }
    }
    return b;
  }

  private makeSrc(ctx: AudioContext, loop = false): AudioBufferSourceNode {
    const s = ctx.createBufferSource();
    s.buffer = this.noise;
    s.loop = loop;
    return s;
  }

  private makeFilt(
    ctx: AudioContext,
    type: BiquadFilterType,
    f: number,
    q = 0.7,
  ): BiquadFilterNode {
    const n = ctx.createBiquadFilter();
    n.type = type;
    n.frequency.value = f;
    n.Q.value = q;
    return n;
  }

  private startAmbience(): void {
    if (!this.ctx || !this.crowd) return;
    const ctx = this.ctx;
    const bands: Array<[number, number, number, number]> = [
      [260, 0.6, 0.75, 0.07],
      [620, 0.9, 0.55, 0.13],
      [1300, 1.1, 0.20, 0.19],
      [4800, 0.5, 0.025, 0.05],
    ];
    for (const [f, q, g, lfoFreq] of bands) {
      const s = this.makeSrc(ctx, true);
      const a = ctx.createGain();
      a.gain.value = g;
      const o = ctx.createOscillator();
      o.frequency.value = lfoFreq;
      const m = ctx.createGain();
      m.gain.value = g * 0.32;
      o.connect(m).connect(a.gain);
      s.connect(this.makeFilt(ctx, 'bandpass', f, q)).connect(a).connect(this.crowd);
      s.start(0, Math.random() * 3);
      o.start();
    }
  }

  /**
   * Schedule complete choreographed pitch audio synchronized to relDelay & flightDuration!
   */
  schedulePitch(params: {
    relDelaySec: number;
    flightDurSec: number;
    kmh: number;
    rpm: number;
    seamsPerRev: number;
  }): void {
    if (!this.enabled) return;
    const ctx = this.ensureInit();
    if (!ctx || !this.out || !this.rev || !this.crowd) return;

    this.stopPitch();

    const now = ctx.currentTime;
    const rel = now + params.relDelaySec;
    const hit = rel + params.flightDurSec;
    const mph = params.kmh / 1.609344;
    const v = clamp01((mph - 65) / 37);

    // Crowd quietens slightly before release, swells gently on catcher's mitt pop
    const cg = this.crowd.gain;
    cg.cancelScheduledValues(now);
    cg.setTargetAtTime(0.014, now, 0.12);
    cg.setTargetAtTime(0.085, hit + 0.08, 0.14);
    cg.setTargetAtTime(0.032, hit + 1.1, 0.7);

    // 1. Release air-whoosh + RPM seam AM modulation!
    const s = this.makeSrc(ctx, true);
    const bp = this.makeFilt(ctx, 'bandpass', 1900, 1.3);
    const am = ctx.createGain();
    am.gain.value = 0.58;
    const env = ctx.createGain();

    const lfo = ctx.createOscillator();
    lfo.type = 'triangle';
    lfo.frequency.value = Math.max(25, (params.rpm / 60) * params.seamsPerRev);
    const depth = ctx.createGain();
    depth.gain.value = 0.15 + 0.28 * clamp01(params.rpm / 3000);
    lfo.connect(depth).connect(am.gain);

    bp.frequency.setValueAtTime(2500 + 2400 * v, rel);
    bp.frequency.exponentialRampToValueAtTime(760, hit);

    env.gain.setValueAtTime(0.0001, Math.max(now, rel - 0.03));
    env.gain.exponentialRampToValueAtTime(0.28 + 0.26 * v, rel + 0.025);
    env.gain.exponentialRampToValueAtTime(0.045, Math.min(hit, rel + 0.24));
    env.gain.exponentialRampToValueAtTime(0.0001, hit + 0.01);

    s.connect(bp).connect(am).connect(env);
    env.connect(this.out);
    env.connect(this.rev);
    s.start(Math.max(now, rel - 0.03));
    s.stop(hit + 0.03);
    lfo.start(Math.max(now, rel - 0.03));
    lfo.stop(hit + 0.03);
    this.live.push(s, lfo);

    // 2. Multi-layer Leather Catcher's Mitt Slam + Stadium Reverb
    const bus = ctx.createGain();
    bus.gain.value = 0.58 + 0.45 * v;
    bus.connect(this.out);
    bus.connect(this.rev);

    const layers: Array<[BiquadFilterType, number, number, number, number]> = [
      ['highpass', 2400, 0.7, 0.85, 0.014],
      ['bandpass', 950, 1.6, 1.25, 0.045],
      ['bandpass', 380, 2.2, 1.15, 0.08],
    ];
    for (const [type, f, q, amp, dec] of layers) {
      const n = this.makeSrc(ctx, false);
      const e = ctx.createGain();
      e.gain.setValueAtTime(amp, hit);
      e.gain.exponentialRampToValueAtTime(0.0001, hit + dec * 5);
      n.connect(this.makeFilt(ctx, type, f, q)).connect(e).connect(bus);
      n.start(hit, Math.random() * 2.5);
      n.stop(hit + dec * 5 + 0.02);
      this.live.push(n);
    }

    const thump = ctx.createOscillator();
    const thumpEnv = ctx.createGain();
    thump.frequency.setValueAtTime(178, hit);
    thump.frequency.exponentialRampToValueAtTime(56, hit + 0.09);
    thumpEnv.gain.setValueAtTime(0.85, hit);
    thumpEnv.gain.exponentialRampToValueAtTime(0.0001, hit + 0.21);
    thump.connect(thumpEnv).connect(bus);
    thump.start(hit);
    thump.stop(hit + 0.22);
    this.live.push(thump);
  }

  /** Call from a user gesture so later, unattended sounds are allowed to play. */
  unlock(): void {
    if (this.enabled) this.ensureInit(false);
  }

  /** Leather pop of a single catch: dry, close and quiet. No stadium around it. */
  playCatch(kmh: number): void {
    // never queue on a suspended context: the pops would all fire together once it resumes
    const ctx = this.ctx;
    if (!this.enabled || !ctx || !this.out || ctx.state !== 'running') return;
    const hit = ctx.currentTime + 0.005;
    const v = clamp01((kmh / 1.609344 - 65) / 37);
    const bus = ctx.createGain();
    bus.gain.value = 0.26 + 0.16 * v;
    bus.connect(this.out);
    const layers: Array<[BiquadFilterType, number, number, number, number]> = [
      ['highpass', 2400, 0.7, 0.45, 0.011],
      ['bandpass', 950, 1.6, 1.2, 0.038],
      ['bandpass', 380, 2.2, 1.1, 0.07],
    ];
    for (const [type, f, q, amp, dec] of layers) {
      const n = this.makeSrc(ctx);
      const e = ctx.createGain();
      e.gain.setValueAtTime(amp, hit);
      e.gain.exponentialRampToValueAtTime(0.0001, hit + dec * 5);
      n.connect(this.makeFilt(ctx, type, f, q)).connect(e).connect(bus);
      n.start(hit, Math.random() * 2.5);
      n.stop(hit + dec * 5 + 0.02);
    }
    const thump = ctx.createOscillator();
    const env = ctx.createGain();
    thump.frequency.setValueAtTime(170, hit);
    thump.frequency.exponentialRampToValueAtTime(58, hit + 0.08);
    env.gain.setValueAtTime(0.7, hit);
    env.gain.exponentialRampToValueAtTime(0.0001, hit + 0.17);
    thump.connect(env).connect(bus);
    thump.start(hit);
    thump.stop(hit + 0.18);
  }

  /** The bat through the air: a band of noise that swells and falls with the speed of the barrel. */
  playSwingWhoosh(): void {
    const ctx = this.ctx;
    if (!this.enabled || !ctx || !this.out || ctx.state !== 'running') return;
    const t = ctx.currentTime + 0.005;
    const n = this.makeSrc(ctx);
    const bp = this.makeFilt(ctx, 'bandpass', 420, 1.1);
    bp.frequency.setValueAtTime(420, t);
    bp.frequency.exponentialRampToValueAtTime(1500, t + 0.12);
    bp.frequency.exponentialRampToValueAtTime(360, t + 0.3);
    const e = ctx.createGain();
    e.gain.setValueAtTime(0.0001, t);
    e.gain.exponentialRampToValueAtTime(0.42, t + 0.12);
    e.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
    n.connect(bp).connect(e).connect(this.out);
    n.start(t, Math.random() * 2.5);
    n.stop(t + 0.34);
  }

  /** Wood on leather: a hard click and the ring of the barrel; off the sweet spot it is duller and stings. */
  playBatCrack(exitKmh: number, isSweetSpot: boolean): void {
    const ctx = this.ctx;
    if (!this.enabled || !ctx || !this.out || !this.rev || ctx.state !== 'running') return;
    const hit = ctx.currentTime + 0.003;
    const v = clamp01((exitKmh - 85) / 80);
    const bus = ctx.createGain();
    bus.gain.value = 0.3 + 0.34 * v;
    bus.connect(this.out);
    // a clean one echoes round the park
    const echo = ctx.createGain();
    echo.gain.value = isSweetSpot ? 0.6 : 0.2;
    bus.connect(echo).connect(this.rev);

    const layers: Array<[BiquadFilterType, number, number, number, number]> = isSweetSpot
      ? [['highpass', 3200, 0.7, 1, 0.006], ['bandpass', 1750, 2.4, 1.6, 0.02], ['bandpass', 820, 2, 0.9, 0.03]]
      : [['highpass', 2600, 0.7, 0.5, 0.005], ['bandpass', 1050, 1.8, 1.3, 0.018], ['bandpass', 430, 2, 1.1, 0.04]];
    for (const [type, f, q, amp, dec] of layers) {
      const n = this.makeSrc(ctx);
      const e = ctx.createGain();
      e.gain.setValueAtTime(amp, hit);
      e.gain.exponentialRampToValueAtTime(0.0001, hit + dec * 5);
      n.connect(this.makeFilt(ctx, type, f, q)).connect(e).connect(bus);
      n.start(hit, Math.random() * 2.5);
      n.stop(hit + dec * 5 + 0.02);
    }
    // the bending of the bat: absent at the sweet spot but for one clear note
    const modes: Array<[number, number, number]> = isSweetSpot
      ? [[1180, 0.5, 0.07], [2350, 0.22, 0.035]]
      : [[185, 0.6, 0.13], [610, 0.4, 0.07]];
    for (const [f, amp, dec] of modes) {
      const o = ctx.createOscillator();
      const e = ctx.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(f, hit);
      o.frequency.exponentialRampToValueAtTime(f * 0.94, hit + dec);
      e.gain.setValueAtTime(amp, hit);
      e.gain.exponentialRampToValueAtTime(0.0001, hit + dec);
      o.connect(e).connect(bus);
      o.start(hit);
      o.stop(hit + dec + 0.01);
    }
  }

  stopPitch(): void {
    for (const n of this.live) {
      try {
        n.stop();
      } catch {
        // already stopped
      }
    }
    this.live = [];
  }
}

export const stadiumAudio = new StadiumPitchAudio();
