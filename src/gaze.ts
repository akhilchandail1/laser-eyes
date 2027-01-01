import { CONFIG } from './config';
import type { Vec2 } from './filter';
import type { Expression } from './focus';

export interface Eye { pos: Vec2; radius: number; open: number; shut: number; visible: number }
/** Positions use the mirrored view: x 0..aspect, y 0..1 upwards. */
export interface FaceFrame {
  /** The subject's right eye, then left. */
  eyes: [Eye, Eye];
  roll: number;
  /** Gaze angles in radians, in the mirrored view. Null while the eyes are shut. */
  gaze: Vec2 | null;
  /** Vertical look from the eyes alone, and how much of it gaze.y includes. */
  eyePitch: number;
  eyeTrust: number;
  expression: Expression;
}
export interface RawFace {
  landmarks: { x: number; y: number; z: number }[];
  blend: Record<string, number>;
  /** Column-major 4x4 head pose. Column 2 is where the face points. */
  matrix: number[];
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

const ramp = (v: number, [from, to]: number[]) => clamp((v - from) / (to - from), 0, 1);

// Per eye: iris, corners, upper/lower lid pairs, then brow/upper lid pairs
const RIGHT = { iris: 468, corners: [33, 133], lids: [[159, 145], [158, 153], [160, 144]], brows: [[52, 159], [65, 158]] };
const LEFT = { iris: 473, corners: [263, 362], lids: [[386, 374], [385, 380], [387, 373]], brows: [[282, 386], [295, 385]] };

/** Turns tracker output into eyes and gaze. Learns how wide your eyes normally open. */
export class FaceReader {
  private normalGap = 0;

  read({ landmarks, blend, matrix }: RawFace, aspect: number): FaceFrame {
    const b = (name: string) => blend[name] ?? 0;
    const at = (i: number): Vec2 => ({ x: (1 - landmarks[i].x) * aspect, y: 1 - landmarks[i].y });
    const span = (i: number, j: number) => {
      const [p, q] = [landmarks[i], landmarks[j]];
      return Math.hypot((p.x - q.x) * aspect, p.y - q.y, (p.z - q.z) * aspect);
    };
    const gapOf = ({ corners, lids }: typeof LEFT) =>
      lids.reduce((sum, [up, low]) => sum + span(up, low), 0) / lids.length / (span(corners[0], corners[1]) || 1);

    const [fx, fy, fz] = [matrix[8], matrix[9], matrix[10]];
    const headYaw = Math.atan2(fx, fz); // positive = towards the subject's left
    const turn = Math.abs(headYaw);

    const gaps = { Left: gapOf(LEFT), Right: gapOf(RIGHT) };
    if (turn < 0.35 && Math.max(b('eyeBlinkLeft'), b('eyeBlinkRight')) < 0.2) {
      const gap = (gaps.Left + gaps.Right) / 2;
      this.normalGap = this.normalGap ? this.normalGap + (gap - this.normalGap) * 0.03 : gap;
    }

    const eye = (side: 'Left' | 'Right'): Eye => {
      const { iris } = side === 'Left' ? LEFT : RIGHT;
      const pos = at(iris);
      let radius = 0;
      for (let k = 1; k <= 4; k++) {
        const p = at(iris + k);
        radius += Math.hypot(p.x - pos.x, p.y - pos.y) / 4;
      }
      const narrowed = this.normalGap ? clamp(1 - gaps[side] / this.normalGap, 0, 1) : 0;
      const shut = b(`eyeBlink${side}`) + narrowed * CONFIG.lidGapWeight - 0.25 * ramp(turn, CONFIG.profile);
      return { pos, radius, open: 1 - ramp(shut, [CONFIG.lidOpen, CONFIG.lidShut]), shut, visible: 1 };
    };
    const right = eye('Right');
    const left = eye('Left');

    // Turning left hides the left eye. A hidden eye copies the one facing the camera.
    const [near, far] = headYaw > 0 ? [right, left] : [left, right];
    far.visible = 1 - ramp(turn, CONFIG.farEyeHides);
    far.open = near.open + (far.open - near.open) * far.visible;
    far.shut = near.shut + (far.shut - near.shut) * far.visible;
    far.radius = near.radius + (far.radius - near.radius) * far.visible;

    let gaze: Vec2 | null = null;
    let eyePitch = 0;
    const trust = 1 - 0.8 * ramp(turn, CONFIG.eyesFade);
    if (Math.max(left.open, right.open) >= CONFIG.openAbove) {
      // A winking or hidden eye is ignored.
      const [l, r] = [left.open * left.visible, right.open * right.visible];
      const mix = (a: number, c: number) => (l * a + r * c) / (l + r || 1);
      const yaw = mix(b('eyeLookOutLeft') - b('eyeLookInLeft'), b('eyeLookInRight') - b('eyeLookOutRight'));
      const pitch = mix(b('eyeLookUpLeft') - b('eyeLookDownLeft'), b('eyeLookUpRight') - b('eyeLookDownRight'));
      const limit = CONFIG.maxAngle;
      eyePitch = (pitch - CONFIG.levelPitch) * CONFIG.eyePitch;
      gaze = {
        // The subject's left is image right in the raw frame, screen left once mirrored.
        x: -clamp(headYaw + yaw * CONFIG.eyeYaw * trust, -limit, limit),
        y: clamp(Math.atan2(fy, Math.hypot(fx, fz)) + eyePitch * trust, -limit, limit),
      };
    }
    const face = span(10, 152) || 1;
    const browOf = ({ brows }: typeof LEFT) => brows.reduce((sum, [i, j]) => sum + span(i, j), 0) / brows.length / face;
    const bothEyes = (l: number, r: number) => (l * left.visible + r * right.visible) / (left.visible + right.visible);
    return {
      expression: {
        brow: bothEyes(browOf(LEFT), browOf(RIGHT)),
        gap: bothEyes(gaps.Left, gaps.Right),
        blink: bothEyes(b('eyeBlinkLeft'), b('eyeBlinkRight')),
        turn,
      },
      eyes: [right, left],
      roll: Math.atan2(right.pos.y - left.pos.y, right.pos.x - left.pos.x),
      gaze,
      eyePitch,
      eyeTrust: trust,
    };
  }
}

/** Where the beams land, given the point between the eyes and a gaze angle. */
export const project = (from: Vec2, gaze: Vec2): Vec2 => ({
  x: from.x + gaze.x * CONFIG.reach,
  y: from.y + gaze.y * CONFIG.reach,
});
