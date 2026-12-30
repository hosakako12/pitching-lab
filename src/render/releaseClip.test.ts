import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  GRIP_STYLE_LIST, PITCH_RECIPES, resolveGripStyle, SEAM_ORIENTATION_LIST, simulateBreakingPitch, type PitcherInput,
} from '../sim/pitchModel';
import type { FingerId } from '../sim/releaseKinematics';
import { lensDirection, openDist, playbackRate, RIGS, trackAim } from './cameraRig';
import { gripInput } from './poseSheet';
import {
  fingerDistalSegment, fingerJoints, gripContacts, gripOrientation, gripPose, ReleaseClip, seamPoint,
} from './releaseClip';

const make = (id: string, input: PitcherInput) => ({ id, input, clip: new ReleaseClip(simulateBreakingPitch({ input })) });
const FINGER_IDS = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const;
/** The nine pitches, every grip style on every seam, and each style twisted to both ends of its range. */
const clips = [
  ...PITCH_RECIPES.map((r) => make(r.id, { ...r.input, lefty: false })),
  ...GRIP_STYLE_LIST.flatMap((g) => [
    ...SEAM_ORIENTATION_LIST.map((s) => make(`${g.id}/${s.id}`, gripInput(g.id, s.id))),
    ...[-32, 90, 138].map((psi) => make(`${g.id}/four/${psi}`, { ...gripInput(g.id, 'four'), psi })),
  ]),
];

