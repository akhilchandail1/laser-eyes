export interface Vec2 { x: number; y: number }

const alpha = (cutoff: number, dt: number) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));

/** One Euro filter: steady when still, responsive when moving. */
export class OneEuro2 {
  private value: Vec2 | null = null;
  private speed: Vec2 = { x: 0, y: 0 };

  constructor(private minCutoff: number, private beta: number) {}

  reset() { this.value = null; this.speed = { x: 0, y: 0 }; }

  next(p: Vec2, dt: number): Vec2 {
    if (!this.value || dt <= 0) return (this.value ??= { ...p });
    const a = alpha(1, dt);
    this.speed.x += a * ((p.x - this.value.x) / dt - this.speed.x);
    this.speed.y += a * ((p.y - this.value.y) / dt - this.speed.y);
    const k = alpha(this.minCutoff + this.beta * Math.hypot(this.speed.x, this.speed.y), dt);
    this.value = { x: this.value.x + k * (p.x - this.value.x), y: this.value.y + k * (p.y - this.value.y) };
    return this.value;
  }
}
