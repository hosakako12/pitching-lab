import { useCallback, useState } from 'react';
import * as THREE from 'three';

export interface GlStage {
  renderer: THREE.WebGLRenderer;
  /** The GPU took the context away: nothing can be drawn until the scene is rebuilt. */
  lost: () => boolean;
  close: () => void;
}

export type GlState = 'ok' | 'lost' | 'unsupported';

/**
 * A renderer that survives losing its context (mobile Safari drops it when a tab sleeps). Baked targets such as the
 * studio light are gone after a loss, so the scene is rebuilt from scratch: put `generation` in the effect's deps.
 */
export function useGlStage() {
  const [state, setState] = useState<GlState>('ok');
  const [generation, setGeneration] = useState(0);
  const rebuild = useCallback(() => {
    setState('ok');
    setGeneration((n) => n + 1);
  }, []);

  const open = useCallback((container: HTMLElement): GlStage | null => {
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    } catch {
      setState('unsupported');
      return null;
    }
    const canvas = renderer.domElement;
    let isLost = false;
    const onLost = (e: Event) => {
      e.preventDefault(); // without this the browser never restores the context
      isLost = true;
      setState('lost');
    };
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', rebuild);
    container.removeAttribute('data-error');
    container.appendChild(canvas);
    return {
      renderer,
      lost: () => isLost,
      close: () => {
        canvas.removeEventListener('webglcontextlost', onLost);
        canvas.removeEventListener('webglcontextrestored', rebuild);
        renderer.dispose();
        // browsers keep only a handful of contexts: hand this one back now instead of at garbage collection
        if (!isLost) renderer.forceContextLoss();
        canvas.remove();
      },
    };
  }, [rebuild]);

  return { state, generation, open, rebuild };
}
