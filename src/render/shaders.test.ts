import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createContactUniforms, createLeatherMaterial, createMittMaterial, createSkinMaterial, createThreadMaterial } from './shaders';

/** The patches rely on three's shader chunks: a renamed chunk or variable must fail here, not on screen. */
const u = createContactUniforms();
const materials = {
  skin: createSkinMaterial(new THREE.MeshStandardMaterial(), u, { value: new THREE.Vector3(0, 0, 1) }),
  leather: createLeatherMaterial(u),
  thread: createThreadMaterial(u),
  mitt: createMittMaterial(),
};

const expand = (src: string): string =>
  src.replace(/^[ \t]*#include +<([\w\d./]+)>/gm, (_, name: string) => {
    const chunk = (THREE.ShaderChunk as Record<string, string>)[name];
    if (chunk === undefined) throw new Error(`missing chunk ${name}`);
    return expand(chunk);
  });

describe.each(Object.entries(materials))('%s shader patch', (_name, m) => {
  const sh = {
    uniforms: {} as Record<string, unknown>,
    vertexShader: THREE.ShaderLib.physical.vertexShader,
    fragmentShader: THREE.ShaderLib.physical.fragmentShader,
  };
  const count = (s: string) => s.length;
  const before = [count(sh.vertexShader), count(sh.fragmentShader)];
  m.onBeforeCompile(sh as never, null as never);
  const frag = expand(sh.fragmentShader);
  const vert = expand(sh.vertexShader);

  it('finds every injection point', () => {
    expect(count(sh.vertexShader)).toBeGreaterThan(before[0]);
    expect(count(sh.fragmentShader)).toBeGreaterThan(before[1]);
    for (const token of ['vec3 bumpN(', 'normal = bumpN(']) expect(frag).toContain(token);
    expect(frag.indexOf('normal = bumpN(')).toBeGreaterThan(frag.indexOf('vec3 normal ='));
    if (_name === 'mitt') {
      expect(frag.indexOf('roughnessFactor = mix(')).toBeGreaterThan(frag.indexOf('float roughnessFactor ='));
      return;
    }
    expect(frag).toContain('float occ =');
    expect(frag.indexOf('float occ =')).toBeGreaterThan(frag.indexOf('ReflectedLight reflectedLight ='));
  });

  it('balances braces and declares every custom uniform and varying it uses', () => {
    // three's own #if / #else branches repeat braces, so compare with the unpatched program
    const net = (s: string, a: string, b: string) => s.split(a).length - s.split(b).length;
    for (const [src, base] of [
      [frag, expand(THREE.ShaderLib.physical.fragmentShader)],
      [vert, expand(THREE.ShaderLib.physical.vertexShader)],
    ]) {
      expect(net(src, '{', '}')).toBe(net(base, '{', '}'));
      expect(net(src, '(', ')')).toBe(net(base, '(', ')'));
    }
    for (const name of ['uBall', 'uKeyV', 'uSegA', 'uSegB', 'uMark', 'uAccent']) {
      if (!new RegExp(`\\b${name}\\b`).test(frag)) continue;
      expect(frag).toMatch(new RegExp(`uniform[^;]*\\b${name}\\b`));
      expect(sh.uniforms).toHaveProperty(name);
    }
    for (const name of ['vRest', 'vObj']) {
      if (!new RegExp(`\\b${name}\\b`).test(frag)) continue;
      expect(frag).toMatch(new RegExp(`varying vec3 ${name};`));
      expect(vert).toMatch(new RegExp(`varying vec3 ${name};`));
    }
    for (const name of ['sheenSpecularIndirect', 'vViewPosition', 'diffuseColor', 'outgoingLight']) {
      if (new RegExp(`\\b${name}\\b`).test(frag)) expect(frag).toMatch(new RegExp(`vec[34] ${name}\\b`));
    }
  });
});
