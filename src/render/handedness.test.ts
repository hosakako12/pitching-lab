import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { GRIP_STYLE_LIST, PITCH_RECIPES, simulateBreakingPitch } from '../sim/pitchModel';
import { describeRelease, mirrorBallAxis, ReleaseClip, seamPoint } from './releaseClip';

const throwIt = (input: (typeof PITCH_RECIPES)[number]['input'], lefty: boolean) => {
  const res = simulateBreakingPitch({ input: { ...input, lefty } });
  const clip = new ReleaseClip(res);
  return { res, clip, text: describeRelease(clip, res) };
};

describe('a left-hander is the mirror image of a right-hander', () => {
  it('reads the same in arm-side / glove-side words, for every pitch and grip', () => {
    for (const r of PITCH_RECIPES) {
      for (const g of GRIP_STYLE_LIST) {
        const input = { ...r.input, gripStyle: g.id };
        expect(throwIt(input, true).text, `${r.id}/${g.id}`).toEqual(throwIt(input, false).text);
      }
    }
    // 126 full flights: close to the default 5 s when the whole suite runs in parallel
  }, 30000);

  it('names the side the ball really goes to', () => {
    const by = (id: string) => PITCH_RECIPES.find((r) => r.id === id)!.input;
    for (const lefty of [false, true]) {
      const sinker = throwIt(by('sinker'), lefty);
      const sweeper = throwIt(by('sweeper'), lefty);
      expect(sinker.text.effect).toContain('利き腕側');
      expect(sweeper.text.effect).toContain('グラブ側');
      // Statcast +x is the pitcher's left: arm side of a left-hander
      expect(Math.sign(sinker.res.plateX - sinker.res.ghostPlateX)).toBe(lefty ? 1 : -1);
      expect(Math.sign(sweeper.res.plateX - sweeper.res.ghostPlateX)).toBe(lefty ? -1 : 1);
    }
  });

  it('the mirrored ball is the same ball: its seam maps onto itself', () => {
    const seam = Array.from({ length: 1440 }, (_, i) => seamPoint((i / 1440) * Math.PI * 2));
    for (let i = 0; i < 90; i++) {
      const p = seamPoint((i / 90) * Math.PI * 2);
      const reflected = new THREE.Vector3(-p.z, p.y, -p.x);
      expect(Math.min(...seam.map((s) => s.distanceTo(reflected)))).toBeLessThan(0.01);
    }
    // an axis is a pseudovector: reflected and reversed
    expect(mirrorBallAxis(new THREE.Vector3(1, 2, 3)).toArray()).toEqual([3, -2, 1]);
  });
});
