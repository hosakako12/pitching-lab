import React from 'react';
import type { GlState } from './glStage';

/** Shown over the view while there is nothing to draw with. */
export const GlNotice: React.FC<{ state: GlState; onRetry: () => void }> = ({ state, onRetry }) =>
  state === 'ok' ? null : (
    <div className="gl-notice" role="status">
      <p>{state === 'lost' ? '3D表示が一時停止しました' : 'この環境では3D表示を開始できませんでした'}</p>
      <button type="button" className="quiet" onClick={onRetry}>もう一度表示する</button>
    </div>
  );
