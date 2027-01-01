import { useEffect, useMemo } from 'react';
import { Award, Radio, ScatterChart, SlidersHorizontal, Swords } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { appModeOf, goToMode } from './components/appMode';
import { BreakCompass } from './components/BreakCompass';
import { RandomPitchTitle } from './components/BattingPanels';
import { BullpenLog, RecipeDeltaStrip } from './components/BullpenPanels';
import { CareerSheetModal, CareerToast } from './components/CareerSheetModal';
import { ChallengeSheetModal } from './components/ChallengeSheetModal';
import { OWN_SPACE_AT_BAT, stopDisabled } from './components/disabledGuard';
import { DuelResultCard, IncomingChallengeCard } from './components/DuelOverlays';
import { signed } from './components/format';
import { GameMenu, HomeButton, MenuButton } from './components/GameMenu';
import { LivePvpModal } from './components/LivePvpModal';
import { MovementPlotModal } from './components/MovementPlotModal';
import { MoveReadout } from './components/MoveReadout';
import { BatDock, PitchDock } from './components/PenDock';
import { PinButton } from './components/PinButton';
import { PitchStrip, TunePanel } from './components/PitchDeck';
import { ProfileSheetModal } from './components/ProfileSheetModal';
import { ReleaseScrubberBar } from './components/ReleaseScrubberBar';
import { readRoomFromSearch } from './net/p2pRoom';
import { BullpenCanvas3D } from './render/BullpenCanvas3D';
import { ReleaseLabCanvas3D } from './render/ReleaseLabCanvas3D';
import { FlightTrack } from './render/flightTrack';
import { phaseLabel, T_MAX, wristAngles } from './render/releaseClip';
import { TrajectoryCanvas3D } from './render/TrajectoryCanvas3D';
import { CAREER_MAX_LEVEL } from './sim/career';
import { readChallengeFromSearch } from './sim/challenge';
import { activePlayerOf } from './sim/roster';
import { selectAbPair, selectAtBatLive, selectComparison, usePitchStore, type CameraView, type ReleaseCameraAngle } from './store/usePitchStore';

const RELEASE_VIEWS: Array<[ReleaseCameraAngle, string]> = [['behind', '一直線'], ['fingers', '指先'], ['side', '手首']];
const FLIGHT_VIEWS: Array<[CameraView, string]> = [['pitcher', '投手'], ['side', '真横'], ['catcher', '捕手']];

/** Straight from the two paths to the batter's box, with the two pitches mixed. */
function startAb() {
  usePitchStore.getState().setBattingPitchMode('ab');
  goToMode('bat');
}

