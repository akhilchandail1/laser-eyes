import { FaceLandmarker } from '@mediapipe/tasks-vision';
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_internal.js?url';
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_internal.wasm?url';
import type { RawFace } from './gaze';

export async function openCamera(): Promise<HTMLVideoElement> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: 'user', width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } },
  });
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  await video.play();
  // Three.js sizes textures from these attributes, which default to 0.
  video.width = video.videoWidth;
  video.height = video.videoHeight;
  return video;
}

export class Tracker {
  private constructor(private landmarker: FaceLandmarker) {}

  static async load() {
    const options = (delegate: 'GPU' | 'CPU') => ({
      baseOptions: { modelAssetPath: `${import.meta.env.BASE_URL}models/face_landmarker.task`, delegate },
      runningMode: 'VIDEO' as const,
      numFaces: 1,
      // Lenient, so side views are not dropped
      minFacePresenceConfidence: 0.3,
      minTrackingConfidence: 0.3,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    });
    const files = { wasmLoaderPath, wasmBinaryPath };
    try {
      return new Tracker(await FaceLandmarker.createFromOptions(files, options('GPU')));
    } catch (error) {
      console.warn('GPU tracking unavailable, using CPU', error);
      return new Tracker(await FaceLandmarker.createFromOptions(files, options('CPU')));
    }
  }

  detect(video: HTMLVideoElement, timeMs: number): RawFace | null {
    const result = this.landmarker.detectForVideo(video, timeMs);
    if (!result.faceLandmarks.length || !result.facialTransformationMatrixes.length) return null;
    const blend: Record<string, number> = {};
    for (const c of result.faceBlendshapes[0]?.categories ?? []) blend[c.categoryName] = c.score;
    return { landmarks: result.faceLandmarks[0], blend, matrix: result.facialTransformationMatrixes[0].data };
  }
}
