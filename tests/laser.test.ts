import { describe, expect, it } from 'vitest';
import { OneEuro2 } from '../src/filter';
import { Destruction, grow, inpaint } from '../src/destruction';
import { BlinkDetector, FocusMeter, GlareCorrection } from '../src/focus';
import { FaceReader, project } from '../src/gaze';
import { findTarget, TargetList } from '../src/objects';
import { Trigger, type TriggerInput } from '../src/trigger';

const DT = 1 / 30;
const relaxed: TriggerInput = { open: 1, blinking: false, focus: 0.1 };
const focused: TriggerInput = { open: 1, blinking: false, focus: 0.8 };
const shut: TriggerInput = { open: 0, blinking: true, focus: 0.8 };
const lost: TriggerInput = { open: null, blinking: false, focus: 0 };
const hold = (t: Trigger, s: number, input: TriggerInput) => {
  for (let i = 0; i < Math.round(s / DT); i++) t.update(DT, input);
  return t.state;
};
const fire = () => {
  const t = new Trigger();
  expect(hold(t, 2.7, focused)).toBe('firing');
  return t;
};

describe('trigger', () => {
  it('never fires from opening the eyes or just looking', () => {
    const t = new Trigger();
    hold(t, 1, shut);
    expect(hold(t, 10, relaxed)).toBe('idle');
  });
  it('builds up for at least two seconds', () => expect(hold(new Trigger(), 2.3, focused)).toBe('charging'));
  it('stops on the first frame of a blink and needs the whole build-up again', () => {
    const t = fire();
    expect(hold(t, DT, shut)).toBe('idle');
    expect(hold(t, 2.3, focused)).toBe('charging');
    expect(hold(t, 0.4, focused)).toBe('firing');
  });
  it('starts the build-up over when you blink during it', () => {
    const t = new Trigger();
    hold(t, 2, focused);
    hold(t, DT, shut);
    expect(hold(t, 2.3, focused)).toBe('charging');
  });
  it('never fires while the eyes are shut', () => expect(hold(new Trigger(), 10, shut)).toBe('idle'));
  it('stops when focus ends', () => expect(hold(fire(), 0.4, relaxed)).toBe('idle'));
  it('rides out a brief loss of the face, but not a long one', () => {
    const t = fire();
    expect(hold(t, 0.6, lost)).toBe('firing');
    expect(hold(t, 0.6, lost)).toBe('idle');
  });
});

describe('blinks', () => {
  const run = (scores: number[]) => { const b = new BlinkDetector(); return scores.map((s) => b.update(s, 0, DT)); };
  it('catches a quick one', () => expect(run([0.05, 0.05, 0.4, 0.7, 0.3, 0.05])).toEqual([false, false, true, true, false, false]));
  it('ignores easing into a hard squint', () => {
    expect(run(Array.from({ length: 60 }, (_, i) => Math.min(0.5, i * 0.02)))).not.toContain(true);
  });
  it('still catches one during a squint', () => expect(run([...Array(30).fill(0.4), 0.9]).at(-1)).toBe(true));
});

describe('objects', () => {
  const cup = { label: 'cup', box: { x: 0.1, y: 0.4, w: 0.1, h: 0.2 } }; // right side of the mirrored view
  const list = (...found: (typeof cup)[]) => { const l = new TargetList(); l.merge(found); return l; };
  const from = { x: 0.9, y: 0.5 };
  it('hits what the beam points at', () => {
    const { live } = list(cup);
    const found = findTarget(from, { x: 0.5, y: 0 }, live, 1.78)!;
    expect(found.target.label).toBe('cup');
    expect(from.x + found.beam.x).toBeCloseTo(0.85 * 1.78, 1);
    // A near miss bends onto the object
    const near = findTarget(from, { x: 0.5, y: 0.085 }, live, 1.78)!;
    expect(from.y + near.beam.y).toBeLessThanOrEqual(0.56 + 1e-9);
    expect(findTarget(from, { x: -0.5, y: 0 }, live, 1.78)).toBeNull();
    expect(findTarget(from, { x: 0.5, y: 0.5 }, live, 1.78)).toBeNull();
    expect(findTarget(from, { x: 0.05, y: 0 }, live, 1.78)).toBeNull(); // looking at the camera
  });
  it('stops at the nearest and skips what surrounds you', () => {
    const near = { label: 'book', box: { x: 0.3, y: 0.4, w: 0.05, h: 0.2 } };
    const chair = { label: 'chair', box: { x: 0.35, y: 0.3, w: 0.3, h: 0.6 } };
    expect(findTarget(from, { x: 0.5, y: 0 }, list(cup, near, chair).live, 1.78)!.target.label).toBe('book');
  });
  it('stays on what it is burning when another object comes into line', () => {
    const near = { label: 'book', box: { x: 0.3, y: 0.4, w: 0.05, h: 0.2 } };
    const { live } = list(cup, near);
    expect(findTarget(from, { x: 0.5, y: 0 }, live, 1.78, live[0])!.target.label).toBe('cup');
  });
  it('forgets a destroyed object until it moves or is restored', () => {
    const l = list(cup);
    l.destroy(l.live[0]);
    l.merge([cup]);
    expect(l.live).toHaveLength(0);
    l.merge([{ label: 'cup', box: { ...cup.box, x: 0.6 } }]);
    expect(l.live).toHaveLength(1);
    l.restore();
    l.merge([cup]);
    expect(l.live).toHaveLength(2);
  });
  it('bursts only after steady laser, and cools down otherwise', async () => {
    const [target] = list(cup).live;
    const d = new Destruction(async () => null);
    const beam = (s: number, power: number) => { for (let i = 0; i < Math.round(s / DT); i++) { const b = d.update(DT, target, power); if (b) return b; } return null; };
    beam(DT, 0);
    await Promise.resolve(); await Promise.resolve();
    expect(beam(3, 0)).toBeNull();
    expect(beam(0.8, 1)).toBeNull();
    beam(1, 0);
    expect(beam(0.8, 1)).toBeNull();
    expect(beam(0.5, 1)?.target).toBe(target);
  });
  it('fills a hole from its surroundings', () => {
    const [w, h] = [40, 30];
    const rgba = new Uint8ClampedArray(w * h * 4).fill(100);
    const data = new Uint8Array(w * h);
    for (let y = 10; y < 20; y++) for (let x = 12; x < 25; x++) { data[y * w + x] = 255; rgba.fill(255, (y * w + x) * 4, (y * w + x) * 4 + 3); }
    const out = inpaint(rgba, { width: w, height: h, data });
    expect(Math.abs(out[(15 * w + 18) * 4] - 100)).toBeLessThan(3);
    expect(grow({ width: w, height: h, data }, 2).data.filter(Boolean)).toHaveLength(14 * 17);
  });
});

