import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { closeRenderer, forgetShared } from './glStage';

/** `known` = what three.js remembers about a material: nothing before it was drawn. */
const rendererWith = (known: object, lost = false) => {
  const forceContextLoss = vi.fn();
  const dispose = vi.fn();
  const renderer = {
    properties: { get: () => known },
    getContext: () => ({ isContextLost: () => lost }),
    forceContextLoss,
    dispose,
  } as unknown as THREE.WebGLRenderer;
  return { renderer, forceContextLoss, dispose };
};
const lit = () => new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial());

describe('closing a 3-D view', () => {
  it('unhooks its renderer from what three.js shares between all of them', () => {
    // both outlive every view: whatever still listens to them is never collected
    const sprite = new THREE.Sprite();
    expect(new THREE.Sprite().geometry).toBe(sprite.geometry);
    const lut = new THREE.DataTexture();
    const gone: string[] = [];
    sprite.geometry.addEventListener('dispose', () => gone.push('sprite'));
    lut.addEventListener('dispose', () => gone.push('lut'));

    const scene = new THREE.Scene();
    const group = new THREE.Group();
    group.add(sprite, new THREE.Sprite(), lit(), lit());
    scene.add(group);
    forgetShared(rendererWith({ uniforms: { dfgLUT: { value: lut } } }).renderer, scene);
    expect(gone.sort()).toEqual(['lut', 'sprite']);
  });

  it('copes with a scene that was never drawn', () => {
    const scene = new THREE.Scene();
    scene.add(lit());
    expect(() => forgetShared(rendererWith({}).renderer, scene)).not.toThrow();
  });

  it('hands the context back, also one the browser has just restored; one that is gone is left alone', () => {
    const live = rendererWith({});
    closeRenderer(live.renderer);
    expect(live.dispose).toHaveBeenCalledOnce();
    expect(live.forceContextLoss).toHaveBeenCalledOnce();
    const gone = rendererWith({}, true);
    closeRenderer(gone.renderer);
    expect(gone.dispose).toHaveBeenCalledOnce();
    expect(gone.forceContextLoss).not.toHaveBeenCalled();
  });
});
