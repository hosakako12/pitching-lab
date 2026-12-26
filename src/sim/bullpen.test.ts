import { describe, expect, it } from 'vitest';
import {
  addThrow, arrivalHeight, commandSigmaDeg, courseLabelJa, launchError, MAX_THROWS, TARGET_BOUNDS, throwBullpenPitch,
  type BullpenThrow,
} from './bullpen';
import { BALL_RADIUS_M, STRIKE_ZONE } from './physics';
import { PITCH_RECIPES, type PitcherInput } from './pitchModel';

const recipe = (id: string, patch: Partial<PitcherInput> = {}): PitcherInput => ({
  ...PITCH_RECIPES.find((r) => r.id === id)!.input, lefty: false, ...patch,
});
const heart = { targetX: 0, targetZ: 0.78 };

describe('courseLabelJa', () => {
  // Statcast +x is the pitcher's left: the arm side of a left-hander
  it.each([
    [0, 0.78, 'ど真ん中', 'ど真ん中'],
    [0, 1.0, '真ん中高め', '真ん中高め'],
    [0, 0.55, '真ん中低め', '真ん中低め'],
    [-0.16, 1.0, '内角高め', '外角高め'],
    [0.16, 0.55, '外角低め', '内角低め'],
    [-0.16, 0.78, '内角', '外角'],
    [0.4, 0.78, '外角ボール', '内角ボール'],
    [-0.4, 0.78, '内角ボール', '外角ボール'],
    [0, 1.25, '高めのボール', '高めのボール'],
    [0.1, 0.3, '低めのボール', '低めのボール'],
    [0.4, 0.25, '外角低めのボール', '内角低めのボール'],
    [0.1, 0.01, '低めワンバウンド', '低めワンバウンド'],
    [0.1, -0.4, '低めワンバウンド', '低めワンバウンド'],
  ])('x %f z %f: right-hander %s, left-hander %s', (x, z, right, left) => {
    expect(courseLabelJa(x, z, false)).toBe(right);
    expect(courseLabelJa(x, z, true)).toBe(left);
  });

  it('never calls a strike a ball or the other way round', () => {
    for (const { input } of PITCH_RECIPES) {
      for (const targetX of [-0.4, -0.253, -0.1, 0, 0.25, 0.4]) {
        for (const targetZ of [0.25, 0.44, 0.78, 1.11, 1.3]) {
          const t = throwBullpenPitch({ input: { ...input, lefty: false }, targetX, targetZ });
          expect(/ボール|バウンド/.test(t.courseJa), `${t.courseJa} ${t.callJa}`).toBe(t.callJa !== 'ストライク');
        }
      }
    }
  });
});

describe('コース狙い', () => {
  it('bends every pitch from every slot into the cursor (< 1 cm)', () => {
    let worst = 0;
    for (const { input } of PITCH_RECIPES) {
      for (const lefty of [false, true]) {
        for (const alpha of [-25, 0, 40, 75]) {
          for (const [targetX, targetZ] of [[0, 0.78], [-0.42, 0.22], [0.42, 0.22], [-0.42, 1.32], [0.42, 1.32]]) {
            const t = throwBullpenPitch({ input: { ...input, alpha, lefty }, targetX, targetZ });
            worst = Math.max(worst, t.missCm);
          }
        }
      }
    }
    expect(worst).toBeLessThan(1);
  });

  it('holds at the limits of effort and grip pressure', () => {
    for (const effort of [0.6, 1]) {
      for (const grip of [0, 1]) {
        expect(throwBullpenPitch({ input: recipe('curveball', { effort, grip }), ...heart }).missCm).toBeLessThan(1);
      }
    }
  });

  it('keeps the target inside the bounds', () => {
    const t = throwBullpenPitch({ input: recipe('fourSeam'), targetX: 9, targetZ: -9 });
    expect([t.targetX, t.targetZ]).toEqual([TARGET_BOUNDS.x[1], TARGET_BOUNDS.z[0]]);
  });
});

