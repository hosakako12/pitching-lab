import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BAT, BatterPoser, BATTER_SEG, SWING } from './batterRig';
import { FIELDER_DETAIL } from './fieldersRig';
import { DELIVERY, FIELD_BUILD, HEAD_TOP, PITCHER_DETAIL, PitcherPoser } from './pitcherRig';
import { CLOTH, GEAR, HOME, ROAD, SHEET } from './playerTextures';
import { BONES, createBat, CROWN_TOP, PlayerBody, type BodyJoints, type Build } from './playerVisuals';

const BATTER: Build = { ...BATTER_SEG, shoulder: [0.185, 0.41], neck: 0.46 };
const pitcher = () => new PlayerBody({ team: ROAD, build: FIELD_BUILD, hands: 'glove', detail: PITCHER_DETAIL });
const batter = () => new PlayerBody({ team: HOME, build: BATTER, hands: 'bat', helmet: true });
const fielders = () => new PlayerBody({ team: ROAD, build: FIELD_BUILD, hands: 'glove', count: 7, detail: FIELDER_DETAIL, sheet: 512, roster: true });
const triangles = (b: PlayerBody) => (b.cloth.geometry.index!.count + b.gear.geometry.index!.count) / 3;

/** Runs what a material adds to its shader, without a GPU. */
function compile(m: THREE.Material, shader: { vertexShader: string; fragmentShader: string; uniforms: Record<string, THREE.IUniform> }) {
  const [parameters, renderer] = [shader, null] as unknown as Parameters<THREE.Material['onBeforeCompile']>;
  m.onBeforeCompile(parameters, renderer);
}

