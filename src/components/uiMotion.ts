import { animate, spring, type JSAnimation } from 'animejs';

export interface MotionHandle {
  cancel: () => void;
}

const NOOP_HANDLE: MotionHandle = { cancel: () => {} };

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return true;
  if (typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function canAnimate(el: HTMLElement | null): el is HTMLElement {
  return el !== null && typeof window !== 'undefined' && typeof document !== 'undefined' && !prefersReducedMotion();
}

function wrapAnim(anim: JSAnimation): MotionHandle {
  return {
    cancel: () => {
      try {
        anim.cancel();
      } catch {
        // ignore cancel errors on detached elements
      }
    },
  };
}

/**
 * Crisp animejs v5 spring pop-in for overlays, callouts, toasts, and perk badges.
 */
export function popElement(
  el: HTMLElement | null,
  opts?: { scaleFrom?: number; yFrom?: number; duration?: number; bounce?: number },
): MotionHandle {
  if (!canAnimate(el)) return NOOP_HANDLE;
  const scaleFrom = opts?.scaleFrom ?? 0.9;
  const yFrom = opts?.yFrom ?? 10;
  const duration = opts?.duration ?? 420;
  const bounce = opts?.bounce ?? 0.34;
  try {
    const anim = animate(el, {
      scale: [scaleFrom, 1],
      translateY: [yFrom, 0],
      opacity: [0, 1],
      ease: spring({ bounce, duration }),
    });
    return wrapAnim(anim);
  } catch {
    return NOOP_HANDLE;
  }
}

/**
 * Smooth animated numeric count-up (e.g. `+120 XP`, duel result stats).
 * Falls back immediately to final formatted value when reduced-motion or non-DOM.
 */
export function countUpText(
  el: HTMLElement | null,
  to: number,
  fmt: (v: number) => string,
  duration = 620,
): MotionHandle {
  if (!el) return NOOP_HANDLE;
  if (!Number.isFinite(to)) {
    el.textContent = fmt(0);
    return NOOP_HANDLE;
  }
  if (!canAnimate(el) || to === 0) {
    el.textContent = fmt(to);
    return NOOP_HANDLE;
  }
  el.textContent = fmt(0);
  const state = { v: 0 };
  try {
    const anim = animate(state, {
      v: [0, to],
      duration,
      ease: 'outCubic',
      onUpdate: () => {
        el.textContent = fmt(Math.round(state.v));
      },
      onComplete: () => {
        el.textContent = fmt(to);
      },
    });
    return wrapAnim(anim);
  } catch {
    el.textContent = fmt(to);
    return NOOP_HANDLE;
  }
}

/**
 * Punchy spring pulse on an upgraded stat row when the user spends a training point (+1).
 */
export function pulseUpgrade(el: HTMLElement | null): MotionHandle {
  if (!canAnimate(el)) return NOOP_HANDLE;
  try {
    const anim = animate(el, {
      scale: [1, 1.035, 1],
      duration: 380,
      ease: spring({ bounce: 0.42, duration: 380 }),
    });
    return wrapAnim(anim);
  } catch {
    return NOOP_HANDLE;
  }
}
