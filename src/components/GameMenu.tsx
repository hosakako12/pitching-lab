import React, { useEffect, useRef, useState } from 'react';
import { Award, Home, Menu, Radio, ScatterChart, SlidersHorizontal, Swords, X } from 'lucide-react';
import { uiTick } from '../audio/uiTick';
import { SWING_STYLES } from '../sim/batting';
import { findRecipe } from '../sim/bullpen';
import { CAREER_MAX_LEVEL } from '../sim/career';
import type { CompareMode } from '../sim/pitchModel';
import {
  selectAbPair, selectAtBatLive, selectPinName, usePitchStore,
  type BattingMatchMode, type BattingPitchMode,
} from '../store/usePitchStore';
import { goToMode, useAppMode, type AppMode } from './appMode';
import { stopDisabled } from './disabledGuard';
import { PitchStrip, TunePanel } from './PitchDeck';

const MODES: Array<[AppMode, string]> = [['release', '手元'], ['flight', '弾道'], ['pitch', '投げる'], ['bat', '打つ']];
const PITCH_MODES: Array<[BattingPitchMode, string]> = [
  ['fixed', '球種固定'], ['random', 'ランダム'], ['ab', 'A/B混ぜる'], ['challenge', '挑戦状'],
];
const MATCH_MODES: Array<[BattingMatchMode, string]> = [
  ['free', 'フリー打撃'], ['atbat', '1打席'], ['inning', '1イニング'],
];
const AIM_MODES: Array<[CompareMode, string]> = [['aim_zone', 'コース狙い'], ['same_launch', '同じ投げ出し']];

/**
 * ⌂ ホーム over the ballpark: one tap returns straight to the lab home (手元). Like ☰, a thumb steering the meet cursor
 * during live pitch flight goes through it.
 */
export const HomeButton: React.FC = () => {
  const steering = usePitchStore(selectAtBatLive);
  return (
    <button
      type="button" className="home-btn" aria-label="ホーム" aria-disabled={steering}
      onClick={() => {
        uiTick('menu');
        goToMode('release');
      }}
    >
      <Home size={16} strokeWidth={1.8} aria-hidden="true" />
      <span>ホーム</span>
    </button>
  );
};

/**
 * ☰ メニュー over the ballpark. A thumb steering the meet cursor goes through it: it never opens the menu, nor calls a
 * live pitch off.
 */
export const MenuButton: React.FC = () => {
  const steering = usePitchStore(selectAtBatLive);
  const open = usePitchStore((s) => s.menuOpen);
  const setOpen = usePitchStore((s) => s.setMenuOpen);
  const hasSp = usePitchStore((s) => s.career.sp > 0);
  return (
    <button
      type="button" className="menu-btn" aria-label="メニュー" aria-haspopup="dialog" aria-expanded={open}
      aria-disabled={steering} onClick={() => {
        uiTick('menu');
        setOpen(true);
      }}
    >
      <Menu size={18} strokeWidth={1.8} aria-hidden="true" />
      <span>メニュー</span>
      {hasSp && <i className="sp-dot menu-sp-dot" aria-hidden="true" />}
    </button>
  );
};

/** A labelled row of choices, one of them on. */
function Choice<T extends string | boolean>({ label, value, options, onPick, disabled = false, named = false }: {
  label: string;
  value: T;
  options: Array<[T, string]>;
  onPick: (v: T) => void;
  disabled?: boolean;
  /** each button also carries the row's name (`効果音・歓声 ON`): for rows whose choices read alike */
  named?: boolean;
}) {
  return (
    <div className="field">
      <span>{label}</span>
      <div className="segment" role="group" aria-label={label}>
        {options.map(([v, l]) => (
          <button
            key={String(v)} type="button" className={value === v ? 'on' : ''} aria-pressed={value === v}
            aria-label={named ? `${label} ${l}` : undefined}
            aria-disabled={disabled || undefined} onClick={() => {
              if (value !== v) uiTick('toggle');
              onPick(v);
            }}
          >
            {l}
          </button>
        ))}
      </div>
    </div>
  );
}

/** What A/B混ぜる throws: named here, where nothing is under way, and nowhere else until a pitch is over. */
const AbNote: React.FC = () => {
  const pin = usePitchStore(selectPinName);
  const pair = usePitchStore((s) => selectAbPair(s) !== null);
  const recipe = usePitchStore((s) => findRecipe(s.baseRecipeId)?.shortJa);
  return (
    <p className="menu-note">
      {pair
        ? <>A: {pin ?? `${recipe}標準`} / B: 調整中の球</>
        : 'ピン留めか握り変更でA/B対戦'}
    </p>
  );
};

