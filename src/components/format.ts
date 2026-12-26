/** Whole number with its sign, zero counted as positive. */
export const signed = (v: number) => {
  const n = Math.round(v);
  return `${n >= 0 ? '+' : '−'}${Math.abs(n)}`;
};