describe('focus', () => {
  // Measured from the tracker
  const rest = { brow: 0.116, gap: 0.36, blink: 0.02, turn: 0 };
  const after = (e: Partial<typeof rest>) => {
    const m = new FocusMeter();
    for (let i = 0; i < 60; i++) m.update(rest, DT);
    for (let i = 0; i < 15; i++) m.update({ ...rest, ...e }, DT);
    return m.level;
  };
  it('reads a glare as focus', () => expect(after({ brow: 0.094, gap: 0.295, blink: 0.08 })).toBeGreaterThan(0.7));
  it('keeps the aim level through a glare, then still follows the eyes', () => {
    const c = new GlareCorrection();
    for (let i = 0; i < 30; i++) c.apply(-0.1, 0, 0, DT);
    let shift = 0;
    for (let i = 1; i < 76; i++) shift = c.apply(0.17, 1, i / 75, DT);
    expect(0.17 - shift).toBeCloseTo(-0.1, 1);
    expect(0.4 - c.apply(0.4, 1, 1, DT)).toBeCloseTo(0.13, 1);
  });
  it('ignores other faces', () => {
    expect(after({ brow: 0.165, gap: 0.06, blink: 0.65 })).toBeLessThan(0.05); // shut
    expect(after({ brow: 0.145, gap: 0.16, blink: 0.35 })).toBeLessThan(0.05); // opening
    expect(after({})).toBeLessThan(0.05);
    expect(after({ brow: 0.13, gap: 0.285, blink: 0.14 })).toBeLessThan(0.1); // half-shut lids
    expect(after({ brow: 0.14, gap: 0.29, blink: 0.1 })).toBeLessThan(0.1); // looking down
    expect(after({ brow: 0.12, gap: 0.335, blink: 0.05 })).toBeLessThan(0.1); // smile
    expect(after({ brow: 0.105, gap: 0.43, blink: 0 })).toBeLessThan(0.1); // wide eyes
  });
});

describe('gaze', () => {
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const landmarks = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  landmarks[468] = { x: 0.4, y: 0.4, z: 0 };
  landmarks[473] = { x: 0.6, y: 0.4, z: 0 };
  const read = (blend: Record<string, number>, matrix = identity) => new FaceReader().read({ landmarks, blend, matrix }, 2);

  it('mirrors eye positions', () => {
    const f = read({});
    expect(f.eyes[0].pos.x).toBeCloseTo(1.2);
    expect(f.eyes[0].pos.y).toBeCloseTo(0.6);
    expect(f.roll).toBeCloseTo(0);
  });
  it('sends a look to the subject’s left towards screen left', () => {
    expect(read({ eyeLookOutLeft: 1, eyeLookInRight: 1 }).gaze!.x).toBeLessThan(-0.5);
    const turned = [...identity];
    turned[8] = 0.5; turned[10] = 0.866;
    expect(read({}, turned).gaze!.x).toBeCloseTo(-0.5236, 2);
  });
  it('looks up when the eyes look up', () => expect(read({ eyeLookUpLeft: 1, eyeLookUpRight: 1 }).gaze!.y).toBeGreaterThan(0.3));
  it('has no gaze while shut, but keeps one through a wink', () => {
    expect(read({ eyeBlinkLeft: 1, eyeBlinkRight: 1 }).gaze).toBeNull();
    expect(read({ eyeBlinkLeft: 1 }).gaze).not.toBeNull();
  });
  it('follows the eye facing the camera when the other is hidden', () => {
    const turned = (sin: number) => { const m = [...identity]; m[8] = sin; m[10] = Math.sqrt(1 - sin * sin); return m; };
    // Turned right: the left eye faces the camera, whatever the hidden right eye claims.
    expect(read({ eyeBlinkRight: 1 }, turned(-0.64)).eyes.map((e) => e.open)).toEqual([1, 1]);
    expect(read({ eyeBlinkLeft: 1 }, turned(-0.64)).eyes.map((e) => e.open)).toEqual([0, 0]);
    expect(read({ eyeBlinkLeft: 1 }, turned(0.64)).eyes.map((e) => e.open)).toEqual([1, 1]);
  });
  it('maps aim', () => {
    expect(project({ x: 1, y: 0.5 }, { x: 0, y: 0 })).toEqual({ x: 1, y: 0.5 });
  });
});

it('filter settles without overshoot', () => {
  const f = new OneEuro2(1.2, 2.5);
  f.next({ x: 0, y: 0 }, DT);
  let v = 0;
  for (let i = 0; i < 60; i++) { const n = f.next({ x: 1, y: 0 }, DT).x; expect(n).toBeGreaterThanOrEqual(v); v = n; }
  expect(v).toBeCloseTo(1, 1);
});
