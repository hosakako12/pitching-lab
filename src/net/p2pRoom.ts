import { joinRoom } from 'trystero';
import type { HitOutcome, TimingId } from '../sim/batting';
import { TARGET_BOUNDS, TARGET_HOME } from '../sim/bullpen';
import {
  CAREER_MAX_LEVEL,
  careerRankOf,
  PERKS,
  PITCHER_PERK_IDS,
  type PerkId,
} from '../sim/career';
import type { DuelFormat } from '../sim/duel';
import {
  DEFAULT_PROFILE,
  GRIP_STYLES,
  PITCH_RECIPES,
  resolveGripStyle,
  SEAM_GRIPS,
  type CompareMode,
  type GripStyleId,
  type PitcherBaseProfile,
  type PitcherInput,
  type SeamGripId,
} from '../sim/pitchModel';
import { clamp } from '../sim/rng';
import { bounded, mergeInput, mergeProfile } from '../sim/sanitize';

/** Globally unique app namespace for serverless WebRTC signaling via Trystero (Nostr relays). */
export const P2P_APP_ID = 'pitching-lab.p2p.v1';

/** Unambiguous uppercase alphanumeric alphabet (excludes 0/O/1/I/L). */
const ROOM_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const ROOM_CODE_LEN = 6;

const NAME_MAX = 24;
const RANK_MAX = 16;
const LABEL_MAX = 24;
const EVENT_MAX = 40;
const MAX_SEQ = 1_000_000;

export type PvpRole = 'pitch' | 'bat';

export interface PvpHelloMsg {
  name: string;
  level: number;
  rankJa: string;
  perks: PerkId[];
  role: PvpRole;
}

export interface PvpPitchMsg {
  seq: number;
  input: PitcherInput;
  profile: PitcherBaseProfile;
  aimMode: CompareMode;
  targetX: number;
  targetZ: number;
  scatter: boolean;
  seed: number;
  baseRecipeId: string;
  creatorPerks: PerkId[];
  breakScale?: number;
}

export interface PvpOutcomeMsg {
  seq: number;
  outcome: HitOutcome;
  timing: TimingId | null;
  sweet: boolean;
  exitKmh: number | null;
  launchDeg: number | null;
  carryM: number | null;
  pitchLabelJa: string;
  kmh: number;
  balls: number;
  strikes: number;
  outs: number;
  bases: [boolean, boolean, boolean];
  runs: number;
  over: boolean;
  lastEventJa: string | null;
}

export interface PvpControlMsg {
  type: 'swap' | 'rematch' | 'format';
  format?: DuelFormat;
}

export interface P2pAction<T = unknown> {
  send: (data: T) => Promise<void> | void;
  onMessage: (handler: (data: T, context: { peerId: string }) => void) => () => void;
}

export interface P2pRoomLike {
  makeAction: <T = unknown>(namespace: string) => P2pAction<T>;
  onPeerJoin: (handler: (context: { peerId: string }) => void) => () => void;
  onPeerLeave: (handler: (context: { peerId: string }) => void) => () => void;
  onError?: (handler: (error: { code: string; message: string }) => void) => () => void;
  leave: () => Promise<void> | void;
}

export type RoomFactory = (roomId: string) => P2pRoomLike;

export interface P2pSessionHandlers {
  onPeerJoin?: (peerId: string) => void;
  onPeerLeave?: (peerId: string) => void;
  onHello?: (msg: PvpHelloMsg, peerId: string) => void;
  onPitch?: (msg: PvpPitchMsg, peerId: string) => void;
  onOutcome?: (msg: PvpOutcomeMsg, peerId: string) => void;
  onControl?: (msg: PvpControlMsg, peerId: string) => void;
  onError?: (reason: string) => void;
}

const VALID_OUTCOMES: ReadonlySet<string> = new Set<HitOutcome>([
  'ball',
  'called_strike',
  'whiff',
  'foul',
  'groundout',
  'flyout',
  'single',
  'double',
  'hr',
]);

const VALID_TIMINGS: ReadonlySet<string> = new Set<TimingId>([
  'just',
  'early',
  'late',
  'very_early',
  'very_late',
  'miss_early',
  'miss_late',
]);

const VALID_PERKS: ReadonlySet<string> = new Set<string>(Object.keys(PERKS));
const VALID_PITCHER_PERKS: ReadonlySet<string> = new Set<string>(PITCHER_PERK_IDS);

