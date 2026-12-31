import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BANK, BOARDS, createBullpenField, DECKS, EYE, LIGHT_TOWERS } from './bullpenField';
import { createFlightLab, LANE } from './flightLab';
import { stadiumEnvironmentScene } from './studio';
import { MOUND_RUBBER_Y, Y_DECISION } from '../sim/physics';

const meshesOf = (root: THREE.Object3D) => {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) out.push(o);
  });
  return out;
};

/** Words GLSL ES 3.00 keeps for itself: a variable by one of these names fails to compile on the phone, not here. */
const RESERVED = ['patch', 'sample', 'filter', 'input', 'output', 'common', 'partition', 'active', 'flat', 'smooth', 'half', 'fixed', 'superp'];

const checkShaders = (root: THREE.Object3D) => {
  for (const m of meshesOf(root)) {
    const mat = m.material as THREE.Material;
    if (!(mat instanceof THREE.ShaderMaterial)) continue;
    for (const src of [mat.vertexShader, mat.fragmentShader]) {
      for (const word of RESERVED) expect(src, word).not.toMatch(new RegExp(`\\b(float|vec[234]|int)\\s+${word}\\b`));
      const net = (a: string, b: string) => src.split(a).length - src.split(b).length;
      expect(net('{', '}')).toBe(0);
      expect(net('(', ')')).toBe(0);
    }
    // every custom uniform the program reads is handed to it
    for (const [, name] of mat.fragmentShader.matchAll(/uniform\s+\w+\s+(u\w+)/g)) expect(mat.uniforms).toHaveProperty(name);
  }
};

/** Watches every geometry, material and texture under a root; returns what is still alive. */
const watch = (root: THREE.Object3D) => {
  const kept = new Set<string>();
  const add = (o: { uuid: string; addEventListener: (t: 'dispose', f: () => void) => void }) => {
    kept.add(o.uuid);
    o.addEventListener('dispose', () => kept.delete(o.uuid));
  };
  for (const m of meshesOf(root)) {
    add(m.geometry);
    const mat = m.material as THREE.MeshStandardMaterial;
    add(mat);
    if (mat.map) add(mat.map);
  }
  return kept;
};

describe('the ballpark', () => {
  it('builds every part in finite places', () => {
    const field = createBullpenField();
    for (const m of meshesOf(field.group)) {
      m.geometry.computeBoundingBox();
      const b = m.geometry.boundingBox!;
      for (const v of [b.min, b.max]) expect([v.x, v.y, v.z].every(Number.isFinite)).toBe(true);
    }
    field.dispose();
  });

  it('holds every bank of lights up on steel standing on the ground', () => {
    const field = createBullpenField();
    const steel = meshesOf(field.group).find((m) => (m.material as THREE.MeshStandardMaterial).metalness > 0.5)!;
    expect(steel).toBeDefined();
    const p = steel.geometry.attributes.position;
    const v = new THREE.Vector3();
    for (const t of LIGHT_TOWERS) {
      let foot = Infinity;
      let top = -Infinity;
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i);
        if (Math.hypot(v.x - t.x, v.z - t.z) > BANK.w / 2 + 1.5) continue;
        foot = Math.min(foot, v.y);
        top = Math.max(top, v.y);
      }
      expect(foot).toBeLessThanOrEqual(0.01);
      expect(top).toBeGreaterThanOrEqual(t.y + BANK.h / 2);
    }
    field.dispose();
  });

  it('keeps everything bright off the line from the plate to the batter\'s eye', () => {
    const eyeHalf = Math.atan2(EYE.w / 2, -EYE.z);
    // the eye hides the gap left in the upper deck, and is as tall as the deck either side of it
    expect(eyeHalf).toBeGreaterThan(DECKS.gap);
    expect(EYE.hi / -EYE.z).toBeGreaterThan(DECKS.upper.hi / DECKS.upper.r1);
    for (const t of [...LIGHT_TOWERS, ...BOARDS]) {
      const w = 'w' in t ? (t as { w: number }).w : BANK.w;
      expect(Math.abs(Math.atan2(t.x, -t.z)) - Math.atan2(w / 2, Math.hypot(t.x, t.z))).toBeGreaterThan(eyeHalf);
    }
  });

  it('writes shaders the phone can compile, with every uniform they read', () => {
    const field = createBullpenField();
    checkShaders(field.group);
    field.dispose();
  });

  it('lets go of every shape, material and texture it made', () => {
    const field = createBullpenField();
    const kept = watch(field.group);
    expect(kept.size).toBeGreaterThan(20);
    field.dispose();
    expect(kept.size).toBe(0);
  });
});

describe('the night ballpark as light', () => {
  it('surrounds the player with sky, banks of lights, grass and clay, and lets go of them', () => {
    const { scene, dispose } = stadiumEnvironmentScene();
    const meshes = meshesOf(scene);
    expect(meshes.length).toBeGreaterThan(10);
    // banks above the horizon all round, ahead and behind
    const banks = meshes.slice(1).map((m) => m.position);
    expect(banks.every((p) => p.y > 0 && Number.isFinite(p.length()))).toBe(true);
    expect(banks.some((p) => p.z < -20)).toBe(true);
    expect(banks.some((p) => p.z > 20)).toBe(true);
    checkShaders(scene);
    const kept = watch(scene);
    dispose();
    expect(kept.size).toBe(0);
  });
});

describe('the trajectory lab', () => {
  it('lays its lane from behind the rubber to behind the plate, and shows the decision plane only on demand', () => {
    expect(LANE.far).toBeLessThan(-MOUND_RUBBER_Y);
    expect(LANE.near).toBeGreaterThan(0);
    const lab = createFlightLab();
    expect(lab.decision.visible).toBe(false);
    expect(lab.decision.position.z).toBeCloseTo(-Y_DECISION, 6);
    checkShaders(lab.group);
    const kept = watch(lab.group);
    expect(kept.size).toBeGreaterThan(6);
    lab.dispose();
    expect(kept.size).toBe(0);
  });
});
