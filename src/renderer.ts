import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { Debris } from './debris';
import type { Hot } from './destruction';
import type { Vec2 } from './filter';
import { BURN_FRAGMENT, COMPOSITE_FRAGMENT, FX_FRAGMENT, VERTEX } from './shaders';
import { Sparks } from './sparks';

export interface Look {
  eyes: [Vec2, Vec2];
  hits: [Vec2, Vec2];
  beam: [number, number];
  glow: [number, number];
  radius: number;
  roll: number;
  reach: number;
  front: number;
  flash: number;
  shake: number;
  hot: Hot | null;
}

const pair = () => [new THREE.Vector2(), new THREE.Vector2()];

export class LaserRenderer {
  readonly aspect: number;
  private gl: THREE.WebGLRenderer;
  private video: THREE.Texture;
  private composer: EffectComposer;
  private sparks = new Sparks();
  private debris: Debris;
  private scorch = 0;
  private burn: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private lastHits: [Vec2, Vec2] | null = null;
  private smoke = 0;
  private time = 0;
  private quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  private quadScene = new THREE.Scene();
  private camera: THREE.OrthographicCamera;
  private shared: Record<string, THREE.IUniform>;
  private fx: THREE.ShaderMaterial;
  private burner: THREE.ShaderMaterial;
  private final: THREE.ShaderMaterial;

