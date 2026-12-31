import React, { useEffect, useRef } from 'react';
import { averageJa, OUTCOME_JA, TIMING_JA } from '../sim/batting';
import type { DuelState } from '../sim/duel';
import { AB_NAMES, selectAbPair, selectAbStats, usePitchStore, type BattingOutcome } from '../store/usePitchStore';
import { popElement } from './uiMotion';

/** Title of the view while the pitcher keeps the pitch to himself: nothing about it until it is over. */
export const RandomPitchTitle: React.FC = () => {
  const last = usePitchStore((s) => s.battingLast);
  const mode = usePitchStore((s) => s.battingPitchMode);
  const challenge = usePitchStore((s) => s.activeChallenge ?? s.myArsenal);
  const pvp = usePitchStore((s) => s.pvp);
  const ab = mode === 'ab';
  const isChallenge = mode === 'challenge';
  const isPvp = pvp.status !== 'idle';
  if (!last) {
    if (isPvp) {
      return (
        <>
          <h1>LIVE P2P · {pvp.peerName ?? '対戦相手'}</h1>
          <p>
            {pvp.status === 'connected'
              ? '相手の投球を待機中 · 球種は打ったあとに表示'
              : `ルーム ${pvp.roomCode} · 相手の接続を待機中`}
          </p>
        </>
      );
    }
    return (
      <>
        <h1>{isChallenge ? `挑戦状: ${challenge.name}` : ab ? 'A/B対決' : 'ランダム'}</h1>
        <p>
          {isChallenge
            ? `${challenge.lefty ? '左投' : '右投'} · ${challenge.pitches.length}球種 · 打ったあとに表示`
            : ab ? 'どちらかは打ったあとに' : '球種は打ったあとに表示'}
        </p>
      </>
    );
  }
  const { pitchLabelJa, release } = last.pitch.result;
  return (
    <>
      <h1>{last.ab ? `${last.ab} ${AB_NAMES[last.ab]}` : pitchLabelJa}</h1>
      <p>
        {release.kmh.toFixed(0)}<small>km/h</small>
        {last.ab
          ? <span className="kind">{pitchLabelJa}</span>
          : <span className="rpm">{Math.round(release.rpm)}<small>rpm</small></span>}
      </p>
    </>
  );
};

/** Compact ProSpi A-style BSO count + mini base diamond + score HUD for serious matches. */
export const DuelScorebug: React.FC<{ duel: DuelState }> = ({ duel }) => {
  const [b1, b2, b3] = duel.bases;
  return (
    <div className="scorebug" aria-label="試合状況">
      <div className="scorebug-left">
        <span className="scorebug-tag">{duel.format === 'atbat' ? '1打席' : '1回'}</span>
        <div className="bso" aria-label={`カウント ${duel.balls}ボール ${duel.strikes}ストライク ${duel.outs}アウト`}>
          <div className="bso-row">
            <b>B</b>
            {[0, 1, 2].map((i) => <i key={i} className={i < duel.balls ? 'dot b on' : 'dot b'} />)}
          </div>
          <div className="bso-row">
            <b>S</b>
            {[0, 1].map((i) => <i key={i} className={i < duel.strikes ? 'dot s on' : 'dot s'} />)}
          </div>
          {duel.format === 'inning' && (
            <div className="bso-row">
              <b>O</b>
              {[0, 1].map((i) => <i key={i} className={i < duel.outs ? 'dot o on' : 'dot o'} />)}
            </div>
          )}
        </div>
      </div>

      {duel.format === 'inning' && (
        <svg className="diamond" viewBox="0 0 40 30" aria-label={`走者 ${b1 ? '1塁 ' : ''}${b2 ? '2塁 ' : ''}${b3 ? '3塁' : !b1 && !b2 ? 'なし' : ''}`}>
          <rect x="16" y="3" width="8" height="8" transform="rotate(45 20 7)" className={b2 ? 'base on' : 'base'} />
          <rect x="25" y="12" width="8" height="8" transform="rotate(45 29 16)" className={b1 ? 'base on' : 'base'} />
          <rect x="7" y="12" width="8" height="8" transform="rotate(45 11 16)" className={b3 ? 'base on' : 'base'} />
        </svg>
      )}

      <dl className="scorebug-nums">
        {duel.format === 'inning' && (
          <div><dt>得点</dt><dd>{duel.runs}</dd></div>
        )}
        <div><dt>安打</dt><dd>{duel.hits}</dd></div>
        <div><dt>球数</dt><dd>{duel.pitches}</dd></div>
      </dl>
    </div>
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
  const duel = usePitchStore((s) => s.duelState);
  const stats = usePitchStore((s) => s.battingStats);
  const mode = usePitchStore((s) => s.battingPitchMode);
  const pair = usePitchStore((s) => (s.bullpenPhase !== 'aim' && s.battingAb !== null) || selectAbPair(s) !== null);
  if (duel) return <DuelScorebug duel={duel} />;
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
  const duelEvent = usePitchStore((s) => s.duelState?.lastEventJa ?? null);
  const duelOver = usePitchStore((s) => s.duelState?.over ?? false);
  const calloutRef = useRef<HTMLDivElement>(null);

  const visible = phase === 'result' && last !== null && !duelOver;
  const bigHit = Boolean(last && (last.result.outcome === 'hr' || last.result.contact?.sweet));

  useEffect(() => {
    if (!visible || !last) return;
    const anim = popElement(calloutRef.current, bigHit
      ? { scaleFrom: 0.76, yFrom: 14, duration: 480, bounce: 0.48 }
      : { scaleFrom: 0.9, yFrom: 8, duration: 360, bounce: 0.3 });
    return () => anim.cancel();
  }, [visible, last, bigHit]);

  if (!visible || !last) return null;
  const { outcome, timing, contact } = last.result;
  const detail = flightOf(last) ?? missOf(last);
  const headline = duelEvent ?? OUTCOME_JA[outcome];
  return (
    <div ref={calloutRef} key={last.n} className={`callout bat ${outcome}`} role="status">
      <span className="call">
        {headline}
        {timing && <em>{TIMING_JA[timing]}</em>}
        {contact?.sweet && <em>真芯</em>}
        {last.ab && <em className={`side ${last.ab}`}>{last.ab} {AB_NAMES[last.ab]}</em>}
      </span>
      {detail && <span className="nums">{detail}</span>}
    </div>
  );
};

