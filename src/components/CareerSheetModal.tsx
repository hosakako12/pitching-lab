import React, { useEffect, useRef, useState } from 'react';
import { Award, Check, Plus, RotateCcw, Sparkles, Trash2 } from 'lucide-react';
import { uiTick } from '../audio/uiTick';
import {
  CAREER_MAX_LEVEL,
  CAREER_STAT_KEYS,
  CAREER_STAT_MAX,
  careerRankOf,
  masteryRankOf,
  PERK_LIST,
  PERKS,
  statGradeOf,
  xpForNextLevel,
  type CareerStatKey,
  type PerkSpec,
} from '../sim/career';
import { PITCH_RECIPES } from '../sim/pitchModel';
import { usePitchStore } from '../store/usePitchStore';
import { Sheet } from './Sheet';
import { countUpText, popElement, pulseUpgrade, type MotionHandle } from './uiMotion';

const STAT_META: Readonly<Record<CareerStatKey, { labelJa: string; side: 'pitcher' | 'batter'; effect: (v: number) => string }>> = {
  velocity: { labelJa: '球速', side: 'pitcher', effect: (v) => `+${(v * 1.2).toFixed(1)} km/h` },
  spin: { labelJa: 'スピン', side: 'pitcher', effect: (v) => `+${v * 40} rpm` },
  command: { labelJa: '制球', side: 'pitcher', effect: (v) => `ブレ -${(v * 4.5).toFixed(1)}%` },
  power: { labelJa: 'パワー', side: 'batter', effect: (v) => `初速 +${(v * 1.2).toFixed(1)}%` },
  meet: { labelJa: 'ミート', side: 'batter', effect: (v) => `カーソル +${v * 2}%` },
};

const PITCHER_PERKS: readonly PerkSpec[] = PERK_LIST.filter((p) => p.side === 'pitcher');
const BATTER_PERKS: readonly PerkSpec[] = PERK_LIST.filter((p) => p.side === 'batter');

const RECIPE_LABELS: Readonly<Record<string, { shortJa: string; color: string }>> = Object.fromEntries(
  PITCH_RECIPES.map((r) => [r.id, { shortJa: r.shortJa, color: r.color }]),
);

const PerkCard: React.FC<{ spec: PerkSpec; unlocked: boolean; count: number }> = ({ spec, unlocked, count }) => {
  const shown = Math.min(count, spec.target);
  const pct = Math.round((shown / spec.target) * 100);
  return (
    <div className={`perk-card ${spec.tier}${unlocked ? ' unlocked' : ''}`}>
      <div className="perk-top">
        <span className={`perk-pill ${spec.tier}${unlocked ? ' on' : ''}`}>{spec.nameJa}</span>
        {unlocked ? (
          <span className="perk-done">
            <Check size={11} strokeWidth={2.4} aria-hidden="true" /> 習得済
          </span>
        ) : (
          <span className="perk-prog">{shown} / {spec.target}</span>
        )}
      </div>
      <p className="perk-effect">{spec.effectJa}</p>
      {!unlocked && (
        <>
          <div className="perk-bar" aria-hidden="true">
            <i style={{ width: `${pct}%` }} />
          </div>
          <small className="perk-cond">{spec.descJa}</small>
        </>
      )}
    </div>
  );
};

