/** Whole number with its sign, zero counted as positive. */
export const signed = (v: number) => {
  const n = Math.round(v);
  return `${n >= 0 ? '+' : '−'}${Math.abs(n)}`;
};
/** One decimal with its sign: for differences only, where a tenth is worth seeing. */
export const signed1 = (v: number) => {
  const n = Math.round(v * 10) / 10;
  return `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(1)}`;
};
/** Millimetres off the preset seam, named by the finger they go toward. */
export const seamMmJa = (mm: number) => (mm ? `${mm > 0 ? '中指' : '人差し指'}側へ ${Math.abs(mm).toFixed(1)}mm` : '');
