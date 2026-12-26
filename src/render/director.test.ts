import { describe, expect, it } from 'vitest';
import { buildWarp } from './director';
import { PITCH_RECIPES, simulateBreakingPitch } from '../sim/pitchModel';
import { Y_DECISION, Y_PLATE, sampleAtTime, sampleAtY } from '../sim/physics';

describe('Choreography Director & Mitt-Endpoint Integrity Tests', () => {
  it('Time-warp playback never alters trajectory start or home-plate endpoint', () => {
    const sweeper = PITCH_RECIPES.find((r) => r.id === 'sweeper')!;
    const res = simulateBreakingPitch({
      input: { ...sweeper.input, lefty: false },
      compareMode: 'aim_zone',
    });

    const T = res.flightTimeMs / 1000;
    const tDecide = sampleAtY(res.trajectory, Y_DECISION).t;

    const warpReal = buildWarp(T, tDecide, true);
    const warpSlow = buildWarp(T, tDecide, false);

    // Slow dramatic warp lasts noticeably longer than realtime, slowing around decision point
    expect(warpSlow.duration).toBeGreaterThan(warpReal.duration * 1.8);
    expect(warpSlow.rate(tDecide)).toBeLessThan(0.25);

    // Both start at t=0 and end at exact flight time T -> identical plate coordinates!
    expect(warpSlow.simAt(0)).toBe(0);
    expect(warpSlow.simAt(warpSlow.duration)).toBeCloseTo(T, 5);

    const endReal = sampleAtTime(res.trajectory, warpReal.simAt(warpReal.duration));
    const endSlow = sampleAtTime(res.trajectory, warpSlow.simAt(warpSlow.duration));
    const plate = sampleAtY(res.trajectory, Y_PLATE);

    expect(endReal.p[0]).toBeCloseTo(plate.p[0], 3);
    expect(endReal.p[2]).toBeCloseTo(plate.p[2], 3);
    expect(endSlow.p[0]).toBeCloseTo(plate.p[0], 3);
    expect(endSlow.p[2]).toBeCloseTo(plate.p[2], 3);
  });

  it('Catcher mitt target position matches trajectory plate crossing for all 8 recipes', () => {
    for (const recipe of PITCH_RECIPES) {
      const res = simulateBreakingPitch({
        input: { ...recipe.input, lefty: false },
        compareMode: 'same_launch',
      });
      const atPlate = sampleAtY(res.trajectory, Y_PLATE);
      expect(res.plateX).toBeCloseTo(atPlate.p[0], 4);
      expect(res.plateZ).toBeCloseTo(atPlate.p[2], 4);
    }
  });
});
