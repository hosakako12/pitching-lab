import { describe, expect, it } from 'vitest';
import { CAREER_MAX_LEVEL, createCareerState, recordBullpenThrow } from './career';
import { defaultArsenal } from './challenge';
import { INPUT_LIMITS } from './pitchModel';
import {
  activePlayerOf,
  createInitialRoster,
  createRosterPlayer,
  DEFAULT_PLAYER_NAME,
  deleteRosterPlayer,
  PLAYER_NAME_MAX,
  renameRosterPlayer,
  ROSTER_MAX,
  sanitizeRoster,
  selectRosterPlayer,
  syncActivePlayer,
} from './roster';

describe('multi-player roster', () => {
  const TODAY = '2026-04-01';

  it('creates an initial 1-player roster and migrates legacy single-player career & arsenal', () => {
    const fresh = createInitialRoster(TODAY);
    expect(fresh.v).toBe(1);
    expect(fresh.players).toHaveLength(1);
    expect(fresh.activeId).toBe(fresh.players[0].id);
    expect(activePlayerOf(fresh).name).toBe(DEFAULT_PLAYER_NAME);
    expect(activePlayerOf(fresh).career.level).toBe(1);

    let legacyCareer = createCareerState(TODAY);
    for (let i = 0; i < 6; i++) {
      legacyCareer = recordBullpenThrow(legacyCareer, { recipeId: 'fourSeam', isStrike: true, today: TODAY }).state;
    }
    const legacyArsenal = {
      ...defaultArsenal({ vmax: 158, rpm0: 2550 }, true),
      name: '左のエース',
    };
    const migrated = createInitialRoster(TODAY, legacyCareer, legacyArsenal);
    const p = activePlayerOf(migrated);
    expect(p.name).toBe('左のエース');
    expect(p.lefty).toBe(true);
    expect(p.profile).toEqual({ vmax: 158, rpm0: 2550 });
    expect(p.career.level).toBe(legacyCareer.level);
    expect(p.career.counters.bullpenPitches).toBe(6);
  });

  it('registers up to ROSTER_MAX (8) independent players and starts each new player at Lv.1', () => {
    let roster = createInitialRoster(TODAY);
    // Level up player 1
    let p1Career = activePlayerOf(roster).career;
    for (let i = 0; i < 8; i++) {
      p1Career = recordBullpenThrow(p1Career, { recipeId: 'sweeper', isStrike: true, today: TODAY }).state;
    }
    roster = syncActivePlayer(roster, { career: p1Career });
    expect(activePlayerOf(roster).career.level).toBeGreaterThanOrEqual(2);

    // Add 7 more players (reaching 8 total)
    for (let i = 2; i <= ROSTER_MAX; i++) {
      roster = createRosterPlayer(roster, { name: `投手${i}`, lefty: i % 2 === 0, alpha: i * 5 }, TODAY);
      expect(roster.players).toHaveLength(i);
      const active = activePlayerOf(roster);
      expect(active.name).toBe(`投手${i}`);
      expect(active.lefty).toBe(i % 2 === 0);
      expect(active.career.level).toBe(1);
      expect(active.career.totalXp).toBe(0);
    }

    // 9th player is blocked
    const beforeCap = roster;
    const afterCap = createRosterPlayer(roster, { name: '9人目', lefty: false }, TODAY);
    expect(afterCap).toBe(beforeCap);
    expect(afterCap.players).toHaveLength(ROSTER_MAX);
  });

  it('switches, renames, and deletes players while never deleting the last remaining player', () => {
    let roster = createInitialRoster(TODAY);
    const firstId = roster.activeId;
    roster = createRosterPlayer(roster, { name: '速球派', lefty: false }, TODAY);
    const secondId = roster.activeId;
    roster = createRosterPlayer(roster, { name: '変則左腕', lefty: true, alpha: 0 }, TODAY);
    const thirdId = roster.activeId;

    // Switch back to second
    roster = selectRosterPlayer(roster, secondId);
    expect(roster.activeId).toBe(secondId);
    expect(activePlayerOf(roster).name).toBe('速球派');

    // Unknown id is ignored
    expect(selectRosterPlayer(roster, 'missing')).toBe(roster);

    // Rename trims & clamps length, ignores blank
    roster = renameRosterPlayer(roster, secondId, '   ');
    expect(activePlayerOf(roster).name).toBe('速球派');
    roster = renameRosterPlayer(roster, secondId, '  豪速球クローザー1234567890  ');
    expect(activePlayerOf(roster).name).toHaveLength(PLAYER_NAME_MAX);
    expect(activePlayerOf(roster).arsenal.name).toBe(activePlayerOf(roster).name);

    // Deleting active player switches activeId cleanly
    roster = deleteRosterPlayer(roster, secondId);
    expect(roster.players).toHaveLength(2);
    expect(roster.players.map((p) => p.id)).toEqual([firstId, thirdId]);
    expect(roster.activeId).toBe(firstId);

    // Delete remaining other player -> down to 1
    roster = deleteRosterPlayer(roster, thirdId);
    expect(roster.players).toHaveLength(1);

    // Guard: cannot delete the last remaining player
    const lastGuard = deleteRosterPlayer(roster, firstId);
    expect(lastGuard).toBe(roster);
    expect(lastGuard.players).toHaveLength(1);
  });

  it('sanitizes malformed/corrupted roster payloads cleanly', () => {
    expect(sanitizeRoster(null, TODAY).players).toHaveLength(1);
    expect(sanitizeRoster({ v: 99, players: [] }, TODAY).players).toHaveLength(1);

    const dirty = sanitizeRoster(
      {
        v: 1,
        activeId: 'nonexistent',
        players: [
          {
            id: 'dup',
            name: '  ' + 'X'.repeat(40),
            lefty: true,
            alpha: 999,
            profile: { vmax: 999, rpm0: -100 },
            career: { v: 1, level: 999, xp: 999, sp: 999, stats: { velocity: 99 } },
          },
          {
            id: 'dup',
            name: '   ',
            lefty: false,
            alpha: -999,
          },
        ],
      },
      TODAY,
    );

    expect(dirty.players).toHaveLength(2);
    expect(dirty.activeId).toBe(dirty.players[0].id);
    expect(dirty.players[0].id).not.toBe(dirty.players[1].id);
    expect(dirty.players[0].name).toHaveLength(PLAYER_NAME_MAX);
    expect(dirty.players[0].alpha).toBe(INPUT_LIMITS.alpha[1]);
    expect(dirty.players[0].career.level).toBe(CAREER_MAX_LEVEL);
    expect(dirty.players[1].name).toBe(DEFAULT_PLAYER_NAME);
    expect(dirty.players[1].alpha).toBe(INPUT_LIMITS.alpha[0]);
  });
});
