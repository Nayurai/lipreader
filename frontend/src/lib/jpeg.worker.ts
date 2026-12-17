// JPEG-Kodierung der Gesichtsausschnitte abseits des Hauptthreads.
// Im Hauptthread wartet convertToBlob auf Leerlauf (in Chrome bis zu ~1 s pro Aufruf),
// im Worker kodiert es sofort.

interface Job {
  id: number;
  frames: ImageData[];
  quality: number;
}

let canvas: OffscreenCanvas | null = null;

self.onmessage = async (ev: MessageEvent<Job>) => {
  const { id, frames, quality } = ev.data;
  try {
    const first = frames[0];
    canvas ??= new OffscreenCanvas(first.width, first.height);
    const ctx = canvas.getContext('2d')!;
    const out: Uint8Array[] = [];
    for (const img of frames) {
      ctx.putImageData(img, 0, 0);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
      out.push(new Uint8Array(await blob.arrayBuffer()));
    }
    self.postMessage({ id, jpegs: out }, { transfer: out.map((j) => j.buffer) });
  } catch (err) {
    self.postMessage({ id, error: String(err) });
  }
};
