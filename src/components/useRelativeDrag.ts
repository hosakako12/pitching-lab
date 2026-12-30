import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { PitcherInput } from '../sim/pitchModel';
import { usePitchStore } from '../store/usePitchStore';
import { RelativeDrag, type DragHandlers } from './relativeDrag';

export interface PitchDrag {
  axis: 'x' | 'both';
  /** The setup after `dx`, `dy` px, from the one the finger found; `x`, `y` = where it went down */
  value: (start: PitcherInput, dx: number, dy: number, at: { x: number; y: number; box: DOMRect }) => Partial<PitcherInput>;
  tap?: (x: number, y: number, box: DOMRect) => Partial<PitcherInput> | null;
}

/**
 * Pointer handlers of a control that is dragged relatively: nothing changes on touch, 6 px start it, and a drag that is
 * taken away puts the setup back. The pitch is worked out once per frame.
 */
export function useRelativeDrag(spec: PitchDrag) {
  const [drag] = useState(() => new RelativeDrag(spec.axis));
  const raf = useRef(0);
  const pending = useRef<Partial<PitcherInput> | null>(null);
  const at = useRef<{ start: PitcherInput; x: number; y: number; box: DOMRect } | null>(null);

  const flush = () => {
    cancelAnimationFrame(raf.current);
    raf.current = 0;
    if (pending.current) usePitchStore.getState().setInputPartial(pending.current, false);
    pending.current = null;
  };
  const drop = () => {
    cancelAnimationFrame(raf.current);
    raf.current = 0;
    pending.current = null;
  };
  // a control that disappears under the finger never gets its pointerup
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const handlers = (el: HTMLElement): DragHandlers => ({
    begin: (x, y) => {
      const s = usePitchStore.getState();
      at.current = { start: s.input, x, y, box: el.getBoundingClientRect() };
      s.setDragging(true);
    },
    move: (dx, dy) => {
      if (!at.current) return;
      pending.current = spec.value(at.current.start, dx, dy, at.current);
      raf.current ||= requestAnimationFrame(flush);
    },
    end: () => {
      flush();
      const s = usePitchStore.getState();
      s.setDragging(false);
      s.throwCurrentPitch(true);
    },
    cancel: () => {
      drop();
      usePitchStore.getState().cancelDrag();
    },
    tap: (x, y) => {
      const patch = spec.tap?.(x, y, el.getBoundingClientRect());
      if (!patch) return;
      const s = usePitchStore.getState();
      s.setInputPartial(patch, false);
      s.throwCurrentPitch(true);
    },
  });

  type E = ReactPointerEvent<HTMLElement>;
  return {
    onPointerDown: (e: E) => {
      if (!e.isPrimary || e.button > 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.press(e.pointerId, e.clientX, e.clientY);
    },
    onPointerMove: (e: E) => drag.move(e.pointerId, e.clientX, e.clientY, handlers(e.currentTarget)),
    onPointerUp: (e: E) => drag.release(e.pointerId, handlers(e.currentTarget)),
    onPointerCancel: (e: E) => drag.cancel(e.pointerId, handlers(e.currentTarget)),
  };
}
