import React from 'react';
import { averageJa, OUTCOME_JA, TIMING_JA } from '../sim/batting';
import { AB_NAMES, selectAbPair, selectAbStats, usePitchStore, type BattingOutcome } from '../store/usePitchStore';

/** Title of the view while the pitcher keeps the pitch to himself: nothing about it until it is over. */
export const RandomPitchTitle: React.FC = () => {
  const last = usePitchStore((s) => s.battingLast);
  const ab = usePitchStore((s) => s.battingPitchMode === 'ab');
  if (!last) {
    return (
      <>
        <h1>{ab ? 'A/B対決' : 'ランダム'}</h1>
        <p>{ab ? 'どちらかは打ったあとに' : '球種は打ったあとに表示'}</p>
      </>
    );
  }
  const { pitchLabelJa, release } = last.pitch.result;
  return (
    <>
      <h1>{last.ab ? `${last.ab} ${AB_NAMES[last.ab]}` : pitchLabelJa}</h1>
      <p>
        {release.kmh.toFixed(0)}<small>km/h</small>
        {last.ab ? <span className="kind">{pitchLabelJa}</span> : <span className="rpm">{Math.round(release.rpm)}<small>rpm</small></span>}
      </p>
    </>
  );
};

/** A/B対決: the average against each of the two. */
const AbReadout: React.FC = () => {
  const stats = usePitchStore(selectAbStats);
  return (
    <div className="ab">
      {(['A', 'B'] as const).map((k) => (
        <div key={k} className={k}>
          <em><b>{k}</b> {AB_NAMES[k]} · {stats[k].ab}打数</em>
          <span>{averageJa(stats[k])}</span>
        </div>
      ))}
    </div>
  );
};

/** The session at bat, in the place of the read-out over the field. */
export const BattingReadout: React.FC = () => {
  const stats = usePitchStore((s) => s.battingStats);
  const mode = usePitchStore((s) => s.battingPitchMode);
  const pair = usePitchStore((s) => (s.bullpenPhase !== 'aim' && s.battingAb !== null) || selectAbPair(s) !== null);
  if (mode === 'ab') return pair ? <AbReadout /> : <p className="ab-hint">ピン留めか握りを調整するとA/B対戦できます</p>;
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
        {last.ab && <em className={`side ${last.ab}`}>{last.ab} {AB_NAMES[last.ab]}</em>}
      </span>
      {detail && <span className="nums">{detail}</span>}
    </div>
  );
};

