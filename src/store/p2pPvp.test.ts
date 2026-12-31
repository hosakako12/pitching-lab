import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createMockRoomHub,
  P2pSession,
  type PvpControlMsg,
  type PvpHelloMsg,
  type PvpOutcomeMsg,
  type PvpPitchMsg,
} from '../net/p2pRoom';
import { SWING_LEAD_MS } from '../sim/batting';
import { WINDUP_MS } from '../sim/bullpen';
import { DEFAULT_PROFILE, PITCH_RECIPES } from '../sim/pitchModel';
import {
  BATTING_FIRST_MS,
  battedRevealMs,
  cancelAutoPitchTimer,
  cancelBullpenTimer,
  cancelCareerToastTimer,
  resetP2pSession,
  setP2pRoomFactory,
  usePitchStore,
} from './usePitchStore';

const initial = usePitchStore.getState();
const get = usePitchStore.getState;

describe('store P2P real-time PvP lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);
    resetP2pSession();
    usePitchStore.setState(initial, true);
  });

  afterEach(() => {
    resetP2pSession();
    cancelBullpenTimer();
    cancelAutoPitchTimer();
    cancelCareerToastTimer();
    usePitchStore.setState(initial, true);
    vi.useRealTimers();
  });

  it('opens a P2P room as pitcher, sends pitch over WebRTC, blocks duplicate throw while awaiting outcome, and advances BSO/runs on outcome receipt', () => {
    const hub = createMockRoomHub();
    setP2pRoomFactory(hub.factoryFor('local-pitcher'));

    get().openPvpRoom('a7k-9m2', 'pitch', 'inning');
    expect(get().cameraView).toBe('bullpen');
    expect(get().bullpenRole).toBe('pitch');
    expect(get().battingAutoPitch).toBe(false);
    expect(get().duelState).toMatchObject({ format: 'inning', balls: 0, strikes: 0, outs: 0, runs: 0, over: false });
    expect(get().pvp).toMatchObject({
      status: 'waiting',
      roomCode: 'A7K9M2',
      role: 'pitch',
      format: 'inning',
      awaitingOutcomeSeq: null,
    });

    // Remote batter peer joins
    const receivedPitches: PvpPitchMsg[] = [];
    const receivedHellos: PvpHelloMsg[] = [];
    const remoteBatter = new P2pSession(hub.factoryFor('remote-batter'));
    remoteBatter.join('A7K9M2', {
      onHello: (msg) => receivedHellos.push(msg),
      onPitch: (msg) => receivedPitches.push(msg),
    });

    expect(get().pvp.status).toBe('connected');
    expect(receivedHellos).toHaveLength(1);
    expect(receivedHellos[0].role).toBe('pitch');

    remoteBatter.sendHello({
      name: '強打の友',
      level: 9,
      rankJa: '一軍レギュラー',
      perks: ['power_hitter'],
      role: 'bat',
    });
    expect(get().pvp).toMatchObject({
      peerName: '強打の友',
      peerLevel: 9,
      peerPerks: ['power_hitter'],
    });

    // Pitcher throws pitch #1
    get().throwBullpen();
    expect(get().bullpenPhase).toBe('delivery');
    vi.advanceTimersByTime(WINDUP_MS);

    expect(receivedPitches).toHaveLength(1);
    expect(receivedPitches[0].seq).toBe(1);
    expect(get().pvp.pitchSeq).toBe(1);
    expect(get().pvp.awaitingOutcomeSeq).toBe(1);

    // Finish local flight/result animations so phase returns to 'aim'
    vi.advanceTimersByTime(5000);
    expect(get().bullpenPhase).toBe('aim');

    // Pitcher cannot throw pitch #2 while still awaiting outcome for seq 1
    get().throwBullpen();
    expect(get().bullpenPhase).toBe('aim');
    expect(receivedPitches).toHaveLength(1);

    // Stale outcome seq is ignored
    remoteBatter.sendOutcome({
      seq: 99,
      outcome: 'hr',
      timing: 'just',
      sweet: true,
      exitKmh: 170,
      launchDeg: 27,
      carryM: 130,
      pitchLabelJa: '4シーム',
      kmh: 150,
      balls: 0,
      strikes: 0,
      outs: 0,
      bases: [false, false, false],
      runs: 1,
      over: false,
      lastEventJa: 'ホームラン!!',
    });
    expect(get().pvp.awaitingOutcomeSeq).toBe(1);
    expect(get().duelState!.runs).toBe(0);

    // Valid outcome for seq 1 arrives (whiff -> 1 strike)
    remoteBatter.sendOutcome({
      seq: 1,
      outcome: 'whiff',
      timing: 'late',
      sweet: false,
      exitKmh: null,
      launchDeg: null,
      carryM: null,
      pitchLabelJa: '4シーム',
      kmh: 150,
      balls: 0,
      strikes: 1,
      outs: 0,
      bases: [false, false, false],
      runs: 0,
      over: false,
      lastEventJa: null,
    });
    expect(get().pvp.awaitingOutcomeSeq).toBeNull();
    expect(get().duelState).toMatchObject({ balls: 0, strikes: 1, outs: 0, runs: 0, pitches: 1 });
    expect(get().pvp.lastPeerBanner).toBe('相手: 空振り！');

    // Pitcher throws pitch #2 and opponent hits a HR
    get().throwBullpen();
    vi.advanceTimersByTime(WINDUP_MS);
    expect(receivedPitches).toHaveLength(2);
    expect(receivedPitches[1].seq).toBe(2);

    remoteBatter.sendOutcome({
      seq: 2,
      outcome: 'hr',
      timing: 'just',
      sweet: true,
      exitKmh: 166,
      launchDeg: 28,
      carryM: 126,
      pitchLabelJa: '4シーム',
      kmh: 150,
      balls: 0,
      strikes: 0,
      outs: 0,
      bases: [false, false, false],
      runs: 1,
      over: false,
      lastEventJa: 'ホームラン!!',
    });
    expect(get().duelState).toMatchObject({ runs: 1, hits: 1, hrs: 1, strikes: 0, pitches: 2 });
    expect(get().pvp.lastPeerBanner).toBe('相手: ホームラン!! 126m');

    remoteBatter.leave();
    expect(get().pvp.status).toBe('waiting');
    expect(get().pvp.peerName).toBeNull();
  });

  it('receives remote pitch as batter (disabling auto-pitch & hiding pitch type), swings, and transmits outcome back to pitcher', () => {
    const hub = createMockRoomHub();
    setP2pRoomFactory(hub.factoryFor('local-batter'));

    get().openPvpRoom('K9M2P4', 'bat', 'atbat');
    expect(get().bullpenRole).toBe('bat');
    expect(get().battingAutoPitch).toBe(false);
    expect(get().battingAutoAt).toBe(0);

    // Connect remote pitcher peer
    const receivedOutcomes: PvpOutcomeMsg[] = [];
    const remotePitcher = new P2pSession(hub.factoryFor('remote-pitcher'));
    remotePitcher.join('K9M2P4', {
      onOutcome: (msg) => receivedOutcomes.push(msg),
    });
    expect(get().pvp.status).toBe('connected');

    // Neither auto-pitch timers nor manual startBattingPitch should spawn local AI pitches
    vi.advanceTimersByTime(BATTING_FIRST_MS * 3);
    expect(get().bullpenPhase).toBe('aim');
    get().startBattingPitch(123);
    expect(get().bullpenPhase).toBe('aim');

    // Remote pitcher sends a live 4-seam right down the middle
    remotePitcher.sendPitch({
      seq: 1,
      input: { ...PITCH_RECIPES[0].input, lefty: false },
      profile: { ...DEFAULT_PROFILE },
      aimMode: 'aim_zone',
      targetX: 0,
      targetZ: 0.78,
      scatter: false,
      seed: 77,
      baseRecipeId: PITCH_RECIPES[0].id,
      creatorPerks: [],
    });

    expect(get().bullpenPhase).toBe('delivery');
    expect(get().battingSecret).toBe(true);

    vi.advanceTimersByTime(WINDUP_MS);
    expect(get().bullpenPhase).toBe('flight');
    const pitch = get().battingPitch!;
    expect(pitch).not.toBeNull();

    // Perfect swing -> HR -> in play -> revealed -> outcome sent over WebRTC!
    get().setBattingCursor(pitch.arrivalX, pitch.arrivalZ);
    vi.advanceTimersByTime(get().battingArriveAt - SWING_LEAD_MS - Date.now());
    get().triggerBattingSwing();
    vi.advanceTimersByTime(SWING_LEAD_MS + 2);
    expect(get().bullpenPhase).toBe('play');
    expect(receivedOutcomes).toHaveLength(0); // Not spoiled before play reveal!

    vi.advanceTimersByTime(battedRevealMs(get().battingSwing!.result));
    expect(get().bullpenPhase).toBe('result');
    expect(receivedOutcomes).toHaveLength(1);
    expect(receivedOutcomes[0]).toMatchObject({
      seq: 1,
      outcome: 'hr',
      timing: 'just',
      sweet: true,
      runs: 1,
      over: true,
      lastEventJa: 'ホームラン!!',
    });

    remotePitcher.leave();
  });

  it('swaps roles, handles rematch/format control messages, and leaves cleanly restoring normal mode', () => {
    const hub = createMockRoomHub();
    setP2pRoomFactory(hub.factoryFor('local-peer'));

    get().receivePvpInvite('b4c-7d9');
    expect(get().showPvpModal).toBe(true);
    expect(get().pvp.inviteRoomCode).toBe('B4C7D9');

    get().openPvpRoom('B4C7D9', 'pitch', 'inning');

    const controls: PvpControlMsg[] = [];
    const remotePeer = new P2pSession(hub.factoryFor('remote-peer'));
    remotePeer.join('B4C7D9', {
      onControl: (msg) => controls.push(msg),
    });

    // Local swap sends control and switches role to 'bat'
    get().swapPvpRoles();
    expect(get().pvp.role).toBe('bat');
    expect(get().bullpenRole).toBe('bat');
    expect(controls).toContainEqual({ type: 'swap' });

    // Remote format change updates format & resets duelState
    remotePeer.sendControl({ type: 'format', format: 'atbat' });
    expect(get().pvp.format).toBe('atbat');
    expect(get().duelState).toMatchObject({ format: 'atbat', pitches: 0, over: false });

    // Remote swap switches back to 'pitch'
    remotePeer.sendControl({ type: 'swap' });
    expect(get().pvp.role).toBe('pitch');
    expect(get().bullpenRole).toBe('pitch');

    // Local rematch sends control
    get().rematchPvp();
    expect(controls).toContainEqual({ type: 'rematch' });

    // Leaving resets pvp to idle, clears duelState, and restores battingAutoPitch
    get().leavePvpRoom();
    expect(get().pvp.status).toBe('idle');
    expect(get().pvp.roomCode).toBe('');
    expect(get().duelState).toBeNull();
    expect(get().battingAutoPitch).toBe(true);

    remotePeer.leave();
  });
});
