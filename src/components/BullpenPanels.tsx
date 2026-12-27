import React from 'react';
import {
  AIM_MODE_COPY, courseLabelJa, differsFromRecipe, findRecipe, type BullpenThrow, type TimingGrade,
} from '../sim/bullpen';
import { GRIP_STYLES, resolveGripStyle, type PitcherInput } from '../sim/pitchModel';
import { selectRecipeDelta, usePitchStore } from '../store/usePitchStore';
import { signed } from './format';

/** Whether a pitch differs from its recipe in more than the grip: seam, twist, effort or pressure. */
const differsBeyondGrip = (input: PitcherInput, id: string | null) => {
  const r = id ? findRecipe(id) : undefined;
  return !!r && differsFromRecipe({ ...input, gripStyle: resolveGripStyle(r.input) }, r.id);
};

/**
 * Where the glove is held, and what that spot means in the current mode. Inside and outside are named for a batter on
 * the pitcher's own side.
 */
export const BullpenAim: React.FC = () => {
  const label = usePitchStore((s) => courseLabelJa(s.targetX, s.targetZ, s.input.lefty));
  const lefty = usePitchStore((s) => s.input.lefty);
  const mode = usePitchStore((s) => s.bullpenAimMode);
  return (
    <div className={`course ${mode}`}>
      <em>{AIM_MODE_COPY[mode].captionJa} · {lefty ? '左' : '右'}打者</em>
      <span>{label}</span>
    </div>
  );
};

/**
 * The pitch on hand against the recipe it was built from: speed, spin and break, and a way back. Nothing when the hand
 * holds the recipe as it is.
 */
export const RecipeDeltaStrip: React.FC = () => {
  const d = usePitchStore(selectRecipeDelta);
  const reset = usePitchStore((s) => s.resetToBaseRecipe);
  if (!d) return null;
  const label = `${d.baseShortJa}標準比 球速 ${signed(d.deltaKmh)} km/h、回転 ${signed(d.deltaRpm)} rpm、横 ${signed(d.deltaHbCm)} cm、縦 ${signed(d.deltaIvbCm)} cm`;
  return (
    <span className="vs" role="status" aria-label={label}>
      <em>{d.baseShortJa}<span className="std">標準</span>比</em>
      <span className={tone(d.deltaKmh)}>{signed(d.deltaKmh)}<small>km/h</small></span>
      <span className={`rpm ${tone(d.deltaRpm, 20)}`}>{signed(d.deltaRpm)}<small>rpm</small></span>
      <span className={tone(d.deltaHbCm)}>横{signed(d.deltaHbCm)}</span>
      <span className={tone(d.deltaIvbCm)}>縦{signed(d.deltaIvbCm)}<small>cm</small></span>
      <button type="button" className="back" onClick={reset} aria-label={`${d.baseShortJa}の標準に戻す`}>戻す</button>
    </span>
  );
};
/** A difference too small to show is greyed out. */
const tone = (v: number, least = 1) => (Math.abs(v) < least - 0.5 ? 'nil' : '');

/** Mark of a timing grade in the log. */
const GRADE_MARK: Record<TimingGrade, [string, string]> = { best: ['★', 'BEST PITCH'], nice: ['●', 'NICE'], miss: ['×', '失投'] };

/** Key to the numbered rings in the view: number, pitch, grip if changed, speed and break, newest first. */
export const BullpenLog: React.FC = () => {
  const throws = usePitchStore((s) => s.bullpenThrows);
  const lefty = usePitchStore((s) => s.input.lefty);
  if (!throws.length) return null;
  // once a recipe has been thrown with another grip, its plain throws name their grip too: 標準 against 浅め
  const changed = new Set(throws.filter((t) => t.gripJa).map((t) => t.baseRecipeId));
  // on the side the ball does not come from
  return (
    <ol className={`log ${lefty ? 'right' : ''}`} aria-label="投球の記録（番号は着弾マーカーと対応）">
      {throws.map(({ n, result: r, gripJa, custom, baseRecipeId, timing }) => (
        <li key={n}>
          <i style={{ borderColor: r.pitchColor }} />
          <b>{n}</b>
          {timing && (
            <span className={`grade ${timing.grade}`} aria-label={GRADE_MARK[timing.grade][1]}>{GRADE_MARK[timing.grade][0]}</span>
          )}
          <span>{r.pitchLabelJa}</span>
          {gripJa ? (
            <span className="grip-tag">{gripJa}{custom && differsBeyondGrip(r.input, baseRecipeId) ? '+' : ''}</span>
          ) : custom ? (
            <span className="grip-tag">改</span>
          ) : changed.has(baseRecipeId) ? (
            <span className="grip-tag plain">{GRIP_STYLES[resolveGripStyle(r.input)].shortJa}</span>
          ) : null}
          <span className="slot">腕{r.input.alpha}°</span>
          <span className="kmh">{Math.round(r.release.kmh)} km/h</span>
          <span className="brk">横{signed(r.hbCm)} 縦{signed(r.ivbCm)}</span>
        </li>
      ))}
    </ol>
  );
};

