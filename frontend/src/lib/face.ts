// Gesichtsausschnitt für MultiVSR (Deutsch / Erkennen): 96×96 RGB, platziert wie die
// Trainingsdaten. Alles oberhalb der Linie zwischen Unterlid und Nase wird grau gefüllt,
// bevor das Bild das Gerät verlässt. Gleiche Konstanten wie backend/app/mouth.py.

import { CROP, type Landmark, type Roi } from './mouth';

const FACE_SIDE = 2.34;
const FACE_DY = -0.14;
const FILL = 128;
const LOWER_LID = [145, 374, 153, 380];
const NOSE_BOTTOM = [98, 97, 2, 326, 327];
const MASK_AT = 0.35;
const MASK_MIN = 36;
const MASK_MAX = 56;
const SMOOTH_WINDOW = 7;

export interface FaceRegion {
  cx: number; // Mitte in Videopixeln
  cy: number;
  side: number; // Kantenlänge in Videopixeln
  mask: number; // graue Zeilen oben (von 96)
}

export function faceRegion(lm: Landmark[], w: number, h: number): FaceRegion {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of lm) {
    const x = p.x * w;
    const y = p.y * h;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const bs = Math.max(maxX - minX, maxY - minY) / 2;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2 + FACE_DY * bs;
  const side = FACE_SIDE * Math.max(bs, 1);
  let lid = -Infinity;
  for (const i of LOWER_LID) lid = Math.max(lid, lm[i].y * h);
  let nose = 0;
  for (const i of NOSE_BOTTOM) nose += (lm[i].y * h) / NOSE_BOTTOM.length;
  const line = lid + MASK_AT * (nose - lid);
  const mask = ((line - (cy - side / 2)) / side) * CROP;
  return { cx, cy, side, mask: Math.min(MASK_MAX, Math.max(MASK_MIN, mask)) };
}

export interface FaceCrop {
  image: ImageData; // 96×96 RGBA, obere Zeilen grau
  brightness: number; // Mittelwert des sichtbaren Teils 0…255
  roi: Roi; // gesendeter (nicht grauer) Bereich im Videobild
}

export class FaceCropper {
  private readonly canvas = new OffscreenCanvas(CROP, CROP);
  private readonly ctx = this.canvas.getContext('2d', { willReadFrequently: true, alpha: false })!;
  private history: FaceRegion[] = [];

  reset(): void {
    this.history = [];
  }

  crop(source: CanvasImageSource, lm: Landmark[], w: number, h: number): FaceCrop {
    this.history.push(faceRegion(lm, w, h));
    if (this.history.length > SMOOTH_WINDOW) this.history.shift();
    const n = this.history.length;
    const r = { cx: 0, cy: 0, side: 0, mask: 0 };
    for (const p of this.history) {
      r.cx += p.cx / n;
      r.cy += p.cy / n;
      r.side += p.side / n;
      r.mask += p.mask / n;
    }
    // Position folgt dem aktuellen Frame (wie beim Mund), Größe und Maske sind beruhigt
    const now = this.history[n - 1];
    r.cx = now.cx;
    r.cy = now.cy;

    const ctx = this.ctx;
    ctx.fillStyle = `rgb(${FILL}, ${FILL}, ${FILL})`;
    ctx.fillRect(0, 0, CROP, CROP);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, r.cx - r.side / 2, r.cy - r.side / 2, r.side, r.side, 0, 0, CROP, CROP);
    const image = ctx.getImageData(0, 0, CROP, CROP);

    const px = image.data;
    const rows = Math.round(r.mask);
    px.fill(FILL, 0, rows * CROP * 4);
    let sum = 0;
    for (let i = 0; i < px.length; i += 4) {
      px[i + 3] = 255;
      if (i >= rows * CROP * 4) sum += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    }
    const visible = Math.max(1, (CROP - rows) * CROP);
    const top = r.cy - r.side / 2 + (rows / CROP) * r.side;
    return {
      image,
      brightness: sum / visible,
      roi: { x: r.cx - r.side / 2, y: top, w: r.side, h: r.side * (1 - rows / CROP), angle: 0 },
    };
  }
}
