/**
 * Procedural Web Audio synthesizer for catcher's mitt pop & subtle tactile ticks.
 * Zero external audio assets needed, low latency on mobile browsers.
 */
let audioCtx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    audioCtx = new Ctor();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

/**
 * Play a velocity-scaled leather catcher's mitt pop!
 */
export function playMittPop(kmh: number): void {
  const ctx = getCtx();
  if (!ctx) return;

  const now = ctx.currentTime;
  const intensity = Math.max(0.35, Math.min(1.0, (kmh - 95) / 65));

  // 1. Low leather thump
  const osc = ctx.createOscillator();
  const oscGain = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(165 + intensity * 75, now);
  osc.frequency.exponentialRampToValueAtTime(42, now + 0.085);
  oscGain.gain.setValueAtTime(0.35 * intensity, now);
  oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
  osc.connect(oscGain);
  oscGain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.1);

  // 2. Crisp leather snap (filtered noise burst)
  const bufferSize = Math.floor(ctx.sampleRate * 0.055);
  const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < bufferSize; i++) {
    const env = Math.exp(-i / (bufferSize * 0.22));
    data[i] = (Math.random() * 2 - 1) * env;
  }
  const noise = ctx.createBufferSource();
  noise.buffer = buffer;

  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(1200 + intensity * 1400, now);
  filter.Q.setValueAtTime(1.1, now);

  const noiseGain = ctx.createGain();
  noiseGain.gain.setValueAtTime(0.28 * intensity, now);
  noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);

  noise.connect(filter);
  filter.connect(noiseGain);
  noiseGain.connect(ctx.destination);
  noise.start(now);
}

/**
 * Subtle tactile tick when entering optimal grip sweet spot.
 */
export function playSweetSpotTick(): void {
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try {
      navigator.vibrate(10);
    } catch {
      // ignore iOS/unsupported
    }
  }
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(880, now);
  osc.frequency.exponentialRampToValueAtTime(1320, now + 0.03);
  gain.gain.setValueAtTime(0.045, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.035);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.04);
}
