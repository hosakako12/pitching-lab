import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BAT, BatterPoser, BATTER_SEG, SWING } from './batterRig';
import { FIELDER_DETAIL } from './fieldersRig';
import { DELIVERY, FIELD_BUILD, HEAD_TOP, PITCHER_DETAIL, PitcherPoser, toRig } from './pitcherRig';
import { CLOTH, GEAR, HOME, ROAD, SHEET } from './playerTextures';
import { PITCH_RECIPES, toRelease } from '../sim/pitchModel';
import {
  armHinge, BONE, BONES, createBat, CROWN_TOP, placeHead, PlayerBody, type BodyJoints, type Build,
} from './playerVisuals';
import { toThree } from './statcastScene';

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

/** The bone `b` of player 0: its three axes (columns of its matrix). */
function axes(body: PlayerBody, b: number) {
  const o = b * 12;
  const m = body.bones;
  return [0, 1, 2].map((c) => new THREE.Vector3(m[o + c], m[o + 4 + c], m[o + 8 + c]));
}
const limb = (side: 'L' | 'R', part: number) => BONE.SIDE + (side === 'L' ? 0 : BONE.PER_SIDE) + part;
const deg = THREE.MathUtils.radToDeg;
const pitcherFor = (alpha: number) => {
  const p = new PitcherPoser();
  p.setRelease(toRig(toThree(toRelease({ ...PITCH_RECIPES[0].input, alpha, lefty: false }).posWorld), false), alpha);
  return p;
};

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

