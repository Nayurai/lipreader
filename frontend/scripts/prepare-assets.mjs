// Stellt die MediaPipe-Dateien lokal bereit, damit die Seite keine CDNs braucht:
//  - WASM-Laufzeit aus node_modules  → public/mediapipe/wasm/
//  - FaceLandmarker-Modell (3,7 MB)  → public/models/face_landmarker.task
import { copyFile, mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wasmSrc = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const wasmDst = join(root, 'public', 'mediapipe', 'wasm');
const modelDst = join(root, 'public', 'models', 'face_landmarker.task');
const MODEL_URL =
  process.env.FACE_LANDMARKER_URL ??
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

async function exists(path) {
  try {
    return (await stat(path)).size > 0;
  } catch {
    return false;
  }
}

await mkdir(wasmDst, { recursive: true });
for (const file of await readdir(wasmSrc)) {
  await copyFile(join(wasmSrc, file), join(wasmDst, file));
}
console.log(`[assets] MediaPipe-WASM → ${wasmDst}`);

if (await exists(modelDst)) {
  console.log('[assets] face_landmarker.task vorhanden');
} else {
  await mkdir(dirname(modelDst), { recursive: true });
  console.log(`[assets] lade ${MODEL_URL}`);
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error(`Download fehlgeschlagen: ${res.status} ${res.statusText}`);
  await writeFile(modelDst, Buffer.from(await res.arrayBuffer()));
  console.log(`[assets] face_landmarker.task → ${modelDst}`);
}
