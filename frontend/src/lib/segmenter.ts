// Visuelle Sprachaktivität: Mund bewegt sich → Segment starten, 1 s Stillstand → beenden.
// Gleiche Parameter wie backend/app/activity.py (dort offline für den Datei-Modus).

export const FPS = 25;
const EMA_ALPHA = 0.35;
const START_FRAMES = 3;
const END_STILL_FRAMES = FPS; // 1 s Stillstand
const PRE_ROLL = 8;
const POST_ROLL = 6;
const MIN_ACTIVE = 8;
const MAX_LEN = 12 * FPS;
const MIN_SPLIT = 6 * FPS;
const MAX_FACE_GAP = 12;

export function baseThreshold(sensitivity: number): number {
  const s = Math.min(10, Math.max(1, sensitivity));
  return 0.03 * 1.25 ** (5 - s);
}

export interface Segment<T> {
  frames: T[];
  startedAt: Date;
  manual: boolean;
}

export interface TickInfo {
  motion: number; // geglättete Bewegungsenergie
  threshold: number; // aktuelle Startschwelle
  recording: boolean;
}

type Listener<T> = {
  onStart(manual: boolean): void;
  onSegment(segment: Segment<T>): void;
  onDiscard(): void;
};

interface Frame<T> {
  sample: T;
  motion: number;
  at: number; // Date.now()
}

/** T: was je Frame gesammelt wird (Mund- und/oder Gesichtsausschnitt). */
export class SpeechSegmenter<T> {
  auto = true;
  sensitivity = 5;

  private prevFeatures: Float32Array | null = null;
  private ema = 0;
  private noise = baseThreshold(5) / 4;
  private above = 0;
  private preRoll: Frame<T>[] = [];
  private lastSample: T | null = null;

  private recording = false;
  private manual = false;
  private frames: Frame<T>[] = [];
  private lastMotionIdx = 0;
  private activeCount = 0;
  private still = 0;
  private gap = 0;

  constructor(private readonly listener: Listener<T>) {}

  get isRecording(): boolean {
    return this.recording;
  }

  get isManual(): boolean {
    return this.recording && this.manual;
  }

  startManual(): void {
    if (this.recording) this.finish(true);
    this.begin(true, []);
  }

  /** Beendet ein laufendes Segment (manuell oder automatisch) und schickt es ab. */
  stop(): void {
    if (this.recording) this.finish(true);
  }

  /** Verwirft alles, z. B. wenn die Kamera aus geht oder der Tab in den Hintergrund wechselt. */
  reset(): void {
    if (this.recording) this.listener.onDiscard();
    this.recording = false;
    this.frames = [];
    this.preRoll = [];
    this.prevFeatures = null;
    this.ema = 0;
    this.above = 0;
    this.lastSample = null;
  }

  /** Ein Frame im 25-fps-Raster. sample/features sind null, wenn kein Gesicht erkannt wurde. */
  push(sample: T | null, features: Float32Array | null): TickInfo {
    const baseOn = baseThreshold(this.sensitivity);
    const on = Math.max(baseOn, this.noise * 2.5);
    const off = on * 0.55;

    let raw = 0;
    if (features && this.prevFeatures) {
      for (let i = 0; i < features.length; i++) raw += Math.abs(features[i] - this.prevFeatures[i]);
    }
    if (features) {
      this.ema = EMA_ALPHA * raw + (1 - EMA_ALPHA) * this.ema;
    } else {
      this.ema = 0;
    }
    this.prevFeatures = features;
    const motion = this.ema;

    if (sample) this.lastSample = sample;
    const frameSample = sample ?? this.lastSample;

    if (!this.recording) {
      if (features) this.noise = Math.min(0.97 * this.noise + 0.03 * motion, baseOn);
      if (frameSample) {
        this.preRoll.push({ sample: frameSample, motion, at: Date.now() });
        if (this.preRoll.length > PRE_ROLL + START_FRAMES) this.preRoll.shift();
      }
      this.above = features && motion > on ? this.above + 1 : 0;
      if (this.auto && this.above >= START_FRAMES) {
        this.begin(false, this.preRoll);
      }
      return { motion, threshold: on, recording: this.recording };
    }

    // --- Segment läuft
    if (!sample || !frameSample) {
      this.gap++;
      if (this.gap > MAX_FACE_GAP) {
        this.finish(false);
        return { motion, threshold: on, recording: false };
      }
      // kurze Aussetzer: letztes Bild wiederholen, damit das 25-fps-Timing stimmt
      if (frameSample) this.frames.push({ sample: frameSample, motion: 0, at: Date.now() });
    } else {
      this.gap = 0;
      this.frames.push({ sample, motion, at: Date.now() });
      if (motion > off) {
        this.still = 0;
        this.lastMotionIdx = this.frames.length - 1;
        this.activeCount++;
      } else {
        this.still++;
      }
    }

    if (!this.manual && this.still >= END_STILL_FRAMES) {
      this.finish(false);
    } else if (this.frames.length >= MAX_LEN) {
      this.splitLong();
    }
    return { motion, threshold: on, recording: this.recording };
  }

  private begin(manual: boolean, preRoll: Frame<T>[]): void {
    this.recording = true;
    this.manual = manual;
    this.frames = preRoll.slice();
    this.preRoll = [];
    this.lastMotionIdx = this.frames.length - 1;
    this.activeCount = manual ? MIN_ACTIVE : this.above;
    this.still = 0;
    this.gap = 0;
    this.above = 0;
    this.listener.onStart(manual);
  }

  private finish(explicit: boolean): void {
    const keepAll = this.manual || explicit;
    const end = keepAll ? this.frames.length : Math.min(this.frames.length, this.lastMotionIdx + 1 + POST_ROLL);
    const frames = this.frames.slice(0, end);
    const valid = keepAll ? frames.length >= START_FRAMES : this.activeCount >= MIN_ACTIVE;
    const manual = this.manual;
    this.recording = false;
    this.manual = false;
    this.frames = [];
    this.still = 0;
    if (valid && frames.length > 0) {
      this.listener.onSegment({ frames: frames.map((f) => f.sample), startedAt: new Date(frames[0].at), manual });
    } else {
      this.listener.onDiscard();
    }
  }

  /** Zu lang: an der ruhigsten Stelle zwischen 6 und 12 s teilen und nahtlos weiterlesen. */
  private splitLong(): void {
    let cut = MIN_SPLIT;
    for (let i = MIN_SPLIT; i < this.frames.length; i++) {
      if (this.frames[i].motion < this.frames[cut].motion) cut = i;
    }
    const head = this.frames.slice(0, cut);
    const tail = this.frames.slice(cut);
    this.listener.onSegment({ frames: head.map((f) => f.sample), startedAt: new Date(head[0].at), manual: this.manual });
    this.frames = tail;
    this.lastMotionIdx = Math.max(0, this.lastMotionIdx - cut);
    this.activeCount = MIN_ACTIVE;
    this.listener.onStart(this.manual);
  }
}
