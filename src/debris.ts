import * as THREE from 'three';
import { CONFIG } from './config';
import { grow, inpaint, settleMask, type Hot } from './destruction';
import type { Vec2 } from './filter';
import { SHARD_FRAGMENT, SHARD_VERTEX } from './shaders';

const LIFE = 2.6;
const W = 640;

/** Shatters objects into pieces of their own image and paints over where they stood. */
export class Debris {
  /** Masks: R heated object, G object that just blew up. */
  readonly mask: THREE.DataTexture;
  /** What now shows in place of destroyed objects, alpha where it applies. */
  readonly fill: THREE.DataTexture;
  /** The view when each was destroyed. Where the live view differs, something moved and is shown. */
  readonly snap: THREE.DataTexture;
  readonly target: THREE.WebGLRenderTarget;
  private scene = new THREE.Scene();
  private bursts: { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>; age: number; image: THREE.DataTexture }[] = [];
  private canvas = document.createElement('canvas');
  private shown: Hot['mask'] = null;
  private h: number;

  constructor(private video: HTMLVideoElement, private aspect: number) {
    this.h = Math.round(W / aspect);
    this.canvas.width = W;
    this.canvas.height = this.h;
    const texture = (srgb: boolean) => {
      const t = new THREE.DataTexture(new Uint8Array(W * this.h * 4), W, this.h);
      t.magFilter = t.minFilter = THREE.LinearFilter;
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      t.needsUpdate = true;
      return t;
    };
    this.mask = texture(false);
    [this.fill, this.snap] = [texture(true), texture(true)];
    this.target = new THREE.WebGLRenderTarget(video.videoWidth, video.videoHeight, { type: THREE.HalfFloatType, depthBuffer: false });
  }

  get active() { return this.bursts.length > 0; }

  /** Uploads the outline of the heated object once it is known. */
  showHot(hot: Hot | null) {
    if (!hot?.mask || hot.mask === this.shown) return;
    this.shown = hot.mask;
    const { data } = settleMask({ ...hot, maskBox: hot.target.box }, W, this.h);
    this.writeMask(0, data);
  }

  /** Returns the centre of the blast in view coordinates. */
  explode(hot: Hot): Vec2 {
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(this.video, 0, 0, W, this.h);
    const frame = ctx.getImageData(0, 0, W, this.h).data;
    const [fill, snap] = [this.fill.image.data as Uint8Array, this.snap.image.data as Uint8Array];
    // Earlier holes stay holes, so the new one blends with them.
    const before = frame.slice();
    for (let k = 0; k < W * this.h; k++) {
      const a = fill[k * 4 + 3] / 255;
      for (let i = 0; i < 3; i++) before[k * 4 + i] += (fill[k * 4 + i] - before[k * 4 + i]) * a;
    }
    const mask = settleMask(hot, W, this.h);
    const hole = grow(mask, 5);
    const patch = inpaint(before, hole);
    for (let k = 0; k < W * this.h; k++) {
      if (hole.data[k] <= 40) continue;
      fill.set([patch[k * 4], patch[k * 4 + 1], patch[k * 4 + 2], 255], k * 4);
      snap.set([frame[k * 4], frame[k * 4 + 1], frame[k * 4 + 2], 255], k * 4);
    }
    this.fill.needsUpdate = this.snap.needsUpdate = true;
    this.writeMask(0, new Uint8Array(W * this.h));
    this.writeMask(1, hole.data);
    this.shown = null;

    // The pieces carry the object's own pixels, cut out by its outline.
    for (let k = 0; k < W * this.h; k++) before[k * 4 + 3] = mask.data[k];
    return this.shatter(hot, before);
  }

