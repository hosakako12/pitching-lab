import React, { useEffect } from 'react';
import { seamTurnDeg } from '../sim/compare';
import { selectBaseResult, selectComparison, selectPinName, usePitchStore } from '../store/usePitchStore';
import { signed, signed1 } from './format';
import { Sheet } from './Sheet';

const S = 300;
const MAX = 60;
const K = (S / 2 - 18) / MAX;
const lim = (v: number) => Math.max(-MAX, Math.min(MAX, v));

export const MovementPlotModal: React.FC = () => {
  const show = usePitchStore((s) => s.showMovementMap);
  const setShow = usePitchStore((s) => s.setShowMovementMap);
  const cur = usePitchStore((s) => s.currentResult);
  const history = usePitchStore((s) => s.history);
  // the pitch on screen has a dot of its own; one on hand in the bullpen has not been thrown, and is not in the record
  const skip = usePitchStore((s) => (s.history[0] === s.currentResult ? 1 : 0));
  const clear = usePitchStore((s) => s.clearHistory);
  const lefty = usePitchStore((s) => s.input.lefty);
  const base = usePitchStore(selectBaseResult);
  const diff = usePitchStore(selectComparison);
  const pin = usePitchStore(selectPinName);
  const off = usePitchStore((s) => s.disableSswPreview);
  const setOff = usePitchStore((s) => s.setDisableSswPreview);
  // the effect must come back even when the sheet is closed while the button is held
  useEffect(() => (show ? () => setOff(false) : undefined), [show, setOff]);
  if (!show) return null;

  // drawn from the pitcher's point of view: right is the pitcher's right
  const x = (hb: number, left = lefty) => S / 2 + lim(left ? -hb : hb) * K;
  const y = (ivb: number) => S / 2 - lim(ivb) * K;
  const c = [x(cur.hbCm), y(cur.ivbCm)];
  const m = [x(cur.hbMagnusCm), y(cur.ivbMagnusCm)];
  const ssw = Math.hypot(cur.hbSswCm, cur.ivbSswCm) > 1.5;
  const turn = ssw ? seamTurnDeg(cur) : null;

  return (
    <Sheet title="変化量" onClose={() => setShow(false)}>
        <p className="sheet-note">無回転の球を中心とした、投手から見た到達位置のずれ</p>
        <svg viewBox={`0 0 ${S} ${S}`} className="plot">
          {[20, 40, 60].map((r) => (
            <g key={r}>
              <circle cx={S / 2} cy={S / 2} r={r * K} />
              <text x={S / 2 + 4} y={S / 2 - r * K + 11}>{r} cm</text>
            </g>
          ))}
          <line x1={18} x2={S - 18} y1={S / 2} y2={S / 2} />
          <line y1={18} y2={S - 18} x1={S / 2} x2={S / 2} />
          {history.slice(skip).map((h, i) => (
            <circle key={i} className="past" cx={x(h.hbCm, h.input.lefty)} cy={y(h.ivbCm)} r={3} opacity={Math.max(0.15, 0.6 - i * 0.03)} />
          ))}
          <path d={`M${S / 2} ${S / 2}L${m[0]} ${m[1]}`} className="mag" />
          {ssw && <path d={`M${m[0]} ${m[1]}L${c[0]} ${c[1]}`} className="ssw" />}
          {base && <circle className="ref" cx={x(base.hbCm)} cy={y(base.ivbCm)} r={5.5} />}
          <circle className="now" cx={c[0]} cy={c[1]} r={5.5} />
        </svg>
        <dl className="sums">
          <div><dt>合計</dt><dd>横 {signed(cur.hbCm)}　縦 {signed(cur.ivbCm)} cm</dd></div>
          <div className="k-mag"><dt>回転</dt><dd>横 {signed(cur.hbMagnusCm)}　縦 {signed(cur.ivbMagnusCm)} cm</dd></div>
          <div className="k-ssw"><dt>縫い目</dt><dd>横 {signed(cur.hbSswCm)}　縦 {signed(cur.ivbSswCm)} cm{turn !== null && `　${signed(turn)}°`}</dd></div>
          {diff && (
            <div className="k-ref">
              <dt>{pin ? `基準（${pin}）比` : '標準比'}</dt>
              <dd>横 {signed1(diff.deltaHbCm)}　縦 {signed1(diff.deltaIvbCm)} cm{diff.deltaDeg !== null && `　${signed(diff.deltaDeg)}°`}</dd>
            </div>
          )}
        </dl>
        <div className="sheet-foot">
          <button
            type="button"
            className={`quiet hold ${off ? 'on' : ''}`}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              setOff(true);
            }}
            onPointerUp={() => setOff(false)}
            onPointerCancel={() => setOff(false)}
            onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && setOff(true)}
            onKeyUp={() => setOff(false)}
            onBlur={() => setOff(false)}
            onContextMenu={(e) => e.preventDefault()}
          >
            長押しで縫い目効果を消す
          </button>
          <button type="button" className="quiet" onClick={clear}>{history.length} 球の記録を消す</button>
        </div>
    </Sheet>
  );
};
