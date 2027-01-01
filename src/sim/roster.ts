import { createCareerState, sanitizeCareerState, todayDateKey, type CareerState } from './career';
import {
  DEFAULT_CHALLENGE_NAME,
  defaultArsenal,
  sanitizeChallenge,
  type ChallengeArsenal,
} from './challenge';
import { DEFAULT_PROFILE, INPUT_LIMITS, type PitcherBaseProfile } from './pitchModel';
import { clamp } from './rng';
import { mergeProfile } from './sanitize';

export const ROSTER_MAX = 8;
export const PLAYER_NAME_MAX = 16;
export const DEFAULT_PLAYER_NAME = 'マイ選手';
export const DEFAULT_PLAYER_ALPHA = 40;

export interface SavedPlayer {
  id: string;
  name: string;
  lefty: boolean;
  alpha: number;
  profile: PitcherBaseProfile;
  career: CareerState;
  arsenal: ChallengeArsenal;
  createdAt: number;
}

export interface PlayerRoster {
  v: 1;
  activeId: string;
  players: SavedPlayer[];
}

function sanitizeName(raw: unknown, fallback = DEFAULT_PLAYER_NAME): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim().slice(0, PLAYER_NAME_MAX);
  return trimmed.length > 0 ? trimmed : fallback;
}

function sanitizeAlpha(raw: unknown, fallback = DEFAULT_PLAYER_ALPHA): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return clamp(raw, ...INPUT_LIMITS.alpha);
}

function makeUniqueId(existing: readonly SavedPlayer[], base = 'p'): string {
  const used = new Set(existing.map((p) => p.id));
  let seq = existing.length + 1;
  let candidate = `${base}_${seq}`;
  while (used.has(candidate)) {
    seq += 1;
    candidate = `${base}_${seq}`;
  }
  return candidate;
}

function buildPlayer(
  opts: {
    id: string;
    name?: string;
    lefty?: boolean;
    alpha?: number;
    profile?: PitcherBaseProfile;
    career?: CareerState;
    arsenal?: ChallengeArsenal;
    createdAt?: number;
  },
  today: string,
): SavedPlayer {
  const lefty = Boolean(opts.lefty);
  const alpha = sanitizeAlpha(opts.alpha, DEFAULT_PLAYER_ALPHA);
  const profile = mergeProfile(DEFAULT_PROFILE, opts.profile ?? DEFAULT_PROFILE);
  const name = sanitizeName(opts.name, DEFAULT_PLAYER_NAME);
  const career = opts.career ? sanitizeCareerState(opts.career, today) : createCareerState(today);
  const baseArsenal = opts.arsenal
    ? (sanitizeChallenge(opts.arsenal) ?? defaultArsenal(profile, lefty))
    : { ...defaultArsenal(profile, lefty), name };
  const createdAt =
    typeof opts.createdAt === 'number' && Number.isFinite(opts.createdAt) && opts.createdAt >= 0
      ? Math.floor(opts.createdAt)
      : 0;

  return {
    id: opts.id,
    name,
    lefty,
    alpha,
    profile,
    career,
    arsenal: { ...baseArsenal, lefty, profile },
    createdAt,
  };
}

/** Creates a 1-player roster, migrating legacy single-player career & arsenal seamlessly when provided. */
export function createInitialRoster(
  today: string = todayDateKey(),
  legacyCareer?: CareerState,
  legacyArsenal?: ChallengeArsenal,
): PlayerRoster {
  const cleanArsenal = legacyArsenal ? sanitizeChallenge(legacyArsenal) : null;
  const migratedName =
    cleanArsenal && cleanArsenal.name !== DEFAULT_CHALLENGE_NAME
      ? sanitizeName(cleanArsenal.name, DEFAULT_PLAYER_NAME)
      : DEFAULT_PLAYER_NAME;
  const migratedAlpha = cleanArsenal?.pitches[0]?.input.alpha ?? DEFAULT_PLAYER_ALPHA;
  const player = buildPlayer(
    {
      id: 'p_1',
      name: migratedName,
      lefty: cleanArsenal?.lefty ?? false,
      alpha: migratedAlpha,
      profile: cleanArsenal?.profile ?? DEFAULT_PROFILE,
      career: legacyCareer,
      arsenal: cleanArsenal ?? undefined,
      createdAt: 0,
    },
    today,
  );
  return {
    v: 1,
    activeId: player.id,
    players: [player],
  };
}