/** Every vertex where the shader puts it. */
function posed(body: PlayerBody, mesh: THREE.InstancedMesh, i = 0): THREE.Vector3[] {
  const { position, rig } = mesh.geometry.attributes;
  const row = (bone: number, r: number, p: THREE.Vector3) => {
    const o = (i * BONES + bone) * 12 + r * 4;
    return body.bones[o] * p.x + body.bones[o + 1] * p.y + body.bones[o + 2] * p.z + body.bones[o + 3];
  };
  return Array.from({ length: position.count }, (_, k) => {
    const p = new THREE.Vector3().fromBufferAttribute(position, k);
    const at = [0, 1, 2].map((r) => THREE.MathUtils.lerp(row(rig.getX(k), r, p), row(rig.getY(k), r, p), rig.getZ(k)));
    return new THREE.Vector3(...at);
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('the sculpted body', () => {
  it.each([['pitcher', pitcher], ['batter', batter], ['fielders', fielders]] as const)('%s: whole, smooth and on its sheets', (_, make) => {
    const body = make();
    for (const mesh of [body.cloth, body.gear]) {
      const { position, normal, uv, rig } = mesh.geometry.attributes;
      const n = new THREE.Vector3();
      let bad = 0;
      for (let k = 0; k < position.count; k++) {
        if (![position.getX(k), position.getY(k), position.getZ(k)].every(Number.isFinite)) bad++;
        if (Math.abs(n.fromBufferAttribute(normal, k).length() - 1) > 1e-3) bad++;
        if (uv.getX(k) < 0 || uv.getX(k) > 1 || uv.getY(k) < 0 || uv.getY(k) > 1) bad++;
        if (rig.getX(k) >= BONES || rig.getY(k) >= BONES || rig.getZ(k) < 0 || rig.getZ(k) > 1) bad++;
      }
      expect(bad).toBe(0);
    }
    body.dispose();
  });

  it('stays light enough for a phone: two calls a kit, few triangles', () => {
    const [p, b, f] = [pitcher(), batter(), fielders()];
    // the batter fills a third of the screen; the pitcher is 20 m away; the fielders are drawn seven times
    expect(triangles(b)).toBeLessThan(30000);
    expect(triangles(p)).toBeLessThan(18000);
    expect(triangles(f) * 7).toBeLessThan(55000);
    for (const body of [p, b, f]) body.dispose();
  });

  it('wears its cap no higher than the lens is fitted to', () => {
    expect(CROWN_TOP).toBeLessThanOrEqual(HEAD_TOP);
  });
});

describe('the bones', () => {
  it('carry the body along with the joints: feet in the shoes, hands at the hands, the head in the cap', () => {
    const body = pitcher();
    const poser = new PitcherPoser();
    for (let u = 0; u <= DELIVERY.finish; u += 0.1) {
      const j = poser.pose(u, 0, 0);
      body.pose(0, j);
      expect(body.bones.every(Number.isFinite)).toBe(true);
      const gear = posed(body, body.gear);
      const cloth = posed(body, body.cloth);
      const nearest = (points: THREE.Vector3[], to: THREE.Vector3) => Math.min(...points.map((p) => p.distanceTo(to)));
      // the surface runs around every joint, about a limb's thickness away: nothing floats, nothing is left behind
      for (const k of ['kneeL', 'kneeR', 'elbowL', 'elbowR', 'shoulderL', 'shoulderR'] as const) expect(nearest(cloth, j[k]), `${k} at ${u}`).toBeLessThan(0.08);
      for (const k of ['ankleL', 'ankleR', 'handL', 'handR', 'head'] as const) expect(nearest(gear, j[k]), `${k} at ${u}`).toBeLessThan(0.1);
      // and no part is flung away from the body
      for (const p of [...gear, ...cloth]) expect(p.distanceTo(j.chest)).toBeLessThan(1.45);
    }
    body.dispose();
  });

  it('keep the thickness of an elbow and a knee in a deep bend', () => {
    const body = pitcher();
    const j = new PitcherPoser().pose(DELIVERY.lift, 0, 0);
    body.pose(0, j);
    const bent = posed(body, body.cloth).filter((p) => p.distanceTo(j.kneeL) < 0.12);
    const out = j.kneeL.clone().sub(j.hipL.clone().add(j.ankleL).multiplyScalar(0.5)).normalize();
    const cap = Math.max(...bent.map((p) => p.clone().sub(j.kneeL).dot(out)));
    expect(cap).toBeGreaterThan(0.045);
    expect(cap).toBeLessThan(0.09);
    body.dispose();
  });

  it('close both fists of the batter around the handle all through the swing', () => {
    const body = batter();
    const poser = new BatterPoser();
    const bat = new THREE.Vector3();
    for (let v = 0; v <= SWING.finish; v += 0.25) {
      const j = poser.pose(v, 0, 0.78, 0, 0);
      bat.subVectors(j.tip, j.knob).normalize();
      body.pose(0, j as BodyJoints, bat);
      const gear = posed(body, body.gear);
      for (const [hand, at] of [[j.handL, BAT.handL], [j.handR, BAT.handR]] as const) {
        const fist = gear.filter((p) => p.distanceTo(hand) < 0.05);
        expect(fist.length).toBeGreaterThan(150);
        const grip = j.knob.clone().addScaledVector(bat, at);
        const middle = fist.reduce((s, p) => s.add(p), new THREE.Vector3()).multiplyScalar(1 / fist.length);
        expect(middle.distanceTo(grip), `at ${v}`).toBeLessThan(0.07);
      }
    }
    body.dispose();
  });
});

describe('drawing it', () => {
  it('finds every place it adds to in the shader of three.js', () => {
    const body = pitcher();
    const { vertexShader, fragmentShader } = THREE.ShaderLib.physical;
    const shader = { vertexShader, fragmentShader, uniforms: {} as Record<string, THREE.IUniform> };
    const m = body.cloth.material as THREE.MeshStandardMaterial;
    compile(m, shader);
    for (const part of ['attribute vec4 rig', 'vMapUv += rig.w', 'vec3 objectNormal = vec3(dot(row0', 'vec3 transformed = vec3(dot(row0']) {
      expect(shader.vertexShader).toContain(part);
    }
    // each one in place of what three.js would declare a second time
    expect(shader.vertexShader).not.toContain('#include <beginnormal_vertex>');
    expect(shader.vertexShader).not.toContain('#include <begin_vertex>');
    expect(shader.fragmentShader).toContain('totalEmissiveRadiance +=');
    expect(shader.uniforms.uBones.value).toBeInstanceOf(THREE.DataTexture);
    body.dispose();
  });

  it('turns the lettering round for a mirrored player, and back', () => {
    const body = pitcher();
    const { uv } = body.gear.geometry.attributes;
    const before = Array.from(uv.array);
    body.mirror(true);
    const turned = Array.from(uv.array);
    expect(turned).not.toEqual(before);
    body.mirror(true);
    expect(Array.from(uv.array)).toEqual(turned);
    body.mirror(false);
    expect(Array.from(uv.array)).toEqual(before);
    body.dispose();
  });

  it('keeps the parts of a sheet apart', () => {
    for (const sheet of [CLOTH, GEAR]) {
      const parts = Object.entries(sheet);
      parts.forEach(([a, [x, y, w, h]], i) => {
        expect(x + w).toBeLessThanOrEqual(SHEET);
        expect(y + h).toBeLessThanOrEqual(SHEET);
        for (const [b, [p, q, r, s]] of parts.slice(i + 1)) {
          expect(x < p + r && p < x + w && y < q + s && q < y + h, `${a} over ${b}`).toBe(false);
        }
      });
    }
  });

  it('lets go of every shape, material and picture it made', () => {
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
    const kept = new Set<string>();
    interface Kept { uuid: string; addEventListener: (type: 'dispose', gone: () => void) => void }
    const watch = (o: Kept) => {
      kept.add(o.uuid);
      o.addEventListener('dispose', () => kept.delete(o.uuid));
    };
    const watchMesh = (mesh: THREE.Mesh) => {
      const m = mesh.material as THREE.MeshStandardMaterial;
      watch(mesh.geometry);
      watch(m);
      for (const t of [m.map, m.roughnessMap, m.metalnessMap, m.bumpMap]) if (t) watch(t);
    };
    const body = batter();
    const bat = createBat([[0, 0], [0.02, 0.4], [0, 0.86]]);
    const shader = { vertexShader: '', fragmentShader: '', uniforms: {} as Record<string, THREE.IUniform> };
    compile(body.gear.material as THREE.Material, shader);
    watch(shader.uniforms.uBones.value);
    for (const mesh of [body.cloth, body.gear, bat.mesh]) watchMesh(mesh);
    // cloth: shape, material, colour, finish, relief; gear: four; bat: four; the bones
    expect(kept.size).toBe(14);
    body.dispose();
    bat.dispose();
    expect(kept.size).toBe(0);
  });
});
