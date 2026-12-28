import { useEffect, useMemo, useRef } from 'react';
import { ScatterChart, SlidersHorizontal } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { ArmAngleControl } from './components/ArmAngleControl';
import {
  BattingBar, BattingCallout, BattingPitchSwitch, BattingReadout, RandomDeck, RandomPitchTitle,
} from './components/BattingPanels';
import { BullpenAim, BullpenBar, BullpenCallout, BullpenLog, RecipeDeltaStrip } from './components/BullpenPanels';
import { centreActive } from './components/centreActive';
import { OWN_SPACE_AT_BAT, stopDisabled } from './components/disabledGuard';
import { signed } from './components/format';
import { GripStyleSelector } from './components/GripStyleSelector';
import { MovementPlotModal } from './components/MovementPlotModal';
import { PowerGripControl } from './components/PowerGripControl';
import { ProfileSheetModal } from './components/ProfileSheetModal';
import { ReleaseScrubberBar } from './components/ReleaseScrubberBar';
import { SeamGripSelector } from './components/SeamGripSelector';
import { WristPadControl } from './components/WristPadControl';
import { BullpenCanvas3D } from './render/BullpenCanvas3D';
import { ReleaseLabCanvas3D } from './render/ReleaseLabCanvas3D';
import { FlightTrack } from './render/flightTrack';
import { phaseLabel, T_MAX, wristAngles } from './render/releaseClip';
import { TrajectoryCanvas3D } from './render/TrajectoryCanvas3D';
import { PITCH_RECIPES, type CompareMode } from './sim/pitchModel';
import { selectAtBatLive, usePitchStore, type CameraView, type ControlTab, type ReleaseCameraAngle } from './store/usePitchStore';

const RELEASE_VIEWS: Array<[ReleaseCameraAngle, string]> = [['behind', '一直線'], ['fingers', '指先'], ['side', '手首']];
const FLIGHT_VIEWS: Array<[CameraView, string]> = [['pitcher', '投手'], ['side', '真横'], ['catcher', '捕手']];
const TABS: Array<[ControlTab, string]> = [['grip', '握り'], ['seam', '縫い目'], ['wrist', '捻転'], ['arm', '腕'], ['power', '力']];

const AIM_MODES: Array<[CompareMode, string]> = [['aim_zone', 'コース狙い'], ['same_launch', '同じ投げ出し']];
type AppMode = 'release' | 'flight' | 'pitch' | 'bat';

