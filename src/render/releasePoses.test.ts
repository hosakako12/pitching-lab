import { expect, it } from 'vitest';
import { buildPoseSheet } from './poseSheet';

/** After an intentional change to the motion, once the Cycles renders have been looked at: vitest run -u */
it('pose sheet matches the reviewed choreography', async () => {
  await expect(buildPoseSheet()).toMatchFileSnapshot('./__snapshots__/poses.json');
});