describe('同じ投げ出し', () => {
  const same = (id: string, patch?: Partial<PitcherInput>, z = 0.78) =>
    throwBullpenPitch({ input: recipe(id, patch), aimMode: 'same_launch', targetX: 0, targetZ: z });

  it('a four-seam hits the cursor, the others show their break', () => {
    const [ff, sweeper, sinker, curve, split] =
      ['fourSeam', 'sweeper', 'sinker', 'curveball', 'splitter'].map((id) => same(id, {}, 1.2));
    expect(ff.missCm).toBeLessThan(8);
    // a right-hander's sweeper leaves to the pitcher's left (+x), the sinker to his right
    expect(sweeper.arrivalX).toBeGreaterThan(0.25);
    expect(sinker.arrivalX).toBeLessThan(-0.03);
    expect(curve.result.plateZ).toBeLessThan(ff.result.plateZ - 0.5);
    expect(split.result.plateZ).toBeLessThan(ff.result.plateZ - 0.2);
    for (const t of [sweeper, curve, split]) expect(t.missCm).toBeGreaterThan(20);
  });

  it('mirrors for a left-hander', () => {
    const r = same('sweeper');
    const l = same('sweeper', { lefty: true });
    expect(l.arrivalX).toBeCloseTo(-r.arrivalX, 6);
    expect(l.arrivalZ).toBeCloseTo(r.arrivalZ, 6);
    expect(l.courseJa).toBe(r.courseJa);
  });

  it('a pitch that would pass under the ground bounces and is caught above it', () => {
    const t = same('curveball', {}, 0.22);
    expect(t.result.plateZ).toBeLessThan(BALL_RADIUS_M);
    expect(t).toMatchObject({ bounced: true, callJa: 'ワンバウンド', courseJa: '低めワンバウンド' });
    expect(t.arrivalZ).toBe(arrivalHeight(t.result.plateZ));
    expect(t.arrivalZ).toBeGreaterThan(BALL_RADIUS_M);
  });
});

describe('実戦ブレ', () => {
  const spread = (grip: number, effort = 1) => {
    let sum = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const t = throwBullpenPitch({ input: recipe('fourSeam', { grip, effort }), ...heart, scatter: true, seed });
      for (const v of [t.arrivalX, t.arrivalZ, t.missCm, t.result.ivbCm]) expect(Number.isFinite(v)).toBe(true);
      sum += t.missCm;
    }
    return sum / 200;
  };

  it('is tightest in the sweet spot of the grip', () => {
    const best = spread(0.7);
    expect(best).toBeGreaterThan(3);
    expect(best).toBeLessThan(16);
    expect(spread(1)).toBeGreaterThan(best * 1.3);
    expect(spread(0.15)).toBeGreaterThan(best * 1.3);
  });

  it('is a little tighter just below full effort', () => {
    for (const calm of [0.85, 0.875, 0.9]) expect(commandSigmaDeg(0.7, calm)).toBeLessThan(commandSigmaDeg(0.7, 1));
    expect(commandSigmaDeg(0.65, 1)).toBe(commandSigmaDeg(0.75, 1));
  });

  it('repeats with the same seed, varies with another, and stays bounded', () => {
    expect(launchError(0.7, 1, 5)).toEqual(launchError(0.7, 1, 5));
    expect(launchError(0.7, 1, 5)).not.toEqual(launchError(0.7, 1, 6));
    for (let seed = 0; seed < 2000; seed++) {
      const e = launchError(0, 1, seed);
      expect(Math.max(Math.abs(e.yawDeg), Math.abs(e.pitchDeg))).toBeLessThan(2.6);
    }
  });

  it('without it the same pitch always lands on the same spot', () => {
    const a = throwBullpenPitch({ input: recipe('sweeper'), ...heart, seed: 1 });
    const b = throwBullpenPitch({ input: recipe('sweeper'), ...heart, seed: 2 });
    expect([b.arrivalX, b.arrivalZ]).toEqual([a.arrivalX, a.arrivalZ]);
  });
});

describe('session', () => {
  it('compares with the previous pitch', () => {
    const a = throwBullpenPitch({ input: recipe('fourSeam'), aimMode: 'same_launch', ...heart });
    const b = throwBullpenPitch({ input: recipe('sweeper'), aimMode: 'same_launch', ...heart, prev: a });
    expect([a.n, a.deltaKmh, a.deltaSpreadCm]).toEqual([1, null, null]);
    expect(b.n).toBe(2);
    expect(b.deltaKmh).toBe(Math.round(b.result.release.kmh) - Math.round(a.result.release.kmh));
    expect(b.deltaKmh).toBeLessThan(-10);
    expect(b.deltaSpreadCm).toBeCloseTo(Math.hypot(b.arrivalX - a.arrivalX, b.arrivalZ - a.arrivalZ) * 100, 9);
    expect(b.deltaSpreadCm).toBeGreaterThan(30);
  });

  it('keeps the last six, newest first, and goes on counting', () => {
    let list: BullpenThrow[] = [];
    for (let i = 0; i < 9; i++) list = addThrow(list, throwBullpenPitch({ input: recipe('fourSeam'), ...heart, prev: list[0] }));
    expect(MAX_THROWS).toBe(6);
    expect(list.map((t) => t.n)).toEqual([9, 8, 7, 6, 5, 4]);
  });
});

it('the cursor covers the zone and its chase area', () => {
  expect(TARGET_BOUNDS.x[1]).toBeGreaterThan(STRIKE_ZONE.halfWidth + 2 * BALL_RADIUS_M);
  expect(TARGET_BOUNDS.z[0]).toBeLessThan(STRIKE_ZONE.zBottom - 2 * BALL_RADIUS_M);
  expect(TARGET_BOUNDS.z[1]).toBeGreaterThan(STRIKE_ZONE.zTop + 2 * BALL_RADIUS_M);
});
