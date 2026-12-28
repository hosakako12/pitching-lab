import React from 'react';
import { averageJa, OUTCOME_JA, SWING_STYLES, TIMING_JA } from '../sim/batting';
import { findRecipe } from '../sim/bullpen';
import { selectAtBatLive, usePitchStore, type BattingOutcome, type BattingPitchMode, type BullpenRole } from '../store/usePitchStore';
import { ArmAngleControl } from './ArmAngleControl';
import { signed } from './format';

const ROLES: Array<[BullpenRole, string]> = [['pitch', '投げる'], ['bat', '打つ']];
const PITCH_MODES: Array<[BattingPitchMode, string]> = [['fixed', '球種固定'], ['random', 'ランダム']];

/** 投げる / 打つ: which side of the bullpen the player is on. */
export const RoleSwitch: React.FC = () => {
  const role = usePitchStore((s) => s.bullpenRole);
  const setRole = usePitchStore((s) => s.setBullpenRole);
  const live = usePitchStore(selectAtBatLive);
  return (
    <div className="roles seg" role="group" aria-label="モード">
      {ROLES.map(([id, l]) => (
        <button key={id} type="button" className={role === id ? 'on' : ''} aria-pressed={role === id} aria-disabled={live} onClick={() => setRole(id)}>
          {l}
        </button>
      ))}
    </div>
  );
};

/** The pitch set up in the deck every time, or one the pitcher keeps to himself. */
export const BattingPitchSwitch: React.FC = () => {
  const mode = usePitchStore((s) => s.battingPitchMode);
  const setMode = usePitchStore((s) => s.setBattingPitchMode);
  const live = usePitchStore(selectAtBatLive);
  return (
    <div className="seg" role="group" aria-label="球種の決め方">
      {PITCH_MODES.map(([id, l]) => (
        <button key={id} type="button" className={mode === id ? 'on' : ''} aria-pressed={mode === id} aria-disabled={live} onClick={() => setMode(id)}>
          {l}
        </button>
      ))}
    </div>
  );
};

/** Title of the view while the pitcher keeps the pitch to himself: nothing about it until it is over. */
export const RandomPitchTitle: React.FC = () => {
  const last = usePitchStore((s) => s.battingLast);
  if (!last) {
    return (
      <>
        <h1>ランダム</h1>
        <p>球種は打ったあとに表示</p>
      </>
    );
  }
  const { pitchLabelJa, release } = last.pitch.result;
  return (
    <>
      <h1>{pitchLabelJa}</h1>
      <p>
        {release.kmh.toFixed(0)}<small>km/h</small>
        <span className="rpm">{Math.round(release.rpm)}<small>rpm</small></span>
      </p>
    </>
  );
};

/** The session at bat, in the place of the read-out over the field. */
export const BattingReadout: React.FC = () => {
  const stats = usePitchStore((s) => s.battingStats);
  return (
    <>
      <div className="course average">
        <em>打率 · {stats.ab}打数</em>
        <span>{averageJa(stats)}</span>
      </div>
      <dl>
        <div><dt>安打</dt><dd>{stats.hits}</dd></div>
        <div><dt>HR</dt><dd>{stats.hrs}</dd></div>
        <div><dt>空振り</dt><dd>{stats.whiffs}</dd></div>
        <div><dt>見逃し</dt><dd>{stats.takes}</dd></div>
      </dl>
    </>
  );
};

/** e.g. "158 km/h · 27° · 122 m" */
const flightOf = ({ result: { contact } }: BattingOutcome) =>
  contact && `${Math.round(contact.exitKmh)} km/h · ${Math.round(contact.launchDeg) + 0}° · ${Math.round(contact.ball.carryM)} m`;

/** How far, and to which side, a missed ball was from the cursor: "ボールの6cm上を振った". */
function missOf({ result: { outcome, timing, missX, missZ } }: BattingOutcome): string | null {
  if (outcome !== 'whiff' || missX === null || missZ === null) return null;
  if (timing === 'miss_early' || timing === 'miss_late') return null;
  const vertical = Math.abs(missZ) >= Math.abs(missX);
  const cm = Math.round(Math.abs(vertical ? missZ : missX) * 100);
  // +x is the catcher's right, the right of the screen
  const side = vertical ? (missZ < 0 ? '上' : '下') : missX < 0 ? '右' : '左';
  return `ボールの${cm}cm${side}を振った`;
}