export default function App() {
  // the meet cursor moves with every frame of a drag while a pitch is in the air: nothing here depends on it
  const s = usePitchStore(useShallow((st) => ({ ...st, battingCursor: null })));
  const cur = s.currentResult;
  const release = s.cameraView === 'release';
  const bullpen = s.cameraView === 'bullpen';
  const bat = bullpen && s.bullpenRole === 'bat';
  const mode: AppMode = release ? 'release' : bullpen ? (bat ? 'bat' : 'pitch') : 'flight';
  const random = bat && s.battingPitchMode === 'random';
  // a thumb steering the meet cursor must not land on a switch that calls the pitch off
  const steering = selectAtBatLive(s);
  const go = (next: AppMode) => {
    if (next === mode) return;
    if (next === 'pitch' || next === 'bat') {
      s.enterBullpen(next);
      return;
    }
    const view: CameraView = next === 'release' ? 'release' : 'pitcher';
    s.setCameraView(view);
    if (view === 'release') s.setReleasePlaying(true);
    s.throwCurrentPitch(false);
  };
  const t = s.isDragging ? 0 : Math.min(s.releaseTimeMs, cur.flightTimeMs);
  const wrist = wristAngles(cur, t);
  const inFlight = t > T_MAX + 0.05;
  const caught = t >= cur.flightTimeMs;
  const track = useMemo(() => new FlightTrack(cur), [cur]);

  // keep the active pitch in view inside the strip
  const strip = useRef<HTMLDivElement>(null);
  const active = PITCH_RECIPES.find(
    ({ input: r }) =>
      r.psi === s.input.psi && r.tau === s.input.tau && r.seam === s.input.seam && r.gripStyle === s.input.gripStyle &&
      r.grip === s.input.grip && r.effort === s.input.effort,
  )?.id;
  useEffect(() => centreActive(strip.current), [active, random]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = usePitchStore.getState();
      const modal = st.showMovementMap || st.showProfileSheet;
      if (e.key === 'Escape' && modal) {
        st.setShowMovementMap(false);
        st.setShowProfileSheet(false);
        return;
      }
      if (e.key !== ' ' || modal || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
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
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="shell">
      <main
        className={bullpen ? 'device pen' : 'device'}
        inert={s.showMovementMap || s.showProfileSheet}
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
        <section className={steering ? 'view steering' : 'view'} onClickCapture={stopDisabled}>
          {release ? <ReleaseLabCanvas3D /> : bullpen ? <BullpenCanvas3D /> : <TrajectoryCanvas3D />}

          <header className="top">
            <div>
              {random ? <RandomPitchTitle /> : (
                <>
                  <h1>{cur.pitchLabelJa}</h1>
                  <p>
                    {cur.release.kmh.toFixed(0)}<small>km/h</small>
                    <span className="rpm">{Math.round(cur.release.rpm)}<small>rpm</small></span>
                    {bullpen && <RecipeDeltaStrip />}
                  </p>
                </>
              )}
            </div>
            <nav>
              <button type="button" className="icon" aria-disabled={steering} onClick={() => s.setShowMovementMap(true)} aria-label="変化量">
                <ScatterChart size={19} strokeWidth={1.5} />
              </button>
              <button type="button" className="icon" aria-disabled={steering} onClick={() => s.setShowProfileSheet(true)} aria-label="設定">
                <SlidersHorizontal size={19} strokeWidth={1.5} />
              </button>
            </nav>
          </header>

          {bullpen && !bat && <BullpenLog />}
          {bat ? <BattingCallout /> : bullpen && <BullpenCallout />}

          <div className={`readout ${bullpen ? 'aiming' : ''}`}>
            {bat ? <BattingReadout /> : bullpen ? (
              <>
                <BullpenAim />
                <dl>
                  <div><dt>横変化</dt><dd>{signed(cur.hbCm)}<small> cm</small></dd></div>
                  <div><dt>縦変化</dt><dd>{signed(cur.ivbCm)}<small> cm</small></dd></div>
                </dl>
              </>
            ) : release && inFlight ? (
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
              : bat ? <BattingPitchSwitch /> : bullpen
                ? (
                    <div className="seg" role="group" aria-label="狙い方">
                      {AIM_MODES.map(([id, l]) => (
                        <button key={id} type="button" className={s.bullpenAimMode === id ? 'on' : ''} aria-pressed={s.bullpenAimMode === id} onClick={() => s.setBullpenAimMode(id)}>
                          {l}
                        </button>
                      ))}
                    </div>
                  )
                : FLIGHT_VIEWS.map(([id, l]) => (
                    <button key={id} type="button" className={s.cameraView === id ? 'on' : ''} aria-pressed={s.cameraView === id} onClick={() => s.setCameraView(id)}>
                      {l}
                    </button>
                  ))}
          </div>
        </section>

        <div className="deck">
          <nav className="modes" aria-label="モード" onClickCapture={stopDisabled}>
            <button type="button" className={mode === 'release' ? 'mode on' : 'mode'} aria-pressed={mode === 'release'} aria-disabled={steering} onClick={() => go('release')}>手元</button>
            <button type="button" className={mode === 'flight' ? 'mode on' : 'mode'} aria-pressed={mode === 'flight'} aria-disabled={steering} onClick={() => go('flight')}>弾道</button>
            <span className="modes-sep" aria-hidden="true" />
            <button type="button" className={mode === 'pitch' ? 'mode on' : 'mode'} aria-pressed={mode === 'pitch'} aria-disabled={steering} onClick={() => go('pitch')}>投げる</button>
            <button type="button" className={mode === 'bat' ? 'mode on' : 'mode'} aria-pressed={mode === 'bat'} aria-disabled={steering} onClick={() => go('bat')}>打つ</button>
          </nav>
          {release ? (
            <ReleaseScrubberBar />
          ) : bat ? (
            <BattingBar />
          ) : bullpen ? (
            <BullpenBar />
          ) : (
            <section className="timeline flight">
              <p className="cause">{cur.insightJa}</p>
              <button type="button" className="throw" onClick={() => s.throwCurrentPitch(true)}>
                もう一球
              </button>
            </section>
          )}

          {random ? <RandomDeck /> : <>
          <div className="pitches" ref={strip} role="group" aria-label="球種">
            {PITCH_RECIPES.map((r) => (
              <button
                key={r.id}
                type="button"
                // with no recipe held exactly, the one the setup was built from is marked as changed
                className={r.id === active ? 'on' : !active && r.id === s.baseRecipeId ? 'base' : ''}
                aria-pressed={r.id === active}
                aria-label={!active && r.id === s.baseRecipeId ? `${r.nameJa}（変更あり）` : undefined}
                onClick={() => s.applyRecipe(r.id)}
              >
                {r.nameJa}
              </button>
            ))}
          </div>

          <section className="controls">
            <div className="tabs" role="tablist">
              {TABS.map(([id, l]) => (
                <button key={id} type="button" role="tab" aria-selected={s.activeTab === id} className={s.activeTab === id ? 'on' : ''} onClick={() => s.setActiveTab(id)}>
                  {l}
                </button>
              ))}
            </div>
            <div className="panel" role="tabpanel">
              {s.activeTab === 'grip' && <GripStyleSelector />}
              {s.activeTab === 'seam' && <SeamGripSelector />}
              {s.activeTab === 'wrist' && <WristPadControl />}
              {s.activeTab === 'arm' && <ArmAngleControl />}
              {s.activeTab === 'power' && <PowerGripControl />}
            </div>
          </section>
          </>}
        </div>
      </main>
      <MovementPlotModal />
      <ProfileSheetModal />
    </div>
  );
}
