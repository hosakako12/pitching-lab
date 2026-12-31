import { TARGET_BOUNDS } from './bullpen';
import { CAREER_MAX_LEVEL, PITCHER_PERK_IDS, type PerkId } from './career';
import type { DuelFormat, DuelState } from './duel';
import { BALL_RADIUS_M, STRIKE_ZONE } from './physics';
import {
  DEFAULT_PROFILE,
  GRIP_STYLES,
  PITCH_RECIPES,
  resolveGripStyle,
  SEAM_GRIPS,
  toRelease,
  type GripStyleId,
  type PitcherBaseProfile,
  type PitcherInput,
  type SeamGripId,
} from './pitchModel';
import { clamp, SeededRng } from './rng';
import { mergeInput, mergeProfile } from './sanitize';

export interface ArsenalPitch {
  recipeId: string;
  labelJa: string;
  input: Omit<PitcherInput, 'lefty'>;
}

export interface ChallengeArsenal {
  v: 1;
  name: string;
  lefty: boolean;
  profile: PitcherBaseProfile;
  format: DuelFormat;
  pitches: ArsenalPitch[];
  /** Optional creator career level (1..50) stamped onto shared challenges */
  creatorLevel?: number;
  /** Optional unlocked pitcher perks stamped onto shared challenges */
  creatorPerks?: PerkId[];
}

export const ARSENAL_MIN = 2;
export const ARSENAL_MAX = 4;
export const CHALLENGE_NAME_MAX = 24;
export const DEFAULT_CHALLENGE_NAME = 'マイ投手';

const MAX_TOKEN_LEN = 4096;
const STARTER_IDS = ['fourSeam', 'sweeper', 'splitter'] as const;

const SEAM_IDS: readonly SeamGripId[] = ['four', 'two', 'index', 'middle', 'slider', 'split', 'change'];
const GRIP_IDS: readonly GripStyleId[] = ['standard', 'shallow', 'deep', 'spike', 'split', 'circle', 'threeFinger'];
const RECIPE_IDS: readonly string[] = PITCH_RECIPES.map((r) => r.id);

function stripLefty(input: PitcherInput): Omit<PitcherInput, 'lefty'> {
  const { lefty: _, ...rest } = input;
  return rest;
}

function roundTo(v: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
}

/** Starter 3-pitch arsenal (4シーム / スイーパー / スプリット). */
export function defaultArsenal(
  profile: PitcherBaseProfile = DEFAULT_PROFILE,
  lefty = false,
): ChallengeArsenal {
  const safeProfile = mergeProfile(DEFAULT_PROFILE, profile);
  const pitches: ArsenalPitch[] = STARTER_IDS.map((id) => {
    const r = PITCH_RECIPES.find((p) => p.id === id) ?? PITCH_RECIPES[0];
    return {
      recipeId: r.id,
      labelJa: r.nameJa,
      input: { ...r.input },
    };
  });
  return {
    v: 1,
    name: DEFAULT_CHALLENGE_NAME,
    lefty: Boolean(lefty),
    profile: safeProfile,
    format: 'inning',
    pitches,
  };
}

function sanitizePitch(raw: unknown): ArsenalPitch | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawInput = obj.input;
  if (!rawInput || typeof rawInput !== 'object') return null;
  const inp = rawInput as Record<string, unknown>;

  const recipe =
    typeof obj.recipeId === 'string'
      ? PITCH_RECIPES.find((r) => r.id === obj.recipeId)
      : undefined;
  const base: PitcherInput = { ...(recipe ?? PITCH_RECIPES[0]).input, lefty: false };

  // Require core numeric fields to be finite numbers so completely malformed items are rejected.
  for (const k of ['alpha', 'psi', 'tau', 'effort', 'grip'] as const) {
    if (typeof inp[k] !== 'number' || !Number.isFinite(inp[k])) return null;
  }
  if (typeof inp.seam !== 'string' || !Object.prototype.hasOwnProperty.call(SEAM_GRIPS, inp.seam)) return null;
  if (
    inp.gripStyle !== undefined &&
    (typeof inp.gripStyle !== 'string' || !Object.prototype.hasOwnProperty.call(GRIP_STYLES, inp.gripStyle))
  ) {
    return null;
  }

  // First merge seam/gripStyle/numbers (mergeInput drops seamMm if seam changed from base, so apply seamMm/press after).
  const step1 = mergeInput(base, {
    alpha: inp.alpha as number,
    psi: inp.psi as number,
    tau: inp.tau as number,
    seam: inp.seam as SeamGripId,
    gripStyle: (inp.gripStyle as GripStyleId | undefined) ?? resolveGripStyle({ seam: inp.seam as SeamGripId }),
    effort: inp.effort as number,
    grip: inp.grip as number,
    lefty: false,
  });
  const merged = mergeInput(step1, {
    seamMm: typeof inp.seamMm === 'number' && Number.isFinite(inp.seamMm) ? inp.seamMm : 0,
    press: typeof inp.press === 'number' && Number.isFinite(inp.press) ? inp.press : 0,
  });

  const rawLabel = typeof obj.labelJa === 'string' ? obj.labelJa.trim().slice(0, 20) : '';
  const labelJa = rawLabel || (recipe?.nameJa ?? PITCH_RECIPES[0].nameJa);
  return {
    recipeId: recipe?.id ?? PITCH_RECIPES[0].id,
    labelJa,
    input: stripLefty(merged),
  };
}