describe('the silhouette', () => {
  /** widest the cloth of the trunk, hips and thighs gets either side of the middle within a band of heights (m) */
  const half = (body: PlayerBody, lo: number, hi: number, of: (k: number) => boolean) => {
    const { position } = body.cloth.geometry.attributes;
    let w = 0;
    for (let k = 0; k < position.count; k++) if (position.getY(k) >= lo && position.getY(k) <= hi && of(k)) w = Math.max(w, Math.abs(position.getX(k)));
    return w;
  };
  it.each([['pitcher', pitcher], ['batter', batter]] as const)('%s: shoulders over a trim waist and hips narrower than the chest, no pear', (_, make) => {
    const body = make();
    const { rig } = body.cloth.geometry.attributes;
    const trunk = (k: number) => rig.getX(k) === BONE.PELVIS || rig.getX(k) === BONE.CHEST;
    const chest = half(body, 0.4, 0.5, trunk);
    const waist = half(body, 0.12, 0.2, trunk);
    // the seat and the tops of the thighs, not the forearms that hang beside them
    const thighs = (['L', 'R'] as const).flatMap((side) => [limb(side, BONE.THIGH), limb(side, BONE.HAUNCH)]);
    const seat = half(body, -0.1, 0.02, (k) => rig.getX(k) === BONE.PELVIS || thighs.includes(rig.getX(k)));
    const shoulders = half(body, 0.4, 0.5, () => true);
    expect(waist).toBeLessThan(chest * 0.8);
    expect(seat).toBeLessThan(chest);
    expect(seat).toBeLessThan(shoulders * 0.78);
    body.dispose();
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

describe('the arms keep their roll', () => {
  it('turns the hinge of a straightening elbow over smoothly, whichever way it was bent', () => {
    const chestQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, -0.8, 0.1, 'YXZ'));
    const near = new THREE.Vector3();
    const far = new THREE.Vector3();
    const hinge = new THREE.Vector3();
    const last = new THREE.Vector3();
    // upper arms all round the shoulder, forearms bent off them every way, the elbow opening to straight
    for (const side of [1, -1]) {
      for (let a = 0; a < 12; a++) {
        near.set(Math.cos(a * 0.52) * side, Math.sin(a * 0.52) * 0.8 - 0.3, Math.sin(a * 1.3) * 0.6).normalize().applyQuaternion(chestQ);
        for (let r = 0; r < 8; r++) {
          const off = new THREE.Vector3(0, 1, 0).applyQuaternion(chestQ).addScaledVector(near, -near.dot(new THREE.Vector3(0, 1, 0).applyQuaternion(chestQ)));
          if (off.lengthSq() < 1e-6) off.set(1, 0, 0);
          off.normalize().applyAxisAngle(near, (r * Math.PI) / 4);
          for (let bendDeg = 90; bendDeg >= 0; bendDeg -= 0.5) {
            const t = THREE.MathUtils.degToRad(bendDeg);
            far.copy(near).multiplyScalar(Math.cos(t)).addScaledVector(off, Math.sin(t));
            armHinge(near, far, chestQ, side, hinge);
            expect(Math.abs(hinge.length() - 1)).toBeLessThan(1e-6);
            expect(Math.abs(hinge.dot(near))).toBeLessThan(1e-6);
            // half a degree of the elbow never rolls the arm more than a few degrees: no flip as it locks out
            if (bendDeg < 90) expect(deg(hinge.angleTo(last)), `side ${side} arm ${a} plane ${r} at ${bendDeg}`).toBeLessThan(6);
            last.copy(hinge);
          }
        }
      }
    }
  });

  it('never flips the upper arm or the forearm through a delivery or a swing, frame to frame', () => {
    const check = (body: PlayerBody, frames: Array<() => void>, what: string) => {
      const before = new Map<number, THREE.Vector3[]>();
      frames.forEach((pose, i) => {
        pose();
        for (const side of ['L', 'R'] as const) {
          for (const part of [BONE.UPPER, BONE.FORE, BONE.ELBOW, BONE.DELT]) {
            const b = limb(side, part);
            const now = axes(body, b);
            const was = before.get(b);
            // the roll of the bone about its own length: its x axis, at about 1/250 s of the motion apart. The upper arm
            // of a pitcher turns in at some 7000 deg/s into the release, 28 degrees of it
            if (was) expect(deg(now[0].angleTo(was[0])), `${what} ${side}${part} frame ${i}`).toBeLessThan(28);
            before.set(b, now);
          }
        }
      });
    };
    const body = pitcher();
    for (const alpha of [-20, 40, 75]) {
      const p = pitcherFor(alpha);
      check(body, Array.from({ length: 501 }, (_, i) => () => body.pose(0, p.pose((i / 500) * DELIVERY.finish, 0, 0))), `slot ${alpha}`);
    }
    body.dispose();
    const hitter = batter();
    const poser = new BatterPoser();
    const bat = new THREE.Vector3();
    for (const [x, z] of [[0, 0.78], [-0.4, 0.4], [0.4, 1.2]]) {
      check(hitter, Array.from({ length: 601 }, (_, i) => () => {
        const j = poser.pose((i / 600) * SWING.finish, x, z, 0, 0);
        hitter.pose(0, j as BodyJoints, bat.subVectors(j.tip, j.knob).normalize());
      }), `swing ${x},${z}`);
    }
    hitter.dispose();
  });
});

describe('the shoulders, the neck and the hips stay grown into the trunk', () => {
  /** The vertices of a mesh that hang on `bone`, with their place in the standing pose. */
  const on = (mesh: THREE.InstancedMesh, test: (a: number, b: number, w: number) => boolean) => {
    const { rig, position } = mesh.geometry.attributes;
    const out: number[] = [];
    for (let k = 0; k < rig.count; k++) if (test(rig.getX(k), rig.getY(k), rig.getZ(k))) out.push(k);
    return { out, position };
  };

  it('weights the cap of the sleeve and the yoke of the jersey to the half-turned shoulder, the neck through its own bone', () => {
    const body = pitcher();
    for (const side of ['L', 'R'] as const) {
      const delt = limb(side, BONE.DELT);
      // the cap of the sleeve goes from the shoulder over into the arm; the jersey round the joint shares it with the chest
      expect(on(body.cloth, (a, b, w) => a === delt && b === limb(side, BONE.UPPER) && w < 0.5).out.length).toBeGreaterThan(20);
      expect(on(body.cloth, (a, b, w) => a === BONE.CHEST && b === delt && w > 0.2).out.length).toBeGreaterThan(20);
      // the top of the thigh turns inside the seat through the half-turned hip
      const haunch = limb(side, BONE.HAUNCH);
      expect(on(body.cloth, (a, b) => b === haunch || a === haunch).out.length).toBeGreaterThan(30);
    }
    // the neck: chest to neck to head, never the chest straight into the head
    const neck = on(body.gear, (a, b) => a === BONE.NECK || b === BONE.NECK).out;
    expect(neck.length).toBeGreaterThan(60);
    expect(on(body.gear, (a, b, w) => a === BONE.CHEST && b === BONE.HEAD && w > 0 && w < 1).out.length).toBe(0);
    body.dispose();
  });

  it('keeps the neck round and the skull on it with the head turned hard against the trunk and bent', () => {
    const body = pitcher();
    const j = pitcherFor(40).pose(0, 0, 0);
    const neckOf = () => on(body.gear, (a, b) => a === BONE.NECK || b === BONE.NECK);
    const { out: neck, position } = neckOf();
    const heights = neck.map((k) => position.getY(k));
    const [lo, hi] = [Math.min(...heights), Math.max(...heights)];
    const ring = (at: number) => neck.filter((k) => Math.abs(position.getY(k) - at) < 0.004);
    const middle = ring(neck.map((k) => position.getY(k)).sort((a, b) => Math.abs(a - (lo + hi) / 2) - Math.abs(b - (lo + hi) / 2))[0]);
    const top = ring(hi);
    const spread = (pts: THREE.Vector3[]) => {
      const c = pts.reduce((s, p) => s.add(p), new THREE.Vector3()).multiplyScalar(1 / pts.length);
      return pts.reduce((s, p) => s + p.distanceTo(c), 0) / pts.length;
    };
    body.pose(0, j);
    const rest = spread(middle.map((k) => posed(body, body.gear)[k]));
    const turned = new THREE.Quaternion();
    for (const [yaw, pitch] of [[80, 0], [-80, 0], [0, 40], [0, -25], [70, 30]]) {
      turned.setFromEuler(new THREE.Euler(THREE.MathUtils.degToRad(pitch), THREE.MathUtils.degToRad(yaw), 0, 'YXZ'));
      j.headQ.copy(j.chestQ).multiply(turned);
      placeHead(j.neck, j.chestQ, j.headQ, j.head);
      body.pose(0, j);
      const at = posed(body, body.gear);
      // no candy wrapper: the middle of the neck keeps its girth
      expect(spread(middle.map((k) => at[k])), `${yaw}/${pitch}`).toBeGreaterThan(rest * 0.85);
      // no floating head: the top of the neck stays up inside the skull
      for (const k of top) expect(at[k].distanceTo(j.head), `${yaw}/${pitch}`).toBeLessThan(0.075);
    }
    body.dispose();
  });

  it('keeps the cap of the sleeve on the jersey with the arm laid back, at the release and across the body', () => {
    const body = pitcher();
    const p = pitcherFor(40);
    const sleeve = on(body.cloth, (a, b) => a === limb('R', BONE.DELT) && b === limb('R', BONE.UPPER));
    const jersey = on(body.cloth, (a, b) => a === BONE.CHEST || b === BONE.CHEST || a === BONE.PELVIS);
    const shoulderY = FIELD_BUILD.shoulder[1] + 0.08;
    const cap = sleeve.out.filter((k) => sleeve.position.getY(k) > shoulderY - 0.01 && Math.abs(sleeve.position.getX(k)) < FIELD_BUILD.shoulder[0]);
    expect(cap.length).toBeGreaterThan(5);
    /** how far the inner side of the cap, toward the neck, stands off the yoke of the jersey at the worst */
    const off = (u: number) => {
      body.pose(0, p.pose(u, 0, 0));
      const at = posed(body, body.cloth);
      const trunk = jersey.out.map((k) => at[k]);
      return Math.max(...cap.map((k) => Math.min(...trunk.map((q) => q.distanceTo(at[k])))));
    };
    // in the set the arm hangs; laid back, at the release and across the body the cap stays as close
    const rest = off(0);
    for (const u of [DELIVERY.strike, 0.92, DELIVERY.release, 1.25]) expect(off(u), `at ${u}`).toBeLessThan(rest + 0.02);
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

describe('the finish of the gear', () => {
  it('lacquers the batting helmet with a clear coat where its finish sheet says, and leaves caps matte', () => {
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
    const hard = batter();
    const m = hard.gear.material as THREE.MeshPhysicalMaterial;
    expect(m).toBeInstanceOf(THREE.MeshPhysicalMaterial);
    expect(m.clearcoat).toBe(1);
    expect(m.clearcoatMap).toBe(m.roughnessMap);
    expect(m.clearcoatRoughness).toBeLessThan(0.15);
    const cap = pitcher();
    expect(cap.gear.material).not.toBeInstanceOf(THREE.MeshPhysicalMaterial);
    // the bones still bend it
    const shader = { vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader, uniforms: {} as Record<string, THREE.IUniform> };
    compile(m, shader);
    expect(shader.vertexShader).toContain('vec3 transformed = vec3(dot(row0');
    hard.dispose();
    cap.dispose();
  });
});
