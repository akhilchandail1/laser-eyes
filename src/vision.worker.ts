import { InteractiveSegmenter, ObjectDetector } from '@mediapipe/tasks-vision';
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url';
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url';
import { CONFIG } from './config';

/** Normalised to the raw camera image, y down. */
export interface RawBox { x: number; y: number; w: number; h: number }
export interface Found { label: string; box: RawBox }
export interface Mask { width: number; height: number; data: Uint8Array }
export type Request =
  | { type: 'load'; models: string }
  | { type: 'detect'; image: ImageBitmap }
  | { type: 'segment'; image: ImageBitmap; id: number; box: RawBox };
export type Reply =
  | { type: 'ready' }
  | { type: 'objects'; objects: Found[] }
  | { type: 'mask'; id: number; mask: Mask | null };

const send = (reply: Reply) => postMessage(reply);
let detector: ObjectDetector;
let segmenter: Promise<InteractiveSegmenter | null> = Promise.resolve(null);

async function load(models: string) {
  const files = { wasmLoaderPath, wasmBinaryPath };
  const make = (delegate: 'GPU' | 'CPU') => ObjectDetector.createFromOptions(files, {
    baseOptions: { modelAssetPath: `${models}efficientdet_lite0.tflite`, delegate },
    runningMode: 'IMAGE', scoreThreshold: CONFIG.objectScore, maxResults: 15,
    categoryDenylist: CONFIG.spare,
  });
  const blank = new OffscreenCanvas(64, 64);
  blank.getContext('2d')!.fillRect(0, 0, 64, 64);
  // The first run compiles shaders, so get it out of the way.
  try { detector = await make('GPU'); detector.detect(blank); } catch { detector = await make('CPU'); }
  segmenter = loadSegmenter(files.wasmBinaryPath, models, blank);
  send({ type: 'ready' });
}

async function loadSegmenter(wasmBinaryPath: string, models: string, blank: OffscreenCanvas) {
  try {
    // A module only evaluates once per URL, and each task needs its own copy of the loader.
    const own = `${wasmLoaderPath}${wasmLoaderPath.includes('?') ? '&' : '?'}segmenter`;
    const made = await InteractiveSegmenter.createFromOptions({ wasmBinaryPath, wasmLoaderPath: own }, {
      baseOptions: { modelAssetPath: `${models}interactive_segmentation.task`, delegate: 'GPU' },
    });
    made.setImage(blank.getContext('2d')!.getImageData(0, 0, 64, 64));
    made.segment([{ brushMode: 1, isCompleted: true, point: [{ x: 0.5, y: 0.5 }] }]).close();
    return made;
  } catch (error) {
    console.warn('No object outlines, using boxes', error);
    return null;
  }
}

async function segment(image: ImageBitmap, { x, y, w, h }: RawBox): Promise<Mask | null> {
  const tool = await segmenter;
  if (!tool) return null;
  const canvas = new OffscreenCanvas(image.width, image.height);
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(image, 0, 0);
  tool.setImage(ctx.getImageData(0, 0, canvas.width, canvas.height));
  const point = Array.from({ length: 11 }, (_, i) => ({ x: x + w * (0.25 + i * 0.05), y: y + h * (0.25 + i * 0.05) }));
  const strokes = [{ brushMode: 1, isCompleted: true, point }];
  // A leftover graphics error fails the first call now and then; asking again clears it.
  const result = (() => { try { return tool.segment(strokes); } catch { return tool.segment(strokes); } })();
  const { width, height } = result;
  const score = result.getAsFloat32Array();
  const data = new Uint8Array(width * height);
  const pad = 0.06;
  let area = 0;
  for (let j = Math.max(0, Math.floor((y - h * pad) * height)); j < Math.min(height, (y + h * (1 + pad)) * height); j++) {
    for (let i = Math.max(0, Math.floor((x - w * pad) * width)); i < Math.min(width, (x + w * (1 + pad)) * width); i++) {
      const k = j * width + i;
      data[k] = score[k] * 255;
      if (score[k] > 0.5) area++;
    }
  }
  result.close();
  return area > 0.15 * w * h * width * height ? { width, height, data } : null;
}

addEventListener('message', async ({ data }: MessageEvent<Request>) => {
  if (data.type === 'load') return load(data.models);
  if (data.type === 'detect') {
    const { width, height } = data.image;
    let objects: Found[] = [];
    try {
      objects = detector.detect(data.image).detections.flatMap(({ boundingBox: b, categories }) => b
        ? [{ label: categories[0].categoryName, box: { x: b.originX / width, y: b.originY / height, w: b.width / width, h: b.height / height } }]
        : []);
    } catch (error) { console.warn('Detection failed', error); }
    data.image.close();
    return send({ type: 'objects', objects });
  }
  let mask: Mask | null = null;
  try { mask = await segment(data.image, data.box); } catch (error) { console.warn('Outline failed', error); }
  data.image.close();
  send({ type: 'mask', id: data.id, mask });
});