export default function App() {
  // the meet cursor moves with every frame of a drag while a pitch is in the air: nothing here depends on it
  const s = usePitchStore(useShallow((st) => ({ ...st, battingCursor: null })));
  const cur = s.currentResult;
  const mode = appModeOf(s);
  const release = mode === 'release';
  // 投げる and 打つ: the ballpark fills the whole screen, every control floats over it or waits in ☰
  const bullpen = mode === 'pitch' || mode === 'bat';
  const bat = mode === 'bat';
  // the pitch is kept from the batter: live P2P, a mix, a challenge arsenal, or either side of A/B対決
  const random = bat && (
    s.pvp.status !== 'idle' ||
    s.battingPitchMode === 'random' ||
    s.battingPitchMode === 'challenge' ||
    (s.battingPitchMode === 'ab' && (s.battingAb !== null || !!s.battingLast?.ab || selectAbPair(s) !== null))
  );
  const diff = selectComparison(s);
  // a thumb steering the meet cursor must not land on a switch that calls the pitch off
  const steering = selectAtBatLive(s);
  const covered = s.showMovementMap || s.showProfileSheet || s.showChallengeSheet || s.showCareerSheet || s.showPvpModal || s.menuOpen;
  const t = s.isDragging ? 0 : Math.min(s.releaseTimeMs, cur.flightTimeMs);
  const wrist = wristAngles(cur, t);
  const inFlight = t > T_MAX + 0.05;
  const caught = t >= cur.flightTimeMs;
  const track = useMemo(() => new FlightTrack(cur), [cur]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const roomCode = readRoomFromSearch(window.location.search);
      if (roomCode) {
        usePitchStore.getState().receivePvpInvite(roomCode);
      } else {
        const incoming = readChallengeFromSearch(window.location.search);
        if (incoming) usePitchStore.getState().receiveIncomingChallenge(incoming);
      }
    }
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = usePitchStore.getState();
      const modal = st.showMovementMap || st.showProfileSheet || st.showChallengeSheet || st.showCareerSheet || st.showPvpModal;
      if (e.key === 'Escape') {
        // the top layer first: a sheet, then the menu, then the tuning sheet over the ballpark
        if (modal) {
          st.setShowMovementMap(false);
          st.setShowProfileSheet(false);
          st.setShowChallengeSheet(false);
          st.setShowCareerSheet(false);
          st.setShowPvpModal(false);
        } else if (st.menuOpen) st.setMenuOpen(false);
        else if (st.tuneOpen && st.cameraView === 'bullpen' && st.bullpenRole === 'pitch') st.setTuneOpen(false);
        return;
      }
      if (e.key !== ' ' || modal || st.menuOpen || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      // a focused control keeps its own meaning of the space bar; a slider has none, so in the bullpen it throws
      const atBat = st.cameraView === 'bullpen' && st.bullpenRole === 'bat';
      const own = atBat ? OWN_SPACE_AT_BAT
        : st.cameraView === 'bullpen' ? 'button:not(.mode.on), a'
        : 'button:not(.mode.on), input, select, textarea, a, [role="slider"]';
      if (e.target instanceof Element && e.target.closest(own)) return;
      e.preventDefault();
      if (atBat) st.battingAction();
      else if (st.cameraView === 'bullpen') st.throwBullpen();
      else if (st.cameraView === 'release') st.setReleasePlaying(!st.releasePlaying);
      else st.throwCurrentPitch(false);
    };
    // a tab out of sight: the pitcher waits for the batter to come back
    const onVisibility = () => usePitchStore.getState().setPageHidden(document.hidden);
    onVisibility();
    window.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const title = random ? <RandomPitchTitle /> : (
    <>
      <h1>{cur.pitchLabelJa}</h1>
      <p>
        {cur.release.kmh.toFixed(0)}<small>km/h</small>
        <span className="rpm">{Math.round(cur.release.rpm)}<small>rpm</small></span>
        {bullpen && <RecipeDeltaStrip />}
      </p>
    </>
  );

  return (
    <div className={bullpen ? 'shell full' : 'shell'}>
      <main
        className={bullpen ? `device pen full ${bat ? 'at-bat' : 'on-mound'}` : 'device'}
        inert={covered}
        // a button chosen with the mouse gives the space bar back to the view action; keyboard users keep their focus
        onClick={(e) => {
          if (e.detail > 0 && e.target instanceof Element) {
            const button = e.target.closest<HTMLElement>('button');
            if (button && (button.closest('.modes') || usePitchStore.getState().cameraView === 'bullpen')) {
              button.blur();
            }
          }
        }}
      >
        <section
          className={`view${steering ? ' steering' : ''}${bullpen && s.tuneOpen && !bat ? ' tuning' : ''}`}
          onClickCapture={stopDisabled}
        >
          {release ? <ReleaseLabCanvas3D /> : bullpen ? <BullpenCanvas3D /> : <TrajectoryCanvas3D />}

          <header className="top">
            <div className="title">{title}</div>
            <nav>
              {bullpen ? (
                <>
                  <HomeButton />
                  <MenuButton />
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className={`pvp-nav-btn${s.pvp.status === 'connected' ? ' live' : s.pvp.status === 'waiting' ? ' waiting' : ''}`}
                    onClick={() => s.setShowPvpModal(true)}
                    aria-label="リアタイ通信対戦（P2P）"
                  >
                    <Radio size={15} strokeWidth={1.8} aria-hidden="true" />
                    <span>リアタイ</span>
                    {s.pvp.status !== 'idle' && <i className="pvp-live-dot" aria-hidden="true" />}
                  </button>
                  <button
                    type="button"
                    className="career-nav-btn"
                    onClick={() => s.setShowCareerSheet(true)}
                    aria-label={`${activePlayerOf(s.roster).name} Lv.${s.career.level}${s.career.sp > 0 ? ` SP${s.career.sp}` : ''}`}
                  >
                    <Award size={15} strokeWidth={1.8} aria-hidden="true" />
                    <span>{s.career.level >= CAREER_MAX_LEVEL ? 'Lv.MAX' : `Lv.${s.career.level}`}</span>
                    {s.career.sp > 0 && <i className="sp-dot" aria-hidden="true" />}
                  </button>
                  <button type="button" className="icon" onClick={() => s.setShowChallengeSheet(true)} aria-label="マイ投手・挑戦状">
                    <Swords size={19} strokeWidth={1.5} />
                  </button>
                  <button type="button" className="icon" onClick={() => s.setShowMovementMap(true)} aria-label="変化量">
                    <ScatterChart size={19} strokeWidth={1.5} />
                  </button>
                  <button type="button" className="icon" onClick={() => s.setShowProfileSheet(true)} aria-label="設定">
                    <SlidersHorizontal size={19} strokeWidth={1.5} />
                  </button>
                </>
              )}
            </nav>
          </header>

          {bullpen ? (
            <>
              {!bat && <BullpenLog />}
              {bat ? <BatDock /> : <PitchDock />}
              {bat && <IncomingChallengeCard />}
              {(bat || s.pvp.status !== 'idle') && <DuelResultCard />}
            </>
          ) : (
            <>
              <BreakCompass />
              <div className={`readout${s.moveReadout ? ' moving' : ''}`}>
                {s.moveReadout ? <MoveReadout /> : release && inFlight ? (
                  <>
                    <div className={`clock ${caught ? 'zero' : ''}`}>
                      {caught
                        ? <span>{(t / 1000).toFixed(2)}<small>秒</small></span>
                        : <span>+{Math.round(t)}<small>ms</small></span>}
                      <em>
                        {caught
                          ? `捕球（${track.bounces ? 'ワンバウンド' : cur.isStrike ? 'ストライク' : 'ボール'}）`
                          : `残り ${track.remaining(t).toFixed(1)} m`}
                      </em>
                    </div>
                    <dl>
                      <div><dt>横変化</dt><dd>{signed(cur.hbCm)}<small> cm</small></dd></div>
                      <div><dt>縦変化</dt><dd>{signed(cur.ivbCm)}<small> cm</small></dd></div>
                    </dl>
                  </>
                ) : release ? (
                  <>
                    <div className={`clock ${Math.abs(t) < 0.05 ? 'zero' : ''}`}>
                      <span>{t < -0.05 ? '−' : t > 0.05 ? '+' : ''}{Math.abs(t).toFixed(1)}<small>ms</small></span>
                      <em>{phaseLabel(t)}</em>
                    </div>
                    <dl>
                      <div>
                        <dt>{wrist.flex < 0 ? '背屈' : '掌屈'}</dt>
                        <dd>{Math.abs(Math.round(wrist.flex))}°</dd>
                      </div>
                      <div>
                        <dt>{wrist.supination >= 0 ? '回外' : '回内'}</dt>
                        <dd>{Math.abs(Math.round(wrist.supination))}°</dd>
                      </div>
                    </dl>
                  </>
                ) : (
                  <>
                    <div className="clock">
                      <span>{(cur.flightTimeMs / 1000).toFixed(3)}<small>秒</small></span>
                      <em>到達時間</em>
                    </div>
                    <dl>
                      <div><dt>横変化</dt><dd>{signed(cur.hbCm)}<small> cm</small></dd></div>
                      <div><dt>縦変化</dt><dd>{signed(cur.ivbCm)}<small> cm</small></dd></div>
                    </dl>
                  </>
                )}
              </div>

              <div className="angles">
                {release
                  ? RELEASE_VIEWS.map(([id, l]) => (
                      <button key={id} type="button" className={s.releaseCamAngle === id ? 'on' : ''} aria-pressed={s.releaseCamAngle === id} onClick={() => s.setReleaseCamAngle(id)}>
                        {l}
                      </button>
                    ))
                  : FLIGHT_VIEWS.map(([id, l]) => (
                      <button key={id} type="button" className={s.cameraView === id ? 'on' : ''} aria-pressed={s.cameraView === id} onClick={() => s.setCameraView(id)}>
                        {l}
                      </button>
                    ))}
                <PinButton />
              </div>
            </>
          )}
        </section>

        {!bullpen && (
          <div className="deck">
            <nav className="modes" aria-label="モード">
              <button type="button" className={mode === 'release' ? 'mode on' : 'mode'} aria-pressed={mode === 'release'} onClick={() => goToMode('release')}>手元</button>
              <button type="button" className={mode === 'flight' ? 'mode on' : 'mode'} aria-pressed={mode === 'flight'} onClick={() => goToMode('flight')}>弾道</button>
              <span className="modes-sep" aria-hidden="true" />
              <button type="button" className="mode" aria-pressed={false} onClick={() => goToMode('pitch')}>投げる</button>
              <button type="button" className="mode" aria-pressed={false} onClick={() => goToMode('bat')}>打つ</button>
            </nav>
            {release ? (
              <ReleaseScrubberBar />
            ) : (
              <section className="timeline flight">
                {diff ? (
                  <p className="cause tunnel">
                    <span>打者が決める地点で{Math.round(diff.decisionCm)}cm</span>
                    <span>→ ホームで{Math.round(diff.plateCm)}cm</span>
                    <button type="button" className="quiet" onClick={() => startAb()}>A/Bで打つ ›</button>
                  </p>
                ) : <p className="cause">{cur.insightJa}</p>}
                <button type="button" className="throw" onClick={() => s.throwCurrentPitch(true)}>
                  もう一球
                </button>
              </section>
            )}
            <PitchStrip />
            <TunePanel />
          </div>
        )}
      </main>
      <GameMenu />
      <MovementPlotModal />
      <ProfileSheetModal />
      <ChallengeSheetModal />
      <CareerSheetModal />
      <LivePvpModal />
      <CareerToast />
    </div>
  );
}
