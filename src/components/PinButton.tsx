import React from 'react';
import { X } from 'lucide-react';
import { uiTick } from '../audio/uiTick';
import { selectPinName, usePitchStore } from '../store/usePitchStore';

/** この球を基準に: the pitch on hand becomes what every view compares with. The same spot lets it go again. */
export const PinButton: React.FC = () => {
  const name = usePitchStore(selectPinName);
  const pin = usePitchStore((s) => s.pinCurrent);
  const unpin = usePitchStore((s) => s.unpin);
  const pinned = name !== null;
  return (
    <button
      type="button" className={`pin ${pinned ? 'on' : ''}`} aria-pressed={pinned}
      aria-label={pinned ? `基準の${name}を解除` : 'この球を基準に'}
      onClick={() => {
        uiTick('toggle');
        if (pinned) unpin();
        else pin();
      }}
    >
      {pinned ? <><i aria-hidden="true" />基準<b>{name}</b><X size={13} strokeWidth={1.8} aria-hidden="true" /></> : 'この球を基準に'}
    </button>
  );
};
