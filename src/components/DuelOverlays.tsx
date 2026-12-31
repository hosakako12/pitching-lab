import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, Award, Check, Copy, LogOut, RotateCcw, Sparkles, Swords } from 'lucide-react';
import { uiTick } from '../audio/uiTick';
import { careerRankOf, PERKS } from '../sim/career';
import { DUEL_FORMAT_JA, summarizeDuel } from '../sim/duel';
import { toRelease } from '../sim/pitchModel';
import { usePitchStore } from '../store/usePitchStore';
import { countUpText, popElement } from './uiMotion';

/** Overlay shown when landing on a `?challenge=...` URL before the first pitch is thrown. */
export const IncomingChallengeCard: React.FC = () => {
  const incoming = usePitchStore((s) => s.incomingChallenge);
  const startChallengeDuel = usePitchStore((s) => s.startChallengeDuel);
  const dismissIncomingChallenge = usePitchStore((s) => s.dismissIncomingChallenge);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!incoming) return;
    const anim = popElement(cardRef.current, { scaleFrom: 0.88, yFrom: 14, duration: 440, bounce: 0.36 });
    return () => anim.cancel();
  }, [incoming]);

  const maxKmh = useMemo(() => {
    if (!incoming) return 0;
    return Math.round(
      Math.max(
        ...incoming.pitches.map((p) => toRelease({ ...p.input, lefty: incoming.lefty }, incoming.profile).kmh),
      ),
    );
  }, [incoming]);

  if (!incoming) return null;

  return (
    <div className="duel-overlay" role="dialog" aria-modal="true" aria-label="挑戦状が届きました">
      <div ref={cardRef} className="duel-card incoming">
        <span className="duel-eyebrow">
          <Swords size={13} strokeWidth={2} aria-hidden="true" />
          挑戦状が届きました
        </span>
        <h2>{incoming.name}</h2>
        {incoming.creatorLevel !== undefined && (
          <div className="duel-creator-meta">
            <span
              className="career-rank-badge"
              style={{
                color: careerRankOf(incoming.creatorLevel).color,
                borderColor: `${careerRankOf(incoming.creatorLevel).color}66`,
                background: `${careerRankOf(incoming.creatorLevel).color}1c`,
              }}
            >
              <Award size={11} strokeWidth={2.2} aria-hidden="true" />
              {careerRankOf(incoming.creatorLevel).nameJa} Lv.{incoming.creatorLevel}
            </span>
          </div>
        )}
        <p className="duel-sub">
          {incoming.lefty ? '左投' : '右投'} · 最速 {maxKmh} km/h · 持ち球 {incoming.pitches.length}球種 · {DUEL_FORMAT_JA[incoming.format]}
        </p>
        {incoming.creatorPerks && incoming.creatorPerks.length > 0 && (
          <div className="duel-perks" aria-label="挑戦者の投手特能">
            {incoming.creatorPerks.map((id) => (
              <span key={id} className={`perk-pill ${PERKS[id].tier} on`}>
                {PERKS[id].nameJa}
              </span>
            ))}
          </div>
        )}
        <div className="duel-chips" aria-label="持ち球">
          {incoming.pitches.map((p, i) => (
            <span key={`${p.recipeId}-${i}`} className="duel-chip">{p.labelJa}</span>
          ))}
        </div>
        <div className="duel-card-actions">
          <button
            type="button"
            className="duel-btn primary"
            onClick={() => {
              uiTick('throw');
              startChallengeDuel(incoming, true);
            }}
          >
            挑戦を受ける
          </button>
          <button
            type="button"
            className="duel-btn ghost"
            onClick={() => {
              uiTick('menu');
              dismissIncomingChallenge();
            }}
          >
            通常練習に戻る
          </button>
        </div>
      </div>
    </div>
  );
};