/** Generates a clean 6-char uppercase unambiguous room code (e.g. `A7K9M2`). */
export function generateRoomCode(rng?: () => number): string {
  const chars: string[] = [];
  if (!rng && typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(ROOM_CODE_LEN);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < ROOM_CODE_LEN; i++) {
      chars.push(ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length]);
    }
    return chars.join('');
  }
  const draw = rng ?? Math.random;
  for (let i = 0; i < ROOM_CODE_LEN; i++) {
    const idx = Math.floor(clamp(draw(), 0, 0.9999999) * ROOM_ALPHABET.length);
    chars.push(ROOM_ALPHABET[idx]);
  }
  return chars.join('');
}

/** Normalizes user input or URL param into a valid 6-char uppercase alphanumeric code, or null. */
export function normalizeRoomCode(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/[\s-]+/g, '').toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(cleaned)) return null;
  return cleaned;
}

/** Builds a shareable `?room=CODE` invite link without conflicting `?challenge=` params. */
export function buildRoomUrl(
  code: string,
  baseHref: string = typeof window !== 'undefined' ? window.location.href : 'https://example.invalid/',
): string {
  const normalized = normalizeRoomCode(code);
  if (!normalized) throw new Error(`Invalid room code: ${code}`);
  const url = new URL(baseHref);
  url.searchParams.delete('challenge');
  url.searchParams.set('room', normalized);
  url.hash = '';
  return url.toString();
}

/** Reads and validates `?room=...` from a URL query string. */
export function readRoomFromSearch(search: string): string | null {
  try {
    const params = new URLSearchParams(search);
    const raw = params.get('room');
    return raw ? normalizeRoomCode(raw) : null;
  } catch {
    return null;
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function sanitizePerks(raw: unknown, allowed: ReadonlySet<string>): PerkId[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<PerkId>();
  const out: PerkId[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && allowed.has(item) && !seen.has(item as PerkId)) {
      const id = item as PerkId;
      seen.add(id);
      out.push(id);
      if (out.length >= 8) break;
    }
  }
  return out;
}

function sanitizeInt(raw: unknown, min: number, max: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.round(clamp(raw, min, max));
}

function sanitizeNullableNum(raw: unknown, min: number, max: number): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  return clamp(raw, min, max);
}

function sanitizeString(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().slice(0, maxLen);
  return trimmed.length > 0 ? trimmed : null;
}

/** Strictly sanitizes an incoming `hello` payload; returns null if malformed. */
export function sanitizeHelloMsg(raw: unknown): PvpHelloMsg | null {
  if (!isObject(raw)) return null;
  if (raw.role !== 'pitch' && raw.role !== 'bat') return null;
  const level = sanitizeInt(raw.level, 1, CAREER_MAX_LEVEL, 1);
  const name = sanitizeString(raw.name, NAME_MAX) ?? 'プレイヤー';
  const rankJa = sanitizeString(raw.rankJa, RANK_MAX) ?? careerRankOf(level).nameJa;
  const perks = sanitizePerks(raw.perks, VALID_PERKS);
  return { name, level, rankJa, perks, role: raw.role };
}

