import { describe, expect, it } from 'vitest';
import {
  addThrow, AIM_MODE_COPY, arrivalHeight, breakPreview, commandSigmaDeg, courseLabelJa, differsFromRecipe, gripNoteJa, HOP_SHARE,
  insideSign, launchError, matchingRecipeId, MAX_THROWS, PREVIEW_BOX, previewBend, recipeDelta, recipeInput, TARGET_BOUNDS,
  throwBullpenPitch, type BreakPreview, type BullpenThrow, BEST_TIMING, evaluateTiming, HANG_SPOT, TIMING, timingError,
  timingWindow, WINDUP_MS,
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

describe('what the cursor means', () => {
  it('inside is the arm side: the right of the screen for a right-hander, the left for a left-hander', () => {
    // Statcast -x is the pitcher's right, which the bullpen lens shows on the right of the screen
    expect(insideSign(false)).toBe(-1);
    expect(insideSign(true)).toBe(1);
    for (const lefty of [false, true]) {
      expect(courseLabelJa(insideSign(lefty) * 0.16, 0.78, lefty)).toBe('内角');
      expect(courseLabelJa(-insideSign(lefty) * 0.16, 0.78, lefty)).toBe('外角');
    }
  });

  it('コース狙い names the cursor an aim and the distance a miss', () => {
    const c = AIM_MODE_COPY.aim_zone;
    expect(c.cursorJa).toBe('狙い');
    expect(c.missJa(7)).toBe('狙いから 7 cm');
  });

  it('同じ投げ出し names the cursor where a four-seam would arrive, and the distance the break from it', () => {
    const c = AIM_MODE_COPY.same_launch;
    expect(c.cursorJa).toContain('直球');
    expect(c.captionJa).toContain('直球');
    expect(c.missJa(104)).toBe('直球の到達点から 104 cm 変化');
    expect(c.missJa(104)).not.toContain('狙い');
    // and that is what the cursor really is
    const ff = throwBullpenPitch({ input: recipe('fourSeam'), aimMode: 'same_launch', targetX: 0.2, targetZ: 0.9 });
    expect(ff.missCm).toBeLessThan(8);
  });

  it('each throw keeps the mode it was thrown in, so its read-out does not change with the switch', () => {
    const t = throwBullpenPitch({ input: recipe('curveball'), aimMode: 'same_launch', ...heart });
    expect(t.aimMode).toBe('same_launch');
    expect(AIM_MODE_COPY[t.aimMode].missJa(Math.round(t.missCm))).toMatch(/^直球の到達点から \d+ cm 変化$/);
  });

  it('every mode explains itself in a line short enough for two lines on a phone', () => {
    for (const c of Object.values(AIM_MODE_COPY)) {
      expect(c.hintJa.length).toBeLessThanOrEqual(34);
      expect(c.cursorJa.length).toBeLessThanOrEqual(7);
    }
  });
});

it('the cursor covers the zone and its chase area', () => {
  expect(TARGET_BOUNDS.x[1]).toBeGreaterThan(STRIKE_ZONE.halfWidth + 2 * BALL_RADIUS_M);
  expect(TARGET_BOUNDS.z[0]).toBeLessThan(STRIKE_ZONE.zBottom - 2 * BALL_RADIUS_M);
  expect(TARGET_BOUNDS.z[1]).toBeGreaterThan(STRIKE_ZONE.zTop + 2 * BALL_RADIUS_M);
});

describe('break preview', () => {
  const preview = (id: string, aimMode: 'aim_zone' | 'same_launch', patch: Partial<PitcherInput> = {}, at = heart) =>
    breakPreview({ input: recipe(id, patch), aimMode, ...at });

  it.each([false, true])('コース狙い flows into the mitt, each pitch from its own side (lefty %s)', (lefty) => {
    const arm = insideSign(lefty);
    const [ff, sinker, sweeper, curve, split, change] = ['fourSeam', 'sinker', 'sweeper', 'curveball', 'splitter', 'changeup']
      .map((id) => preview(id, 'aim_zone', { lefty }));
    for (const p of [ff, sinker, sweeper, curve, split, change]) expect(p.to).toEqual([heart.targetX, heart.targetZ]);
    // a four-seam: a short climb into the mitt
    expect(ff.dz).toBeGreaterThan(0.04);
    expect(ff.dz).toBeLessThan(0.2);
    expect(Math.abs(ff.dx)).toBeLessThan(0.05);
    // a sweeper: a wide sweep to the glove side
    expect(-arm * sweeper.dx).toBeGreaterThan(0.4);
    // a curve: a big drop, to the glove side
    expect(curve.dz).toBeLessThan(-0.7);
    expect(-arm * curve.dx).toBeGreaterThan(0.2);
    // a sinker and a changeup: to the arm side and down; a splitter: down
    for (const p of [sinker, change]) {
      expect(arm * p.dx).toBeGreaterThan(0.1);
      expect(p.dz).toBeLessThan(-0.1);
    }
    expect(split.dz).toBeLessThan(-0.2);
    expect(Math.abs(split.dx)).toBeLessThan(Math.abs(split.dz) / 3);
    // the tail is where the break started from: above the mitt for the drop, below it for the hop
    expect(curve.from[1]).toBeGreaterThan(heart.targetZ);
    expect(ff.from[1]).toBeLessThan(heart.targetZ);
  });

  it('同じ投げ出し flows from the mitt to the exact predicted arrival', () => {
    for (const { id } of PITCH_RECIPES) {
      for (const lefty of [false, true]) {
        for (const at of [heart, { targetX: 0.3, targetZ: 1.1 }, { targetX: -0.3, targetZ: 0.4 }]) {
          const p = preview(id, 'same_launch', { lefty }, at);
          const t = throwBullpenPitch({ input: recipe(id, { lefty }), aimMode: 'same_launch', ...at });
          expect(p.from).toEqual([at.targetX, at.targetZ]);
          expect(p.landing[0]).toBeCloseTo(t.arrivalX, 9);
          expect(p.landing[1]).toBeCloseTo(t.arrivalZ, 9);
          if (!p.clipped) expect(p.to).toEqual(p.landing);
        }
      }
    }
  });

  it('mirrors for a left-hander', () => {
    for (const mode of ['aim_zone', 'same_launch'] as const) {
      const r = preview('sweeper', mode);
      const l = preview('sweeper', mode, { lefty: true });
      expect(l.dx).toBeCloseTo(-r.dx, 6);
      expect(l.dz).toBeCloseTo(r.dz, 6);
      expect(l.bend[0]).toBeCloseTo(-r.bend[0], 6);
    }
  });

  it('a change of grip, seam or twist moves the arrow', () => {
    const moved = (a: BreakPreview, b: BreakPreview) => Math.hypot(a.dx - b.dx, a.dz - b.dz);
    for (const mode of ['aim_zone', 'same_launch'] as const) {
      const std = preview('fourSeam', mode);
      const shallow = preview('fourSeam', mode, { gripStyle: 'shallow' });
      const deep = preview('fourSeam', mode, { gripStyle: 'deep' });
      // a shallow grip spins the ball faster and it rises more; a deep one sinks
      expect(shallow.dz - std.dz).toBeGreaterThan(0.005);
      expect(std.dz - deep.dz).toBeGreaterThan(0.04);
      expect(moved(preview('sinker', mode, { seam: 'four' }), preview('sinker', mode))).toBeGreaterThan(0.03);
      expect(moved(preview('curveball', mode, { psi: 100 }), preview('curveball', mode))).toBeGreaterThan(0.05);
      expect(moved(preview('curveball', mode, { gripStyle: 'spike' }), preview('curveball', mode))).toBeGreaterThan(0.01);
    }
  });

  it('stays in view: a long break is shortened along its own line and says so', () => {
    for (const { id } of PITCH_RECIPES) {
      for (const mode of ['aim_zone', 'same_launch'] as const) {
        for (const [targetX, targetZ] of [[-0.42, 0.22], [0.42, 1.32], [0, 0.78], [-0.42, 1.32], [0.42, 0.22]]) {
          const p = preview(id, mode, {}, { targetX, targetZ });
          for (const [x, z] of [p.from, p.to]) {
            expect(x).toBeGreaterThanOrEqual(PREVIEW_BOX.x[0] - 1e-9);
            expect(x).toBeLessThanOrEqual(PREVIEW_BOX.x[1] + 1e-9);
            expect(z).toBeGreaterThanOrEqual(PREVIEW_BOX.z[0] - 1e-9);
            expect(z).toBeLessThanOrEqual(PREVIEW_BOX.z[1] + 1e-9);
          }
          const [rx, rz] = mode === 'aim_zone' ? [p.dx, p.dz] : [p.landing[0] - targetX, p.landing[1] - targetZ];
          const real = Math.hypot(rx, rz);
          const shown = Math.hypot(p.to[0] - p.from[0], p.to[1] - p.from[1]);
          if (p.clipped) expect(shown).toBeLessThan(real);
          else expect(shown).toBeCloseTo(real, 9);
          if (shown > 0.01) expect(((p.to[0] - p.from[0]) * rx + (p.to[1] - p.from[1]) * rz) / (shown * real)).toBeCloseTo(1, 6);
        }
      }
    }
  });

  it('bends upward, and a straight drop to the glove side', () => {
    const [bx, bz] = previewBend([0, 1], [0.4, 1], false);
    expect(bz).toBeGreaterThan(1);
    expect(bx).toBeGreaterThan(0);
    expect(bx).toBeLessThan(0.4);
    // a right-hander's glove side is +x, a left-hander's -x
    expect(previewBend([0, 1], [0, 0.5], false)[0]).toBeGreaterThan(0);
    expect(previewBend([0, 1], [0, 0.5], true)[0]).toBeLessThan(0);
    expect(previewBend([0.1, 0.5], [0.1, 0.5], false)).toEqual([0.1, 0.5]);
  });

  it('a four-seam hops by a quarter of its own rise in コース狙い, and not at all in 同じ投げ出し', () => {
    const ff = recipe('fourSeam');
    const aim = breakPreview({ input: ff, aimMode: 'aim_zone', ...heart });
    const same = breakPreview({ input: ff, aimMode: 'same_launch', ...heart });
    expect(HOP_SHARE).toBe(0.25);
    expect(aim.dz - same.dz).toBeGreaterThan(0.08);
    expect(aim.dx).toBeCloseTo(same.dx, 9);
  });
});

describe('recipe and customisation', () => {
  it('keeps the slot and the hand of the pitcher', () => {
    expect(recipeInput('curveball', { alpha: 0, lefty: true })).toMatchObject({ alpha: 0, lefty: true, psi: 130 });
    expect(recipeInput('nope', { alpha: 0, lefty: true })).toBeNull();
    expect(differsFromRecipe(recipe('curveball', { alpha: -20, lefty: true }), 'curveball')).toBe(false);
  });

  it.each<[string, Partial<PitcherInput>]>([
    ['grip', { gripStyle: 'shallow' }],
    ['seam', { seam: 'two' }],
    ['twist', { psi: 120 }],
    ['wrist tilt', { tau: 10 }],
    ['effort', { effort: 0.8 }],
    ['grip pressure', { grip: 0.9 }],
  ])('notices a change of %s', (_, patch) => {
    expect(differsFromRecipe(recipe('curveball', patch), 'curveball')).toBe(true);
  });

  it('reads an omitted grip style as the one the seam implies', () => {
    const noStyle: PitcherInput = { ...recipe('fourSeam'), gripStyle: undefined };
    expect(differsFromRecipe(noStyle, 'fourSeam')).toBe(false);
  });

  it('finds the recipe a hand holds exactly', () => {
    for (const { id } of PITCH_RECIPES) expect(matchingRecipeId(recipe(id, { alpha: 70, lefty: true }))).toBe(id);
    expect(matchingRecipeId(recipe('curveball', { psi: 77 }))).toBeUndefined();
  });

  it("names a grip only when it is not the recipe's own", () => {
    expect(gripNoteJa(recipe('fourSeam'), 'fourSeam')).toBeNull();
    expect(gripNoteJa(recipe('fourSeam', { gripStyle: 'shallow' }), 'fourSeam')).toBe('浅め');
    expect(gripNoteJa(recipe('fourSeam', { gripStyle: 'spike' }), 'fourSeam')).toBe('スパイク');
    expect(gripNoteJa(recipe('sweeper', { gripStyle: 'standard' }), 'sweeper')).toBe('標準');
  });

  it('measures speed, spin and break against the recipe', () => {
    const base = throwBullpenPitch({ input: recipe('fourSeam'), ...heart }).result;
    const cur = throwBullpenPitch({ input: recipe('fourSeam', { gripStyle: 'deep' }), ...heart }).result;
    const d = recipeDelta(cur, base, 'fourSeam');
    expect(d).toMatchObject({ baseId: 'fourSeam', baseShortJa: '直球' });
    expect(d.deltaKmh).toBe(Math.round(cur.release.kmh) - Math.round(base.release.kmh));
    expect(d.deltaKmh).toBeLessThan(0);
    expect(d.deltaRpm).toBeLessThan(-100);
    expect(d.deltaIvbCm).toBeCloseTo(cur.ivbCm - base.ivbCm, 9);
    expect(d.deltaIvbCm).toBeLessThan(-3);
    expect(d.deltaHbCm).toBeCloseTo(cur.hbCm - base.hbCm, 9);
    expect(recipeDelta(base, base, 'fourSeam')).toMatchObject({ deltaKmh: 0, deltaRpm: 0, deltaHbCm: 0, deltaIvbCm: 0 });
  });

  it('a throw remembers its recipe and its grip', () => {
    const plain = throwBullpenPitch({ input: recipe('fourSeam'), ...heart, baseRecipeId: 'fourSeam' });
    const shallow = throwBullpenPitch({ input: recipe('fourSeam', { gripStyle: 'shallow' }), ...heart, baseRecipeId: 'fourSeam' });
    const seam = throwBullpenPitch({ input: recipe('fourSeam', { seam: 'two' }), ...heart, baseRecipeId: 'fourSeam' });
    expect(plain).toMatchObject({ baseRecipeId: 'fourSeam', custom: false, gripJa: null });
    expect(shallow).toMatchObject({ custom: true, gripJa: '浅め' });
    expect(seam).toMatchObject({ custom: true, gripJa: null });
    expect(throwBullpenPitch({ input: recipe('fourSeam'), ...heart })).toMatchObject({ baseRecipeId: null, custom: false, gripJa: null });
  });
});

describe('ProSpi timing', () => {
  const ff = recipe('fourSeam');
  const calm = { grip: 0.7, effort: 0.875 };

  it('grades a tap: best on the ring, nice a little off, a miss far off or without a tap', () => {
    const w = timingWindow(calm.grip, calm.effort);
    expect(evaluateTiming(TIMING.perfect, calm.grip, calm.effort)).toMatchObject({ grade: 'best', side: 'on', labelJa: 'BEST PITCH!!' });
    expect(evaluateTiming(TIMING.perfect + w.best * 0.9, calm.grip, calm.effort).grade).toBe('best');
    expect(evaluateTiming(TIMING.perfect - (w.best + w.nice) / 2, calm.grip, calm.effort)).toMatchObject({ grade: 'nice', side: 'early' });
    expect(evaluateTiming(TIMING.perfect + (w.best + w.nice) / 2, calm.grip, calm.effort)).toMatchObject({ grade: 'nice', side: 'late' });
    expect(evaluateTiming(TIMING.perfect - w.nice - 0.02, calm.grip, calm.effort)).toMatchObject({ grade: 'miss', side: 'early', labelJa: '失投（早すぎ）' });
    expect(evaluateTiming(TIMING.close, calm.grip, calm.effort)).toMatchObject({ grade: 'miss', side: 'late', labelJa: '失投（遅すぎ）' });
    expect(evaluateTiming(null, calm.grip, calm.effort)).toMatchObject({ grade: 'miss', side: 'timeout', offset: null });
    expect(evaluateTiming(Number.NaN, calm.grip, calm.effort).side).toBe('timeout');
  });

  it('opens the ring with the stride, closes it before the release and lets a late tap count until then', () => {
    expect(TIMING.open).toBeGreaterThan(0.15);
    expect(TIMING.perfect).toBeGreaterThan(TIMING.open + 0.4);
    expect(TIMING.perfect).toBeLessThan(TIMING.close);
    const w = timingWindow(calm.grip, calm.effort);
    // the whole nice window fits between the ring's first appearance and the release
    expect(TIMING.perfect - w.nice).toBeGreaterThan(TIMING.open);
    expect(TIMING.perfect + w.nice).toBeLessThan(TIMING.close);
    // in milliseconds: a best window of a few frames either side, never a coin toss
    expect(w.best * WINDUP_MS).toBeGreaterThan(30);
    expect(w.best * WINDUP_MS).toBeLessThan(70);
  });

  it('gives a calm hand the friendliest best window; a sloppy grip or an all-out arm tightens it', () => {
    const base = timingWindow(calm.grip, calm.effort);
    for (const [grip, effort] of [[0.2, 0.875], [1, 0.875], [0.7, 1], [0.1, 1]]) {
      const w = timingWindow(grip, effort);
      expect(w.best).toBeLessThan(base.best);
      expect(w.nice).toBeLessThan(base.nice);
      expect(w.best).toBeGreaterThan(0.01);
    }
    // the tighter the command, the narrower
    expect(timingWindow(0.1, 1).best).toBeLessThan(timingWindow(0.7, 1).best);
  });

  it('a best pitch has no command error at all, even with 実戦ブレ on', () => {
    for (const seed of [1, 2, 3, 99]) {
      const t = throwBullpenPitch({ input: ff, ...heart, scatter: true, seed, timing: BEST_TIMING });
      expect(t.missCm).toBeLessThan(1);
      expect(t.timing).toBe(BEST_TIMING);
    }
    expect(timingError(BEST_TIMING, 0.1, 1, false)).toEqual({ yawDeg: 0, pitchDeg: 0, hang: 0 });
  });

  it('nice: early sails high to the arm side, late pulls low to the glove side, more the farther off', () => {
    const w = timingWindow(ff.grip, ff.effort);
    for (const lefty of [false, true]) {
      const input = { ...ff, lefty };
      const arm = insideSign(lefty);
      const at = (u: number) => throwBullpenPitch({ input, ...heart, seed: 5, timing: evaluateTiming(u, ff.grip, ff.effort) });
      const early = at(TIMING.perfect - w.nice * 0.95);
      const late = at(TIMING.perfect + w.nice * 0.95);
      expect(early.timing?.grade).toBe('nice');
      expect(early.arrivalZ).toBeGreaterThan(heart.targetZ + 0.02);
      expect((early.arrivalX - heart.targetX) * arm).toBeGreaterThan(0);
      expect(late.arrivalZ).toBeLessThan(heart.targetZ - 0.02);
      expect((late.arrivalX - heart.targetX) * arm).toBeLessThan(0);
      const slightly = at(TIMING.perfect - (w.best + 0.004));
      expect(slightly.missCm).toBeLessThan(early.missCm);
      expect(slightly.missCm).toBeGreaterThan(0.5);
    }
  });

  it('a miss: early hangs toward the middle of the zone, late or no tap yanks it wide and low', () => {
    const corner = { targetX: -0.2, targetZ: 0.5 };
    const early = throwBullpenPitch({ input: ff, ...corner, seed: 3, timing: evaluateTiming(0.4, ff.grip, ff.effort) });
    expect(early.timing?.grade).toBe('miss');
    expect(Math.hypot(early.arrivalX - HANG_SPOT[0], early.arrivalZ - HANG_SPOT[1]))
      .toBeLessThan(Math.hypot(corner.targetX - HANG_SPOT[0], corner.targetZ - HANG_SPOT[1]) * 0.6);
    for (const timing of [evaluateTiming(TIMING.close, ff.grip, ff.effort), evaluateTiming(null, ff.grip, ff.effort)]) {
      const late = throwBullpenPitch({ input: ff, ...heart, seed: 3, timing });
      expect(late.missCm).toBeGreaterThan(15);
      expect(late.arrivalZ).toBeLessThan(heart.targetZ);
      // glove side for a right-hander is +x
      expect(late.arrivalX).toBeGreaterThan(heart.targetX);
    }
  });

  it('scales a miss with the command of the hand: a sloppy grip misses by more', () => {
    const late = (grip: number) =>
      throwBullpenPitch({ input: { ...ff, grip }, ...heart, seed: 7, timing: evaluateTiming(TIMING.close, grip, ff.effort) }).missCm;
    expect(late(0.15)).toBeGreaterThan(late(0.7));
  });

  it('repeats a graded throw exactly for the same seed', () => {
    const timing = evaluateTiming(0.8, ff.grip, ff.effort);
    const a = throwBullpenPitch({ input: ff, ...heart, seed: 11, scatter: true, timing });
    const b = throwBullpenPitch({ input: ff, ...heart, seed: 11, scatter: true, timing });
    expect([a.arrivalX, a.arrivalZ]).toEqual([b.arrivalX, b.arrivalZ]);
  });
});