  constructor(canvas: HTMLCanvasElement, source: HTMLVideoElement) {
    const [w, h] = [source.videoWidth, source.videoHeight];
    this.aspect = w / h;
    this.gl = new THREE.WebGLRenderer({ canvas, powerPreference: 'high-performance' });
    this.gl.setSize(w, h, false);

    // A plain texture, uploaded only after tracking, so beams match the frame shown.
    this.video = new THREE.Texture(source);
    this.video.colorSpace = THREE.SRGBColorSpace;
    this.video.generateMipmaps = false;
    this.video.minFilter = THREE.LinearFilter;

    this.debris = new Debris(source, this.aspect);

    const target = () => new THREE.WebGLRenderTarget(w >> 1, h >> 1, { type: THREE.HalfFloatType, depthBuffer: false });
    this.burn = [target(), target()];

    this.shared = {
      uAspect: { value: this.aspect }, uTime: { value: 0 }, uEye: { value: pair() }, uHit: { value: pair() },
      uBeam: { value: [0, 0] }, uGlow: { value: [0, 0] }, uRadius: { value: 0.01 }, uReach: { value: 0 },
      uFront: { value: 0 }, uImpact: { value: 0 }, uFlash: { value: 0 }, uBurn: { value: null },
      uMask: { value: this.debris.mask }, uHeat: { value: 0 }, uBlast: { value: new THREE.Vector3(0, 0, 99) },
    };
    const material = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) =>
      new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader, uniforms, depthTest: false, depthWrite: false });
    this.fx = material(FX_FRAGMENT, { ...this.shared, uRoll: { value: 0 } });
    this.burner = material(BURN_FRAGMENT, {
      uPrev: { value: null }, uFrom: { value: pair() }, uTo: { value: pair() }, uStamp: { value: [0, 0] },
      uAspect: this.shared.uAspect, uRadius: this.shared.uRadius, uDt: { value: 0 },
      uMask: this.shared.uMask, uScorch: { value: 0 },
    });
    this.final = material(COMPOSITE_FRAGMENT, {
      ...this.shared, uVideo: { value: this.video }, uFx: { value: null },
      uShake: { value: new THREE.Vector2() }, uSmoke: { value: 0 },
      uFill: { value: this.debris.fill }, uSnap: { value: this.debris.snap },
      uShards: { value: this.debris.target.texture }, uShattering: { value: 0 },
    });

    this.camera = new THREE.OrthographicCamera(0, this.aspect, 1, 0, -1, 1);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);

    const fxScene = new THREE.Scene();
    const background = new THREE.Mesh(this.quad.geometry, this.fx);
    background.frustumCulled = false;
    background.renderOrder = -1;
    fxScene.add(background, this.sparks.mesh);
    this.composer = new EffectComposer(this.gl);
    this.composer.renderToScreen = false;
    this.composer.addPass(new RenderPass(fxScene, this.camera));
    this.composer.addPass(new UnrealBloomPass(new THREE.Vector2(w, h), 0.38, 0.65, 0.8));
  }

  /** Call right after a video frame has been tracked. */
  uploadFrame() { this.video.needsUpdate = true; }

  explode(hot: Hot) {
    const at = this.debris.explode(hot);
    this.shared.uBlast.value.set(at.x, at.y, 0);
    this.sparks.burst(at, Math.min(hot.target.box.w * this.aspect, hot.target.box.h) / 2, 170);
    this.scorch = 1;
  }

  /** Brings every destroyed object back. */
  restore() { this.debris.restore(); }

  render(dt: number, look: Look) {
    const u = this.shared;
    const power = Math.max(...look.beam);
    u.uTime.value = this.time = (this.time + dt) % 600;
    for (const i of [0, 1]) {
      u.uEye.value[i].copy(look.eyes[i]);
      u.uHit.value[i].copy(look.hits[i]);
    }
    u.uBeam.value = look.beam;
    u.uGlow.value = look.glow;
    u.uRadius.value = look.radius;
    u.uReach.value = look.reach;
    u.uFront.value = look.front;
    u.uFlash.value = look.flash;
    u.uBlast.value.z += dt;
    this.debris.showHot(look.hot);
    u.uHeat.value = look.hot?.mask ? look.hot.heat : 0;
    this.fx.uniforms.uRoll.value = look.roll;

    const landed = look.reach > 0.98 ? 1 - look.front : 0;
    u.uImpact.value = landed;
    this.updateBurn(dt, look, landed);
    look.hits.forEach((hit, i) => {
      if (this.inFrame(hit)) this.sparks.emit(hit, look.beam[i] * landed * 130 * dt);
    });
    this.sparks.update(dt);
    const smoking = power * landed;
    this.smoke += (smoking - this.smoke) * (1 - Math.exp(-dt / (smoking > this.smoke ? 0.5 : 1.1)));

    this.debris.render(dt, this.gl, this.camera);
    this.composer.render(dt);
    const f = this.final.uniforms;
    f.uFx.value = this.composer.readBuffer.texture;
    f.uSmoke.value = this.smoke;
    f.uShattering.value = this.debris.active ? 1 : 0;
    f.uShake.value.set((Math.random() - 0.5) * look.shake, (Math.random() - 0.5) * look.shake);
    this.draw(this.final, null);
  }

  private updateBurn(dt: number, look: Look, landed: number) {
    const b = this.burner.uniforms;
    b.uPrev.value = this.burn[0].texture;
    b.uDt.value = dt;
    b.uScorch.value = this.scorch;
    this.scorch = 0;
    const [l, r] = look.eyes;
    look.hits.forEach((hit, i) => {
      // No scorching your own face: it reaches about 19 iris radii from the eyes.
      const away = Math.hypot(hit.x - (l.x + r.x) / 2, hit.y - (l.y + r.y) / 2) / look.radius;
      const offFace = Math.min(1, Math.max(0, (away - 18) / 5));
      b.uFrom.value[i].copy(this.lastHits?.[i] ?? hit);
      b.uTo.value[i].copy(hit);
      b.uStamp.value[i] = look.beam[i] * landed * offFace;
    });
    this.lastHits = landed * Math.max(...look.beam) > 0.05 ? [{ ...look.hits[0] }, { ...look.hits[1] }] : null;
    this.draw(this.burner, this.burn[1]);
    this.burn.reverse();
    this.shared.uBurn.value = this.burn[0].texture;
  }

  private inFrame = (p: Vec2) => p.x > 0 && p.x < this.aspect && p.y > 0 && p.y < 1;

  private draw(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) {
    this.quad.material = material;
    this.gl.setRenderTarget(target);
    this.gl.render(this.quadScene, this.camera);
  }
}