/** "外角ボール" already says that it is one. */
const callOf = (t: BullpenThrow) => (t.callJa === 'ストライク' ? `${t.courseJa} · ストライク` : t.courseJa);

/** Result of the last pitch, the switches and the primary action: 投げる, then リリース while the ring runs. */
export const BullpenBar: React.FC = () => {
  const last = usePitchStore((s) => s.bullpenThrows[0]);
  const mode = usePitchStore((s) => s.bullpenAimMode);
  const scatter = usePitchStore((s) => s.bullpenScatter);
  const setScatter = usePitchStore((s) => s.setBullpenScatter);
  const timingOn = usePitchStore((s) => s.bullpenTimingOn);
  const setTimingOn = usePitchStore((s) => s.setBullpenTimingOn);
  const phase = usePitchStore((s) => s.bullpenPhase);
  const ringOn = usePitchStore((s) => s.bullpenLock?.timingOn ?? s.bullpenTimingOn);
  const clear = usePitchStore((s) => s.clearBullpenThrows);
  const act = usePitchStore((s) => s.bullpenAction);

  const releasing = phase === 'timing';
  const busy = phase === 'flight' || (releasing && !ringOn);
  return (
    <section className="timeline bullpen">
      <div className="result">
        <p aria-live="polite">
          {releasing ? (
            <span className="hint">
              {ringOn ? '外側の円が白い円に重なる瞬間に「リリース」（画面タップ・スペースでも可）' : 'タイミング無：リリースは自動で BEST PITCH'}
            </span>
          ) : last ? (
            <>
              <b>
                <i className="tag">{last.n} 結果</i>
                {last.timing && <span className={`grade ${last.timing.grade}`}>{last.timing.labelJa} </span>}
                {callOf(last)}
              </b>
              {last.missCm >= 1 && <span>{AIM_MODE_COPY[last.aimMode].missJa(Math.round(last.missCm))}</span>}
              {last.deltaKmh !== null && last.deltaSpreadCm !== null ? (
                <span>前回比 {signed(last.deltaKmh)} km/h · 到達差 {Math.round(last.deltaSpreadCm)} cm</span>
              ) : (
                <span>{Math.round(last.result.release.kmh)} km/h · 横 {signed(last.result.hbCm)} 縦 {signed(last.result.ivbCm)} cm</span>
              )}
            </>
          ) : (
            <span className="hint">{AIM_MODE_COPY[mode].hintJa}</span>
          )}
        </p>
        <div className="tools">
          <button type="button" className={`quiet ${scatter ? 'on' : ''}`} aria-pressed={scatter} onClick={() => setScatter(!scatter)}>
            実戦ブレ {scatter ? '有' : '無'}
          </button>
          <button
            type="button"
            className={`quiet ${timingOn ? 'on' : ''}`}
            aria-pressed={timingOn}
            aria-label={`タイミング入力 ${timingOn ? '有' : '無'}`}
            onClick={() => setTimingOn(!timingOn)}
          >
            タイミング {timingOn ? '有' : '無'}
          </button>
          {last && !releasing && <button type="button" className="quiet" onClick={clear}>クリア</button>}
        </div>
      </div>
      <button
        type="button"
        className={`throw ${releasing && ringOn ? 'release' : ''}`}
        aria-disabled={busy}
        onClick={() => act()}
      >
        {releasing && ringOn ? 'リリース' : '投げる'}
      </button>
    </section>
  );
};

/**
 * The ProSpi call-out over the view once the ball is in the glove: the timing grade, the course and the call, the
 * speed and the break, and how the hand had changed the recipe.
 */
export const BullpenCallout: React.FC = () => {
  const phase = usePitchStore((s) => s.bullpenPhase);
  const last = usePitchStore((s) => s.bullpenThrows[0]);
  if (phase !== 'result' || !last) return null;
  const grade = last.timing?.grade;
  return (
    <div key={last.n} className={`callout ${grade ?? 'plain'}`} role="status">
      {last.timing && <strong>{last.timing.labelJa}</strong>}
      <span className="call">{callOf(last)}</span>
      <span className="nums">
        {Math.round(last.result.release.kmh)}<small>km/h</small> 横{signed(last.result.hbCm)} 縦{signed(last.result.ivbCm)}<small>cm</small>
        {last.gripJa ? <em>{last.gripJa}</em> : last.custom ? <em>改</em> : null}
      </span>
    </div>
  );
};
