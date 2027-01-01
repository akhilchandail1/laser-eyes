import { LaserAudio } from './audio';
import { Destruction } from './destruction';
import { OneEuro2, type Vec2 } from './filter';
import { BlinkDetector, FocusMeter, GlareCorrection } from './focus';
import { FaceReader, project, type FaceFrame } from './gaze';
import { findTarget, ObjectScout } from './objects';
import { LaserRenderer } from './renderer';
import { openCamera, Tracker } from './tracker';
import { Trigger, type State } from './trigger';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const intro = $('intro'), start = $<HTMLButtonElement>('start'), status = $('status');
const hint = $('hint'), debug = $<HTMLPreElement>('debug');

const HINTS: Record<State, string> = {
  idle: 'Lower your brows and narrow your eyes',
  charging: 'Keep focusing. Don’t blink',
  firing: '',
};

start.addEventListener('click', async () => {
  start.disabled = true;
  status.textContent = 'Starting…';
  try {
    const audio = new LaserAudio(); // must be created from the click
    const [video, tracker] = await Promise.all([openCamera(), Tracker.load()]);
    run(video, tracker, audio);
    intro.hidden = true;
  } catch (error) {
    console.error(error);
    status.textContent = explain(error);
    start.disabled = false;
  }
});

function explain(error: unknown) {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError') return 'Camera access is blocked. Allow it in your browser’s site settings, then try again.';
  if (name === 'NotFoundError') return 'No camera found. Connect one, then try again.';
  if (name === 'NotReadableError') return 'Another app is using the camera. Close it, then try again.';
  return 'Could not start face tracking. Reload the page to try again.';
}

const smooth = (v: number) => {
  const t = Math.min(1, Math.max(0, v));
  return t * t * (3 - 2 * t);
};

