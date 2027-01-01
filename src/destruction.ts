import { CONFIG } from './config';
import type { Target } from './objects';
import type { Mask, RawBox } from './vision.worker';

export interface Hot { target: Target; heat: number; mask: Mask | null; maskBox: RawBox; pending: boolean; waited: number }

/** Heats whatever the beam rests on until it gives way. */
export class Destruction {
  hot: Hot | null = null;
  private outlining = false;
  private asked = false;

  constructor(private outline: (target: Target) => Promise<Mask | null>) {}

  /** Returns the object that just gave way, if any. */
  update(dt: number, target: Target | null, power: number): Hot | null {
    if (target && target !== this.hot?.target) {
      this.hot = { target, heat: 0, mask: null, maskBox: { ...target.box }, pending: true, waited: 0 };
      this.asked = false;
    }
    const hot = this.hot;
    if (!hot) return null;
    // One outline at a time, so sweeping across a room does not queue up work.
    if (!this.asked && !this.outlining) {
      this.asked = this.outlining = true;
      hot.maskBox = { ...hot.target.box };
      const finish = (mask: Mask | null) => { hot.mask = mask; hot.pending = this.outlining = false; };
      this.outline(hot.target).then(finish, () => finish(null));
    }
    const hit = target === hot.target && power > 0.5;
    hot.heat = Math.max(0, Math.min(1, hot.heat + (hit ? dt / CONFIG.burnTime : -dt / CONFIG.coolTime)));
    if (hit && hot.heat >= 1) {
      hot.waited += dt;
      if (!hot.pending || hot.waited > 2) {
        this.hot = null;
        return hot;
      }
    }
    if (!target && hot.heat === 0) this.hot = null;
    return null;
  }
}

/** The outline moved to where the object is now, or a box if there is none. */
export function settleMask({ mask, maskBox, target: { box } }: Hot, width: number, height: number): Mask {
  const data = new Uint8Array(width * height);
  const [cx, cy] = [box.x + box.w / 2, box.y + box.h / 2];
  const dx = Math.round((cx - maskBox.x - maskBox.w / 2) * width);
  const dy = Math.round((cy - maskBox.y - maskBox.h / 2) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (mask) {
        const sx = Math.round((x - dx) * mask.width / width), sy = Math.round((y - dy) * mask.height / height);
        if (sx >= 0 && sy >= 0 && sx < mask.width && sy < mask.height) data[y * width + x] = mask.data[sy * mask.width + sx];
      } else {
        const u = Math.abs(x / width - cx) / (box.w / 2), v = Math.abs(y / height - cy) / (box.h / 2);
        data[y * width + x] = u ** 12 + v ** 12 < 1 ? 255 : 0;
      }
    }
  }
  return { width, height, data };
}

/** Grows a mask by `r` pixels so no rim of the object survives. */
export function grow({ width, height, data }: Mask, r: number): Mask {
  const pass = (from: Uint8Array, step: number, along: (k: number) => number, size: number) => {
    const to = new Uint8Array(from.length);
    for (let k = 0; k < from.length; k++) {
      const at = along(k);
      for (let d = -Math.min(r, at); d <= Math.min(r, size - 1 - at); d++) to[k] = Math.max(to[k], from[k + d * step]);
    }
    return to;
  };
  const wide = pass(data, 1, (k) => k % width, width);
  return { width, height, data: pass(wide, width, (k) => Math.floor(k / width), height) };
}

/** Fills masked pixels from their surroundings: average down to one pixel, then blend back up. */
export function inpaint(rgba: Uint8ClampedArray, hole: Mask): Uint8ClampedArray {
  interface Level { w: number; h: number; c: Float32Array; a: Float32Array }
  const first: Level = { w: hole.width, h: hole.height, c: new Float32Array(hole.data.length * 3), a: new Float32Array(hole.data.length) };
  for (let k = 0; k < first.a.length; k++) {
    first.a[k] = hole.data[k] > 40 ? 0 : 1;
    for (let i = 0; i < 3; i++) first.c[k * 3 + i] = rgba[k * 4 + i] * first.a[k];
  }
  const levels = [first];
  for (let l = first; l.w > 1 || l.h > 1;) {
    const n: Level = { w: Math.ceil(l.w / 2), h: Math.ceil(l.h / 2), c: new Float32Array(0), a: new Float32Array(0) };
    n.c = new Float32Array(n.w * n.h * 3);
    n.a = new Float32Array(n.w * n.h);
    for (let y = 0; y < l.h; y++) for (let x = 0; x < l.w; x++) {
      const k = y * l.w + x, m = (y >> 1) * n.w + (x >> 1);
      n.a[m] += l.a[k];
      for (let i = 0; i < 3; i++) n.c[m * 3 + i] += l.c[k * 3 + i];
    }
    for (let m = 0; m < n.a.length; m++) {
      if (n.a[m] > 1) { for (let i = 0; i < 3; i++) n.c[m * 3 + i] /= n.a[m]; n.a[m] = 1; }
    }
    levels.push(n);
    l = n;
  }
  for (let i = levels.length - 2; i >= 0; i--) {
    const [l, n] = [levels[i], levels[i + 1]];
    for (let y = 0; y < l.h; y++) for (let x = 0; x < l.w; x++) {
      const k = y * l.w + x, need = 1 - l.a[k];
      if (need <= 0) continue;
      const fx = Math.max(0, Math.min(n.w - 1, x / 2 - 0.25)), fy = Math.max(0, Math.min(n.h - 1, y / 2 - 0.25));
      const [x0, y0] = [Math.floor(fx), Math.floor(fy)], [x1, y1] = [Math.min(n.w - 1, x0 + 1), Math.min(n.h - 1, y0 + 1)];
      const [tx, ty] = [fx - x0, fy - y0];
      for (let c = 0; c < 3; c++) {
        const at = (px: number, py: number) => n.c[(py * n.w + px) * 3 + c];
        const up = (at(x0, y0) * (1 - tx) + at(x1, y0) * tx) * (1 - ty) + (at(x0, y1) * (1 - tx) + at(x1, y1) * tx) * ty;
        l.c[k * 3 + c] += up * need;
      }
      l.a[k] = 1;
    }
  }
  const out = new Uint8ClampedArray(rgba.length);
  for (let k = 0; k < first.a.length; k++) {
    for (let i = 0; i < 3; i++) out[k * 4 + i] = first.c[k * 3 + i];
    out[k * 4 + 3] = 255;
  }
  return out;
}