describe('Release choreography (skinned hand IK)', () => {
  it('keeps every gripping fingertip on the leather until its own release time', () => {
    const bad: string[] = [];
    for (const { id, clip } of clips) {
      for (const c of clip.contacts) {
        for (const t of [-10, -4, c.releaseMs]) {
          if (t > c.releaseMs) continue;
          const mm = clip.contactError(c.id, t) * 1000;
          if (Math.abs(mm) > 2) bad.push(`${id}/${c.id}@${t}: ${mm.toFixed(1)}mm`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('locks every primary finger on the ball through -2 ms: nothing lets go early', () => {
    const bad: string[] = [];
    for (const { id, clip } of clips) {
      const primary = clip.contacts.filter((x) => x.weight > 0).map((x) => x.id);
      expect(primary, id).toEqual(expect.arrayContaining(['thumb', 'index', 'middle']));
      for (const f of primary) {
        const c = clip.contacts.find((x) => x.id === f)!;
        const min = f === 'thumb' ? -2.2 : -1.2;
        if (c.releaseMs < min) bad.push(`${id}/${f} lets go at ${c.releaseMs}`);
        for (let t = -15; t <= -2; t += 0.25) {
          const mm = clip.contactError(f, t) * 1000;
          if (Math.abs(mm) >= 1.5) bad.push(`${id}/${f}@${t}: ${mm.toFixed(1)}mm`);
        }
      }
      expect(clip.last.releaseMs, id).toBe(0);
    }
    expect(bad).toEqual([]);
  });

  it('nothing detaches before 0 ms: the last finger is glued to the seam, the others only ease off', () => {
    const bad: string[] = [];
    const check = (name: string, mm: number, max: number) => {
      if (Math.abs(mm) > max) bad.push(`${name}: ${mm.toFixed(2)}mm > ${max}`);
    };
    for (const { id, clip } of clips) {
      const primary = clip.contacts.filter((c) => c.weight > 0);
      const times = [-3, -1, -0.5, -0.3, -0.2, 0, ...Array.from({ length: 201 }, (_, i) => -10 + i * 0.05)];
      for (const t of times) {
        check(`${id}/${clip.last.id}@${t.toFixed(2)} last`, clip.contactError(clip.last.id, t) * 1000, 0.8);
        for (const c of primary) {
          const mm = clip.contactError(c.id, t) * 1000;
          if (t <= -1.2) check(`${id}/${c.id}@${t.toFixed(2)}`, mm, 1.2);
          else if (t <= -0.3) check(`${id}/${c.id}@${t.toFixed(2)}`, mm, 2);
        }
      }
      // and it does let go right after
      expect(clip.contactError(clip.last.id, 1), id).toBeGreaterThan(0.002);
      expect(clip.contactError(clip.last.id, 2), id).toBeGreaterThan(0.005);
    }
    expect(bad).toEqual([]);
  });

  it('a curveball is pulled down over the top and far side of the ball, a fastball from behind it', () => {
    const at = (id: string, t: number) => {
      const { clip } = clips.find((c) => c.id === id)!;
      const pose = clip.sample(t, clip.createPose());
      return { clip, pose, rel: (f: FingerId) => clip.padWorld(f, pose, new THREE.Vector3()).sub(pose.ballPos) };
    };
    for (const id of ['curveball', 'knuckleCurve']) {
      for (const t of [-1, 0]) {
        const { rel } = at(id, t);
        expect(rel('middle').z, `${id}@${t} far side`).toBeLessThan(-0.004);
        expect(rel('middle').y, `${id}@${t} top`).toBeGreaterThan(0.004);
        expect(rel('thumb').z, `${id}@${t} thumb near`).toBeGreaterThan(0.004);
      }
      const { force } = at(id, 0).clip.last;
      expect(force.y, `${id} pull`).toBeLessThan(-0.6);
      expect(Math.abs(force.y), `${id} pull`).toBeGreaterThan(Math.max(Math.abs(force.x), Math.abs(force.z)));
    }
    for (const t of [-1, 0]) expect(at('fourSeam', t).rel('middle').z).toBeGreaterThan(0.004);
  });

  it('after a curveball no freed finger sweeps across the near face of the ball', () => {
    const bad: string[] = [];
    const lens = new THREE.Vector3();
    const [a, b] = [new THREE.Vector3(), new THREE.Vector3()];
    for (const id of ['curveball', 'knuckleCurve']) {
      const { clip } = clips.find((c) => c.id === id)!;
      const pose = clip.createPose();
      for (let t = 0.5; t <= 4; t += 0.25) {
        clip.sample(t, pose);
        // the straight-line view: is the fingertip between the lens and the ball?
        trackAim(pose.wristPos, pose.ballPos, RIGS.behind.aim, t, lens);
        lens.addScaledVector(lensDirection(RIGS.behind.yaw, RIGS.behind.pitch, a), openDist(RIGS.behind.dist, t));
        const sight = pose.ballPos.clone().sub(lens);
        const cone = Math.asin(0.0366 / sight.length());
        for (const f of ['index', 'middle'] as const) {
          fingerDistalSegment(f, pose.joints[f], a, b);
          for (let k = 0; k <= 4; k++) {
            const p = a.clone().lerp(b, k / 4).applyQuaternion(pose.handW).add(pose.wristPos).sub(lens);
            if (p.length() < sight.length() && p.angleTo(sight) < cone) bad.push(`${id}/${f}@${t}`);
          }
        }
        if (t === 2) {
          for (const f of ['index', 'middle'] as const) {
            const d = clip.padWorld(f, pose, a).sub(pose.ballPos);
            expect(Math.hypot(d.x, d.y), `${id}/${f} clear of the ball`).toBeGreaterThan(0.0366);
            expect(d.x, `${id}/${f} outside`).toBeGreaterThan(0);
          }
        }
      }
    }
    expect([...new Set(bad)]).toEqual([]);
  });

  it('the hand turns into the curveball smoothly: no pop between neighbouring twists', () => {
    let prev: THREE.Vector3 | undefined;
    for (let psi = 60; psi <= 138; psi += 2) {
      const { clip } = make(`${psi}`, { ...gripInput('standard', 'four'), psi });
      const p = clip.padWorld('middle', clip.sample(0, clip.createPose()), new THREE.Vector3());
      if (prev) expect(p.distanceTo(prev) * 1000, `${psi}`).toBeLessThan(4);
      prev = p;
    }
  });

  it('the ball stays in the pocket until -2.2 ms, then rolls 5.5-6.5 mm onto the fingertips', () => {
    for (const { id, clip } of clips) {
      const at = (t: number) => {
        const p = clip.sample(t, clip.createPose());
        return p.ballPos.clone().sub(p.wristPos).applyQuaternion(p.handW.clone().invert());
      };
      expect(at(-15).distanceTo(at(-2.2)) * 1000, id).toBeLessThan(0.01);
      const roll = at(-2.2).distanceTo(at(0)) * 1000;
      expect(roll, id).toBeGreaterThan(5.5);
      expect(roll, id).toBeLessThan(6.5);
    }
  });

  it('after 0 ms the gap to every finger only grows, and no phalanx touches the ball', () => {
    const bad: string[] = [];
    const c = new THREE.Vector3();
    for (const { id, clip } of clips) {
      const prev: Partial<Record<FingerId, number>> = {};
      let lead = -1;
      for (let t = 0; t <= 15; t += 0.25) {
        const p = clip.sample(t, clip.createPose());
        c.copy(p.ballPos).sub(p.wristPos).applyQuaternion(p.handW.clone().invert());
        const far = -p.ballPos.z;
        if (far <= lead) bad.push(`${id} ball stalls @${t}`);
        lead = far;
        for (const f of ['thumb', 'index', 'middle', 'ring', 'pinky'] as const) {
          const [mid, tip] = clip.boneGaps(f, p.joints[f], c).map((x) => x * 1000);
          if (mid < 6 || tip < 6) bad.push(`${id}/${f}@${t} bone ${mid.toFixed(1)}/${tip.toFixed(1)}`);
          if (!clip.contacts.some((x) => x.id === f)) continue;
          const mm = clip.contactError(f, t) * 1000;
          // a hand finishing a full supination may swing a finger along with a ball that is already a finger's width away
          if (mm < Math.min(prev[f] ?? -Infinity, 18) - 0.05) bad.push(`${id}/${f}@${t} gap shrinks ${prev[f]!.toFixed(1)}->${mm.toFixed(1)}`);
          prev[f] = mm;
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('the hand carries the ball at its exit velocity: position and speed are continuous at 0 ms', () => {
    for (const { id, clip } of clips) {
      const at = (t: number) => clip.sample(t, clip.createPose()).ballPos.clone();
      const h = 0.01;
      const before = at(0).sub(at(-h)).divideScalar(h);
      const after = at(h).sub(at(0)).divideScalar(h);
      expect(before.distanceTo(after) / after.length(), id).toBeLessThan(0.03);
    }
  });

  it('the wrist unhinges like a wrist: over the last 12 ms, never faster than 4500 deg/s', () => {
    for (const { id, clip } of clips) {
      const flex = (t: number) => clip.sample(t, clip.createPose()).flexDeg;
      let top = 0;
      for (let t = -14.9; t <= 14.9; t += 0.1) top = Math.max(top, ((flex(t + 0.05) - flex(t - 0.05)) / 0.1) * 1000);
      expect(top, id).toBeGreaterThan(3000);
      expect(top, id).toBeLessThanOrEqual(4500);
      // laid back until then, and on the way through as the ball leaves
      expect(flex(-12), id).toBeLessThan(flex(0) - 40);
    }
  });

  it('the fingers put the spin on with no more than a finger has: under 200 N along the seam', () => {
    const inertia = 0.4 * 0.145 * 0.0366 ** 2;
    for (const { id, clip } of clips.slice(0, PITCH_RECIPES.length)) {
      const h = 0.05;
      let top = 0;
      for (let t = -8; t < -h; t += h) {
        // rad/ms^2 -> rad/s^2 -> the force at the skin of the ball
        const spinUp = ((clip.spinAngle(t + h) - 2 * clip.spinAngle(t) + clip.spinAngle(t - h)) / h ** 2) * 1e6;
        top = Math.max(top, (inertia * spinUp) / 0.0366);
      }
      expect(top, id).toBeGreaterThan(20);
      expect(top, id).toBeLessThan(200);
    }
  });

  it('the replay crawls through the seam rip without ever freezing', () => {
    for (let t = -15; t <= 15; t += 0.1) expect(playbackRate(t), `${t}`).toBeGreaterThan(1.4);
    for (let t = -2.5; t <= 1.5; t += 0.1) expect(playbackRate(t), `${t}`).toBeLessThan(2);
    expect(playbackRate(-10)).toBeGreaterThan(8);
    expect(playbackRate(8)).toBeGreaterThan(8);
  });

  it('puts a seam directly under the finger that owns the grip', () => {
    for (const { id: style } of GRIP_STYLE_LIST) {
      for (const { id: seam } of SEAM_ORIENTATION_LIST) {
        const inv = gripOrientation(seam, style).clone().invert();
        const { lock } = gripPose(seam, style);
        const n = gripContacts(seam, style).find((c) => c.id === lock)!.n.clone().applyQuaternion(inv);
        let best = Infinity;
        for (let i = 0; i < 2000; i++) best = Math.min(best, seamPoint((i / 2000) * Math.PI * 2).angleTo(n));
        expect(best * 36.6, `${style}/${seam}`).toBeLessThan(0.6);
      }
    }
  });

  it('the older split and change seams still give the fork and the circle', () => {
    expect(gripPose('split')).toBe(gripPose('two', 'split'));
    expect(gripPose('change')).toBe(gripPose('two', 'circle'));
  });

  it('each grip style shapes the hand its own way', () => {
    const at0 = (style: (typeof GRIP_STYLE_LIST)[number]['id']) => {
      const clip = clips.find((c) => c.id === `${style}/four`)!.clip;
      const pose = clip.sample(0, clip.createPose());
      return { clip, pose, joint: (f: FingerId) => fingerJoints(f, pose.joints[f]) };
    };
    // absolute PIP flexion: 30 deg are sculpted into the rest pose
    const pip = (style: 'standard' | 'spike') => 30 + at0(style).pose.joints.index[1];
    expect(pip('spike')).toBeGreaterThan(70);
    expect(pip('spike')).toBeLessThan(86);
    expect(pip('standard')).toBeLessThan(45);
    const tips = (style: Parameters<typeof at0>[0], f: FingerId, g: FingerId) => {
      const { joint } = at0(style);
      return joint(f)[3].distanceTo(joint(g)[3]) * 1000;
    };
    expect(tips('split', 'index', 'middle')).toBeGreaterThan(1.8 * tips('standard', 'index', 'middle'));
    expect(tips('circle', 'thumb', 'index')).toBeLessThan(0.65 * tips('standard', 'thumb', 'index'));
    const [deep, std, shallow] = (['deep', 'standard', 'shallow'] as const).map((s) => gripPose('four', s).ball[1]);
    expect(std - deep).toBe(7);
    expect(shallow - std).toBe(5);
    expect(at0('threeFinger').clip.contacts.filter((c) => c.weight > 0).map((c) => c.id).sort()).toEqual(['index', 'middle', 'ring', 'thumb']);
    expect(at0('circle').clip.last.id).toBe('ring');
    expect(at0('spike').clip.last.id).toBe('middle');
  });

  it('the ball leaves ahead of the hand and no freed finger cuts into it', () => {
    const worst: Record<string, [mm: number, t: number]> = {};
    const note = (key: string, mm: number, t: number) => {
      if (!worst[key] || mm < worst[key][0]) worst[key] = [Math.round(mm * 10) / 10, t];
    };
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    for (const { id, clip } of clips) {
      for (let t = -12; t <= 15; t += 0.5) {
        const p = clip.sample(t, clip.createPose());
        for (const f of ['thumb', 'index', 'middle', 'ring', 'pinky'] as const) {
          fingerDistalSegment(f, p.joints[f], a, b);
          c.copy(p.ballPos).sub(p.wristPos).applyQuaternion(p.handW.clone().invert());
          const seg = b.clone().sub(a);
          const k = THREE.MathUtils.clamp(c.clone().sub(a).dot(seg) / seg.lengthSq(), 0, 0.8);
          const mm = (c.distanceTo(a.clone().addScaledVector(seg, k)) - 0.0366) * 1000;
          if (mm < 3) note(`${id}/${f} depth`, mm, t);
          const lead = (clip.padWorld(f, p, new THREE.Vector3()).z - p.ballPos.z) * 1000;
          if (t >= 4 && lead < 15) note(`${id}/${f} lead`, lead, t);
        }
      }
    }
    expect(worst).toEqual({});
  });

  it('no swan neck, V-kinked middle joint or bent-back knuckle on a pad-gripping finger around the release', () => {
    // joint angles are relative to the sculpted rest pose [MCP 20, PIP 30, DIP 18]
    const bad: string[] = [];
    const pose = clips[0].clip.createPose();
    for (const { id, input, clip } of clips) {
      const style = resolveGripStyle(input);
      // the fork wedges the ball deep between two spread fingers: only the anatomical limits apply there
      const pad = style !== 'split' && style !== 'deep';
      for (let t = -2; t <= 3; t += 0.25) {
        clip.sample(t, pose);
        for (const f of ['index', 'middle'] as const) {
          if (f === 'index' && style === 'spike') continue;
          const [mcp, pip, dip] = pose.joints[f];
          const at = `${id}/${f}@${t}: [${mcp.toFixed(1)}, ${pip.toFixed(1)}, ${dip.toFixed(1)}]`;
          if (mcp < -32) bad.push(`${at} knuckle bent back past its range`);
          if (dip < -20 || pip - dip > 65) bad.push(`${at} swan neck`);
          if (pad && (mcp < -29 || pip > 36 || dip < -14 || pip - dip > 50)) bad.push(`${at} kinked`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('the thumb is not left jammed straight against its stops once it has let go', () => {
    const bad: string[] = [];
    for (const { id, clip } of clips) {
      const [, mcp, ip] = clip.sample(2, clip.createPose()).joints.thumb;
      // stops at -14 / -22 deg from the sculpted curve
      if (mcp < -9 || ip < -14) bad.push(`${id}: ${mcp.toFixed(1)} / ${ip.toFixed(1)}`);
    }
    expect(bad).toEqual([]);
  });

  it('every joint moves smoothly through the release: no one-frame jump, no flick back and forth', () => {
    const h = 0.25;
    const bad: string[] = [];
    for (const { id, clip } of clips) {
      const q = Array.from({ length: 15 }, (_, i) => {
        const p = clip.sample(-1.5 + i * h, clip.createPose());
        return FINGER_IDS.map((f) => p.joints[f].slice());
      });
      for (let i = 1; i < q.length - 1; i++) {
        const t = -1.5 + i * h;
        FINGER_IDS.forEach((f, n) => {
          for (let k = 0; k < 5; k++) {
            // deg/ms on either side of the frame
            const v0 = (q[i][n][k] - q[i - 1][n][k]) / h;
            const v1 = (q[i + 1][n][k] - q[i][n][k]) / h;
            const at = `${id}/${f}[${k}]@${t}: ${v0.toFixed(1)} -> ${v1.toFixed(1)} deg/ms`;
            if (Math.abs(v1 - v0) > 32) bad.push(`${at} jump`);
            if (v0 * v1 < 0 && Math.min(Math.abs(v0), Math.abs(v1)) > 4) bad.push(`${at} reversal`);
          }
        });
      }
    }
    expect(bad).toEqual([]);
  });

  it('breaking balls release realistically: tucked ring on sliders, horizontal sweeper, tight OK-ring & pronation on changeup', () => {
    const byId = (id: string) => clips.find((c) => c.id === id)!.clip;
    for (const id of ['cutter', 'gyroSlider'] as const) {
      const clip = byId(id);
      for (const t of [0, 1, 2, 4]) {
        const ring = clip.sample(t, clip.createPose()).joints.ring;
        expect(ring[0], `${id} ring MCP@${t}`).toBeGreaterThan(-5);
        expect(ring[3], `${id} ring spread@${t}`).toBeLessThan(12);
      }
    }
    const sweeper = byId('sweeper');
    expect(sweeper.sample(0, sweeper.createPose()).supinationDeg).toBeLessThan(85);
    expect(sweeper.sample(0, sweeper.createPose()).supinationDeg).toBeGreaterThan(68);

    const changeup = byId('changeup');
    const p0 = changeup.sample(0, changeup.createPose());
    const tipDistMm = fingerJoints('thumb', p0.joints.thumb)[3].distanceTo(fingerJoints('index', p0.joints.index)[3]) * 1000;
    expect(tipDistMm).toBeLessThan(18);
    expect(changeup.sample(4, changeup.createPose()).supinationDeg).toBeLessThan(-30);
  });

  it('ball and joints move continuously through 0 ms and the spin axis is preserved', () => {
    for (const { id, clip } of clips) {
      const a = clip.sample(-0.02, clip.createPose());
      const b = clip.sample(0.02, clip.createPose());
      expect(a.ballPos.distanceTo(b.ballPos), id).toBeLessThan(0.002);
      expect(a.ballQ.angleTo(b.ballQ), id).toBeLessThan(0.05);
      const p = clip.sample(2, clip.createPose()).ballQ.clone();
      const q = clip.sample(3, clip.createPose()).ballQ.clone();
      const d = q.multiply(p.invert());
      const ax = new THREE.Vector3(d.x, d.y, d.z).normalize().multiplyScalar(Math.sign(d.w) || 1);
      expect(ax.angleTo(clip.axis), id).toBeLessThan(0.01);
    }
  });
});