export const CareerSheetModal: React.FC = () => {
  const show = usePitchStore((s) => s.showCareerSheet);
  const setShow = usePitchStore((s) => s.setShowCareerSheet);
  const career = usePitchStore((s) => s.career);
  const spendCareerPoint = usePitchStore((s) => s.spendCareerPoint);
  const resetCareerStats = usePitchStore((s) => s.resetCareerStats);
  const resetCareerAll = usePitchStore((s) => s.resetCareerAll);
  const [confirmReset, setConfirmReset] = useState(false);
  const statRowRefs = useRef<Partial<Record<CareerStatKey, HTMLDivElement | null>>>({});
  const activePulses = useRef<MotionHandle[]>([]);
  const totalXpRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!show) return;
    const h = countUpText(totalXpRef.current, career.totalXp, (v) => `累計 ${v} XP`, 520);
    return () => h.cancel();
  }, [show, career.totalXp]);

  useEffect(() => {
    const pulses = activePulses.current;
    return () => {
      for (const p of pulses) p.cancel();
      pulses.length = 0;
    };
  }, [show]);

  if (!show) return null;

  const rank = careerRankOf(career.level);
  const isMax = career.level >= CAREER_MAX_LEVEL;
  const nextReq = xpForNextLevel(career.level);
  const xpPct = isMax ? 100 : Math.min(100, Math.round((career.xp / nextReq) * 100));
  const totalAllocated = CAREER_STAT_KEYS.reduce((sum, k) => sum + career.stats[k], 0);

  const masteryEntries = Object.entries(career.pitchMastery)
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1]);

  const handleClose = () => {
    setConfirmReset(false);
    setShow(false);
  };

  return (
    <Sheet title="マイ選手・育成" onClose={handleClose}>
      <div className="career-hero">
        <div className="career-hero-top">
          <div className="career-rank-wrap">
            <span
              className="career-rank-badge"
              style={{
                color: rank.color,
                borderColor: `${rank.color}66`,
                background: `${rank.color}1c`,
              }}
            >
              <Award size={12} strokeWidth={2.2} aria-hidden="true" />
              {rank.nameJa}
            </span>
            <strong className="career-lv">Lv.{career.level}</strong>
          </div>
          <span className={`career-sp-badge${career.sp > 0 ? ' active' : ''}`}>
            <Sparkles size={12} strokeWidth={2.1} aria-hidden="true" />
            特訓P: <b>{career.sp}</b>
          </span>
        </div>

        <div className="career-xp-bar" role="progressbar" aria-valuenow={xpPct} aria-valuemin={0} aria-valuemax={100} aria-label="経験値">
          <i style={{ width: `${xpPct}%`, background: rank.color }} />
        </div>
        <div className="career-xp-meta">
          <span ref={totalXpRef}>累計 {career.totalXp} XP</span>
          <span>{isMax ? 'MAX LEVEL' : `次まであと ${Math.max(0, nextReq - career.xp)} XP`}</span>
        </div>
      </div>

      <section className="career-sec" aria-label="能力育成">
        <div className="career-sec-head">
          <h3>能力育成</h3>
          {totalAllocated > 0 && (
            <button
              type="button"
              className="quiet"
              onClick={() => {
                uiTick('toggle');
                resetCareerStats();
              }}
            >
              <RotateCcw size={12} strokeWidth={1.8} aria-hidden="true" /> ポイント振り直し
            </button>
          )}
        </div>

        <div className="career-stats">
          {CAREER_STAT_KEYS.map((key) => {
            const val = career.stats[key];
            const grade = statGradeOf(val);
            const meta = STAT_META[key];
            const canSpend = career.sp > 0 && val < CAREER_STAT_MAX;
            return (
              <div
                key={key}
                ref={(el) => {
                  statRowRefs.current[key] = el;
                }}
                className="career-stat-row"
              >
                <span className="career-stat-name">{meta.labelJa}</span>
                <span className={`career-grade g-${grade}`}>{grade}</span>
                <div className="career-stat-mid">
                  <div className="career-segs" aria-hidden="true">
                    {Array.from({ length: CAREER_STAT_MAX }, (_, idx) => (
                      <i key={idx} className={idx < val ? `on g-${grade}` : ''} />
                    ))}
                  </div>
                  <small className="career-stat-eff">{meta.effect(val)}</small>
                </div>
                <button
                  type="button"
                  className="career-plus"
                  disabled={!canSpend}
                  aria-disabled={!canSpend}
                  aria-label={`${meta.labelJa}を+1強化`}
                  onClick={() => {
                    uiTick('toggle');
                    spendCareerPoint(key);
                    const handle = pulseUpgrade(statRowRefs.current[key] ?? null);
                    activePulses.current.push(handle);
                  }}
                >
                  <Plus size={13} strokeWidth={2.4} aria-hidden="true" />1
                </button>
              </div>
            );
          })}
        </div>
      </section>

      <section className="career-sec" aria-label="特殊能力">
        <div className="career-sec-head">
          <h3>特殊能力（{career.perks.length} / {PERK_LIST.length}）</h3>
        </div>
        <p className="career-sub-label">投手特能（挑戦状にも刻印）</p>
        <div className="perk-grid">
          {PITCHER_PERKS.map((spec) => (
            <PerkCard
              key={spec.id}
              spec={spec}
              unlocked={career.perks.includes(spec.id)}
              count={career.counters[spec.counterKey]}
            />
          ))}
        </div>
        <p className="career-sub-label">打者特能</p>
        <div className="perk-grid">
          {BATTER_PERKS.map((spec) => (
            <PerkCard
              key={spec.id}
              spec={spec}
              unlocked={career.perks.includes(spec.id)}
              count={career.counters[spec.counterKey]}
            />
          ))}
        </div>
      </section>

      <section className="career-sec" aria-label="本日の特訓ミッション">
        <div className="career-sec-head">
          <h3>本日の特訓ミッション</h3>
          <small className="career-date">{career.dailyDate}</small>
        </div>
        <div className="mission-list">
          {career.dailyMissions.map((m) => {
            const pct = Math.min(100, Math.round((m.progress / m.target) * 100));
            return (
              <div key={m.id} className={`mission-row${m.claimed ? ' done' : ''}`}>
                <div className="mission-head">
                  <span className="mission-title">{m.titleJa}</span>
                  {m.claimed ? (
                    <span className="mission-check">
                      <Check size={12} strokeWidth={2.5} aria-hidden="true" /> 達成!
                    </span>
                  ) : (
                    <span className="mission-reward">+{m.rewardXp} XP · +{m.rewardSp} SP</span>
                  )}
                </div>
                <div className="mission-bar-wrap">
                  <div className="mission-bar" aria-hidden="true">
                    <i style={{ width: `${pct}%` }} />
                  </div>
                  <small>{Math.min(m.progress, m.target)} / {m.target}</small>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="career-sec" aria-label="球種熟練度">
        <div className="career-sec-head">
          <h3>球種熟練度</h3>
        </div>
        {masteryEntries.length > 0 ? (
          <div className="mastery-chips">
            {masteryEntries.map(([id, count]) => {
              const info = RECIPE_LABELS[id] ?? { shortJa: id, color: '#94a3b8' };
              const mRank = masteryRankOf(count);
              return (
                <span key={id} className="mastery-chip">
                  <i className="mastery-dot" style={{ background: info.color }} aria-hidden="true" />
                  <span>{info.shortJa}</span>
                  <b className={`mastery-rank mr-${mRank}`}>{mRank}</b>
                  <small>{count}球</small>
                </span>
              );
            })}
          </div>
        ) : (
          <p className="career-empty">ブルペンで投げ込むと球種ごとの熟練度が上がります。</p>
        )}
      </section>

      <div className="career-foot">
        {!confirmReset ? (
          <button
            type="button"
            className="quiet danger"
            onClick={() => setConfirmReset(true)}
          >
            <Trash2 size={12} strokeWidth={1.8} aria-hidden="true" /> 育成データを初期化
          </button>
        ) : (
          <div className="career-reset-confirm">
            <span>レベル・特能をすべて初期化しますか？</span>
            <div>
              <button
                type="button"
                className="career-reset-yes"
                onClick={() => {
                  uiTick('toggle');
                  resetCareerAll();
                  setConfirmReset(false);
                }}
              >
                初期化する
              </button>
              <button type="button" className="quiet" onClick={() => setConfirmReset(false)}>
                キャンセル
              </button>
            </div>
          </div>
        )}
      </div>
    </Sheet>
  );
};

/** Non-blocking HUD toast shown briefly when XP / Level-Up / Perk Unlock / Mission Complete triggers. */
export const CareerToast: React.FC = () => {
  const toast = usePitchStore((s) => s.careerToast);
  const toastRef = useRef<HTMLDivElement>(null);
  const xpRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!toast) return;
    const major = toast.leveledUp || toast.newPerks.length > 0;
    const handles: MotionHandle[] = [
      popElement(
        toastRef.current,
        major
          ? { scaleFrom: 0.8, yFrom: -10, duration: 480, bounce: 0.48 }
          : { scaleFrom: 0.92, yFrom: -8, duration: 360, bounce: 0.3 },
      ),
    ];
    if (toast.xp > 0) {
      handles.push(countUpText(xpRef.current, toast.xp, (v) => `+${v} XP`, 500));
    }
    return () => {
      for (const h of handles) h.cancel();
    };
  }, [toast]);

  if (!toast) return null;
  return (
    <div ref={toastRef} key={toast.id} className={`career-toast${toast.leveledUp || toast.newPerks.length > 0 ? ' major' : ''}`} role="status" aria-live="polite">
      <div className="career-toast-row">
        {toast.xp > 0 && <span ref={xpRef} className="career-toast-xp">+{toast.xp} XP</span>}
        {toast.leveledUp && <span className="career-toast-lv">LEVEL UP! Lv.{toast.level}</span>}
      </div>
      {toast.newPerks.length > 0 && (
        <div className="career-toast-sub">
          特能習得: {toast.newPerks.map((id) => PERKS[id].nameJa).join(' / ')}
        </div>
      )}
      {toast.missions.length > 0 && (
        <div className="career-toast-sub mission">
          ミッション達成: {toast.missions[0]}
        </div>
      )}
    </div>
  );
};