/** Strictly sanitizes an incoming `pitch` payload; returns null if malformed. */
export function sanitizePitchMsg(raw: unknown): PvpPitchMsg | null {
  if (!isObject(raw)) return null;
  if (typeof raw.seq !== 'number' || !Number.isFinite(raw.seq)) return null;
  const seq = Math.floor(raw.seq);
  if (seq < 1 || seq > MAX_SEQ) return null;

  if (!isObject(raw.input)) return null;
  const inp = raw.input;
  for (const k of ['alpha', 'psi', 'tau', 'effort', 'grip'] as const) {
    if (typeof inp[k] !== 'number' || !Number.isFinite(inp[k])) return null;
  }
  if (typeof inp.seam !== 'string' || !Object.prototype.hasOwnProperty.call(SEAM_GRIPS, inp.seam)) {
    return null;
  }
  if (
    inp.gripStyle !== undefined &&
    (typeof inp.gripStyle !== 'string' || !Object.prototype.hasOwnProperty.call(GRIP_STYLES, inp.gripStyle))
  ) {
    return null;
  }

  const recipe =
    typeof raw.baseRecipeId === 'string'
      ? PITCH_RECIPES.find((r) => r.id === raw.baseRecipeId)
      : undefined;
  const baseRecipeId = recipe?.id ?? PITCH_RECIPES[0].id;
  const baseInput: PitcherInput = { ...(recipe ?? PITCH_RECIPES[0]).input, lefty: false };

  const step1 = mergeInput(baseInput, {
    alpha: inp.alpha as number,
    psi: inp.psi as number,
    tau: inp.tau as number,
    seam: inp.seam as SeamGripId,
    gripStyle: (inp.gripStyle as GripStyleId | undefined) ?? resolveGripStyle({ seam: inp.seam as SeamGripId }),
    effort: inp.effort as number,
    grip: inp.grip as number,
    lefty: typeof inp.lefty === 'boolean' ? inp.lefty : false,
  });
  const input = mergeInput(step1, {
    seamMm: typeof inp.seamMm === 'number' && Number.isFinite(inp.seamMm) ? inp.seamMm : 0,
    press: typeof inp.press === 'number' && Number.isFinite(inp.press) ? inp.press : 0,
  });

  const rawProfile = isObject(raw.profile) ? (raw.profile as Partial<PitcherBaseProfile>) : {};
  const profile = mergeProfile(DEFAULT_PROFILE, rawProfile);
  const aimMode: CompareMode = raw.aimMode === 'same_launch' ? 'same_launch' : 'aim_zone';
  const targetX = bounded(raw.targetX, TARGET_BOUNDS.x, TARGET_HOME[0]);
  const targetZ = bounded(raw.targetZ, TARGET_BOUNDS.z, TARGET_HOME[1]);
  const scatter = typeof raw.scatter === 'boolean' ? raw.scatter : false;
  const seed = typeof raw.seed === 'number' && Number.isFinite(raw.seed) ? (Math.floor(raw.seed) >>> 0) : 1;
  const creatorPerks = sanitizePerks(raw.creatorPerks, VALID_PITCHER_PERKS);
  const breakScale =
    typeof raw.breakScale === 'number' && Number.isFinite(raw.breakScale)
      ? clamp(raw.breakScale, 0.4, 1.4)
      : undefined;

  return {
    seq,
    input,
    profile,
    aimMode,
    targetX,
    targetZ,
    scatter,
    seed,
    baseRecipeId,
    creatorPerks,
    ...(breakScale !== undefined ? { breakScale } : {}),
  };
}

/** Strictly sanitizes an incoming `outcome` payload; returns null if malformed. */
export function sanitizeOutcomeMsg(raw: unknown): PvpOutcomeMsg | null {
  if (!isObject(raw)) return null;
  if (typeof raw.seq !== 'number' || !Number.isFinite(raw.seq)) return null;
  const seq = Math.floor(raw.seq);
  if (seq < 1 || seq > MAX_SEQ) return null;

  if (typeof raw.outcome !== 'string' || !VALID_OUTCOMES.has(raw.outcome)) return null;
  const outcome = raw.outcome as HitOutcome;
  const timing: TimingId | null =
    typeof raw.timing === 'string' && VALID_TIMINGS.has(raw.timing) ? (raw.timing as TimingId) : null;

  const rawBases = Array.isArray(raw.bases) ? raw.bases : [];
  const bases: [boolean, boolean, boolean] = [
    Boolean(rawBases[0]),
    Boolean(rawBases[1]),
    Boolean(rawBases[2]),
  ];

  return {
    seq,
    outcome,
    timing,
    sweet: Boolean(raw.sweet),
    exitKmh: sanitizeNullableNum(raw.exitKmh, 0, 260),
    launchDeg: sanitizeNullableNum(raw.launchDeg, -90, 90),
    carryM: sanitizeNullableNum(raw.carryM, 0, 250),
    pitchLabelJa: sanitizeString(raw.pitchLabelJa, LABEL_MAX) ?? '球種',
    kmh: clamp(typeof raw.kmh === 'number' && Number.isFinite(raw.kmh) ? raw.kmh : 140, 40, 200),
    balls: sanitizeInt(raw.balls, 0, 4, 0),
    strikes: sanitizeInt(raw.strikes, 0, 3, 0),
    outs: sanitizeInt(raw.outs, 0, 3, 0),
    bases,
    runs: sanitizeInt(raw.runs, 0, 99, 0),
    over: Boolean(raw.over),
    lastEventJa: sanitizeString(raw.lastEventJa, EVENT_MAX),
  };
}

/** Strictly sanitizes an incoming `control` payload; returns null if malformed. */
export function sanitizeControlMsg(raw: unknown): PvpControlMsg | null {
  if (!isObject(raw)) return null;
  if (raw.type !== 'swap' && raw.type !== 'rematch' && raw.type !== 'format') return null;
  const format: DuelFormat | undefined =
    raw.format === 'atbat' || raw.format === 'inning' ? raw.format : undefined;
  if (raw.type === 'format' && !format) return null;
  return format ? { type: raw.type, format } : { type: raw.type };
}

