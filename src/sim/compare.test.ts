import { expect, it } from 'vitest';
import { comparePitches, directionJa, sameSetup, seamTurnDeg, turnDeg } from './compare';
import { PITCH_RECIPES, simulateBreakingPitch, type PitcherInput } from './pitchModel';

const recipe = (id: string, patch: Partial<PitcherInput> = {}): PitcherInput =>
  ({ ...PITCH_RECIPES.find((r) => r.id === id)!.input, lefty: false, ...patch });

it('names a direction as the pitcher sees it, and none for a movement too small to have one', () => {
  expect(directionJa(0, 20, false)).toBe('12:00');
  expect(directionJa(20, 0, false)).toBe('3:00');
  expect(directionJa(20, 0, true)).toBe('9:00');
  expect(directionJa(0, -20, false)).toBe('6:00');
  expect(directionJa(3, 3, false)).toBeNull();
});

it('turns the short way round, clockwise positive, mirrored for a left hand', () => {
  expect(turnDeg([0, 10], [10, 0], false)).toBeCloseTo(90);
  expect(turnDeg([0, 10], [10, 0], true)).toBeCloseTo(-90);
  expect(turnDeg([-1, -10], [1, -10], false)).toBeCloseTo(-11.42, 1);
  expect(turnDeg([0, 1], [10, 0], false)).toBeNull();
});

it('measures the seams of a sinker, and nothing on plain crossed seams', () => {
  expect(Math.abs(seamTurnDeg(simulateBreakingPitch({ input: recipe('sinker') }))!)).toBeGreaterThan(5);
  expect(seamTurnDeg(simulateBreakingPitch({ input: recipe('fourSeam') }))).toBeCloseTo(0, 6);
});

it('two pitches of one launch are closer where the batter decides than at the plate', () => {
  const at = (input: PitcherInput) => simulateBreakingPitch({ input });
  const d = comparePitches(at(recipe('sweeper')), at(recipe('fourSeam')));
  expect(d.decisionCm).toBeGreaterThan(1);
  expect(d.plateCm).toBeGreaterThan(d.decisionCm * 1.8);
  expect(comparePitches(at(recipe('sweeper')), at(recipe('sweeper')))).toMatchObject({ deltaWidthCm: 0, deltaDeg: 0, decisionCm: 0, plateCm: 0 });
});

it('the same hand is the same setup however it is written down', () => {
  expect(sameSetup(recipe('sinker'), recipe('sinker', { seamMm: 0, press: 0 }))).toBe(true);
  expect(sameSetup(recipe('sinker'), recipe('sinker', { seamMm: 0.1 }))).toBe(false);
  expect(sameSetup(recipe('sinker'), recipe('sinker', { alpha: 41 }))).toBe(false);
});
