/**
 * 100% procedural ballpark WebAudio engine (zero audio files, zero network):
 * - Procedural 2.4 s stadium convolution reverb (early wall reflections + air absorption)
 * - Night-game crowd bed that ducks for the delivery and swells, gasps or erupts with the play
 * - RPM & seam-count AM-modulated pitch whoosh: four-seamers hiss, breaking balls hum
 * - Multi-layer leather catcher's mitt slam, dry in the studio and booming in the ballpark (「バシィッ!!」)
 * - Tiered bat crack (crush / clean / weak / foul tick), home-run fanfare, field SFX and quiet UI ticks
 *
 * Every method is a silent no-op without WebAudio (tests, old browsers), while muted, or before the context has been
 * unlocked by a gesture: nothing is ever queued on a suspended context to burst out later.
 */
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

export type CrowdMood = 'homerun' | 'hit' | 'whiff' | 'strike' | 'foul' | 'out';
export type SwingSound = 'power' | 'meet';
export type UiTickKind = 'pitch' | 'toggle' | 'menu' | 'throw';
/** Outcomes the bat crack understands: the simulation's own ids and the broadcast's longer names. */
export type CrackOutcome =
  | 'hr' | 'homerun' | 'triple' | 'double' | 'single' | 'foul' | 'groundout' | 'flyout' | 'lineout'
  | 'whiff' | 'called_strike' | 'ball';
export type CrackTier = 'crush' | 'clean' | 'weak' | 'tick';

/** Level of the crowd bed at rest. */
const CROWD_BED = 0.034;

/** How the bat sounds for a contact: decided by the outcome first, then by where and how hard the ball was met. */
export function batCrackTier(exitKmh: number, isSweetSpot: boolean, outcome?: CrackOutcome | null): CrackTier {
  if (outcome === 'hr' || outcome === 'homerun') return 'crush';
  if (outcome === 'foul') return 'tick';
  if (isSweetSpot && exitKmh >= 150) return 'crush';
  if (outcome === 'single' || outcome === 'double' || outcome === 'triple' || isSweetSpot) return 'clean';
  return 'weak';
}

/** Seam pulses per revolution of the ball the whoosh is modulated with. */
export const seamsPerRevOf = (seam: string): number => (seam === 'two' ? 2 : 4);

type Layer = [BiquadFilterType, number, number, number, number];

