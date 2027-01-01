import { CONFIG } from './config';

/** One frame of the features that change when someone glares. */
export interface Expression {
  /** Brow-to-eyelid distance over face height. Falls when brows lower, grows when lids droop. */
  brow: number;
  /** Eyelid gap over eye width. */
  gap: number;
  blink: number;
  /** Head turn in radians, either way. */
  turn: number;
}

/** Scores a glare against your own relaxed face: about 0 relaxed, 1 a hard stare. */
export class FocusMeter {
  level = 0;
  private rest: { brow: number; gap: number } | null = null;

  /** Relearn the relaxed face from the next frame. */
  reset() { this.rest = null; this.level = 0; }

  update({ brow, gap, blink, turn }: Expression, dt: number): number {
    if (!this.rest) {
      if (blink > 0.15 || turn > CONFIG.restTurn) return 0;
      this.rest = { brow, gap };
    }
    const allowance = CONFIG.turnAllowance * Math.min(1, Math.max(0, (turn - 0.35) / 0.5));
    // Capped: lids closing all the way is a blink, not a harder stare.
    const narrowed = Math.min(0.35, 1 - gap / this.rest.gap);
    const score = (1 - brow / this.rest.brow) * CONFIG.browWeight + narrowed * CONFIG.narrowWeight - allowance;
    this.level += (Math.min(1.2, Math.max(0, score)) - this.level) * (1 - Math.exp(-dt / 0.07));

    // Keep learning only from a relaxed, open-eyed face seen from the front.
    if (this.level < CONFIG.focusOff && blink < 0.15 && turn < CONFIG.restTurn && gap > this.rest.gap * 0.88) {
      for (const [key, value] of [['brow', brow], ['gap', gap]] as const) {
        const seconds = value > this.rest[key] ? 2 : 12;
        this.rest[key] += (value - this.rest[key]) * (1 - Math.exp(-dt / seconds));
      }
    }
    return this.level;
  }
}

/** Spots a blink as a sudden jump, so a hard squint is not mistaken for one. */
export class BlinkDetector {
  private usual: number | null = null;

  /** Takes how shut the more open eye is: 0 wide open, about 1 shut. */
  update(shut: number, turn: number, dt: number): boolean {
    if (this.usual === null || shut < this.usual) this.usual = shut;
    // Lids are harder to read from the side, so only a full blink counts there.
    const side = Math.min(1, Math.max(0, (turn - 0.5) / 0.3));
    const blinking = shut - this.usual > CONFIG.blinkRise + 0.25 * side;
    this.usual += (shut - this.usual) * (1 - Math.exp(-dt / (blinking ? 3 : 0.3)));
    return blinking;
  }
}

/**
 * Narrowed lids make the tracker misjudge how high the eyes look. This measures
 * that jump while momentum builds and removes it, so a glare does not move the aim.
 */
export class GlareCorrection {
  private relaxed: number | null = null;
  private shift = 0;

  apply(eyePitch: number, focus: number, charge: number, dt: number): number {
    const ease = (seconds: number) => 1 - Math.exp(-dt / seconds);
    if (focus < CONFIG.focusOff / 2 || this.relaxed === null) {
      this.relaxed = this.relaxed === null ? eyePitch : this.relaxed + (eyePitch - this.relaxed) * ease(0.3);
    }
    if (charge === 0) this.shift -= this.shift * ease(0.1);
    else if (charge < CONFIG.glareSettles) this.shift += (eyePitch - this.relaxed - this.shift) * ease(0.06);
    return this.shift * Math.min(1, focus / 0.7); // fades as the glare relaxes
  }
}