/** Default production RoomFactory backed by Trystero v0.27 (serverless WebRTC via Nostr relays). */
export const trysteroRoomFactory: RoomFactory = (roomId: string): P2pRoomLike => {
  const room = joinRoom(
    {
      appId: P2P_APP_ID,
      identity: 'none',
      maxUsers: 2,
    },
    `plab-${roomId}`,
  );
  return {
    makeAction: <T = unknown>(namespace: string): P2pAction<T> => {
      const action = room.makeAction(namespace);
      return {
        send: (data: T) => action.send(data as never),
        onMessage: (handler) => action.onMessage((data, ctx) => handler(data as T, { peerId: ctx.peerId })),
      };
    },
    onPeerJoin: (handler) => room.onPeerJoin((ctx) => handler({ peerId: ctx.peerId })),
    onPeerLeave: (handler) => room.onPeerLeave((ctx) => handler({ peerId: ctx.peerId })),
    onError: (handler) => room.onError((err) => handler({ code: err.code, message: err.message })),
    leave: () => room.leave(),
  };
};

/**
 * Manages one live P2P WebRTC room lifecycle with typed, sanitized actions and leak-free cleanup.
 */
export class P2pSession {
  private roomFactory: RoomFactory;
  private room: P2pRoomLike | null = null;
  private activeRoomCode: string | null = null;
  private peers = new Set<string>();
  private unsubs: Array<() => void> = [];
  private helloAction: P2pAction<unknown> | null = null;
  private pitchAction: P2pAction<unknown> | null = null;
  private outcomeAction: P2pAction<unknown> | null = null;
  private controlAction: P2pAction<unknown> | null = null;

  constructor(roomFactory: RoomFactory = trysteroRoomFactory) {
    this.roomFactory = roomFactory;
  }

  get isJoined(): boolean {
    return this.room !== null;
  }

  get roomCode(): string | null {
    return this.activeRoomCode;
  }

  get peerCount(): number {
    return this.peers.size;
  }

  join(rawCode: string, handlers: P2pSessionHandlers): string {
    const code = normalizeRoomCode(rawCode);
    if (!code) throw new Error(`Invalid room code: ${rawCode}`);

    this.leave();

    const room = this.roomFactory(code);
    this.room = room;
    this.activeRoomCode = code;
    this.peers.clear();

    const helloAction = room.makeAction<unknown>('hello');
    const pitchAction = room.makeAction<unknown>('pitch');
    const outcomeAction = room.makeAction<unknown>('outcome');
    const controlAction = room.makeAction<unknown>('control');

    this.helloAction = helloAction;
    this.pitchAction = pitchAction;
    this.outcomeAction = outcomeAction;
    this.controlAction = controlAction;

    this.unsubs.push(
      helloAction.onMessage((data, ctx) => {
        const clean = sanitizeHelloMsg(data);
        if (clean) handlers.onHello?.(clean, ctx.peerId);
      }),
      pitchAction.onMessage((data, ctx) => {
        const clean = sanitizePitchMsg(data);
        if (clean) handlers.onPitch?.(clean, ctx.peerId);
      }),
      outcomeAction.onMessage((data, ctx) => {
        const clean = sanitizeOutcomeMsg(data);
        if (clean) handlers.onOutcome?.(clean, ctx.peerId);
      }),
      controlAction.onMessage((data, ctx) => {
        const clean = sanitizeControlMsg(data);
        if (clean) handlers.onControl?.(clean, ctx.peerId);
      }),
      room.onPeerJoin(({ peerId }) => {
        this.peers.add(peerId);
        handlers.onPeerJoin?.(peerId);
      }),
      room.onPeerLeave(({ peerId }) => {
        this.peers.delete(peerId);
        handlers.onPeerLeave?.(peerId);
      }),
    );

    if (room.onError) {
      this.unsubs.push(
        room.onError((err) => {
          handlers.onError?.(`${err.code}: ${err.message}`);
        }),
      );
    }

    return code;
  }

  leave(): void {
    const unsubs = this.unsubs;
    this.unsubs = [];
    for (const off of unsubs) {
      try {
        off();
      } catch {
        // ignore unsubscribe errors during teardown
      }
    }

    const room = this.room;
    this.room = null;
    this.activeRoomCode = null;
    this.peers.clear();
    this.helloAction = null;
    this.pitchAction = null;
    this.outcomeAction = null;
    this.controlAction = null;

    if (room) {
      try {
        const res = room.leave();
        if (res && typeof (res as Promise<void>).catch === 'function') {
          (res as Promise<void>).catch(() => {});
        }
      } catch {
        // ignore leave errors
      }
    }
  }

