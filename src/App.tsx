import { useEffect, useMemo, useRef } from 'react';
import { ScatterChart, SlidersHorizontal } from 'lucide-react';
import { ArmAngleControl } from './components/ArmAngleControl';
import { centreActive } from './components/centreActive';
import { GripStyleSelector } from './components/GripStyleSelector';
import { MovementPlotModal } from './components/MovementPlotModal';
import { PowerGripControl } from './components/PowerGripControl';
import { ProfileSheetModal } from './components/ProfileSheetModal';
import { ReleaseScrubberBar } from './components/ReleaseScrubberBar';
import { SeamGripSelector } from './components/SeamGripSelector';
import { WristPadControl } from './components/WristPadControl';
import { ReleaseLabCanvas3D } from './render/ReleaseLabCanvas3D';
import { FlightTrack } from './render/flightTrack';
import { phaseLabel, T_MAX, wristAngles } from './render/releaseClip';
import { TrajectoryCanvas3D } from './render/TrajectoryCanvas3D';
import { PITCH_RECIPES } from './sim/pitchModel';
import { usePitchStore, type CameraView, type ControlTab, type ReleaseCameraAngle } from './store/usePitchStore';

const RELEASE_VIEWS: Array<[ReleaseCameraAngle, string]> = [['behind', '一直線'], ['fingers', '指先'], ['side', '手首']];
const FLIGHT_VIEWS: Array<[CameraView, string]> = [['pitcher', '投手'], ['side', '真横'], ['catcher', '捕手']];
const TABS: Array<[ControlTab, string]> = [['grip', '握り'], ['seam', '縫い目'], ['wrist', '捻転'], ['arm', '腕'], ['power', '力']];

const signed = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(Math.round(v))}`;

export default function App() {
  const s = usePitchStore();
  const cur = s.currentResult;
  const release = s.cameraView === 'release';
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
  useEffect(() => centreActive(strip.current), [active]);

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
      // a focused control keeps its own meaning of the space bar
      if (e.target instanceof Element && e.target.closest('button, input, select, textarea, a, [role="slider"]')) return;
      e.preventDefault();
      if (st.cameraView === 'release') st.setReleasePlaying(!st.releasePlaying);
      else st.throwCurrentPitch(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="shell">
      <main className="device" inert={s.showMovementMap || s.showProfileSheet}>
        <section className="view">
          {release ? <ReleaseLabCanvas3D /> : <TrajectoryCanvas3D />}

          <header className="top">
            <div>
              <h1>{cur.pitchLabelJa}</h1>
              <p>
                {cur.release.kmh.toFixed(0)}<small>km/h</small>
                {Math.round(cur.release.rpm)}<small>rpm</small>
              </p>
            </div>
            <nav>
              <button type="button" className="icon" onClick={() => s.setShowMovementMap(true)} aria-label="変化量">
                <ScatterChart size={19} strokeWidth={1.5} />
              </button>
              <button type="button" className="icon" onClick={() => s.setShowProfileSheet(true)} aria-label="設定">
                <SlidersHorizontal size={19} strokeWidth={1.5} />
              </button>
            </nav>
          </header>

          <div className="readout">
            {release && inFlight ? (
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
                  <button key={id} type="button" className={s.releaseCamAngle === id ? 'on' : ''} onClick={() => s.setReleaseCamAngle(id)}>
                    {l}
                  </button>
                ))
              : FLIGHT_VIEWS.map(([id, l]) => (
                  <button key={id} type="button" className={s.cameraView === id ? 'on' : ''} onClick={() => s.setCameraView(id)}>
                    {l}
                  </button>
                ))}
            <i />
            <button
              type="button"
              className="switch"
              onClick={() => {
                s.setCameraView(release ? 'pitcher' : 'release');
                if (!release) s.setReleasePlaying(true);
                s.throwCurrentPitch(false);
              }}
            >
              {release ? '弾道を見る' : '手元に戻る'}
            </button>
          </div>
        </section>

        <div className="deck">
          {release ? (
            <ReleaseScrubberBar />
          ) : (
            <section className="timeline flight">
              <p className="cause">{cur.insightJa}</p>
              <button type="button" className="throw" onClick={() => s.throwCurrentPitch(true)}>
                もう一球
              </button>
            </section>
          )}

          <div className="pitches" ref={strip} role="group" aria-label="球種">
            {PITCH_RECIPES.map((r) => (
              <button key={r.id} type="button" className={r.id === active ? 'on' : ''} aria-pressed={r.id === active} onClick={() => s.applyRecipe(r.id)}>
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
        </div>
      </main>
      <MovementPlotModal />
      <ProfileSheetModal />
    </div>
  );
}
