/** A finger has to travel this far (CSS px) before it drags: a tap, or the start of a scroll, changes nothing. */
export const SLOP_PX = 6;

export interface DragHandlers {
  /** The finger has started to drag; `x`, `y` = where it went down */
  begin: (x: number, y: number) => void;
  /** Travel (px) since the drag began. The slop is taken off, so the value never jumps when it starts. */
  move: (dx: number, dy: number) => void;
  end: () => void;
  /** Taken away by the browser or the system */
  cancel: () => void;
  tap?: (x: number, y: number) => void;
}

/**
 * One finger that moves a value by how far it travels, never by where it lands. `axis: 'x'` leaves the vertical to the
 * page: only sideways travel starts it.
 */
export class RelativeDrag {
  private id: number | null = null;
  private down = [0, 0];
  private from: [number, number] | null = null;
  private readonly axis: 'x' | 'both';

  constructor(axis: 'x' | 'both') {
    this.axis = axis;
  }

  press(id: number, x: number, y: number) {
    if (this.id !== null) return;
    this.id = id;
    this.down = [x, y];
    this.from = null;
  }

  move(id: number, x: number, y: number, h: DragHandlers) {
    if (id !== this.id) return;
    if (!this.from) {
      const dx = x - this.down[0];
      const dy = this.axis === 'x' ? 0 : y - this.down[1];
      const far = Math.hypot(dx, dy);
      if (far < SLOP_PX) return;
      const k = SLOP_PX / far;
      this.from = [this.down[0] + dx * k, this.down[1] + dy * k];
      h.begin(this.down[0], this.down[1]);
    }
    h.move(x - this.from[0], y - this.from[1]);
  }

  release(id: number, h: DragHandlers) {
    if (id !== this.id) return;
    const dragged = this.from !== null;
    this.id = this.from = null;
    if (dragged) h.end();
    else h.tap?.(this.down[0], this.down[1]);
  }

  cancel(id: number, h: DragHandlers) {
    if (id !== this.id) return;
    const dragged = this.from !== null;
    this.id = this.from = null;
    if (dragged) h.cancel();
  }
}

/** The twist pad: near the dot a drag is fine, and a tap there does nothing. */
export const NEAR_PX = 28;
export const twistDrag = (near: boolean): { speed: number; step: number } =>
  near ? { speed: 1 / 3, step: 0.5 } : { speed: 1, step: 1 };
export const inSteps = (v: number, step: number) => Math.round(v / step) * step;

/** Loupe: 24 px to the millimetre, or as many as leave the whole +-6 mm inside a narrow strip. */
export const LOUPE_PX = 24;
export const LOUPE_SHARE = 0.079;
export const loupeScale = (width: number) => Math.min(LOUPE_PX, width * LOUPE_SHARE);
