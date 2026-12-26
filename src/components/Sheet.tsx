import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

/** Modal sheet. App closes it on Escape and makes the page behind it inert; focus comes here and goes back after. */
export const Sheet: React.FC<{ title: string; onClose: () => void; children: React.ReactNode }> = ({ title, onClose, children }) => {
  const box = useRef<HTMLDivElement>(null);
  // read while rendering: once the page is inert the opener has already lost its focus
  const [opener] = useState(() => document.activeElement);
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, [opener]);

  return (
    <div className="sheet-back" onClick={onClose}>
      <div ref={box} className="sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>{title}</h2>
          <button type="button" className="icon" onClick={onClose} aria-label="閉じる">
            <X size={18} strokeWidth={1.6} />
          </button>
        </header>
        {children}
      </div>
    </div>
  );
};
