import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { batCrackTier, seamsPerRevOf, StadiumPitchAudio, type CrowdMood, type UiTickKind } from './pitchAudio';

/** Every new method, called with what the ballpark calls it with. */
const everything = (a: StadiumPitchAudio) => {
  a.playPitchWhoosh(152, 2400, 4, 0.42);
  a.playPitchWhoosh(118, 2700, 2, 0.6);
  a.playCatch(150);
  a.playCatch(150, true);
  a.playSwingWhoosh();
  a.playSwingWhoosh('power');
  a.playSwingWhoosh('meet');
  a.playBatCrack(170, true, 'hr');
  a.playBatCrack(155, true);
  a.playBatCrack(140, false, 'single');
  a.playBatCrack(120, false, 'groundout');
  a.playBatCrack(130, false, 'foul');
  a.playHomeRunFanfare();
  a.playBounce();
  a.playBounce(1);
  a.playFenceHit();
  a.playThrowWhoosh();
  for (const k of ['pitch', 'toggle', 'menu', 'throw'] as UiTickKind[]) a.playUiTick(k);
  for (const m of ['homerun', 'hit', 'whiff', 'strike', 'foul', 'out'] as CrowdMood[]) a.swellCrowd(m);
  a.duckCrowd(1.8);
  a.setCrowd(true);
  a.setCrowd(false);
  a.setEnabled(false);
  a.setEnabled(true);
  a.schedulePitch({ relDelaySec: 0.2, flightDurSec: 0.45, kmh: 150, rpm: 2300, seamsPerRev: 4 });
  a.stopPitch();
};

describe('batCrackTier', () => {
  it('crushes a home run, and a hard ball off the sweet spot', () => {
    expect(batCrackTier(120, false, 'hr')).toBe('crush');
    expect(batCrackTier(120, false, 'homerun')).toBe('crush');
    expect(batCrackTier(152, true, 'double')).toBe('crush');
    expect(batCrackTier(152, true)).toBe('crush');
  });

  it('cracks clean for a hit or the sweet spot', () => {
    for (const o of ['single', 'double', 'triple'] as const) expect(batCrackTier(130, false, o)).toBe('clean');
    expect(batCrackTier(140, true, 'flyout')).toBe('clean');
  });

  it('thuds for weak contact and ticks for a foul, however hard', () => {
    for (const o of ['groundout', 'flyout', 'lineout'] as const) expect(batCrackTier(120, false, o)).toBe('weak');
    expect(batCrackTier(100, false)).toBe('weak');
    expect(batCrackTier(160, true, 'foul')).toBe('tick');
  });
});

describe('seamsPerRevOf', () => {
  it('pulses twice a turn for a two-seam grip and four times otherwise', () => {
    expect(seamsPerRevOf('two')).toBe(2);
    expect(seamsPerRevOf('four')).toBe(4);
  });
});