/** Strictly validates & clamps every field of a ChallengeArsenal; returns null if malformed. */
export function sanitizeChallenge(raw: unknown): ChallengeArsenal | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.v !== 1) return null;
  if (!Array.isArray(obj.pitches)) return null;

  const pitches: ArsenalPitch[] = [];
  for (const item of obj.pitches) {
    if (pitches.length >= ARSENAL_MAX) break;
    const clean = sanitizePitch(item);
    if (clean) pitches.push(clean);
  }
  if (pitches.length < ARSENAL_MIN) return null;

  const rawName = typeof obj.name === 'string' ? obj.name.trim().slice(0, CHALLENGE_NAME_MAX) : '';
  const name = rawName || DEFAULT_CHALLENGE_NAME;
  const lefty = typeof obj.lefty === 'boolean' ? obj.lefty : false;
  const format: DuelFormat = obj.format === 'atbat' || obj.format === 'inning' ? obj.format : 'inning';

  const rawProfile = obj.profile && typeof obj.profile === 'object' ? (obj.profile as Partial<PitcherBaseProfile>) : {};
  const profile = mergeProfile(DEFAULT_PROFILE, {
    vmax: typeof rawProfile.vmax === 'number' ? Math.round(rawProfile.vmax) : undefined,
    rpm0: typeof rawProfile.rpm0 === 'number' ? Math.round(rawProfile.rpm0) : undefined,
  });

  const creatorLevel =
    typeof obj.creatorLevel === 'number' && Number.isFinite(obj.creatorLevel)
      ? Math.round(clamp(obj.creatorLevel, 1, CAREER_MAX_LEVEL))
      : undefined;

  let creatorPerks: PerkId[] | undefined;
  if (Array.isArray(obj.creatorPerks)) {
    const cleanPerks: PerkId[] = [];
    for (const id of obj.creatorPerks) {
      if (typeof id === 'string' && PITCHER_PERK_IDS.includes(id as PerkId) && !cleanPerks.includes(id as PerkId)) {
        cleanPerks.push(id as PerkId);
      }
    }
    if (cleanPerks.length > 0) creatorPerks = cleanPerks;
  }

  return {
    v: 1,
    name,
    lefty,
    profile,
    format,
    pitches,
    ...(creatorLevel !== undefined ? { creatorLevel } : {}),
    ...(creatorPerks !== undefined ? { creatorPerks } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Compact URL-safe base64url codec
// ---------------------------------------------------------------------------------------------------------------------

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(token: string): Uint8Array | null {
  if (!token || token.length > MAX_TOKEN_LEN || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
  const padLen = (4 - (token.length % 4)) % 4;
  const b64 = token.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Compact packed format:
 * [1, name, lefty01, vmax, rpm0, format01, [ [recipeIdx, labelOrEmpty, alpha, psi, tau, seamIdx, gripIdx, effort, grip, seamMm?, press?], ... ]]
 */
export function encodeChallenge(c: ChallengeArsenal): string {
  const safe = sanitizeChallenge(c) ?? defaultArsenal(c.profile, c.lefty);
  const packedPitches = safe.pitches.map((p) => {
    const rIdx = Math.max(0, RECIPE_IDS.indexOf(p.recipeId));
    const recipe = PITCH_RECIPES[rIdx];
    const label = p.labelJa === recipe.nameJa ? '' : p.labelJa;
    const sIdx = Math.max(0, SEAM_IDS.indexOf(p.input.seam));
    const gIdx = Math.max(0, GRIP_IDS.indexOf(resolveGripStyle(p.input)));
    const row: Array<number | string> = [
      rIdx,
      label,
      roundTo(p.input.alpha, 1),
      roundTo(p.input.psi, 1),
      roundTo(p.input.tau, 1),
      sIdx,
      gIdx,
      roundTo(p.input.effort, 3),
      roundTo(p.input.grip, 3),
    ];
    const seamMm = p.input.seamMm ?? 0;
    const press = p.input.press ?? 0;
    if (seamMm !== 0 || press !== 0) {
      row.push(roundTo(seamMm, 1));
      if (press !== 0) row.push(roundTo(press, 2));
    }
    return row;
  });

  const payload: unknown[] = [
    1,
    safe.name === DEFAULT_CHALLENGE_NAME ? '' : safe.name,
    safe.lefty ? 1 : 0,
    Math.round(safe.profile.vmax),
    Math.round(safe.profile.rpm0),
    safe.format === 'atbat' ? 1 : 0,
    packedPitches,
  ];
  let perkMask = 0;
  if (safe.creatorPerks) {
    for (let i = 0; i < PITCHER_PERK_IDS.length; i++) {
      if (safe.creatorPerks.includes(PITCHER_PERK_IDS[i])) perkMask |= 1 << i;
    }
  }
  if ((safe.creatorLevel !== undefined && safe.creatorLevel > 1) || perkMask !== 0) {
    payload.push([safe.creatorLevel ?? 1, perkMask]);
  }
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  return bytesToBase64Url(bytes);
}

function unpackPayload(parsed: unknown): unknown {
  if (!Array.isArray(parsed)) return parsed;
  if (parsed.length < 7 || parsed[0] !== 1 || !Array.isArray(parsed[6])) return null;
  const [, rawName, rawLefty, rawVmax, rawRpm0, rawFmt, rawPitches, rawMeta] = parsed;
  const pitches = rawPitches.map((row: unknown) => {
    if (!Array.isArray(row) || row.length < 9) return null;
    const [rIdx, label, alpha, psi, tau, sIdx, gIdx, effort, grip, seamMm, press] = row;
    if (typeof rIdx !== 'number' || typeof sIdx !== 'number' || typeof gIdx !== 'number') return null;
    const recipe = PITCH_RECIPES[rIdx];
    const seam = SEAM_IDS[sIdx];
    const gripStyle = GRIP_IDS[gIdx];
    if (!recipe || !seam || !gripStyle) return null;
    return {
      recipeId: recipe.id,
      labelJa: typeof label === 'string' && label ? label : recipe.nameJa,
      input: {
        alpha,
        psi,
        tau,
        seam,
        gripStyle,
        effort,
        grip,
        ...(typeof seamMm === 'number' ? { seamMm } : {}),
        ...(typeof press === 'number' ? { press } : {}),
      },
    };
  });
  let creatorLevel: number | undefined;
  let creatorPerks: PerkId[] | undefined;
  if (Array.isArray(rawMeta) && rawMeta.length >= 2) {
    const [lv, mask] = rawMeta;
    if (typeof lv === 'number' && Number.isFinite(lv)) creatorLevel = lv;
    if (typeof mask === 'number' && Number.isFinite(mask)) {
      const m = Math.floor(mask);
      const list: PerkId[] = [];
      for (let i = 0; i < PITCHER_PERK_IDS.length; i++) {
        if ((m & (1 << i)) !== 0) list.push(PITCHER_PERK_IDS[i]);
      }
      if (list.length > 0) creatorPerks = list;
    }
  }
  return {
    v: 1,
    name: typeof rawName === 'string' && rawName ? rawName : DEFAULT_CHALLENGE_NAME,
    lefty: rawLefty === 1 || rawLefty === true,
    profile: { vmax: rawVmax, rpm0: rawRpm0 },
    format: rawFmt === 1 ? 'atbat' : 'inning',
    pitches,
    ...(creatorLevel !== undefined ? { creatorLevel } : {}),
    ...(creatorPerks !== undefined ? { creatorPerks } : {}),
  };
}

/** Safe decoder: never throws on malformed/corrupted input, validates & clamps everything. */
export function decodeChallenge(token: string): ChallengeArsenal | null {
  try {
    if (typeof token !== 'string') return null;
    const bytes = base64UrlToBytes(token.trim());
    if (!bytes) return null;
    const json = new TextDecoder().decode(bytes);
    const parsed: unknown = JSON.parse(json);
    return sanitizeChallenge(unpackPayload(parsed));
  } catch {
    return null;
  }
}

/** Builds a clean shareable URL preserving origin and pathname (works on localhost and GitHub Pages). */
export function buildChallengeUrl(c: ChallengeArsenal, baseHref?: string): string {
  const fallback = typeof window !== 'undefined' ? window.location.href : 'https://pitching-lab.local/';
  const url = new URL(baseHref ?? fallback);
  url.search = '';
  url.hash = '';
  url.searchParams.set('challenge', encodeChallenge(c));
  return url.toString();
}

/** Extracts and decodes `?challenge=...` from a URL query string. */
export function readChallengeFromSearch(search: string): ChallengeArsenal | null {
  try {
    const token = new URLSearchParams(search).get('challenge');
    return token ? decodeChallenge(token) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Count-aware pitching AI for challenge duels
// ---------------------------------------------------------------------------------------------------------------------

export interface ChallengePitchPick {
  index: number;
  pitch: ArsenalPitch;
  input: PitcherInput;
  targetX: number;
  targetZ: number;
}

const RISING_RECIPES: ReadonlySet<string> = new Set(['fourSeam', 'cutter']);
const { halfWidth: HW, zBottom: Z0, zTop: Z1 } = STRIKE_ZONE;

function pickCountCourse(
  rng: SeededRng,
  recipeId: string,
  isFastball: boolean,
  balls: number,
  strikes: number,
): [number, number] {
  const between = (a: number, b: number) => a + (b - a) * rng.next();
  const side = rng.next() < 0.5 ? -1 : 1;

  // Strike probability adapts to the count: throw strikes when behind, chase zones when ahead at 2 strikes.
  let strikeShare = 0.78;
  if (balls >= 2 && balls > strikes) {
    strikeShare = balls === 3 ? 0.96 : 0.9;
  } else if (strikes === 2) {
    strikeShare = balls <= 1 ? 0.42 : balls === 2 ? 0.65 : 0.88;
  }

  let x: number;
  let z: number;
  if (rng.next() < strikeShare) {
    // Behind in the count: stay more centered/safe; ahead at 2 strikes: paint corners.
    const heartProb = balls >= 2 && balls > strikes ? 0.38 : strikes === 2 ? 0.08 : 0.2;
    const heart = rng.next() < heartProb;
    x = heart ? between(-0.08, 0.08) : side * between(0.5, 0.96) * HW;
    z = heart
      ? between(0.66, 0.9)
      : isFastball && strikes === 2 && rng.next() < 0.45
        ? between(Z1 - 0.16, Z1 - 0.01)
        : rng.next() < 0.62
          ? between(Z0 + 0.01, Z0 + 0.22)
          : between(Z0 + 0.22, Z1 - 0.01);
  } else if (rng.next() < 0.45) {
    // Tempting chase off the edge
    x = side * between(HW + BALL_RADIUS_M + 0.02, HW + BALL_RADIUS_M + 0.09);
    z = between(Z0, Z1 - 0.16);
  } else {
    // High heat chase for fastballs, low dirt/bottom chase for breaking/off-speed
    x = between(-HW * 0.95, HW * 0.95);
    z = isFastball || RISING_RECIPES.has(recipeId)
      ? between(Z1 + BALL_RADIUS_M + 0.02, Z1 + BALL_RADIUS_M + 0.11)
      : between(Z0 - BALL_RADIUS_M - 0.13, Z0 - BALL_RADIUS_M - 0.02);
  }

  return [clamp(x, ...TARGET_BOUNDS.x), clamp(z, ...TARGET_BOUNDS.z)];
}

/**
 * Count-aware pitching AI for a ChallengeArsenal:
 * - Behind in count (balls >= 2 && balls > strikes): favors fastballs inside the strike zone.
 * - Putaway count (strikes === 2): favors breaking/off-speed & sequencing contrast vs prevIndex, targeting corners/chase.
 * - Early/even counts: mixes the arsenal while reducing back-to-back repeats.
 */
export function pickChallengePitch(
  arsenal: ChallengeArsenal,
  duel: Pick<DuelState, 'balls' | 'strikes'>,
  prevIndex: number | null,
  rng: SeededRng,
): ChallengePitchPick {
  const { pitches, lefty, profile } = arsenal;
  const { balls, strikes } = duel;

  const speeds = pitches.map((p) => toRelease({ ...p.input, lefty }, profile).kmh);
  const maxKmh = Math.max(...speeds);
  const minKmh = Math.min(...speeds);
  const spread = maxKmh - minKmh;

  const behind = balls >= 2 && balls > strikes;
  const putaway = strikes === 2;

  const weights = pitches.map((_, i) => {
    const isFast = spread < 4 ? i === 0 : speeds[i] >= maxKmh - 5;
    let w = 1;
    if (behind) {
      w = isFast ? 3.4 : 0.85;
    } else if (putaway) {
      w = isFast ? 0.8 : 2.3;
    } else {
      w = isFast ? 1.35 : 1.0;
    }
    if (prevIndex === i && pitches.length > 1) {
      w *= putaway ? 0.3 : 0.55;
    }
    return Math.max(0.05, w);
  });

  const total = weights.reduce((a, b) => a + b, 0);
  let roll = rng.next() * total;
  let pickedIndex = 0;
  for (let i = 0; i < weights.length; i++) {
    roll -= weights[i];
    if (roll < 0) {
      pickedIndex = i;
      break;
    }
  }

  const pitch = pitches[pickedIndex];
  const isFastball = spread < 4 ? pickedIndex === 0 : speeds[pickedIndex] >= maxKmh - 5;
  const [targetX, targetZ] = pickCountCourse(rng, pitch.recipeId, isFastball, balls, strikes);

  return {
    index: pickedIndex,
    pitch,
    input: { ...pitch.input, lefty },
    targetX,
    targetZ,
  };
}
