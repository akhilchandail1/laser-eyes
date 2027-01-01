import { CONFIG } from './config';

export type State = 'idle' | 'charging' | 'firing';
export interface TriggerInput {
  /** Openness of the more open eye, or null when no face is visible. */
  open: number | null;
  blinking: boolean;
  /** How hard the person is focusing, from FocusMeter. */
  focus: number;
}

/** Unbroken focus builds momentum; full momentum fires; a blink ends it at once. */
export class Trigger {
  state: State = 'idle';
  charge = 0;
  /** False during a lapse, even while still firing. */
  focused = false;
  private lapse = 0;

  update(dt: number, { open, blinking, focus }: TriggerInput): State {
    const shut = open !== null && (blinking || open < CONFIG.closedBelow);
    this.focused = open !== null && !shut && focus > (this.focused ? CONFIG.focusOff : CONFIG.focusOn);

    if (shut) this.stop();
    else if (this.focused) {
      this.lapse = 0;
      this.charge = Math.min(1, this.charge + dt / CONFIG.chargeTime);
      this.state = this.charge >= 1 ? 'firing' : 'charging';
    } else if (this.state !== 'idle') {
      // Short lapses are tracking noise: momentum pauses.
      const grace = open !== null ? CONFIG.releaseTime
        : this.state === 'firing' ? CONFIG.lostWhileFiring : CONFIG.lostWhileCharging;
      this.lapse += dt / grace;
      if (this.lapse > 1) this.stop();
    }
    return this.state;
  }

  private stop() {
    this.state = 'idle';
    this.charge = this.lapse = 0;
  }
}
