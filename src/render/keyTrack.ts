/**
 * Channels of keyframes at common moments, joined by monotone cubics: no channel ever overshoots its keys. A `flowing`
 * track runs through its keys at speed instead of stopping where a channel turns back (directions, a whipping arm).
 */
export class KeyTrack {
  private readonly at: readonly number[];
  private readonly keys: readonly number[][];
  private readonly slopes: number[][];

  /** `keys[channel][moment]`, at the moments `at` (increasing). The track starts and ends at rest. */
  constructor(at: readonly number[], keys: readonly number[][], flowing = false) {
    this.at = at;
    this.keys = keys;
    const h = at.slice(1).map((t, i) => t - at[i]);
    this.slopes = keys.map((y) => {
      const d = h.map((hk, i) => (y[i + 1] - y[i]) / hk);
      const m = new Array<number>(at.length).fill(0);
      for (let k = 1; k < at.length - 1; k++) {
        if (flowing) {
          m[k] = (h[k] * d[k - 1] + h[k - 1] * d[k]) / (h[k - 1] + h[k]);
          continue;
        }
        if (d[k - 1] * d[k] <= 0) continue;
        const w1 = 2 * h[k] + h[k - 1];
        const w2 = h[k] + 2 * h[k - 1];
        m[k] = (w1 + w2) / (w1 / d[k - 1] + w2 / d[k]);
      }
      return m;
    });
  }

  /** Writes every channel at the moment `u` into `out`. Allocates nothing. */
  sample(u: number, out: Float64Array) {
    const { at, keys, slopes } = this;
    const x = Math.min(at[at.length - 1], Math.max(at[0], u));
    let i = 0;
    while (i < at.length - 2 && x > at[i + 1]) i++;
    const h = at[i + 1] - at[i];
    const t = (x - at[i]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    for (let c = 0; c < keys.length; c++) {
      const y = keys[c];
      const m = slopes[c];
      out[c] = h00 * y[i] + h10 * h * m[i] + h01 * y[i + 1] + h11 * h * m[i + 1];
    }
  }
}