export class StadiumPitchAudio {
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
      let ctx: AudioContext;
      try {
        ctx = new Ctor({ latencyHint: 'interactive' });
      } catch {
        return null;
      }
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
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
          if (document.hidden) ctx.suspend().catch(() => {});
          else ctx.resume().catch(() => {});
        });
      }

      const rev = ctx.createConvolver();
      rev.buffer = this.makeStadiumIR(ctx);
      const wet = ctx.createGain();
      wet.gain.value = 0.42;
      rev.connect(wet).connect(out);
      this.rev = rev;

      const crowd = ctx.createGain();
      crowd.gain.value = this.crowdOn ? CROWD_BED : 0;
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

  /** The context, only when it can sound right now. */
  private running(): AudioContext | null {
    const ctx = this.ctx;
    if (!this.enabled || !ctx || !this.out || !this.rev || ctx.state !== 'running') return null;
    return ctx;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    // muted at the very end of the chain: reverb tails and already scheduled swells fall silent too
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(enabled ? 1 : 0, this.ctx.currentTime, 0.015);
    if (!enabled) this.stopPitch();
    else if (this.ctx && this.crowdOn && !this.ambientStarted) {
      this.ambientStarted = true;
      this.startAmbience();
    }
  }

  /** The night-game crowd: on in the ballpark (弾道, 投げる, 打つ), off in the quiet studio of 手元. */
  setCrowd(on: boolean): void {
    this.crowdOn = on;
    if (!this.crowd || !this.ctx) return;
    if (on && this.enabled && !this.ambientStarted) {
      this.ambientStarted = true;
      this.startAmbience();
    }
    this.rampCrowd([[on ? CROWD_BED : 0, 0, 0.15]]);
  }

  /** The crowd hushes for the delivery and comes back once the pitch is over. */
  duckCrowd(holdSec = 1.6): void {
    if (!this.crowdOn || !this.running()) return;
    this.rampCrowd([[CROWD_BED * 0.45, 0, 0.12], [CROWD_BED, Math.max(0.2, holdSec), 0.5]]);
  }

  /** Glides the crowd bed through [level, seconds from now, time constant] from wherever it is now. */
  private rampCrowd(points: Array<[number, number, number]>): void {
    if (!this.crowd || !this.ctx) return;
    const g = this.crowd.gain;
    const now = this.ctx.currentTime;
    const hold = (g as AudioParam & { cancelAndHoldAtTime?: (t: number) => AudioParam }).cancelAndHoldAtTime;
    if (typeof hold === 'function') hold.call(g, now);
    else {
      const v = g.value;
      g.cancelScheduledValues(now);
      g.setValueAtTime(v, now);
    }
    for (const [level, at, tau] of points) g.setTargetAtTime(level, now + at, tau);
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

  /** A bus into the mix, with `wet` of it sent on into the stadium. */
  private bus(ctx: AudioContext, gain: number, wet = 0): GainNode {
    const b = ctx.createGain();
    b.gain.value = gain;
    b.connect(this.out!);
    if (wet > 0) {
      const w = ctx.createGain();
      w.gain.value = wet;
      b.connect(w).connect(this.rev!);
    }
    return b;
  }

  /** Bursts of filtered noise, each [type, Hz, Q, amplitude, decay τ]: the stuff of every crack, pop and thud. */
  private noiseLayers(ctx: AudioContext, at: number, layers: Layer[], to: AudioNode, track = false): void {
    for (const [type, f, q, amp, dec] of layers) {
      const n = this.makeSrc(ctx);
      const e = ctx.createGain();
      e.gain.setValueAtTime(amp, at);
      e.gain.exponentialRampToValueAtTime(0.0001, at + dec * 5);
      n.connect(this.makeFilt(ctx, type, f, q)).connect(e).connect(to);
      n.start(at, Math.random() * 2.5);
      n.stop(at + dec * 5 + 0.02);
      if (track) this.live.push(n);
    }
  }

  /** A tone that falls from `f0` to `f1`: thumps, rings and blips. */
  private tone(
    ctx: AudioContext, at: number, type: OscillatorType, f0: number, f1: number, amp: number, dur: number, to: AudioNode,
    attack = 0,
  ): void {
    const o = ctx.createOscillator();
    const e = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, at);
    o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), at + dur);
    if (attack > 0) {
      e.gain.setValueAtTime(0.0001, at);
      e.gain.exponentialRampToValueAtTime(amp, at + attack);
    } else e.gain.setValueAtTime(amp, at);
    e.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    o.connect(e).connect(to);
    o.start(at);
    o.stop(at + dur + 0.01);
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
    this.rampCrowd([[0.014, 0, 0.12], [0.085, hit + 0.08 - now, 0.14], [CROWD_BED, hit + 1.1 - now, 0.7]]);

    // 1. Release air-whoosh + RPM seam AM modulation!
    this.whoosh(ctx, rel, hit, params.kmh, params.rpm, params.seamsPerRev);

    // 2. Multi-layer Leather Catcher's Mitt Slam + Stadium Reverb
    const bus = ctx.createGain();
    bus.gain.value = 0.58 + 0.45 * v;
    bus.connect(this.out);
    bus.connect(this.rev);
    this.noiseLayers(ctx, hit, [
      ['highpass', 2400, 0.7, 0.85, 0.014],
      ['bandpass', 950, 1.6, 1.25, 0.045],
      ['bandpass', 380, 2.2, 1.15, 0.08],
    ], bus, true);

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

  /**
   * The ball cutting the air from `rel` to `hit`: a band of noise pulsed at the rate the seams go round. A hard
   * four-seamer hisses high and bright; a slower, tighter-spinning breaking ball hums lower and longer.
   */
  private whoosh(ctx: AudioContext, rel: number, hit: number, kmh: number, rpm: number, seamsPerRev: number): void {
    const now = ctx.currentTime;
    const v = clamp01((kmh / 1.609344 - 65) / 37);
    const seamHz = Math.max(25, (rpm / 60) * Math.max(1, seamsPerRev));
    const from = Math.max(now, rel - 0.03);
    const end = Math.max(hit, rel + 0.08);

    const s = this.makeSrc(ctx, true);
    const bp = this.makeFilt(ctx, 'bandpass', 1900, 1.3);
    const am = ctx.createGain();
    am.gain.value = 0.58;
    const env = ctx.createGain();
    const lfo = ctx.createOscillator();
    lfo.type = 'triangle';
    lfo.frequency.value = seamHz;
    const depth = ctx.createGain();
    depth.gain.value = 0.15 + 0.28 * clamp01(rpm / 3000);
    lfo.connect(depth).connect(am.gain);

    bp.frequency.setValueAtTime(2500 + 2400 * v, rel);
    bp.frequency.exponentialRampToValueAtTime(760, end);
    env.gain.setValueAtTime(0.0001, from);
    env.gain.exponentialRampToValueAtTime(0.28 + 0.26 * v, rel + 0.025);
    env.gain.exponentialRampToValueAtTime(0.045, Math.min(end, rel + 0.24));
    env.gain.exponentialRampToValueAtTime(0.0001, end + 0.01);
    s.connect(bp).connect(am).connect(env);
    env.connect(this.out!);
    env.connect(this.rev!);
    s.start(from);
    s.stop(end + 0.03);
    lfo.start(from);
    lfo.stop(end + 0.03);
    this.live.push(s, lfo);

    // the hum of a breaking ball: a narrow resonance at the seam rate, louder the slower and spinnier the pitch
    const hum = clamp01(1 - 1.25 * v) * clamp01((rpm - 1500) / 1500);
    if (hum > 0.04) {
      const h = this.makeSrc(ctx, true);
      const res = this.makeFilt(ctx, 'bandpass', Math.min(900, seamHz * 2), 9);
      const he = ctx.createGain();
      he.gain.setValueAtTime(0.0001, from);
      he.gain.exponentialRampToValueAtTime(0.55 * hum, rel + 0.06);
      he.gain.exponentialRampToValueAtTime(0.0001, end + 0.01);
      h.connect(res).connect(he).connect(this.out!);
      h.start(from, Math.random() * 2.5);
      h.stop(end + 0.03);
      this.live.push(h);
    }
  }

  /** The pitch leaving the hand right now in the ballpark, for a flight of `flightSec`. */
  playPitchWhoosh(kmh: number, rpm: number, seamsPerRev: number, flightSec: number): void {
    const ctx = this.running();
    if (!ctx) return;
    this.stopPitch();
    const rel = ctx.currentTime + 0.005;
    this.whoosh(ctx, rel, rel + Math.max(0.12, flightSec), kmh, rpm, seamsPerRev);
  }

  /** Call from a user gesture so later, unattended sounds are allowed to play. */
  unlock(): void {
    if (this.enabled) this.ensureInit(this.crowdOn);
  }

  /**
   * Leather pop of a single catch. In the studio (手元): dry, close and quiet. In the ballpark (`stadium`): the
   * catcher's mitt slams 「バシィッ!!」 deep and loud round the stands, harder the faster the pitch.
   */
  playCatch(kmh: number, stadium = false): void {
    // never queue on a suspended context: the pops would all fire together once it resumes
    const ctx = this.running();
    if (!ctx) return;
    const hit = ctx.currentTime + 0.005;
    const v = clamp01((kmh / 1.609344 - 65) / 37);
    if (!stadium) {
      const bus = this.bus(ctx, 0.26 + 0.16 * v);
      this.noiseLayers(ctx, hit, [
        ['highpass', 2400, 0.7, 0.45, 0.011],
        ['bandpass', 950, 1.6, 1.2, 0.038],
        ['bandpass', 380, 2.2, 1.1, 0.07],
      ], bus);
      this.tone(ctx, hit, 'sine', 170, 58, 0.7, 0.17, bus);
      return;
    }
    const bus = this.bus(ctx, 0.62 + 0.5 * v, 0.5 + 0.25 * v);
    this.noiseLayers(ctx, hit, [
      // バ: the crack of the leather
      ['highpass', 2800, 0.7, 1.05, 0.012],
      ['bandpass', 1150, 1.5, 1.4, 0.04],
      // the pocket and the catcher's chest
      ['bandpass', 420, 2, 1.3, 0.085],
      ['lowpass', 220, 0.9, 0.9, 0.11],
    ], bus);
    // シィッ: the air squeezed out of the pocket
    this.noiseLayers(ctx, hit + 0.012, [['bandpass', 5200, 1.2, 0.32 + 0.2 * v, 0.03]], bus);
    this.tone(ctx, hit, 'sine', 190 + 40 * v, 46, 1, 0.24, bus);
    this.tone(ctx, hit, 'triangle', 92, 40, 0.55, 0.3, bus);
  }

  /** The bat through the air: 強振 is a deep, full cut; ミート a quicker, tighter one. */
  playSwingWhoosh(style: SwingSound = 'power'): void {
    const ctx = this.running();
    if (!ctx) return;
    const t = ctx.currentTime + 0.005;
    const power = style === 'power';
    const [f0, fPeak, f1, peakAt, len, amp] = power
      ? [300, 1150, 260, 0.15, 0.4, 0.52]
      : [520, 2000, 480, 0.09, 0.25, 0.36];
    const n = this.makeSrc(ctx);
    const bp = this.makeFilt(ctx, 'bandpass', f0, power ? 0.9 : 1.4);
    bp.frequency.setValueAtTime(f0, t);
    bp.frequency.exponentialRampToValueAtTime(fPeak, t + peakAt);
    bp.frequency.exponentialRampToValueAtTime(f1, t + len - 0.02);
    const e = ctx.createGain();
    e.gain.setValueAtTime(0.0001, t);
    e.gain.exponentialRampToValueAtTime(amp, t + peakAt);
    e.gain.exponentialRampToValueAtTime(0.0001, t + len);
    n.connect(bp).connect(e).connect(this.out!);
    n.start(t, Math.random() * 2.5);
    n.stop(t + len + 0.02);
    // the weight of a full swing: a low push of air under the cut
    if (power) this.tone(ctx, t + 0.04, 'sine', 95, 55, 0.22, 0.24, this.out!, 0.09);
  }

  /**
   * Wood on leather, by contact and outcome:
   * - crush (home run / sweet spot hard): explosive maple crack, bright snap, crystalline ring, low thump, big echo
   * - clean (hits, sweet spot): the crisp, satisfying crack
   * - weak (jammed, topped, under): a dull thud with the barrel buzzing
   * - tick (foul): a sharp, brief tick off the edge of the bat
   */
  playBatCrack(exitKmh: number, isSweetSpot: boolean, outcome?: CrackOutcome | null): void {
    const ctx = this.running();
    if (!ctx) return;
    const hit = ctx.currentTime + 0.003;
    const v = clamp01((exitKmh - 85) / 80);
    const tier = batCrackTier(exitKmh, isSweetSpot, outcome);

    if (tier === 'tick') {
      const bus = this.bus(ctx, 0.3 + 0.2 * v, 0.18);
      this.noiseLayers(ctx, hit, [['highpass', 3600, 0.8, 0.9, 0.004], ['bandpass', 1900, 2.6, 0.9, 0.009]], bus);
      this.tone(ctx, hit, 'triangle', 1650, 1500, 0.18, 0.035, bus);
      return;
    }
    if (tier === 'weak') {
      const bus = this.bus(ctx, 0.32 + 0.26 * v, 0.2);
      this.noiseLayers(ctx, hit, [
        ['highpass', 2400, 0.7, 0.38, 0.005],
        ['bandpass', 900, 1.6, 1.2, 0.02],
        ['bandpass', 400, 2, 1.25, 0.045],
      ], bus);
      // the barrel buzzing in the hands
      this.tone(ctx, hit, 'triangle', 175, 160, 0.55, 0.16, bus);
      this.tone(ctx, hit, 'sawtooth', 590, 540, 0.12, 0.1, bus);
      return;
    }
    if (tier === 'clean') {
      const bus = this.bus(ctx, 0.42 + 0.34 * v, 0.45);
      this.noiseLayers(ctx, hit, [
        ['highpass', 3200, 0.7, 1, 0.006],
        ['bandpass', 1750, 2.4, 1.6, 0.02],
        ['bandpass', 820, 2, 0.9, 0.03],
      ], bus);
      this.tone(ctx, hit, 'triangle', 1180, 1110, 0.45, 0.07, bus);
      this.tone(ctx, hit, 'triangle', 2350, 2210, 0.2, 0.035, bus);
      return;
    }
    // crush
    const bus = this.bus(ctx, 0.62 + 0.3 * v, 0.85);
    this.noiseLayers(ctx, hit, [
      ['highpass', 4200, 0.7, 1.25, 0.005],
      ['highpass', 2800, 0.8, 1.1, 0.008],
      ['bandpass', 1650, 2.2, 1.9, 0.024],
      ['bandpass', 760, 1.8, 1.1, 0.035],
    ], bus);
    // the sweet spot rings like glass
    this.tone(ctx, hit, 'sine', 1240, 1200, 0.42, 0.22, bus);
    this.tone(ctx, hit, 'sine', 2480, 2430, 0.22, 0.14, bus);
    this.tone(ctx, hit, 'sine', 3720, 3680, 0.1, 0.08, bus);
    // the punch in the chest
    this.tone(ctx, hit, 'sine', 140, 48, 0.95, 0.2, bus);
  }

  /** A short, warm brass-and-organ salute for a home run, `delaySec` after the crack. Original, two seconds at most. */
  playHomeRunFanfare(delaySec = 0.35): void {
    const ctx = this.running();
    if (!ctx) return;
    const t0 = ctx.currentTime + Math.max(0, delaySec);
    const bus = this.bus(ctx, 0.17, 0.6);
    const lp = this.makeFilt(ctx, 'lowpass', 2600, 0.8);
    lp.connect(bus);
    const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
    // [start (s), length (s), notes (MIDI)]: a quick rising pickup, a IV, then a held, swelling I
    const hits: Array<[number, number, number[]]> = [
      [0, 0.11, [67, 72]],
      [0.13, 0.11, [67, 72]],
      [0.26, 0.11, [69, 74]],
      [0.4, 0.22, [65, 69, 72, 77]],
      [0.66, 0.62, [64, 67, 72, 76, 79]],
    ];
    for (const [at, len, notes] of hits) {
      const t = t0 + at;
      for (const m of notes) {
        for (const [type, detune, amp] of [['sawtooth', -6, 0.16], ['sawtooth', 6, 0.16], ['triangle', 0, 0.22]] as const) {
          const o = ctx.createOscillator();
          o.type = type;
          o.frequency.value = type === 'triangle' ? hz(m) / 2 : hz(m);
          o.detune.value = detune;
          const e = ctx.createGain();
          e.gain.setValueAtTime(0.0001, t);
          e.gain.exponentialRampToValueAtTime(amp, t + 0.025);
          e.gain.setValueAtTime(amp, t + len * 0.7);
          e.gain.exponentialRampToValueAtTime(0.0001, t + len + 0.12);
          o.connect(e).connect(lp);
          o.start(t);
          o.stop(t + len + 0.15);
        }
      }
    }
    // the brass opens up on the last chord
    lp.frequency.setValueAtTime(2600, t0);
    lp.frequency.setValueAtTime(1800, t0 + 0.66);
    lp.frequency.exponentialRampToValueAtTime(4200, t0 + 0.9);
  }

  /**
   * The stands react: a roaring explosion for a home run, an excited cheer for a hit, an 「おぉっ！」 for a whiff or a
   * strike, a tense gasp for a foul and a groan for an out.
   */
  swellCrowd(mood: CrowdMood): void {
    const ctx = this.running();
    if (!ctx) return;
    const t = ctx.currentTime + 0.01;
    const roar = (dur: number, peak: number, bright: number, wave: boolean) => {
      const bus = this.bus(ctx, 1, 0.35);
      const bands: Array<[number, number, number]> = [[320, 0.7, 1], [700, 0.9, 0.85], [1500, 1, 0.55 * bright], [3400, 0.8, 0.22 * bright]];
      for (const [f, q, g] of bands) {
        const s = this.makeSrc(ctx, true);
        const e = ctx.createGain();
        e.gain.setValueAtTime(0.0001, t);
        e.gain.exponentialRampToValueAtTime(peak * g, t + Math.min(0.35, dur * 0.12));
        e.gain.setTargetAtTime(peak * g * 0.7, t + dur * 0.3, dur * 0.2);
        e.gain.setTargetAtTime(0.0001, t + dur * 0.6, dur * 0.16);
        s.connect(this.makeFilt(ctx, 'bandpass', f, q)).connect(e).connect(bus);
        s.start(t, Math.random() * 3);
        s.stop(t + dur + 0.6);
      }
      if (wave) {
        // the high cheering wave over the roar: voices rising and falling in turn
        const s = this.makeSrc(ctx, true);
        const bp = this.makeFilt(ctx, 'bandpass', 2300, 1.4);
        const am = ctx.createGain();
        am.gain.value = 0.6;
        const lfo = ctx.createOscillator();
        lfo.frequency.value = 5.5;
        const d = ctx.createGain();
        d.gain.value = 0.4;
        lfo.connect(d).connect(am.gain);
        const e = ctx.createGain();
        e.gain.setValueAtTime(0.0001, t);
        e.gain.exponentialRampToValueAtTime(peak * 0.45, t + 0.5);
        e.gain.setTargetAtTime(0.0001, t + dur * 0.55, dur * 0.15);
        bp.frequency.setValueAtTime(1900, t);
        bp.frequency.exponentialRampToValueAtTime(2800, t + 0.8);
        s.connect(bp).connect(am).connect(e).connect(bus);
        s.start(t, Math.random() * 3);
        s.stop(t + dur + 0.4);
        lfo.start(t);
        lfo.stop(t + dur + 0.4);
      }
    };
    /** A crowd vowel: noise through two formants gliding from [f1, f2] to [g1, g2]. */
    const voice = (dur: number, peak: number, from: [number, number], to: [number, number], attack: number) => {
      const bus = this.bus(ctx, 1, 0.4);
      from.forEach((f, i) => {
        const s = this.makeSrc(ctx);
        const bp = this.makeFilt(ctx, 'bandpass', f, 4);
        bp.frequency.setValueAtTime(f, t);
        bp.frequency.exponentialRampToValueAtTime(to[i], t + dur * 0.8);
        const e = ctx.createGain();
        e.gain.setValueAtTime(0.0001, t);
        e.gain.exponentialRampToValueAtTime(peak * (i === 0 ? 1 : 0.6), t + attack);
        e.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        s.connect(bp).connect(e).connect(bus);
        s.start(t, Math.random() * 3);
        s.stop(t + dur + 0.02);
      });
    };
    switch (mood) {
      case 'homerun':
        roar(3.5, 0.55, 1, true);
        if (this.crowdOn) this.rampCrowd([[CROWD_BED * 2.6, 0, 0.2], [CROWD_BED, 3.2, 0.9]]);
        break;
      case 'hit':
        roar(2, 0.32, 0.8, false);
        if (this.crowdOn) this.rampCrowd([[CROWD_BED * 1.8, 0, 0.15], [CROWD_BED, 1.8, 0.6]]);
        break;
      case 'whiff':
      case 'strike':
        // おぉっ！
        voice(0.75, mood === 'whiff' ? 0.5 : 0.4, [420, 780], [520, 900], 0.06);
        break;
      case 'foul':
        // a tense gasp: ah, rising
        voice(0.6, 0.22, [650, 1100], [780, 1250], 0.05);
        break;
      case 'out':
        // the groan: oh, sinking
        voice(0.95, 0.26, [560, 950], [360, 720], 0.1);
        break;
    }
  }

  /** A ball meeting turf or dirt; `energy` 0..1 is how hard it came down. */
  playBounce(energy = 0.6): void {
    const ctx = this.running();
    if (!ctx) return;
    const e = clamp01(energy);
    const t = ctx.currentTime + 0.004;
    const bus = this.bus(ctx, 0.18 + 0.32 * e, 0.25);
    this.noiseLayers(ctx, t, [['lowpass', 900, 0.8, 0.9, 0.012], ['bandpass', 2200, 1.2, 0.25, 0.006]], bus);
    this.tone(ctx, t, 'sine', 130 + 50 * e, 62, 0.8, 0.09, bus);
  }

  /** The ball into the padded outfield wall: a deep, soft thump that carries round the stands. */
  playFenceHit(): void {
    const ctx = this.running();
    if (!ctx) return;
    const t = ctx.currentTime + 0.004;
    const bus = this.bus(ctx, 0.5, 0.6);
    this.noiseLayers(ctx, t, [['lowpass', 320, 0.9, 1.2, 0.04], ['bandpass', 750, 1.4, 0.4, 0.02]], bus);
    this.tone(ctx, t, 'sine', 95, 38, 1, 0.32, bus);
  }

  /** A fielder's throw across the infield: a quick, crisp zip. */
  playThrowWhoosh(): void {
    const ctx = this.running();
    if (!ctx) return;
    const t = ctx.currentTime + 0.004;
    const n = this.makeSrc(ctx);
    const bp = this.makeFilt(ctx, 'bandpass', 1300, 1.6);
    bp.frequency.setValueAtTime(1300, t);
    bp.frequency.exponentialRampToValueAtTime(3200, t + 0.06);
    bp.frequency.exponentialRampToValueAtTime(1500, t + 0.16);
    const e = ctx.createGain();
    e.gain.setValueAtTime(0.0001, t);
    e.gain.exponentialRampToValueAtTime(0.2, t + 0.05);
    e.gain.exponentialRampToValueAtTime(0.0001, t + 0.17);
    n.connect(bp).connect(e).connect(this.out!);
    n.start(t, Math.random() * 2.5);
    n.stop(t + 0.19);
  }

  /** Quiet, tactile feedback for a control: never loud, never long. */
  playUiTick(kind: UiTickKind): void {
    const ctx = this.running();
    if (!ctx) return;
    const t = ctx.currentTime + 0.002;
    const out = this.out!;
    switch (kind) {
      case 'pitch':
        this.tone(ctx, t, 'sine', 1320, 1480, 0.05, 0.04, out, 0.003);
        break;
      case 'toggle':
        this.tone(ctx, t, 'sine', 990, 1180, 0.045, 0.035, out, 0.003);
        break;
      case 'menu':
        this.tone(ctx, t, 'sine', 660, 700, 0.04, 0.05, out, 0.004);
        this.tone(ctx, t + 0.045, 'sine', 880, 920, 0.035, 0.05, out, 0.004);
        break;
      case 'throw':
        this.tone(ctx, t, 'triangle', 520, 780, 0.06, 0.07, out, 0.004);
        break;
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