/** Once the pitch is over: what became of it, how it was timed and how it was hit. */
export const BattingCallout: React.FC = () => {
  const phase = usePitchStore((s) => s.bullpenPhase);
  const last = usePitchStore((s) => s.battingLast);
  if (phase !== 'result' || !last) return null;
  const { outcome, timing, contact } = last.result;
  const detail = flightOf(last) ?? missOf(last);
  return (
    <div key={last.n} className={`callout bat ${outcome}`} role="status">
      <span className="call">
        {OUTCOME_JA[outcome]}
        {timing && <em>{TIMING_JA[timing]}</em>}
        {contact?.sweet && <em>真芯</em>}
      </span>
      {detail && <span className="nums">{detail}</span>}
    </div>
  );
};

/** The last pitch told in full, the course switch and the pitch-start button (no swing button: lift the finger to swing). */
export const BattingBar: React.FC = () => {
  const last = usePitchStore((s) => s.battingLast);
  const phase = usePitchStore((s) => s.bullpenPhase);
  const mode = usePitchStore((s) => s.battingPitchMode);
  const courseRandom = usePitchStore((s) => s.battingCourseRandom);
  const setCourseRandom = usePitchStore((s) => s.setBattingCourseRandom);
  const style = usePitchStore((s) => s.battingStyle);
  const setStyle = usePitchStore((s) => s.setBattingStyle);
  const seen = usePitchStore((s) => s.battingCount > 0);
  const reset = usePitchStore((s) => s.resetBattingStats);
  const startPitch = usePitchStore((s) => s.startBattingPitch);
  const live = phase === 'delivery' || phase === 'flight';
  const r = last?.pitch.result;
  return (
    <section className="timeline bullpen">
      <div className="result batting">
        <p aria-live="polite">
          {last && r ? (
            <>
              <b>
                <i className="tag">{last.n} 結果</i>
                {OUTCOME_JA[last.result.outcome]}
                {last.result.timing && ` · ${TIMING_JA[last.result.timing]}`}
              </b>
              <span>
                {findRecipe(last.pitch.baseRecipeId ?? '')?.shortJa ?? r.pitchLabelJa}{last.pitch.custom ? '改' : ''}{' '}
                {Math.round(r.release.kmh)} km/h
              </span>
              <span>横{signed(r.hbCm)} 縦{signed(r.ivbCm)}</span>
            </>
          ) : live ? (
            <span className="hint">画面を押さえて合わせ、指を離すとスイング（押し続ければ見逃し）</span>
          ) : mode === 'fixed' && !courseRandom ? (
            <span className="hint">毎球「投げる」で構えた位置に来ます。押さえて離すと素振り・スイング</span>
          ) : (
            <span className="hint">画面を押さえて離すと素振り・スイング（投球前は素振りできます）</span>
          )}
        </p>
        <div className="tools">
          <button
            type="button" className="quiet" aria-label={`打ち方: ${SWING_STYLES[style].labelJa}`}
            onClick={() => setStyle(style === 'power' ? 'meet' : 'power')}
          >
            {SWING_STYLES[style].labelJa}
          </button>
          {mode === 'fixed' && (
            <button
              type="button" className={`quiet ${courseRandom ? '' : 'on'}`} aria-pressed={!courseRandom}
              onClick={() => setCourseRandom(!courseRandom)}
            >
              {courseRandom ? 'コースランダム' : 'コース固定'}
            </button>
          )}
          {seen && <button type="button" className="quiet" onClick={reset}>リセット</button>}
        </div>
      </div>
      {!live && (
        <button type="button" className="throw at-bat" onClick={() => startPitch()}>
          {last ? '次の球' : '投球'}
        </button>
      )}
    </section>
  );
};

/** The deck while the pitcher chooses: only his arm is left to set. */
export const RandomDeck: React.FC = () => (
  <section className="controls random">
    <p className="mix">球種とコースは投手まかせ。腕の角度だけ変えられます</p>
    <div className="panel"><ArmAngleControl /></div>
  </section>
);
