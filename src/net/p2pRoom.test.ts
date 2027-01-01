import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_PROFILE, PITCH_RECIPES } from '../sim/pitchModel';
import {
  buildRoomUrl,
  createMockRoomHub,
  generateRoomCode,
  normalizeRoomCode,
  P2pSession,
  readRoomFromSearch,
  ROOM_CODE_LEN,
  sanitizeControlMsg,
  sanitizeHelloMsg,
  sanitizeOutcomeMsg,
  sanitizePitchMsg,
  type PvpHelloMsg,
  type PvpOutcomeMsg,
  type PvpPitchMsg,
} from './p2pRoom';

describe('p2pRoom room codes & invite URLs', () => {
  it('generates clean 6-char unambiguous uppercase codes', () => {
    for (let i = 0; i < 40; i++) {
      const code = generateRoomCode();
      expect(code).toHaveLength(ROOM_CODE_LEN);
      expect(code).toMatch(/^[2-9A-HJ-NP-Z]{6}$/);
      expect(code).not.toMatch(/[01OIL]/);
    }
    const fixed = generateRoomCode(() => 0);
    expect(fixed).toBe('222222');
  });

  it('normalizes user-typed room codes and rejects invalid ones', () => {
    expect(normalizeRoomCode(' a7k-9m2 ')).toBe('A7K9M2');
    expect(normalizeRoomCode('ab 12 cd')).toBe('AB12CD');
    expect(normalizeRoomCode('ABC')).toBeNull();
    expect(normalizeRoomCode('A7K9M2X')).toBeNull();
    expect(normalizeRoomCode('A7K!M2')).toBeNull();
    expect(normalizeRoomCode('')).toBeNull();
  });

  it('builds and reads ?room= URLs while stripping conflicting ?challenge= and hash', () => {
    const url = buildRoomUrl('a7k-9m2', 'https://example.github.io/pitching-lab/?challenge=abc#top');
    expect(url).toBe('https://example.github.io/pitching-lab/?room=A7K9M2');
    const parsed = new URL(url);
    expect(readRoomFromSearch(parsed.search)).toBe('A7K9M2');
    expect(readRoomFromSearch('?room=bad')).toBeNull();
    expect(readRoomFromSearch('')).toBeNull();
  });
});

