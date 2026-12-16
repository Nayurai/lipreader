import { FaceLandmarker, FilesetResolver, type FaceLandmarkerResult } from '@mediapipe/tasks-vision';
import type { Landmark } from './mouth';

// Lokal ausgeliefert (scripts/prepare-assets.mjs) – kein CDN, keine Drittanbieter-Requests.
const BASE = import.meta.env.BASE_URL;
const WASM_PATH = `${BASE}mediapipe/wasm`;
const MODEL_PATH = `${BASE}models/face_landmarker.task`;

export async function createLandmarker(): Promise<FaceLandmarker> {
  const fileset = await FilesetResolver.forVisionTasks(WASM_PATH);
  const options = (delegate: 'GPU' | 'CPU') => ({
    baseOptions: { modelAssetPath: MODEL_PATH, delegate },
    runningMode: 'VIDEO' as const,
    numFaces: 3,
    minFaceDetectionConfidence: 0.5,
    minFacePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  try {
    return await FaceLandmarker.createFromOptions(fileset, options('GPU'));
  } catch {
    return FaceLandmarker.createFromOptions(fileset, options('CPU'));
  }
}

export interface Face {
  landmarks: Landmark[];
  box: { x: number; y: number; w: number; h: number }; // normiert 0…1
  count: number; // Anzahl erkannter Gesichter
}

/** Bei mehreren Gesichtern zählt nur das größte. */
export function largestFace(result: FaceLandmarkerResult): Face | null {
  const faces = result.faceLandmarks;
  if (!faces || faces.length === 0) return null;
  let best: Face | null = null;
  let bestArea = -1;
  for (const lm of faces) {
    let minX = 1, minY = 1, maxX = 0, maxY = 0;
    for (const p of lm) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const area = (maxX - minX) * (maxY - minY);
    if (area > bestArea) {
      bestArea = area;
      best = { landmarks: lm, box: { x: minX, y: minY, w: maxX - minX, h: maxY - minY }, count: faces.length };
    }
  }
  return best;
}
