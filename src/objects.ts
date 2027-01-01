import { CONFIG } from './config';
import type { Vec2 } from './filter';
import type { Found, Mask, RawBox, Reply, Request } from './vision.worker';

export interface Target { id: number; label: string; box: RawBox; age: number }

const overlap = (a: RawBox, b: RawBox) => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  const both = w > 0 && h > 0 ? w * h : 0;
  return both / (a.w * a.h + b.w * b.h - both);
};

/** Keeps detections steady between scans and forgets what has been destroyed. */
export class TargetList {
  live: Target[] = [];
  private gone: RawBox[] = [];
  private nextId = 1;

  merge(found: Found[]) {
    // The camera still sees a destroyed object. It counts again once it moves elsewhere.
    for (const { label, box } of found) {
      if (box.w * box.h > CONFIG.objectMaxArea || this.gone.some((g) => overlap(g, box) > 0.5)) continue;
      const known = this.live.find((t) => overlap(t.box, box) > 0.3);
      if (known) Object.assign(known, { label, box, age: 0 });
      else this.live.push({ id: this.nextId++, label, box, age: 0 });
    }
  }
  tick(dt: number) { this.live = this.live.filter((t) => (t.age += dt) < CONFIG.objectMemory); }
  destroy(target: Target) {
    this.gone.push({ ...target.box });
    this.live = this.live.filter((t) => t !== target);
  }
  restore() { this.gone = []; }
}

/** First object along the beam's direction, and the beam bent just enough to land on it. */
export function findTarget(from: Vec2, aim: Vec2, targets: Target[], aspect: number, current?: Target | null) {
  const size = Math.hypot(aim.x, aim.y);
  if (size < CONFIG.objectMinAim) return null;
  const dir = { x: aim.x / size, y: aim.y / size };
  let best: { target: Target; beam: Vec2; distance: number } | null = null;
  for (const target of targets) {
    const { x, y, w, h } = target.box;
    const inside = from.x > (1 - x - w) * aspect && from.x < (1 - x) * aspect && from.y > 1 - y - h && from.y < 1 - y;
    if (inside) continue; // surrounds your head, such as your chair
    const pad = target === current ? 0.07 : 0.025; // stay locked through small wobbles
    const [x0, x1] = [(1 - x - w) * aspect - pad, (1 - x) * aspect + pad];
    const [y0, y1] = [1 - y - h - pad, 1 - y + pad];
    const span = (o: number, d: number, lo: number, hi: number) =>
      Math.abs(d) < 1e-6 ? (o > lo && o < hi ? [-Infinity, Infinity] : [1, 0]) : [(lo - o) / d, (hi - o) / d].sort((a, b) => a - b);
    const [sx, sy] = [span(from.x, dir.x, x0, x1), span(from.y, dir.y, y0, y1)];
    const [enter, leave] = [Math.max(sx[0], sy[0]), Math.min(sx[1], sy[1])];
    if (leave <= Math.max(enter, 0)) continue;
    const middle = ((x0 + x1) / 2 - from.x) * dir.x + ((y0 + y1) / 2 - from.y) * dir.y;
    const quarter = (leave - Math.max(enter, 0)) / 4;
    const distance = Math.min(leave - quarter, Math.max(Math.max(enter, 0) + quarter, middle));
    const within = (v: number, lo: number, hi: number) => Math.min(hi - (hi - lo) * 0.2, Math.max(lo + (hi - lo) * 0.2, v));
    const beam = {
      x: within(from.x + dir.x * distance, x0 + pad, x1 - pad) - from.x,
      y: within(from.y + dir.y * distance, y0 + pad, y1 - pad) - from.y,
    };
    if (target === current) return { target, beam, distance };
    if (!best || distance < best.distance) best = { target, beam, distance };
  }
  return best;
}

/** Finds and outlines objects on a worker, so the picture never stutters. */
export class ObjectScout {
  readonly list = new TargetList();
  private worker = new Worker(new URL('./vision.worker.ts', import.meta.url), { type: 'module' });
  private ready = false;
  private busy = false;
  private wait = 0;
  private outlines = new Map<number, (mask: Mask | null) => void>();

  constructor(private video: HTMLVideoElement) {
    this.worker.addEventListener('message', ({ data }: MessageEvent<Reply>) => {
      if (data.type === 'ready') this.ready = true;
      else if (data.type === 'objects') { this.busy = false; this.list.merge(data.objects); }
      else { this.outlines.get(data.id)?.(data.mask); this.outlines.delete(data.id); }
    });
    this.worker.addEventListener('error', (e) => console.warn('Object detection unavailable', e.message));
    this.post({ type: 'load', models: new URL(`${import.meta.env.BASE_URL}models/`, location.href).href });
  }

  update(dt: number) {
    // While outlining, scans queue behind it and boxes go stale for a moment.
    this.list.tick(this.outlines.size ? 0 : dt);
    this.wait -= dt;
    if (!this.ready || this.busy || this.outlines.size || this.wait > 0) return;
    this.busy = true;
    this.wait = CONFIG.objectScan;
    this.grab().then((image) => this.post({ type: 'detect', image }, [image]), () => { this.busy = false; });
  }

  async outline({ id, box }: Target): Promise<Mask | null> {
    const image = await this.grab();
    return new Promise((done) => {
      this.outlines.set(id, done);
      this.post({ type: 'segment', image, id, box: { ...box } }, [image]);
    });
  }

  private grab = () => createImageBitmap(this.video, { resizeWidth: 640, resizeHeight: Math.round(640 * this.video.videoHeight / this.video.videoWidth) });
  private post(request: Request, transfer: Transferable[] = []) { this.worker.postMessage(request, transfer); }
}
