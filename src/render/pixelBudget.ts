/**
 * Gives up resolution where a phone cannot keep up: a quarter step at a time while frames stay long, and never below
 * `least`. It does not climb back: a view that keeps changing its sharpness is worse than a slightly softer one.
 */
export class PixelBudget {
  /** canvas px per CSS px */
  dpr: number;
  private readonly least: number;
  /** ms from frame to frame, evened out */
  private slow = 16;
  private frames = 0;

  constructor(dpr: number, least: number) {
    this.dpr = dpr;
    this.least = Math.min(dpr, least);
  }

  /** One frame, `ms` after the one before. True when `dpr` has just changed; it only does while it `may`. */
  frame(ms: number, may = true): boolean {
    // a tab that slept is not a slow phone
    this.slow += (Math.min(ms, 100) - this.slow) * 0.05;
    if (++this.frames <= 90 || this.slow <= 24 || this.dpr <= this.least || !may) return false;
    this.dpr = Math.max(this.least, this.dpr - 0.25);
    this.frames = 0;
    return true;
  }
}
