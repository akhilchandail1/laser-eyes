import * as THREE from 'three';
import type { Vec2 } from './filter';

const MAX = 700;
const GRAVITY = -1.5;
interface Spark { x: number; y: number; vx: number; vy: number; life: number; span: number; size: number }

/** Streaks of molten debris, stretched along their velocity. */
export class Sparks {
  readonly mesh: THREE.InstancedMesh;
  private live: Spark[] = [];
  private debt = 0;
  private matrix = new THREE.Matrix4();
  private color = new THREE.Color();

  constructor() {
    const material = new THREE.MeshBasicMaterial({
      blending: THREE.AdditiveBlending, transparent: true, depthTest: false, depthWrite: false,
    });
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), material, MAX);
    this.mesh.setColorAt(0, this.color);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
  }

  emit(at: Vec2, amount: number) {
    this.debt += amount;
    for (; this.debt >= 1; this.debt--) {
      if (this.live.length >= MAX) continue;
      const angle = Math.random() * Math.PI * 2;
      const speed = 0.15 + Math.random() ** 2 * 1.3;
      const span = 0.25 + Math.random() * 0.7;
      this.live.push({
        x: at.x, y: at.y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed + 0.3,
        life: span, span, size: 0.0012 + Math.random() * 0.0018,
      });
    }
  }

  /** Throws sparks from all over an object as it bursts. */
  burst(at: Vec2, radius: number, amount: number) {
    for (let i = 0; i < amount; i++) {
      const angle = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * radius;
      this.emit({ x: at.x + Math.cos(angle) * r, y: at.y + Math.sin(angle) * r }, 1);
    }
  }

  update(dt: number) {
    this.live = this.live.filter((s) => (s.life -= dt) > 0);
    this.live.forEach((s, i) => {
      s.vy += GRAVITY * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      const speed = Math.hypot(s.vx, s.vy) || 1;
      const [ux, uy] = [s.vx / speed, s.vy / speed];
      const length = Math.max(s.size, speed * 0.028);
      this.matrix.set(
        ux * length, -uy * s.size, 0, s.x,
        uy * length, ux * s.size, 0, s.y,
        0, 0, 1, 0,
        0, 0, 0, 1,
      );
      this.mesh.setMatrixAt(i, this.matrix);
      const heat = s.life / s.span;
      this.mesh.setColorAt(i, this.color.setRGB(6 * heat, 2.6 * heat * heat, 0.8 * heat ** 3));
    });
    this.mesh.count = this.live.length;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
  }
}
