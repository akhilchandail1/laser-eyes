# Laser Eyes - Become homelander

Glare at your webcam and fire lasers from your eyes. Aim them at a cup, a chair or the TV and it cracks, glows and explodes.

Runs in the browser, in real time, using MediaPipe for face and object tracking and Three.js for the effects. Video is processed on your own computer and is not uploaded.

## Run it

Needs a webcam and Node.js 22.12 or newer. Built and tested in Chrome.

```bash
npm install
npm run dev
```

Open http://localhost:5173 and click **Turn on camera**.

## How to use it

1. Relax your face for a moment so it can learn your normal expression.
2. Lower your brows and narrow your eyes. Hold it for 2.5 seconds without blinking.
3. Turn your head and eyes to aim. Hold the beams on an object for about a second to destroy it.

Blinking or relaxing stops the lasers, and the build-up starts again.

| Key | Action |
| --- | --- |
| Space | Hold to fire without glaring |
| R | Bring destroyed objects back |
| C | Recentre and relearn your relaxed face |
| M | Mute |
| F | Fullscreen |
| H | Show or hide hints |
| D | Show tracking details and detected objects |

## Good to know

- It recognises common objects such as bottles, cups, books, phones, laptops, TVs, chairs and plants. People and animals are never targeted.
- Keep the camera and the object still. A destroyed object reappears if it moves.
- The gap left behind is an estimate of the background, so plain walls look best.
- So far it has been tested with an animated 3D head in front of room photos. Real faces and lighting may need some tuning.

## Tuning

Most settings are in [`src/config.ts`](src/config.ts). The most useful ones:

| Setting | What it does |
| --- | --- |
| `chargeTime` | Seconds of focus before firing |
| `focusOn` | How strong the glare must be; lower is easier |
| `burnTime` | Seconds of laser before an object explodes |
| `objectScore` | Detection confidence; lower finds more, with more mistakes |

## How it works

| File | Role |
| --- | --- |
| `src/tracker.ts`, `src/gaze.ts` | Face landmarks, eyelids and gaze direction |
| `src/focus.ts`, `src/trigger.ts` | Glare and blink detection, build-up and firing |
| `src/vision.worker.ts`, `src/objects.ts` | Object detection and outlines in a web worker, and target choice |
| `src/destruction.ts`, `src/debris.ts` | Heating, shattering and filling the gap |
| `src/renderer.ts`, `src/shaders.ts`, `src/sparks.ts` | Beams, glow, explosions and sparks |
| `src/audio.ts` | Generated sound effects and an original score |

## Test and build

```bash
npm test
npm run build
```

## Credits

Built with [MediaPipe](https://ai.google.dev/edge/mediapipe/solutions/guide) and [Three.js](https://threejs.org). The model files in `public/models` are Google's MediaPipe models. An unofficial fan project inspired by superhero laser vision.
