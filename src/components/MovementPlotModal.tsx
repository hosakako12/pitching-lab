import React from 'react';
import { X } from 'lucide-react';
import { usePitchStore } from '../store/usePitchStore';

const S = 300;
const MAX = 60;
const K = (S / 2 - 18) / MAX;
const lim = (v: number) => Math.max(-MAX, Math.min(MAX, v));
const signed = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(Math.round(v))}`;

export const MovementPlotModal: React.FC = () => {
  const show = usePitchStore((s) => s.showMovementMap);
  const setShow = usePitchStore((s) => s.setShowMovementMap);
  const cur = usePitchStore((s) => s.currentResult);
  const history = usePitchStore((s) => s.history);
  const clear = usePitchStore((s) => s.clearHistory);
  const lefty = usePitchStore((s) => s.input.lefty);
  if (!show) return null;

  // drawn from the pitcher's point of view: right is the pitcher's right
  const x = (hb: number) => S / 2 + lim(lefty ? -hb : hb) * K;
  const y = (ivb: number) => S / 2 - lim(ivb) * K;
  const c = [x(cur.hbCm), y(cur.ivbCm)];
  const m = [x(cur.hbMagnusCm), y(cur.ivbMagnusCm)];
  const ssw = Math.hypot(cur.hbSswCm, cur.ivbSswCm) > 1.5;

  return (
    <div className="sheet-back" onClick={() => setShow(false)}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label="変化量" onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>変化量</h2>
          <button type="button" className="icon" onClick={() => setShow(false)} aria-label="閉じる">
            <X size={18} strokeWidth={1.6} />
          </button>
        </header>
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
          {history.slice(1).map((h, i) => (
            <circle key={i} className="past" cx={x(h.hbCm)} cy={y(h.ivbCm)} r={3} opacity={Math.max(0.15, 0.6 - i * 0.03)} />
          ))}
          <path d={`M${S / 2} ${S / 2}L${m[0]} ${m[1]}`} className="mag" />
          {ssw && <path d={`M${m[0]} ${m[1]}L${c[0]} ${c[1]}`} className="ssw" />}
          <circle className="now" cx={c[0]} cy={c[1]} r={5.5} />
        </svg>
        <dl className="sums">
          <div><dt>合計</dt><dd>横 {signed(cur.hbCm)}　縦 {signed(cur.ivbCm)} cm</dd></div>
          <div className="k-mag"><dt>回転</dt><dd>横 {signed(cur.hbMagnusCm)}　縦 {signed(cur.ivbMagnusCm)} cm</dd></div>
          <div className="k-ssw"><dt>縫い目</dt><dd>横 {signed(cur.hbSswCm)}　縦 {signed(cur.ivbSswCm)} cm</dd></div>
        </dl>
        <button type="button" className="quiet" onClick={clear}>{history.length} 球の記録を消す</button>
      </div>
    </div>
  );
};