describe('p2pRoom two-peer mock handshake & messaging', () => {
  it('exchanges hello, pitch, outcome, control and handles clean leave', () => {
    const hub = createMockRoomHub();
    const pitcher = new P2pSession(hub.factoryFor('peer-pitcher'));
    const batter = new P2pSession(hub.factoryFor('peer-batter'));

    const pJoined = vi.fn();
    const pLeft = vi.fn();
    const pHello = vi.fn();
    const pOutcome = vi.fn();
    const pControl = vi.fn();

    const bJoined = vi.fn();
    const bLeft = vi.fn();
    const bHello = vi.fn();
    const bPitch = vi.fn();
    const bControl = vi.fn();

    expect(pitcher.join('a7k-9m2', {
      onPeerJoin: pJoined,
      onPeerLeave: pLeft,
      onHello: pHello,
      onOutcome: pOutcome,
      onControl: pControl,
    })).toBe('A7K9M2');
    expect(pitcher.isJoined).toBe(true);
    expect(pitcher.roomCode).toBe('A7K9M2');
    expect(pitcher.peerCount).toBe(0);

    expect(batter.join('A7K9M2', {
      onPeerJoin: bJoined,
      onPeerLeave: bLeft,
      onHello: bHello,
      onPitch: bPitch,
      onControl: bControl,
    })).toBe('A7K9M2');

    expect(pJoined).toHaveBeenCalledWith('peer-batter');
    expect(bJoined).toHaveBeenCalledWith('peer-pitcher');
    expect(pitcher.peerCount).toBe(1);
    expect(batter.peerCount).toBe(1);

    const helloP: PvpHelloMsg = {
      name: '剛腕エース',
      level: 12,
      rankJa: '二軍エース',
      perks: ['nobi', 'kire'],
      role: 'pitch',
    };
    const helloB: PvpHelloMsg = {
      name: 'スラッガー',
      level: 8,
      rankJa: '一軍昇格',
      perks: ['power_hitter'],
      role: 'bat',
    };
    pitcher.sendHello(helloP);
    batter.sendHello(helloB);

    expect(bHello).toHaveBeenCalledWith(helloP, 'peer-pitcher');
    expect(pHello).toHaveBeenCalledWith(helloB, 'peer-batter');

    const pitchMsg: PvpPitchMsg = {
      seq: 1,
      input: { ...PITCH_RECIPES[0].input, lefty: false },
      profile: { ...DEFAULT_PROFILE },
      aimMode: 'aim_zone',
      targetX: 0.12,
      targetZ: 0.72,
      scatter: false,
      seed: 4242,
      baseRecipeId: PITCH_RECIPES[0].id,
      creatorPerks: ['nobi'],
    };
    pitcher.sendPitch(pitchMsg);
    expect(bPitch).toHaveBeenCalledTimes(1);
    expect(bPitch.mock.calls[0][0]).toMatchObject({
      seq: 1,
      targetX: 0.12,
      targetZ: 0.72,
      seed: 4242,
      baseRecipeId: PITCH_RECIPES[0].id,
      creatorPerks: ['nobi'],
    });

    const outcomeMsg: PvpOutcomeMsg = {
      seq: 1,
      outcome: 'hr',
      timing: 'just',
      sweet: true,
      exitKmh: 168,
      launchDeg: 28,
      carryM: 128,
      pitchLabelJa: '4シーム',
      kmh: 151,
      balls: 0,
      strikes: 0,
      outs: 0,
      bases: [false, false, false],
      runs: 1,
      over: true,
      lastEventJa: 'ホームラン!!',
    };
    batter.sendOutcome(outcomeMsg);
    expect(pOutcome).toHaveBeenCalledWith(outcomeMsg, 'peer-batter');

    pitcher.sendControl({ type: 'swap' });
    batter.sendControl({ type: 'rematch' });
    pitcher.sendControl({ type: 'format', format: 'atbat' });
    expect(bControl).toHaveBeenNthCalledWith(1, { type: 'swap' }, 'peer-pitcher');
    expect(pControl).toHaveBeenCalledWith({ type: 'rematch' }, 'peer-batter');
    expect(bControl).toHaveBeenNthCalledWith(2, { type: 'format', format: 'atbat' }, 'peer-pitcher');

    batter.leave();
    expect(batter.isJoined).toBe(false);
    expect(pLeft).toHaveBeenCalledWith('peer-batter');
    expect(pitcher.peerCount).toBe(0);

    // Safe to call leave multiple times and send after leave is a no-op
    batter.leave();
    batter.sendControl({ type: 'rematch' });
    expect(pControl).toHaveBeenCalledTimes(1);
    pitcher.leave();
  });
});