/** 打撃設定: the pitch, the course, the swing and the rhythm of batting practice. */
const BattingSettings: React.FC<{ onOpenChallenge: () => void }> = ({ onOpenChallenge }) => {
  const s = usePitchStore();
  const live = selectAtBatLive(s);
  const arsenal = s.activeChallenge ?? s.myArsenal;
  return (
    <section className="menu-group" aria-label="打撃設定">
      <h3>打撃設定</h3>
      <Choice label="勝負ルール" value={s.battingMatchMode} options={MATCH_MODES} onPick={s.setBattingMatchMode} disabled={live} />
      <Choice label="球種" value={s.battingPitchMode} options={PITCH_MODES} onPick={s.setBattingPitchMode} disabled={live} />
      {s.battingPitchMode === 'ab' && <AbNote />}
      {s.battingPitchMode === 'challenge' && (
        <p className="menu-note">
          対戦投手: {arsenal.name}（{arsenal.lefty ? '左投' : '右投'} · {arsenal.pitches.length}球種）
        </p>
      )}
      {s.battingPitchMode !== 'random' && s.battingPitchMode !== 'challenge' && (
        <Choice
          label="コース" value={s.battingCourseRandom}
          options={[[false, 'コース固定'], [true, 'コースランダム']]} onPick={s.setBattingCourseRandom}
        />
      )}
      <Choice
        label="打ち方" value={s.battingStyle}
        options={[['power', SWING_STYLES.power.labelJa], ['meet', SWING_STYLES.meet.labelJa]]} onPick={s.setBattingStyle}
      />
      <Choice
        label="自動投球" value={s.battingAutoPitch}
        options={[[true, 'ON'], [false, 'OFF']]} onPick={s.setBattingAutoPitch}
      />
      <div className="menu-actions">
        <button type="button" className="menu-action" aria-disabled={s.battingCount === 0} onClick={s.resetBattingStats}>
          成績リセット
        </button>
        <button type="button" className="menu-action accent" onClick={onOpenChallenge}>
          マイ投手・挑戦状
        </button>
      </div>
    </section>
  );
};

/** 投球設定: how the glove is read, human error, and the record of the session. */
const PitchingSettings: React.FC = () => {
  const s = usePitchStore();
  return (
    <section className="menu-group" aria-label="投球設定">
      <h3>投球設定</h3>
      <Choice label="狙い方" value={s.bullpenAimMode} options={AIM_MODES} onPick={s.setBullpenAimMode} />
      <Choice label="実戦ブレ" value={s.bullpenScatter} options={[[true, '有'], [false, '無']]} onPick={s.setBullpenScatter} />
      <div className="menu-actions">
        <button
          type="button" className="menu-action" aria-disabled={s.bullpenThrows.length === 0}
          onClick={s.clearBullpenThrows}
        >
          履歴クリア
        </button>
      </div>
    </section>
  );
};

/** サウンド: the ballpark (effects and crowd) and the play-by-play, each on its own. */
const SoundSettings: React.FC = () => {
  const sound = usePitchStore((s) => s.soundEnabled);
  const setSound = usePitchStore((s) => s.setSoundEnabled);
  const voice = usePitchStore((s) => s.commentaryEnabled);
  const setVoice = usePitchStore((s) => s.setCommentaryEnabled);
  const onOff: Array<[boolean, string]> = [[true, 'ON'], [false, 'OFF']];
  return (
    <section className="menu-group menu-sound" aria-label="サウンド">
      <h3>サウンド</h3>
      <div className="sound-row">
        <Choice label="効果音・歓声" value={sound} options={onOff} onPick={setSound} named />
        <Choice label="実況ボイス" value={voice} options={onOff} onPick={setVoice} named />
      </div>
    </section>
  );
};

/**
 * The slide-in drawer of 投げる / 打つ: every setting of the fullscreen ballpark, out of the way until it is opened. App
 * closes it on Escape and makes the page behind it inert; the focus comes here and goes back to ☰ after.
 */
export const GameMenu: React.FC = () => {
  const open = usePitchStore((s) => s.menuOpen);
  if (!open) return null;
  return <Drawer />;
};