/** Strictly sanitizes a persisted roster payload, clamping every nested player & career field. */
export function sanitizeRoster(raw: unknown, today: string = todayDateKey()): PlayerRoster {
  if (!raw || typeof raw !== 'object') return createInitialRoster(today);
  const obj = raw as Record<string, unknown>;
  if (obj.v !== 1 || !Array.isArray(obj.players)) return createInitialRoster(today);

  const seenIds = new Set<string>();
  const players: SavedPlayer[] = [];
  for (const item of obj.players) {
    if (players.length >= ROSTER_MAX) break;
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rawId = typeof rec.id === 'string' ? rec.id.trim().slice(0, 32) : '';
    const id = rawId && !seenIds.has(rawId) ? rawId : makeUniqueId(players);
    seenIds.add(id);

    const rawProfile =
      rec.profile && typeof rec.profile === 'object' ? (rec.profile as Partial<PitcherBaseProfile>) : DEFAULT_PROFILE;
    const cleanArsenal = sanitizeChallenge(rec.arsenal) ?? undefined;
    const player = buildPlayer(
      {
        id,
        name: typeof rec.name === 'string' ? rec.name : undefined,
        lefty: typeof rec.lefty === 'boolean' ? rec.lefty : cleanArsenal?.lefty ?? false,
        alpha: typeof rec.alpha === 'number' ? rec.alpha : cleanArsenal?.pitches[0]?.input.alpha,
        profile: mergeProfile(DEFAULT_PROFILE, rawProfile),
        career: sanitizeCareerState(rec.career, today),
        arsenal: cleanArsenal,
        createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : 0,
      },
      today,
    );
    players.push(player);
  }

  if (players.length === 0) return createInitialRoster(today);

  const rawActiveId = typeof obj.activeId === 'string' ? obj.activeId : '';
  const activeId = players.some((p) => p.id === rawActiveId) ? rawActiveId : players[0].id;

  return {
    v: 1,
    activeId,
    players,
  };
}

/** Returns the currently active player (always defined for any valid PlayerRoster). */
export function activePlayerOf(roster: PlayerRoster): SavedPlayer {
  return roster.players.find((p) => p.id === roster.activeId) ?? roster.players[0];
}

/** Creates a brand-new Lv.1 player (up to ROSTER_MAX = 8) and selects them as active. */
export function createRosterPlayer(
  roster: PlayerRoster,
  opts: { name: string; lefty: boolean; alpha?: number; createdAt?: number },
  today: string = todayDateKey(),
): PlayerRoster {
  if (roster.players.length >= ROSTER_MAX) return roster;
  const id = makeUniqueId(roster.players);
  const fallbackName = `選手${roster.players.length + 1}`;
  const name = sanitizeName(opts.name, fallbackName);
  const player = buildPlayer(
    {
      id,
      name,
      lefty: opts.lefty,
      alpha: opts.alpha ?? DEFAULT_PLAYER_ALPHA,
      profile: DEFAULT_PROFILE,
      career: createCareerState(today),
      createdAt: opts.createdAt ?? Date.now(),
    },
    today,
  );
  return {
    ...roster,
    activeId: player.id,
    players: [...roster.players, player],
  };
}

/** Switches the active player by ID (no-op if not found or already active). */
export function selectRosterPlayer(roster: PlayerRoster, id: string): PlayerRoster {
  if (roster.activeId === id) return roster;
  if (!roster.players.some((p) => p.id === id)) return roster;
  return { ...roster, activeId: id };
}

/** Renames a player by ID (ignores empty/whitespace-only names). */
export function renameRosterPlayer(roster: PlayerRoster, id: string, name: string): PlayerRoster {
  const trimmed = name.trim().slice(0, PLAYER_NAME_MAX);
  if (!trimmed) return roster;
  let changed = false;
  const players = roster.players.map((p) => {
    if (p.id !== id) return p;
    if (p.name === trimmed) return p;
    changed = true;
    const syncArsenalName = p.arsenal.name === p.name || p.arsenal.name === DEFAULT_CHALLENGE_NAME;
    return {
      ...p,
      name: trimmed,
      arsenal: syncArsenalName ? { ...p.arsenal, name: trimmed } : p.arsenal,
    };
  });
  return changed ? { ...roster, players } : roster;
}

/** Deletes a player by ID (never deletes the last remaining player; switches activeId cleanly if needed). */
export function deleteRosterPlayer(roster: PlayerRoster, id: string): PlayerRoster {
  if (roster.players.length <= 1) return roster;
  const idx = roster.players.findIndex((p) => p.id === id);
  if (idx < 0) return roster;
  const players = roster.players.filter((p) => p.id !== id);
  const activeId =
    roster.activeId === id
      ? players[Math.max(0, Math.min(idx - 1, players.length - 1))].id
      : roster.activeId;
  return {
    ...roster,
    activeId,
    players,
  };
}

/** Synchronizes live state fields back onto the active player in the roster. */
export function syncActivePlayer(
  roster: PlayerRoster,
  patch: Partial<Pick<SavedPlayer, 'career' | 'arsenal' | 'lefty' | 'alpha' | 'profile' | 'name'>>,
): PlayerRoster {
  let changed = false;
  const players = roster.players.map((p) => {
    if (p.id !== roster.activeId) return p;
    const nextName = patch.name !== undefined ? sanitizeName(patch.name, p.name) : p.name;
    const nextLefty = patch.lefty !== undefined ? Boolean(patch.lefty) : p.lefty;
    const nextAlpha = patch.alpha !== undefined ? sanitizeAlpha(patch.alpha, p.alpha) : p.alpha;
    const nextProfile = patch.profile !== undefined ? mergeProfile(DEFAULT_PROFILE, patch.profile) : p.profile;
    const nextCareer = patch.career ?? p.career;
    const nextArsenal = patch.arsenal ?? p.arsenal;
    changed = true;
    return {
      ...p,
      name: nextName,
      lefty: nextLefty,
      alpha: nextAlpha,
      profile: nextProfile,
      career: nextCareer,
      arsenal: { ...nextArsenal, lefty: nextLefty, profile: nextProfile },
    };
  });
  return changed ? { ...roster, players } : roster;
}