describe('p2pRoom strict sanitization of untrusted remote payloads', () => {
  it('sanitizes or rejects corrupted hello payloads', () => {
    expect(sanitizeHelloMsg(null)).toBeNull();
    expect(sanitizeHelloMsg({ role: 'umpire' })).toBeNull();

    const clean = sanitizeHelloMsg({
      name: '   ' + 'A'.repeat(60),
      level: 9999,
      rankJa: '',
      perks: ['nobi', 'nobi', 'evil_perk', '__proto__', 'power_hitter'],
      role: 'pitch',
    });
    expect(clean).not.toBeNull();
    expect(clean!.name).toHaveLength(24);
    expect(clean!.level).toBe(20);
    expect(clean!.perks).toEqual(['nobi', 'power_hitter']);
  });

  it('sanitizes extreme pitch values and rejects malformed pitch payloads', () => {
    expect(sanitizePitchMsg(null)).toBeNull();
    expect(sanitizePitchMsg({ seq: 0, input: {} })).toBeNull();
    expect(sanitizePitchMsg({ seq: 1, input: { alpha: Number.NaN, psi: 0, tau: 0, effort: 0.9, grip: 0.7, seam: 'four' } })).toBeNull();
    expect(sanitizePitchMsg({ seq: 1, input: { alpha: 30, psi: 0, tau: 0, effort: 0.9, grip: 0.7, seam: 'invalid_seam' } })).toBeNull();

    const clean = sanitizePitchMsg({
      seq: 3.9,
      input: {
        alpha: 999,
        psi: -999,
        tau: 999,
        effort: 5,
        grip: -2,
        seam: 'four',
        lefty: true,
      },
      profile: { vmax: 500, rpm0: 99999 },
      aimMode: 'hack',
      targetX: 99,
      targetZ: -50,
      scatter: true,
      seed: 12345,
      baseRecipeId: 'unknown_recipe',
      creatorPerks: ['nobi', 'power_hitter', 'not_a_perk'],
    });
    expect(clean).not.toBeNull();
    expect(clean!.seq).toBe(3);
    expect(clean!.profile.vmax).toBeLessThanOrEqual(168);
    expect(clean!.profile.rpm0).toBeLessThanOrEqual(2900);
    expect(clean!.targetX).toBeLessThanOrEqual(0.38);
    expect(clean!.targetZ).toBeGreaterThanOrEqual(0.24);
    expect(clean!.aimMode).toBe('aim_zone');
    expect(clean!.baseRecipeId).toBe(PITCH_RECIPES[0].id);
    // Only pitcher perks allowed in creatorPerks
    expect(clean!.creatorPerks).toEqual(['nobi']);
  });

  it('sanitizes extreme outcome values and rejects unknown outcomes', () => {
    expect(sanitizeOutcomeMsg(null)).toBeNull();
    expect(sanitizeOutcomeMsg({ seq: 1, outcome: 'grand_slam_cheat' })).toBeNull();
    expect(sanitizeOutcomeMsg({ seq: -2, outcome: 'whiff' })).toBeNull();

    const clean = sanitizeOutcomeMsg({
      seq: 2,
      outcome: 'hr',
      timing: 'bogus_timing',
      sweet: 1,
      exitKmh: 999,
      launchDeg: -300,
      carryM: 900,
      pitchLabelJa: '超魔球',
      kmh: 500,
      balls: 99,
      strikes: -4,
      outs: 12,
      bases: [1, 0, 'yes'],
      runs: 500,
      over: true,
      lastEventJa: 'X'.repeat(80),
    });
    expect(clean).not.toBeNull();
    expect(clean!.timing).toBeNull();
    expect(clean!.exitKmh).toBe(260);
    expect(clean!.launchDeg).toBe(-90);
    expect(clean!.carryM).toBe(250);
    expect(clean!.kmh).toBe(200);
    expect(clean!.balls).toBe(4);
    expect(clean!.strikes).toBe(0);
    expect(clean!.outs).toBe(3);
    expect(clean!.bases).toEqual([true, false, true]);
    expect(clean!.runs).toBe(99);
    expect(clean!.lastEventJa).toHaveLength(40);
  });

  it('sanitizes control messages and drops malicious raw wire messages silently', () => {
    expect(sanitizeControlMsg({ type: 'format' })).toBeNull();
    expect(sanitizeControlMsg({ type: 'format', format: '9innings' })).toBeNull();
    expect(sanitizeControlMsg({ type: 'format', format: 'inning' })).toEqual({ type: 'format', format: 'inning' });
    expect(sanitizeControlMsg({ type: 'swap' })).toEqual({ type: 'swap' });

    const hub = createMockRoomHub();
    const session = new P2pSession(hub.factoryFor('victim'));
    const onHello = vi.fn();
    const onPitch = vi.fn();
    const onOutcome = vi.fn();
    const onControl = vi.fn();

    session.join('A7K9M2', { onHello, onPitch, onOutcome, onControl });
    hub.injectRaw('A7K9M2', 'attacker', 'hello', { role: 'evil' });
    hub.injectRaw('A7K9M2', 'attacker', 'pitch', { seq: 1, input: null });
    hub.injectRaw('A7K9M2', 'attacker', 'outcome', { seq: 1, outcome: 'hack' });
    hub.injectRaw('A7K9M2', 'attacker', 'control', { type: 'explode' });

    expect(onHello).not.toHaveBeenCalled();
    expect(onPitch).not.toHaveBeenCalled();
    expect(onOutcome).not.toHaveBeenCalled();
    expect(onControl).not.toHaveBeenCalled();
    session.leave();
  });
});