const Drawer: React.FC = () => {
  const { mode, go } = useAppMode();
  const close = () => {
    uiTick('menu');
    usePitchStore.getState().setMenuOpen(false);
  };
  const random = usePitchStore((s) => s.battingPitchMode === 'random');
  const challengeMode = usePitchStore((s) => s.battingPitchMode === 'challenge');
  const careerLevel = usePitchStore((s) => s.career.level);
  const careerSp = usePitchStore((s) => s.career.sp);
  const pvpStatus = usePitchStore((s) => s.pvp.status);
  const box = useRef<HTMLDivElement>(null);
  // read while rendering: once the page is inert the opener has already lost its focus
  const [opener] = useState(() => (typeof document === 'undefined' ? null : document.activeElement));
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [opener]);
  // a sheet opened from here takes the menu's place, so the pitcher never gets a moment to throw in between
  const openSheet = (which: 'map' | 'profile' | 'challenge' | 'career' | 'pvp') => {
    const st = usePitchStore.getState();
    if (which === 'map') st.setShowMovementMap(true);
    else if (which === 'profile') st.setShowProfileSheet(true);
    else if (which === 'career') st.setShowCareerSheet(true);
    else if (which === 'pvp') st.setShowPvpModal(true);
    else st.setShowChallengeSheet(true);
    st.setMenuOpen(false);
  };
  const bat = mode === 'bat';
  return (
    <div className="drawer-back" onClick={close}>
      <div
        ref={box} className="drawer" role="dialog" aria-modal="true" aria-label="メニュー" tabIndex={-1}
        onClickCapture={stopDisabled} onClick={(e) => e.stopPropagation()}
      >
        <header>
          <h2>メニュー</h2>
          <button type="button" className="icon" onClick={close} aria-label="閉じる">
            <X size={18} strokeWidth={1.6} />
          </button>
        </header>

        <section className="menu-group" aria-label="モード切替">
          <h3>モード切替</h3>
          <nav className="modes menu-modes" aria-label="モード">
            {MODES.map(([id, l], i) => (
              <React.Fragment key={id}>
                {i === 2 && <span className="modes-sep" aria-hidden="true" />}
                <button
                  type="button" className={mode === id ? 'mode on' : 'mode'} aria-pressed={mode === id}
                  onClick={() => {
                    // closed first: entering 打つ then gives the batter the full beat before the first pitch
                    close();
                    go(id);
                  }}
                >
                  {l}
                </button>
              </React.Fragment>
            ))}
          </nav>
        </section>

        {bat ? <BattingSettings onOpenChallenge={() => openSheet('challenge')} /> : <PitchingSettings />}

        <SoundSettings />

        {!(bat && challengeMode) && (
          <section className="menu-group" aria-label="球種・握り調整">
            <h3>球種・握り調整</h3>
            {!(bat && random) && <PitchStrip className="menu-strip" />}
            <TunePanel random={bat && random} className="menu-tune" pin={bat} />
          </section>
        )}

        <section className="menu-group" aria-label="その他">
          <h3>その他</h3>
          <div className="menu-links">
            <button type="button" className="menu-link" onClick={() => openSheet('pvp')}>
              <Radio size={17} strokeWidth={1.6} aria-hidden="true" />
              <span>リアタイ通信対戦（P2P）</span>
              {pvpStatus !== 'idle' && (
                <span className={`menu-badge pvp-badge ${pvpStatus}`}>
                  {pvpStatus === 'connected' ? 'LIVE' : '待機中'}
                </span>
              )}
            </button>
            <button type="button" className="menu-link" onClick={() => openSheet('career')}>
              <Award size={17} strokeWidth={1.6} aria-hidden="true" />
              <span>マイ選手・育成</span>
              <span className="menu-badge">
                {careerLevel >= CAREER_MAX_LEVEL ? 'Lv.MAX' : `Lv.${careerLevel}`}
                {careerSp > 0 && <i className="sp-dot" aria-label={`未振り分け特訓ポイント${careerSp}`} />}
              </span>
            </button>
            <button type="button" className="menu-link" onClick={() => openSheet('challenge')}>
              <Swords size={17} strokeWidth={1.6} aria-hidden="true" />マイ投手・挑戦状
            </button>
            <button
              type="button" className="menu-link" onClick={() => {
                close();
                go('release');
              }}
            >
              <Home size={17} strokeWidth={1.6} aria-hidden="true" />ホーム画面に戻る
            </button>
            <button type="button" className="menu-link" onClick={() => openSheet('map')}>
              <ScatterChart size={17} strokeWidth={1.6} aria-hidden="true" />変化量マップ
            </button>
            <button type="button" className="menu-link" onClick={() => openSheet('profile')}>
              <SlidersHorizontal size={17} strokeWidth={1.6} aria-hidden="true" />投手・アプリ設定
            </button>
          </div>
        </section>
      </div>
    </div>
  );
};
