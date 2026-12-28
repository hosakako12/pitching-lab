import { useCallback, useState } from 'react';
import * as THREE from 'three';

export interface GlStage {
  renderer: THREE.WebGLRenderer;
  /** The GPU took the context away: nothing can be drawn until the scene is rebuilt. */
  lost: () => boolean;
  /** Call it with the scene before anything in it is disposed. */
  forget: (scene: THREE.Scene) => void;
  close: () => void;
}

export type GlState = 'ok' | 'lost' | 'unsupported';

/**
 * Lets go of the two things three.js shares between every renderer of the page: the square of all sprites and the
 * look-up table of all lit materials. A renderer listens to both for as long as they live, so without this each closed
 * view would stay in memory behind them. The next view uploads them again.
 */
export function forgetShared(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
  const shared = new Set<{ dispose: () => void }>();
  scene.traverse((o) => {
    if (o instanceof THREE.Sprite) shared.add(o.geometry);
    if (!(o instanceof THREE.Mesh)) return;
    const { uniforms } = renderer.properties.get(o.material) as { uniforms?: Record<string, THREE.IUniform<unknown>> };
    const lut = uniforms?.dfgLUT?.value;
    if (lut instanceof THREE.Texture) shared.add(lut);
  });
  for (const o of shared) o.dispose();
}

/**
 * Browsers keep only a handful of contexts: hand this one back now instead of at garbage collection. The context itself
 * is asked whether it is gone, because one that was lost may have been restored since.
 */
export function closeRenderer(renderer: THREE.WebGLRenderer) {
  renderer.dispose();
  if (!renderer.getContext().isContextLost()) renderer.forceContextLoss();
}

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
      forget: (scene) => forgetShared(renderer, scene),
      close: () => {
        canvas.removeEventListener('webglcontextlost', onLost);
        canvas.removeEventListener('webglcontextrestored', rebuild);
        closeRenderer(renderer);
        canvas.remove();
      },
    };
  }, [rebuild]);

  return { state, generation, open, rebuild };
}