  private safeSend(action: P2pAction<unknown> | null, payload: unknown): void {
    if (!action || !this.room) return;
    try {
      const res = action.send(payload);
      if (res && typeof (res as Promise<void>).catch === 'function') {
        (res as Promise<void>).catch(() => {});
      }
    } catch {
      // ignore transient peer disconnect send failures
    }
  }

  sendHello(msg: PvpHelloMsg): void {
    this.safeSend(this.helloAction, msg);
  }

  sendPitch(msg: PvpPitchMsg): void {
    this.safeSend(this.pitchAction, msg);
  }

  sendOutcome(msg: PvpOutcomeMsg): void {
    this.safeSend(this.outcomeAction, msg);
  }

  sendControl(msg: PvpControlMsg): void {
    this.safeSend(this.controlAction, msg);
  }
}

/**
 * Deterministic in-memory mock room hub for offline unit tests (simulates JSON serialization over the wire).
 */
export function createMockRoomHub(): {
  factoryFor: (peerId: string) => RoomFactory;
  injectRaw: (roomId: string, fromPeerId: string, namespace: string, payload: unknown) => void;
} {
  interface MockMember {
    peerId: string;
    handlers: Map<string, Set<(data: unknown, ctx: { peerId: string }) => void>>;
    joinListeners: Set<(ctx: { peerId: string }) => void>;
    leaveListeners: Set<(ctx: { peerId: string }) => void>;
  }

  const rooms = new Map<string, Map<string, MockMember>>();

  const getRoom = (roomId: string) => {
    let r = rooms.get(roomId);
    if (!r) {
      r = new Map();
      rooms.set(roomId, r);
    }
    return r;
  };

  const factoryFor = (peerId: string): RoomFactory => (roomId: string): P2pRoomLike => {
    const members = getRoom(roomId);
    const member: MockMember = {
      peerId,
      handlers: new Map(),
      joinListeners: new Set(),
      leaveListeners: new Set(),
    };
    const existingPeers = Array.from(members.values());
    members.set(peerId, member);
    let announcedToOthers = false;

    const announceHandshake = (listener: (ctx: { peerId: string }) => void) => {
      for (const other of existingPeers) {
        if (members.has(other.peerId)) listener({ peerId: other.peerId });
      }
      if (!announcedToOthers) {
        announcedToOthers = true;
        for (const other of existingPeers) {
          if (!members.has(other.peerId)) continue;
          for (const fn of other.joinListeners) fn({ peerId });
        }
      }
    };

    return {
      makeAction: <T = unknown>(namespace: string): P2pAction<T> => ({
        send: (data: T) => {
          // Simulate WebRTC JSON round-trip
          const wire = JSON.parse(JSON.stringify(data));
          for (const other of members.values()) {
            if (other.peerId === peerId) continue;
            const set = other.handlers.get(namespace);
            if (!set) continue;
            for (const fn of set) fn(wire, { peerId });
          }
        },
        onMessage: (handler) => {
          let set = member.handlers.get(namespace);
          if (!set) {
            set = new Set();
            member.handlers.set(namespace, set);
          }
          const wrapped = handler as (data: unknown, ctx: { peerId: string }) => void;
          set.add(wrapped);
          return () => {
            set?.delete(wrapped);
          };
        },
      }),
      onPeerJoin: (handler) => {
        member.joinListeners.add(handler);
        announceHandshake(handler);
        return () => {
          member.joinListeners.delete(handler);
        };
      },
      onPeerLeave: (handler) => {
        member.leaveListeners.add(handler);
        return () => {
          member.leaveListeners.delete(handler);
        };
      },
      leave: () => {
        if (!members.delete(peerId)) return;
        for (const other of members.values()) {
          for (const fn of other.leaveListeners) fn({ peerId });
        }
        if (members.size === 0) rooms.delete(roomId);
      },
    };
  };

  const injectRaw = (roomId: string, fromPeerId: string, namespace: string, payload: unknown) => {
    const members = rooms.get(roomId);
    if (!members) return;
    for (const other of members.values()) {
      if (other.peerId === fromPeerId) continue;
      const set = other.handlers.get(namespace);
      if (!set) continue;
      for (const fn of set) fn(payload, { peerId: fromPeerId });
    }
  };

  return { factoryFor, injectRaw };
}