describe('without WebAudio (tests, old browsers)', () => {
  it('every method is a silent no-op', () => {
    const a = new StadiumPitchAudio();
    expect(() => {
      a.unlock();
      everything(a);
    }).not.toThrow();
  });

  it('nor does a window without AudioContext throw', () => {
    vi.stubGlobal('window', {});
    try {
      const a = new StadiumPitchAudio();
      expect(() => {
        a.unlock();
        everything(a);
      }).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

// ------------------------------------------------------------------------------------------------- a mocked context
const param = () => ({
  value: 0,
  setValueAtTime: vi.fn(),
  exponentialRampToValueAtTime: vi.fn(),
  linearRampToValueAtTime: vi.fn(),
  setTargetAtTime: vi.fn(),
  cancelScheduledValues: vi.fn(),
  cancelAndHoldAtTime: vi.fn(),
});
const node = () => {
  const n: Record<string, unknown> = {};
  n.connect = vi.fn((to: unknown) => to);
  return n;
};
let started = 0;
let made = 0;
class FakeContext {
  state: AudioContextState = 'running';
  currentTime = 1;
  sampleRate = 400;
  destination = node();
  resume = vi.fn(() => Promise.resolve());
  suspend = vi.fn(() => Promise.resolve());
  private src() {
    made++;
    return Object.assign(node(), { start: vi.fn(() => started++), stop: vi.fn() });
  }
  createDynamicsCompressor() {
    return Object.assign(node(), { threshold: param(), ratio: param() });
  }
  createGain() {
    return Object.assign(node(), { gain: param() });
  }
  createConvolver() {
    return Object.assign(node(), { buffer: null });
  }
  createBiquadFilter() {
    return Object.assign(node(), { type: 'lowpass', frequency: param(), Q: param() });
  }
  createBuffer(channels: number, length: number) {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return { getChannelData: (c: number) => data[c] };
  }
  createBufferSource() {
    return Object.assign(this.src(), { buffer: null, loop: false });
  }
  createOscillator() {
    return Object.assign(this.src(), { type: 'sine', frequency: param(), detune: param() });
  }
}

describe('with a (mocked) WebAudio context', () => {
  let ctxs: FakeContext[] = [];
  beforeEach(() => {
    started = 0;
    made = 0;
    ctxs = [];
    class Tracked extends FakeContext {
      constructor() {
        super();
        ctxs.push(this);
      }
    }
    vi.stubGlobal('window', { AudioContext: Tracked });
    vi.stubGlobal('document', { hidden: false, addEventListener: vi.fn() });
  });
  afterEach(() => vi.unstubAllGlobals());

  /** sources started by `play` on a fresh, unlocked engine */
  const sources = (play: (a: StadiumPitchAudio) => void, setup?: (a: StadiumPitchAudio) => void) => {
    const a = new StadiumPitchAudio();
    setup?.(a);
    a.unlock();
    started = 0;
    play(a);
    return started;
  };

  it('plays every new method without throwing', () => {
    const a = new StadiumPitchAudio();
    a.setCrowd(true);
    a.unlock();
    expect(ctxs).toHaveLength(1);
    expect(() => everything(a)).not.toThrow();
    expect(started).toBeGreaterThan(50);
  });

  it('starts the crowd bed once unlocked in the ballpark', () => {
    expect(sources(() => {}, (a) => a.setCrowd(true))).toBe(0);
    const a = new StadiumPitchAudio();
    a.setCrowd(true);
    started = 0;
    a.unlock();
    // four bands of murmur, each with its own sway
    expect(started).toBe(8);
  });

  it('makes each tier of the bat crack sound its own way', () => {
    const crush = sources((a) => a.playBatCrack(170, true, 'hr'));
    const clean = sources((a) => a.playBatCrack(135, false, 'single'));
    const weak = sources((a) => a.playBatCrack(115, false, 'groundout'));
    const tick = sources((a) => a.playBatCrack(120, false, 'foul'));
    expect(crush).toBeGreaterThan(clean);
    expect(clean).toBeGreaterThan(tick);
    expect(weak).toBeGreaterThan(tick);
  });

  it('slams the mitt harder in the ballpark than in the studio', () => {
    expect(sources((a) => a.playCatch(150, true))).toBeGreaterThan(sources((a) => a.playCatch(150)));
  });

  it('lets a spinning breaking ball hum where a hard fastball only hisses', () => {
    expect(sources((a) => a.playPitchWhoosh(120, 2800, 2, 0.6))).toBeGreaterThan(sources((a) => a.playPitchWhoosh(156, 2300, 4, 0.4)));
  });

  it('gives 強振 a fuller cut than ミート', () => {
    expect(sources((a) => a.playSwingWhoosh('power'))).toBeGreaterThan(sources((a) => a.playSwingWhoosh('meet')));
  });

  it('roars loudest for a home run', () => {
    const hr = sources((a) => a.swellCrowd('homerun'));
    expect(hr).toBeGreaterThan(sources((a) => a.swellCrowd('hit')));
    expect(sources((a) => a.swellCrowd('whiff'))).toBeGreaterThan(0);
    expect(sources((a) => a.swellCrowd('out'))).toBeGreaterThan(0);
  });

  it('plays the fanfare as a chord progression', () => {
    expect(sources((a) => a.playHomeRunFanfare(0.35))).toBeGreaterThan(20);
  });

  it('is silent while muted, and before the context runs: nothing is queued to burst out later', () => {
    expect(sources((a) => everythingButSetup(a), (a) => a.setEnabled(false))).toBe(0);
    const a = new StadiumPitchAudio();
    a.unlock();
    ctxs[ctxs.length - 1].state = 'suspended';
    started = 0;
    everythingButSetup(a);
    expect(started).toBe(0);
  });

  it('never creates a context before a gesture unlocks it', () => {
    const a = new StadiumPitchAudio();
    everythingButSetup(a);
    expect(ctxs).toHaveLength(0);
    expect(made).toBe(0);
  });
});

/** The one-shot sounds alone. */
function everythingButSetup(a: StadiumPitchAudio) {
  a.playPitchWhoosh(150, 2400, 4, 0.45);
  a.playCatch(150, true);
  a.playSwingWhoosh('power');
  a.playBatCrack(170, true, 'hr');
  a.playHomeRunFanfare();
  a.playBounce(0.7);
  a.playFenceHit();
  a.playThrowWhoosh();
  a.playUiTick('menu');
  a.swellCrowd('homerun');
}
