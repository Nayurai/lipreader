// Mund-Ausschnitt wie in auto_avsr: Ähnlichkeitstransformation auf ein mittleres
// Gesicht (256×256), dann 96×96 px um die Mundmitte, Graustufen.
// Gleiche Konstanten und Mathematik wie backend/app/mouth.py.

export const CROP = 96;
const HALF = CROP / 2;
const ALIGNED = 256;

type Pt = [number, number];
export type StablePoints = [Pt, Pt, Pt, Pt];

// Mittelwerte aus auto_avsr/preparation/detectors/mediapipe/20words_mean_face.npy
const REFERENCE: StablePoints = [
  [102.073943, 94.272304], // rechtes Auge (Bild links)
  [156.361305, 93.578156], // linkes Auge
  [129.003738, 135.90343], // Nasenunterkante
  [129.313373, 157.822996], // Mundmitte
];

// FaceMesh-Indizes (478er Topologie) passend zu den iBUG-68-Gruppen
const RIGHT_EYE = [33, 160, 158, 133, 153, 144];
const LEFT_EYE = [362, 385, 387, 263, 373, 380];
const NOSE_BOTTOM = [98, 97, 2, 326, 327];
const MOUTH = [61, 40, 37, 0, 267, 270, 291, 321, 314, 17, 84, 91, 78, 81, 13, 311, 308, 402, 14, 178];
const FEATURE_PAIRS: Array<[number, number]> = [
  [13, 14],
  [82, 87],
  [312, 317],
  [0, 17],
  [61, 291],
];

export interface Landmark {
  x: number;
  y: number;
}

function mean(lm: Landmark[], idx: number[], w: number, h: number): Pt {
  let x = 0;
  let y = 0;
  for (const i of idx) {
    x += lm[i].x * w;
    y += lm[i].y * h;
  }
  return [x / idx.length, y / idx.length];
}

export function stablePoints(lm: Landmark[], w: number, h: number): StablePoints {
  return [mean(lm, RIGHT_EYE, w, h), mean(lm, LEFT_EYE, w, h), mean(lm, NOSE_BOTTOM, w, h), mean(lm, MOUTH, w, h)];
}

/** Lippenabstände relativ zum Augenabstand – Grundlage der Sprachaktivität. */
export function mouthFeatures(lm: Landmark[], w: number, h: number): Float32Array {
  const [re, le] = [mean(lm, RIGHT_EYE, w, h), mean(lm, LEFT_EYE, w, h)];
  const iod = Math.max(Math.hypot(re[0] - le[0], re[1] - le[1]), 1e-6);
  const out = new Float32Array(FEATURE_PAIRS.length);
  FEATURE_PAIRS.forEach(([a, b], i) => {
    out[i] = Math.hypot((lm[a].x - lm[b].x) * w, (lm[a].y - lm[b].y) * h) / iod;
  });
  return out;
}

/** Least-Squares-Ähnlichkeitstransformation src → dst: x' = a·x − b·y + tx, y' = b·x + a·y + ty */
export function similarity(src: StablePoints, dst: StablePoints) {
  let scx = 0, scy = 0, dcx = 0, dcy = 0;
  for (let i = 0; i < 4; i++) {
    scx += src[i][0] / 4;
    scy += src[i][1] / 4;
    dcx += dst[i][0] / 4;
    dcy += dst[i][1] / 4;
  }
  let num1 = 0, num2 = 0, den = 0;
  for (let i = 0; i < 4; i++) {
    const sx = src[i][0] - scx, sy = src[i][1] - scy;
    const dx = dst[i][0] - dcx, dy = dst[i][1] - dcy;
    num1 += sx * dx + sy * dy;
    num2 += sx * dy - sy * dx;
    den += sx * sx + sy * sy;
  }
  den ||= 1e-9;
  const a = num1 / den;
  const b = num2 / den;
  return { a, b, tx: dcx - (a * scx - b * scy), ty: dcy - (b * scx + a * scy) };
}

/** Position des gesendeten Ausschnitts im Videobild (für das Overlay). */
export interface Roi {
  x: number; // obere linke Ecke in Videopixeln
  y: number;
  w: number; // Breite und Höhe in Videopixeln
  h: number;
  angle: number; // Drehung in Radiant um die obere linke Ecke
}

export interface MouthCrop {
  gray: Uint8Array; // 96·96 Bytes
  brightness: number; // Mittelwert 0…255
  roi: Roi;
}

const SMOOTH_WINDOW = 7;

/**
 * Schneidet den Mund aus dem aktuellen Videobild aus (OffscreenCanvas, 96×96, Graustufen).
 * Die Punkte werden kausal über 7 Frames geglättet; die Verschiebung folgt – wie in
 * auto_avsr – immer dem aktuellen Frame, nur Drehung und Skalierung werden beruhigt.
 */
export class MouthCropper {
  private readonly canvas = new OffscreenCanvas(CROP, CROP);
  private readonly ctx = this.canvas.getContext('2d', { willReadFrequently: true, alpha: false })!;
  private history: StablePoints[] = [];

  reset(): void {
    this.history = [];
  }

  crop(source: CanvasImageSource, points: StablePoints): MouthCrop {
    this.history.push(points);
    if (this.history.length > SMOOTH_WINDOW) this.history.shift();

    const n = this.history.length;
    const smoothed = points.map((_, k) => {
      let x = 0, y = 0;
      for (const p of this.history) {
        x += p[k][0] / n;
        y += p[k][1] / n;
      }
      return [x, y] as Pt;
    }) as StablePoints;
    let shiftX = 0, shiftY = 0;
    for (let k = 0; k < 4; k++) {
      shiftX += (points[k][0] - smoothed[k][0]) / 4;
      shiftY += (points[k][1] - smoothed[k][1]) / 4;
    }
    for (const p of smoothed) {
      p[0] += shiftX;
      p[1] += shiftY;
    }

    const { a, b, tx, ty } = similarity(smoothed, REFERENCE);
    const [mx, my] = smoothed[3];
    const cx = Math.min(Math.max(a * mx - b * my + tx, HALF), ALIGNED - HALF);
    const cy = Math.min(Math.max(b * mx + a * my + ty, HALF), ALIGNED - HALF);
    const ox = cx - HALF;
    const oy = cy - HALF;

    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, CROP, CROP);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';
    ctx.setTransform(a, b, -b, a, tx - ox, ty - oy);
    ctx.drawImage(source, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    const rgba = ctx.getImageData(0, 0, CROP, CROP).data;
    const gray = new Uint8Array(CROP * CROP);
    let sum = 0;
    for (let i = 0, j = 0; j < gray.length; i += 4, j++) {
      // gleiche Gewichte wie cv2.COLOR_RGB2GRAY
      const v = (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2] + 0.5) | 0;
      gray[j] = v;
      sum += v;
    }

    // Ecke (ox, oy) des Ausschnitts zurück ins Videobild abbilden (inverse Ähnlichkeit)
    const s2 = a * a + b * b;
    const ux = ox - tx;
    const uy = oy - ty;
    const size = CROP / Math.sqrt(s2);
    const roi: Roi = {
      x: (a * ux + b * uy) / s2,
      y: (-b * ux + a * uy) / s2,
      w: size,
      h: size,
      angle: -Math.atan2(b, a),
    };
    return { gray, brightness: sum / gray.length, roi };
  }
}
