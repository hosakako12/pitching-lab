import React, { useEffect, useRef } from 'react';
import { Radio, SlidersHorizontal } from 'lucide-react';
import { uiTick } from '../audio/uiTick';
import { SWING_STYLES } from '../sim/batting';
import type { CompareMode } from '../sim/pitchModel';
import { selectAtBatLive, usePitchStore } from '../store/usePitchStore';
import { BattingCallout, BattingReadout, DuelScorebug } from './BattingPanels';
import { BullpenAim, BullpenCallout } from './BullpenPanels';
import { signed } from './format';
import { PitchStrip, TunePanel } from './PitchDeck';
import { popElement } from './uiMotion';

const AIM_MODES: Array<[CompareMode, string]> = [['aim_zone', 'コース狙い'], ['same_launch', '同じ投げ出し']];

/** 横変化 and 縦変化 of the pitch on hand, beside the spot of the glove. */
const BreakReadout: React.FC = () => {
  const hb = usePitchStore((s) => s.currentResult.hbCm);
  const ivb = usePitchStore((s) => s.currentResult.ivbCm);
  return (
    <dl>
      <div><dt>横変化</dt><dd>{signed(hb)}<small> cm</small></dd></div>
      <div><dt>縦変化</dt><dd>{signed(ivb)}<small> cm</small></dd></div>
    </dl>
  );
};

/** Compact live P2P status pill floating above the readout when in a room. */
const PvpStatusBar: React.FC = () => {
  const pvp = usePitchStore((s) => s.pvp);
  const phase = usePitchStore((s) => s.bullpenPhase);
  const setShowPvpModal = usePitchStore((s) => s.setShowPvpModal);
  const steering = usePitchStore(selectAtBatLive);
  if (pvp.status === 'idle') return null;

  const roleLabel = pvp.role === 'pitch' ? '投手' : '打者';
  const detail =
    pvp.status === 'waiting'
      ? `接続待ち (${pvp.roomCode})`
      : pvp.role === 'pitch' && pvp.awaitingOutcomeSeq !== null
        ? '相手の打席結果待ち…'
        : pvp.role === 'bat' && phase === 'aim'
          ? '相手の投球を待機中…'
          : pvp.peerName
            ? `vs ${pvp.peerName}${pvp.peerLevel !== null ? ` Lv.${pvp.peerLevel}` : ''}`
            : '対戦中';

  return (
    <button
      type="button"
      className={`pvp-hud-pill ${pvp.status}`}
      aria-disabled={steering}
      aria-label={`リアタイ通信対戦 ${roleLabel} ${detail}`}
      onClick={() => {
        if (steering) return;
        uiTick('menu');
        setShowPvpModal(true);
      }}
    >
      <Radio size={13} strokeWidth={2} aria-hidden="true" />
      <span className="pvp-hud-tag">LIVE P2P · {roleLabel}</span>
      <span className="pvp-hud-detail">{detail}</span>
    </button>
  );
};

/** Crisp callout on the Pitcher's screen showing what the human Batter peer did. */
const PvpPeerCallout: React.FC = () => {
  const pvp = usePitchStore((s) => s.pvp);
  const duelOver = usePitchStore((s) => s.duelState?.over ?? false);
  const ref = useRef<HTMLDivElement>(null);
  const banner = pvp.status === 'connected' && pvp.role === 'pitch' && !duelOver ? pvp.lastPeerBanner : null;

  useEffect(() => {
    if (!banner) return;
    const anim = popElement(ref.current, { scaleFrom: 0.86, yFrom: 8, duration: 400, bounce: 0.4 });
    return () => anim.cancel();
  }, [banner]);

  if (!banner) return null;
  return (
    <div ref={ref} key={banner} className="callout pvp-peer" role="status" aria-live="polite">
      <span className="call">{banner}</span>
    </div>
  );
};

/**
 * 投げる, ProSpi style: the controls float over the foot of the fullscreen ballpark. The pitch strip and 投球 stay under the
 * thumb; 握り・調整 slides a translucent sheet up over them, and the lens lifts the zone and the break arrow above it.
 * The band marks itself `data-reserve`: the 3-D view frames the zone above whatever it measures.
 */
