import React, { useMemo, useState } from 'react';
import { Check, Copy, Play, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { uiTick } from '../audio/uiTick';
import { TARGET_HOME } from '../sim/bullpen';
import {
  ARSENAL_MAX, ARSENAL_MIN, buildChallengeUrl, CHALLENGE_NAME_MAX, type ChallengeArsenal,
} from '../sim/challenge';
import { CAREER_MAX_LEVEL, careerBreakScale, careerRankOf, PERKS, PITCHER_PERK_IDS } from '../sim/career';
import { DUEL_FORMAT_JA, type DuelFormat } from '../sim/duel';
import { simulateBreakingPitch } from '../sim/pitchModel';
import { activePlayerOf } from '../sim/roster';
import { usePitchStore } from '../store/usePitchStore';
import { signed } from './format';
import { Sheet } from './Sheet';

const FORMAT_OPTIONS: Array<[DuelFormat, string]> = [
  ['inning', DUEL_FORMAT_JA.inning],
  ['atbat', DUEL_FORMAT_JA.atbat],
];

export const ChallengeSheetModal: React.FC = () => {
  const show = usePitchStore((s) => s.showChallengeSheet);
  const setShow = usePitchStore((s) => s.setShowChallengeSheet);
  const roster = usePitchStore((s) => s.roster);
  const myArsenal = usePitchStore((s) => s.myArsenal);
  const profile = usePitchStore((s) => s.profile);
  const lefty = usePitchStore((s) => s.input.lefty);
  const career = usePitchStore((s) => s.career);
  const currentResult = usePitchStore((s) => s.currentResult);
  const selectPlayer = usePitchStore((s) => s.selectPlayer);
  const addCurrentPitchToArsenal = usePitchStore((s) => s.addCurrentPitchToArsenal);
  const removeArsenalPitch = usePitchStore((s) => s.removeArsenalPitch);
  const updateArsenalMeta = usePitchStore((s) => s.updateArsenalMeta);
  const resetMyArsenal = usePitchStore((s) => s.resetMyArsenal);
  const startChallengeDuel = usePitchStore((s) => s.startChallengeDuel);

  const [copied, setCopied] = useState(false);
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);

  const unlockedPitcherPerks = useMemo(
    () => career.perks.filter((id) => PITCHER_PERK_IDS.includes(id)),
    [career.perks],
  );
  const rank = careerRankOf(career.level);
  const breakScale = careerBreakScale(career);
  const breakPct = Math.round(breakScale * 100);
  const activePlayer = activePlayerOf(roster);

  // Sync live handedness, pitcher level, career rank & pitcher perks so shared challenge matches the player.
  const liveArsenal: ChallengeArsenal = useMemo(
    () => ({
      ...myArsenal,
      lefty,
      profile,
      creatorLevel: career.level,
      ...(unlockedPitcherPerks.length > 0 ? { creatorPerks: unlockedPitcherPerks } : {}),
    }),
    [myArsenal, lefty, profile, career.level, unlockedPitcherPerks],
  );

  const pitchStats = useMemo(
    () =>
      show
        ? liveArsenal.pitches.map((p) =>
            simulateBreakingPitch({
              input: { ...p.input, lefty: liveArsenal.lefty },
              profile: liveArsenal.profile,
              compareMode: 'aim_zone',
              targetX: TARGET_HOME[0],
              targetZ: TARGET_HOME[1],
              breakScale,
            }),
          )
        : [],
    [show, liveArsenal, breakScale],
  );

  if (!show) return null;

  const canAdd = liveArsenal.pitches.length < ARSENAL_MAX;
  const canRemove = liveArsenal.pitches.length > ARSENAL_MIN;

  const handleCopyUrl = async () => {
    uiTick('toggle');
    const url = buildChallengeUrl(liveArsenal);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setFallbackUrl(null);
        setTimeout(() => setCopied(false), 2200);
        return;
      }
    } catch {
      // fall through to manual display
    }
    setFallbackUrl(url);
  };

  const handleSelfTest = () => {
    uiTick('throw');
    startChallengeDuel(liveArsenal);
  };

  return (
    <Sheet title="マイ投手・挑戦状" onClose={() => setShow(false)}>
      {roster.players.length > 1 && (
        <div className="roster-chips compact" role="tablist" aria-label="選手切替">
          {roster.players.map((p) => {
            const isActive = p.id === roster.activeId;
            return (
              <button
                key={p.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={`roster-chip${isActive ? ' on' : ''}`}
                onClick={() => {
                  if (!isActive) {
                    uiTick('toggle');
                    selectPlayer(p.id);
                  }
                }}
              >
                <span className="roster-hand">{p.lefty ? '左' : '右'}</span>
                <span className="roster-chip-name">{p.name}</span>
                <small className="roster-chip-lv">
                  {p.career.level >= CAREER_MAX_LEVEL ? 'MAX' : `Lv.${p.career.level}`}
                </small>
              </button>
            );
          })}
        </div>
      )}

      <div className="challenge-meta-pill">
        <strong>{activePlayer.name}</strong>
        <span>{lefty ? '左投' : '右投'}</span>
        <span>最速 {Math.round(profile.vmax)} km/h</span>
        <span>変化量 {breakPct}%</span>
      </div>

      <div className="challenge-stamp-pill" aria-label="挑戦状に刻印されるランクと特能">
        <span className="stamp-label">刻印</span>
        <span className="stamp-rank" style={{ color: rank.color }}>
          {rank.nameJa} {career.level >= CAREER_MAX_LEVEL ? `Lv.${CAREER_MAX_LEVEL} MAX` : `Lv.${career.level}`}
        </span>
        {unlockedPitcherPerks.map((id) => (
          <span key={id} className={`perk-pill mini ${PERKS[id].tier} on`}>
            {PERKS[id].nameJa}
          </span>
        ))}
      </div>

      <div className="field">
        <span>挑戦状の名前</span>
        <input
          type="text"
          className="challenge-input"
          value={myArsenal.name}
          maxLength={CHALLENGE_NAME_MAX}
          placeholder="投手名 / セット名"
          aria-label="挑戦状のタイトル"
          onChange={(e) => updateArsenalMeta({ name: e.target.value })}
        />
      </div>

      <div className="field" role="group" aria-label="勝負ルール">
        <span>勝負ルール</span>
        <div className="segment">
          {FORMAT_OPTIONS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={myArsenal.format === id ? 'on' : ''}
              aria-pressed={myArsenal.format === id}
              onClick={() => {
                if (myArsenal.format !== id) uiTick('toggle');
                updateArsenalMeta({ format: id });
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="challenge-section-head">
        <span>持ち球（{liveArsenal.pitches.length} / {ARSENAL_MAX}球種）</span>
        <button
          type="button"
          className="quiet"
          onClick={() => {
            uiTick('toggle');
            resetMyArsenal();
          }}
        >
          <RotateCcw size={12} strokeWidth={1.8} aria-hidden="true" /> 初期セット
        </button>
      </div>

      <ul className="arsenal-list">
        {liveArsenal.pitches.map((p, i) => {
          const st = pitchStats[i];
          return (
            <li key={`${p.recipeId}-${i}`} className="arsenal-item">
              <span className="arsenal-dot" style={{ background: st?.pitchColor ?? '#38bdf8' }} aria-hidden="true" />
              <div className="arsenal-info">
                <strong>{p.labelJa}</strong>
                {st && (
                  <small>
                    {Math.round(st.release.kmh)} km/h · {Math.round(st.release.rpm)} rpm · 横{signed(st.hbCm)} / 縦{signed(st.ivbCm)} cm
                  </small>
                )}
              </div>
              <button
                type="button"
                className="arsenal-del"
                aria-label={`${p.labelJa}を削除`}
                aria-disabled={!canRemove}
                disabled={!canRemove}
                onClick={() => {
                  uiTick('toggle');
                  removeArsenalPitch(i);
                }}
              >
                <Trash2 size={15} strokeWidth={1.7} />
              </button>
            </li>
          );
        })}
      </ul>

      <button
        type="button"
        className="challenge-add"
        disabled={!canAdd}
        aria-disabled={!canAdd}
        onClick={() => {
          uiTick('toggle');
          addCurrentPitchToArsenal();
        }}
      >
        <Plus size={16} strokeWidth={2} aria-hidden="true" />
        <span>
          {canAdd
            ? `いまの球を追加（${currentResult.pitchLabelJa} ${Math.round(currentResult.release.kmh)}km/h）`
            : '上限4球種（入れ替えるには1球削除）'}
        </span>
      </button>

      <div className="challenge-cta-row">
        <button type="button" className="challenge-btn secondary" onClick={handleSelfTest}>
          <Play size={15} strokeWidth={2} aria-hidden="true" />
          <span>自分で打つ</span>
        </button>
        <button type="button" className="challenge-btn primary" onClick={handleCopyUrl}>
          {copied ? <Check size={15} strokeWidth={2.2} aria-hidden="true" /> : <Copy size={15} strokeWidth={1.9} aria-hidden="true" />}
          <span>{copied ? 'コピー完了' : '挑戦URLをコピー'}</span>
        </button>
      </div>

      {fallbackUrl && (
        <div className="challenge-url-box">
          <small>挑戦URL</small>
          <input
            type="text"
            readOnly
            value={fallbackUrl}
            aria-label="挑戦状URL"
            onFocus={(e) => e.currentTarget.select()}
          />
        </div>
      )}
    </Sheet>
  );
};