/** Serious match summary card shown once a 1-at-bat or 1-inning match ends. */
export const DuelResultCard: React.FC = () => {
  const duel = usePitchStore((s) => s.duelState);
  const phase = usePitchStore((s) => s.bullpenPhase);
  const mode = usePitchStore((s) => s.battingPitchMode);
  const challenge = usePitchStore((s) => s.activeChallenge);
  const pvp = usePitchStore((s) => s.pvp);
  const career = usePitchStore((s) => s.career);
  const lastDuelGrant = usePitchStore((s) => s.lastDuelGrant);
  const restartDuel = usePitchStore((s) => s.restartDuel);
  const rematchPvp = usePitchStore((s) => s.rematchPvp);
  const swapPvpRoles = usePitchStore((s) => s.swapPvpRoles);
  const leavePvpRoom = usePitchStore((s) => s.leavePvpRoom);
  const setShowChallengeSheet = usePitchStore((s) => s.setShowChallengeSheet);
  const setShowCareerSheet = usePitchStore((s) => s.setShowCareerSheet);
  const exitChallengeToFree = usePitchStore((s) => s.exitChallengeToFree);
  const [copied, setCopied] = useState(false);

  const cardRef = useRef<HTMLDivElement>(null);
  const xpRef = useRef<HTMLSpanElement>(null);
  const runsRef = useRef<HTMLElement>(null);
  const whiffRef = useRef<HTMLSpanElement>(null);
  const perksRef = useRef<HTMLDivElement>(null);

  const summary = useMemo(() => (duel ? summarizeDuel(duel) : null), [duel]);
  const visible = Boolean(duel && duel.over && phase !== 'play' && summary);
  const isPvp = pvp.status !== 'idle';

  useEffect(() => {
    if (!visible || !duel || !summary) return;
    const handles = [
      popElement(cardRef.current, { scaleFrom: 0.88, yFrom: 14, duration: 450, bounce: 0.36 }),
      countUpText(runsRef.current, duel.runs, (v) => `${v}`, 520),
      countUpText(whiffRef.current, summary.whiffRatePct, (v) => `${v}`, 560),
    ];
    if (lastDuelGrant) {
      handles.push(countUpText(xpRef.current, lastDuelGrant.xpGained, (v) => `+${v} XP`, 680));
      if (lastDuelGrant.newPerks.length > 0) {
        handles.push(popElement(perksRef.current, { scaleFrom: 0.8, yFrom: 6, duration: 500, bounce: 0.45 }));
      }
    }
    return () => {
      for (const h of handles) h.cancel();
    };
  }, [visible, duel, summary, lastDuelGrant]);

  if (!visible || !duel || !summary) return null;

  const challengeName = isPvp
    ? `LIVE P2P vs ${pvp.peerName ?? '対戦相手'}`
    : mode === 'challenge' && challenge
      ? challenge.name
      : undefined;

  const handleCopy = async () => {
    uiTick('toggle');
    const text = summary.shareTextJa(challengeName);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }
    } catch {
      // ignore clipboard unavailability
    }
  };

  return (
    <div className="duel-overlay" role="dialog" aria-modal="true" aria-label="真剣勝負の結果">
      <div ref={cardRef} className="duel-card result">
        <span className="duel-eyebrow">
          {challengeName ? `${isPvp ? '' : '挑戦状: '}${challengeName} · ` : ''}
          {duel.format === 'atbat' ? '1打席決着' : '1イニング終了'}
        </span>
        <h2>{duel.format === 'atbat' ? (duel.lastEventJa ?? '打席終了') : `${duel.runs} 得点`}</h2>
        {duel.format === 'inning' && duel.lastEventJa && (
          <p className="duel-sub">{duel.lastEventJa}</p>
        )}

        <dl className="duel-stats">
          <div>
            <dt>得点</dt>
            <dd ref={runsRef}>{duel.runs}</dd>
          </div>
          <div>
            <dt>安打 / HR</dt>
            <dd>{duel.hits}<small> ({duel.hrs}HR)</small></dd>
          </div>
          <div>
            <dt>三振 / 四球</dt>
            <dd>{duel.strikeouts}<small> / {duel.walks}</small></dd>
          </div>
          <div>
            <dt>空振り率</dt>
            <dd><span ref={whiffRef}>{summary.whiffRatePct}</span><small>%</small></dd>
          </div>
          <div>
            <dt>タイミング誤差</dt>
            <dd>{summary.avgTimingErrMs !== null ? `${summary.avgTimingErrMs}` : '—'}<small>{summary.avgTimingErrMs !== null ? 'ms' : ''}</small></dd>
          </div>
          <div>
            <dt>球数 / 最速</dt>
            <dd>{duel.pitches}<small>球{summary.maxKmh !== null ? ` · ${summary.maxKmh}km/h` : ''}</small></dd>
          </div>
        </dl>

        {summary.toughestPitchJa && (
          <p className="duel-toughest">
            最も手強かった球: <strong>{summary.toughestPitchJa}</strong>
          </p>
        )}

        {lastDuelGrant && (
          <div className="duel-growth" aria-label="獲得経験値と成長">
            <div className="duel-growth-top">
              <span ref={xpRef} className="duel-growth-xp">+{lastDuelGrant.xpGained} XP</span>
              {lastDuelGrant.leveledUp && (
                <span className="duel-growth-lv">
                  LEVEL UP! Lv.{lastDuelGrant.prevLevel} → Lv.{lastDuelGrant.newLevel}
                  {lastDuelGrant.spGained > 0 ? ` (+${lastDuelGrant.spGained} 特訓P)` : ''}
                </span>
              )}
              {!lastDuelGrant.leveledUp && lastDuelGrant.spGained > 0 && (
                <span className="duel-growth-lv">+{lastDuelGrant.spGained} 特訓P</span>
              )}
            </div>
            {lastDuelGrant.newPerks.length > 0 && (
              <div ref={perksRef} className="duel-growth-perks">
                {lastDuelGrant.newPerks.map((id) => (
                  <span key={id} className={`perk-pill mini ${PERKS[id].tier} on`}>
                    特能習得: {PERKS[id].nameJa}
                  </span>
                ))}
              </div>
            )}
            {lastDuelGrant.completedMissions.length > 0 && (
              <small className="duel-growth-mission">
                ミッション達成: {lastDuelGrant.completedMissions.join(' / ')}
              </small>
            )}
          </div>
        )}

        <div className="duel-card-actions">
          {isPvp ? (
            <>
              <button
                type="button"
                className="duel-btn primary"
                onClick={() => {
                  uiTick('throw');
                  rematchPvp();
                }}
              >
                <RotateCcw size={15} strokeWidth={2} aria-hidden="true" />
                <span>再戦する</span>
              </button>
              <div className="duel-btn-pair">
                <button
                  type="button"
                  className="duel-btn secondary"
                  onClick={() => {
                    uiTick('toggle');
                    swapPvpRoles();
                  }}
                >
                  <ArrowLeftRight size={14} strokeWidth={1.9} aria-hidden="true" />
                  <span>攻守交代</span>
                </button>
                <button type="button" className="duel-btn secondary" onClick={handleCopy}>
                  {copied ? <Check size={14} strokeWidth={2.2} aria-hidden="true" /> : <Copy size={14} strokeWidth={1.9} aria-hidden="true" />}
                  <span>{copied ? 'コピー済' : '結果をコピー'}</span>
                </button>
              </div>
              <button
                type="button"
                className="duel-btn ghost"
                onClick={() => {
                  uiTick('menu');
                  leavePvpRoom();
                }}
              >
                <LogOut size={14} strokeWidth={1.9} aria-hidden="true" />
                <span>ルーム退出</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="duel-btn primary"
                onClick={() => {
                  uiTick('throw');
                  restartDuel();
                }}
              >
                <RotateCcw size={15} strokeWidth={2} aria-hidden="true" />
                <span>もう一度挑戦</span>
              </button>
              <button
                type="button"
                className={`duel-btn ${career.sp > 0 ? 'growth-cta' : 'secondary'}`}
                onClick={() => {
                  uiTick('menu');
                  setShowCareerSheet(true);
                }}
              >
                <Sparkles size={14} strokeWidth={2} aria-hidden="true" />
                <span>マイ選手を育成{career.sp > 0 ? `（特訓P ${career.sp}）` : `（Lv.${career.level}）`}</span>
              </button>
              <div className="duel-btn-pair">
                <button type="button" className="duel-btn secondary" onClick={handleCopy}>
                  {copied ? <Check size={14} strokeWidth={2.2} aria-hidden="true" /> : <Copy size={14} strokeWidth={1.9} aria-hidden="true" />}
                  <span>{copied ? 'コピー済' : '結果をコピー'}</span>
                </button>
                <button
                  type="button"
                  className="duel-btn secondary"
                  onClick={() => {
                    uiTick('menu');
                    setShowChallengeSheet(true);
                  }}
                >
                  <Swords size={14} strokeWidth={1.9} aria-hidden="true" />
                  <span>自分の挑戦状を作る</span>
                </button>
              </div>
              <button
                type="button"
                className="duel-btn ghost"
                onClick={() => {
                  uiTick('menu');
                  exitChallengeToFree();
                }}
              >
                通常練習に戻る
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
