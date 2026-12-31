import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createStudioPost } from './studio';

function createMockRenderer(isWebGL2 = true) {
  let width = 300;
  let height = 150;
  let pixelRatio = 1;

  const setSize = vi.fn((w: number, h: number) => {
    width = w;
    height = h;
  });
  const setPixelRatio = vi.fn((dpr: number) => {
    pixelRatio = dpr;
  });
  const render = vi.fn();
  const setRenderTarget = vi.fn();
  const clear = vi.fn();
  const clearDepth = vi.fn();

  const gl = {
    getContextAttributes: () => ({ alpha: true }),
    getParameter: () => 4,
    getExtension: () => ({}),
    MAX_SAMPLES: 0x8d57,
  };

  const renderer = {
    capabilities: { isWebGL2, maxSamples: isWebGL2 ? 4 : 0 },
    outputColorSpace: THREE.SRGBColorSpace,
    toneMapping: THREE.NoToneMapping,
    autoClear: true,
    shadowMap: { enabled: false, autoUpdate: true },
    getSize: (target: THREE.Vector2) => target.set(width, height),
    getDrawingBufferSize: (target: THREE.Vector2) => target.set(Math.round(width * pixelRatio), Math.round(height * pixelRatio)),
    getPixelRatio: () => pixelRatio,
    setPixelRatio,
    setSize,
    getContext: () => gl,
    getRenderTarget: () => null,
    setRenderTarget,
    render,
    clear,
    clearDepth,
    getClearColor: (target: THREE.Color) => target.set(0x000000),
    getClearAlpha: () => 1,
    setClearColor: vi.fn(),
    setClearAlpha: vi.fn(),
    state: {
      buffers: {
        stencil: { setLocked: vi.fn(), setTest: vi.fn(), setFunc: vi.fn() },
      },
    },
  } as unknown as THREE.WebGLRenderer;

  return { renderer, setSize, setPixelRatio, render, setRenderTarget };
}

describe('createStudioPost', () => {
  it('constructs, resizes with DPR without updating canvas CSS style, renders, and disposes cleanly', () => {
    const { renderer, setSize, setPixelRatio, render } = createMockRenderer(true);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 100);

    const post = createStudioPost(renderer, scene, camera, 0.18);
    expect(renderer.autoClear).toBe(false);

    post.resize(1280, 720, 2);
    expect(setPixelRatio).toHaveBeenCalledWith(2);
    expect(setSize).toHaveBeenCalledWith(1280, 720, false);

    // zero-size inputs are clamped to at least 1x1
    post.resize(0, 0, 2);
    expect(setSize).toHaveBeenLastCalledWith(1, 1, false);

    expect(() => {
      post.render(0.5);
      post.render(0.516);
    }).not.toThrow();
    expect(render).toHaveBeenCalled();

    expect(() => post.dispose()).not.toThrow();
  });

  it('falls back cleanly when WebGL2 is unavailable', () => {
    const { renderer } = createMockRenderer(false);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 50);

    const post = createStudioPost(renderer, scene, camera, 0.05);
    expect(() => {
      post.resize(640, 480, 1);
      post.render(1.0);
      post.dispose();
    }).not.toThrow();
  });
});