export const PitchDock: React.FC = () => {
  const tuneOpen = usePitchStore((s) => s.tuneOpen);
  const setTuneOpen = usePitchStore((s) => s.setTuneOpen);
  const aimMode = usePitchStore((s) => s.bullpenAimMode);
  const setAimMode = usePitchStore((s) => s.setBullpenAimMode);
  const pvp = usePitchStore((s) => s.pvp);
  const duel = usePitchStore((s) => s.duelState);
  const awaitingOutcome = pvp.status === 'connected' && pvp.role === 'pitch' && pvp.awaitingOutcomeSeq !== null;
  const duelOver = pvp.status !== 'idle' && (duel?.over ?? false);
  const busy = usePitchStore((s) => s.bullpenPhase === 'delivery' || s.bullpenPhase === 'flight') || awaitingOutcome || duelOver;
  const pitch = usePitchStore((s) => s.throwBullpen);
  return (
    <div className="dock pitch">
      <div className="dock-read">
        <PvpStatusBar />
        {pvp.status === 'connected' && pvp.lastPeerBanner ? <PvpPeerCallout /> : <BullpenCallout />}
        {pvp.status !== 'idle' && duel && (
          <div className="readout aiming pvp-pitch-scorebug">
            <DuelScorebug duel={duel} />
          </div>
        )}
        <div className="readout aiming">
          <BullpenAim />
          <BreakReadout />
        </div>
      </div>
      <div className="dock-bar" data-reserve="">
        {tuneOpen && (
          <div className="tune" role="region" aria-label="握り・調整">
            <TunePanel className="tune-panel" pin />
          </div>
        )}
        <PitchStrip className="dock-strip" />
        <div className="dock-row">
          <button
            type="button" className={`pill tune-toggle ${tuneOpen ? 'on' : ''}`} aria-expanded={tuneOpen}
            aria-pressed={tuneOpen} onClick={() => setTuneOpen(!tuneOpen)}
          >
            <SlidersHorizontal size={15} strokeWidth={1.8} aria-hidden="true" />
            <span>握り・調整</span>
          </button>
          <div className="seg glass" role="group" aria-label="狙い方">
            {AIM_MODES.map(([id, l]) => (
              <button
                key={id} type="button" className={aimMode === id ? 'on' : ''} aria-pressed={aimMode === id}
                onClick={() => {
                  if (aimMode !== id) uiTick('toggle');
                  setAimMode(id);
                }}
              >
                {l}
              </button>
            ))}
          </div>
          <button
            type="button" className="throw" aria-disabled={busy} onClick={() => {
              if (busy) return;
              uiTick('throw');
              pitch();
            }}
          >
            {awaitingOutcome ? '結果待ち…' : '投球'}
          </button>
        </div>
      </div>
    </div>
  );
};

/**
 * 打つ: nothing between the thumb and the ballpark but the read-out and one thin row. The swing switch is a corner badge
 * that a steering thumb goes through; 次の球 only shows when 自動投球 is off.
 */
export const BatDock: React.FC = () => {
  const steering = usePitchStore(selectAtBatLive);
  const style = usePitchStore((s) => s.battingStyle);
  const setStyle = usePitchStore((s) => s.setBattingStyle);
  const auto = usePitchStore((s) => s.battingAutoPitch);
  const seen = usePitchStore((s) => s.battingCount > 0);
  const waiting = usePitchStore((s) => s.battingAutoAt > 0);
  const pvp = usePitchStore((s) => s.pvp);
  // the ball that was hit is watched out: nothing is said of it, and the next pitch waits until it is told
  const inPlay = usePitchStore((s) => s.bullpenPhase === 'play');
  const blocked = usePitchStore((s) => (s.duelState?.over ?? false) || s.incomingChallenge !== null);
  const startPitch = usePitchStore((s) => s.startBattingPitch);
  const isPvp = pvp.status !== 'idle';
  return (
    <div className="dock bat">
      <div className="dock-read">
        <PvpStatusBar />
        <BattingCallout />
        <div className="readout aiming">
          <BattingReadout />
        </div>
      </div>
      <div className="dock-bar" data-reserve="">
        <div className="dock-row">
          <button
            type="button" className={`pill style ${style}`} aria-label={`打ち方: ${SWING_STYLES[style].labelJa}`}
            aria-disabled={steering} onClick={() => {
              if (steering) return;
              uiTick('toggle');
              setStyle(style === 'power' ? 'meet' : 'power');
            }}
          >
            {SWING_STYLES[style].labelJa}
          </button>
          <p className="dock-hint" aria-live="polite">
            {blocked
              ? ''
              : steering
                ? '押さえて合わせ、指を離すとスイング'
                : inPlay
                  ? ''
                  : isPvp
                    ? pvp.status === 'connected' ? '相手の投球を待機中…' : '相手の接続を待機中…'
                    : auto
                      ? waiting ? '投手セット中…' : '自動投球'
                      : '押さえて離すと素振り'}
          </p>
          {!isPvp && !auto && !steering && !inPlay && !blocked && (
            <button
              type="button" className="throw at-bat" onClick={() => {
                uiTick('throw');
                startPitch();
              }}
            >
              {seen ? '次の球' : '投球開始'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