  private shatter({ target: { box } }: Hot, pixels: Uint8ClampedArray): Vec2 {
    const image = new THREE.DataTexture(new Uint8Array(pixels.buffer), W, this.h);
    image.magFilter = image.minFilter = THREE.LinearFilter;
    image.colorSpace = THREE.SRGBColorSpace;
    image.needsUpdate = true;

    const left = (1 - box.x - box.w) * this.aspect, bottom = 1 - box.y - box.h;
    const width = box.w * this.aspect, height = box.h;
    const cell = Math.sqrt((width * height) / CONFIG.shards);
    const nx = Math.max(3, Math.round(width / cell)), ny = Math.max(3, Math.round(height / cell));
    const points: Vec2[] = [];
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
      const wobble = (edge: boolean) => (edge ? 0 : (Math.random() - 0.5) * 0.75);
      points.push({
        x: left + ((i + wobble(i === 0 || i === nx)) / nx) * width,
        y: bottom + ((j + wobble(j === 0 || j === ny)) / ny) * height,
      });
    }
    const middle = { x: left + width / 2, y: bottom + height / 2 };
    const [offset, center, velocity, spin] = [[], [], [], []] as number[][];
    const piece = (corners: Vec2[]) => {
      const c = { x: (corners[0].x + corners[1].x + corners[2].x) / 3, y: (corners[0].y + corners[1].y + corners[2].y) / 3 };
      const angle = Math.atan2(c.y - middle.y, c.x - middle.x) + (Math.random() - 0.5) * 0.9;
      const speed = 0.25 + Math.random() ** 2 * 1.1;
      const v = [Math.cos(angle) * speed, Math.sin(angle) * speed + 0.35 + Math.random() * 0.3, (Math.random() - 0.3) * 1.2];
      const s = [0, 1, 2].map(() => (Math.random() - 0.5) * 16);
      for (const p of corners) {
        offset.push(p.x - c.x, p.y - c.y, 0);
        center.push(c.x, c.y);
        velocity.push(...v);
        spin.push(...s);
      }
    };
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const at = j * (nx + 1) + i;
      const [a, b, c, d] = [points[at], points[at + 1], points[at + nx + 1], points[at + nx + 2]];
      if (Math.random() < 0.5) { piece([a, b, c]); piece([b, d, c]); } else { piece([a, b, d]); piece([a, d, c]); }
    }
    const geometry = new THREE.BufferGeometry();
    const set = (name: string, data: number[], size: number) => geometry.setAttribute(name, new THREE.Float32BufferAttribute(data, size));
    set('position', offset, 3);
    set('aCenter', center, 2);
    set('aVelocity', velocity, 3);
    set('aSpin', spin, 3);
    const material = new THREE.ShaderMaterial({
      vertexShader: SHARD_VERTEX, fragmentShader: SHARD_FRAGMENT, side: THREE.DoubleSide, transparent: true, depthTest: false, depthWrite: false,
      uniforms: { uImage: { value: image }, uAge: { value: 0 }, uLife: { value: LIFE }, uAspect: { value: this.aspect } },
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    this.bursts.push({ mesh, age: 0, image });
    return middle;
  }

  render(dt: number, gl: THREE.WebGLRenderer, camera: THREE.Camera) {
    if (!this.active) return;
    this.bursts = this.bursts.filter((b) => {
      b.age += dt;
      b.mesh.material.uniforms.uAge.value = b.age;
      if (b.age < LIFE) return true;
      this.scene.remove(b.mesh);
      b.mesh.geometry.dispose();
      b.mesh.material.dispose();
      b.image.dispose();
      return false;
    });
    gl.setRenderTarget(this.target);
    const alpha = gl.getClearAlpha();
    gl.setClearAlpha(0);
    gl.clear();
    gl.render(this.scene, camera);
    gl.setClearAlpha(alpha);
  }

  restore() {
    (this.fill.image.data as Uint8Array).fill(0);
    this.fill.needsUpdate = true;
  }

  private writeMask(channel: number, data: Uint8Array) {
    const to = this.mask.image.data as Uint8Array;
    for (let k = 0; k < data.length; k++) to[k * 4 + channel] = data[k];
    this.mask.needsUpdate = true;
  }
}