function run(video: HTMLVideoElement, tracker: Tracker, audio: LaserAudio) {
  const renderer = new LaserRenderer($<HTMLCanvasElement>('stage'), video);
  const trigger = new Trigger();
  const reader = new FaceReader();
  const meter = new FocusMeter();
  const blinks = new BlinkDetector();
  const scout = new ObjectScout(video);
  const destruction = new Destruction((target) => scout.outline(target));
  const correction = new GlareCorrection();
  const gazeFilter = new OneEuro2(1.2, 2.5);
  let face: FaceFrame | null = null;
  let rawGaze: Vec2 = { x: 0, y: 0 };
  let center: Vec2 = { x: 0, y: 0 };
  let gaze: Vec2 = { x: 0, y: 0 };
  let aim: Vec2 = { x: 0, y: 0 };
  let state: State = 'idle';
  let manual = false, wasFiring = false, hasFired = false, hintsOn = true;
  let power = 0, reach = 0, flash = 0, jolt = 0;
  let reachTo: Vec2 = { x: 0, y: 0 }, locked = 0;
  const glow: [number, number] = [0, 0];
  let lastFrame = -1, lastTracked = performance.now(), last = lastTracked, trackMs = 0;

  addEventListener('keydown', (e) => {
    if (e.code === 'Space') { manual = true; e.preventDefault(); }
    if (e.repeat) return;
    if (e.code === 'KeyC') { center = { ...rawGaze }; meter.reset(); }
    if (e.code === 'KeyR') { scout.list.restore(); renderer.restore(); }
    if (e.code === 'KeyM') audio.toggleMute();
    if (e.code === 'KeyH') hintsOn = !hintsOn;
    if (e.code === 'KeyD') debug.hidden = !debug.hidden;
    if (e.code === 'KeyF') void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen());
  });
  addEventListener('keyup', (e) => { if (e.code === 'Space') manual = false; });
  addEventListener('blur', () => { manual = false; });

  function track(now: number) {
    const dt = Math.min((now - lastTracked) / 1000, 0.1);
    lastTracked = now;
    const raw = tracker.detect(video, now);
    trackMs += (performance.now() - now - trackMs) * 0.1;
    renderer.uploadFrame();
    const seen = raw && reader.read(raw, renderer.aspect);
    if (seen) face = seen;
    const focus = seen ? meter.update(seen.expression, dt) : 0;
    state = trigger.update(dt, {
      open: seen ? Math.max(seen.eyes[0].open, seen.eyes[1].open) : null,
      blinking: seen ? blinks.update(Math.min(seen.eyes[0].shut, seen.eyes[1].shut), seen.expression.turn, dt) : false,
      focus,
    });
    if (seen?.gaze) {
      const shift = correction.apply(seen.eyePitch, focus, trigger.charge, dt);
      rawGaze = { x: seen.gaze.x, y: seen.gaze.y - shift * seen.eyeTrust };
      // Hold the aim while focus slips, so the beam cuts out where it was pointing.
      if (state !== 'firing' || trigger.focused) {
        gaze = gazeFilter.next({ x: rawGaze.x - center.x, y: rawGaze.y - center.y }, dt);
      }
    }
  }

  function frame(now: number) {
    requestAnimationFrame(frame);
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    if (video.currentTime !== lastFrame) {
      lastFrame = video.currentTime;
      track(performance.now());
    }

    const firing = face !== null && (state === 'firing' || manual);
    if (firing && !wasFiring) {
      flash = 1;
      reach = 0;
      hasFired = true;
      audio.blast();
      audio.startScore();
    }
    if (!firing && wasFiring) audio.stopScore();
    wasFiring = firing;
    power += ((firing ? 1 : 0) - power) * (1 - Math.exp(-dt / (firing ? 0.025 : 0.07)));
    if (power < 0.002) power = 0;
    if (firing) reach = Math.min(1, reach + dt / 0.09);
    flash *= Math.exp(-dt / 0.09);

    // Tracking runs at camera rate; ease between updates so the beam glides.
    const goal = project({ x: 0, y: 0 }, gaze);
    const ease = 1 - Math.exp(-dt / 0.035);
    aim = { x: aim.x + (goal.x - aim.x) * ease, y: aim.y + (goal.y - aim.y) * ease };

    const charge = state === 'charging' ? trigger.charge : 0;
    const [a, b] = face?.eyes ?? [];
    const lids: [number, number] = [a?.open ?? 0, b?.open ?? 0];
    const beam: [number, number] = manual ? [power, power] : [power * smooth(lids[0] * 5 - 0.5), power * smooth(lids[1] * 5 - 0.5)];
    for (const i of [0, 1]) {
      const heat = Math.max(firing ? 1 : 0, charge * 0.85) * (manual ? 1 : lids[i]) * (face?.eyes[i].visible ?? 1);
      glow[i] += (heat - glow[i]) * (1 - Math.exp(-dt / (heat > glow[i] ? 0.05 : 0.5)));
    }

    const origin: Vec2 = { x: 0, y: 0 };
    const from: [Vec2, Vec2] = [a?.pos ?? origin, b?.pos ?? origin];
    const mid = { x: (from[0].x + from[1].x) / 2, y: (from[0].y + from[1].y) / 2 };

    // The beam stops at the first object in its path and burns it until it bursts.
    scout.update(dt);
    const active = firing || state === 'charging';
    const found = face && active ? findTarget(mid, aim, scout.list.live, renderer.aspect, destruction.hot?.target) : null;
    const burst = destruction.update(dt, found?.target ?? null, reach > 0.98 ? Math.max(...beam) : 0);
    if (burst) {
      renderer.explode(burst);
      scout.list.destroy(burst.target);
      audio.explode();
      jolt = 1;
    }
    jolt *= Math.exp(-dt / 0.16);
    const settle = 1 - Math.exp(-dt / 0.06);
    const size = Math.hypot(aim.x, aim.y);
    const land = found?.beam ?? aim;
    reachTo = { x: reachTo.x + (land.x - reachTo.x) * settle, y: reachTo.y + (land.y - reachTo.y) * settle };
    locked += ((found ? 1 : 0) - locked) * settle;

    // Both beams share one direction. Looking at the camera, they head straight for the lens.
    const front = smooth((0.3 - size) / 0.16) * (1 - locked);
    const hit = (p: Vec2): Vec2 => ({ x: p.x + reachTo.x * (1 - front), y: p.y + reachTo.y * (1 - front) });
    renderer.render(dt, {
      eyes: from,
      hits: [hit(from[0]), hit(from[1])],
      beam, glow: [glow[0], glow[1]],
      radius: a && b ? (a.radius + b.radius) / 2 : 0.01,
      roll: face?.roll ?? 0,
      reach, flash, front,
      shake: 0.003 * Math.max(...beam) + 0.02 * flash + 0.035 * jolt,
      hot: destruction.hot,
    });
    audio.update(charge, Math.max(...beam));

    hint.textContent = HINTS[state];
    hint.hidden = !hintsOn || hasFired || !HINTS[state];
    if (!debug.hidden) {
      debug.textContent = [
        `state  ${state}  charge ${trigger.charge.toFixed(2)}`,
        `focus  ${meter.level.toFixed(2)}`,
        `open   ${lids.map((v) => v.toFixed(2)).join('  ')}`,
        `gaze   ${gaze.x.toFixed(2)}  ${gaze.y.toFixed(2)}`,
        `aim    ${aim.x.toFixed(2)}  ${aim.y.toFixed(2)}`,
        `target ${destruction.hot ? `${destruction.hot.target.label} ${Math.round(destruction.hot.heat * 100)}%` : '-'}`,
        `sees   ${scout.list.live.map((t) => t.label).join(', ') || '-'}`,
        `track  ${trackMs.toFixed(1)} ms   frame ${(dt * 1000).toFixed(1)} ms`,
      ].join('\n');
    }
  }
  requestAnimationFrame(frame);
}
