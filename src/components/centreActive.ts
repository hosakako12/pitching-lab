/** Bring the chosen item of a horizontal strip to its middle. Unlike scrollIntoView this never scrolls the deck around it. */
export function centreActive(strip: HTMLElement | null) {
  const on = strip?.querySelector<HTMLElement>('.on, .base');
  if (!strip || !on) return;
  const a = strip.getBoundingClientRect();
  const b = on.getBoundingClientRect();
  strip.scrollBy({ left: b.left + b.width / 2 - (a.left + a.width / 2), behavior: 'smooth' });
}
