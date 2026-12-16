// Live-Modus: Kamera → FaceLandmarker → Mund-Ausschnitt (25 fps) → Segmente → WebSocket.
// Eine einzige requestAnimationFrame-Schleife treibt Erkennung, Overlay und Anzeigen.

import type { FaceLandmarker } from '@mediapipe/tasks-vision';
import { CameraError, openCamera, stopStream } from './lib/camera';
import { createLandmarker, largestFace, type Face } from './lib/landmarker';
import { CROP, MouthCropper, mouthFeatures, stablePoints } from './lib/mouth';
import { FaceOverlay } from './lib/overlay';
import { FPS, SpeechSegmenter, type Segment } from './lib/segmenter';
import { TranscribeSocket, type ModelStatus, type ServerMessage } from './lib/socket';
import type { Transcript } from './lib/transcript';
import { $ } from './ui';

type AlertCode = 'noface' | 'multiface' | 'dark' | 'offline' | 'model';
type Status = 'ready' | 'reading' | 'processing';

const STATUS_LABEL: Record<Status, string> = { ready: 'Bereit', reading: 'Liest ab', processing: 'Verarbeitet' };
const DARK_LEVEL = 45; // mittlere Helligkeit 0…255, darunter wird gewarnt

export class LiveController {
  private readonly video = $<HTMLVideoElement>('video');
  private readonly intro = $('intro');
  private readonly viewport = $('viewport');
  private readonly controls = $('live-controls');
  private readonly btnCamera = $<HTMLButtonElement>('btn-camera');
  private readonly btnRecord = $<HTMLButtonElement>('btn-record');
  private readonly cameraError = $('camera-error');
  private readonly statusEl = $('live-status');
  private readonly statusLabel = $('live-status-label');
  private readonly meterFill = $('meter-fill');
  private readonly fpsEl = $('fps');
  private readonly preview = $<HTMLCanvasElement>('mouth-canvas').getContext('2d')!;
  private readonly previewData = new ImageData(CROP, CROP);
  private readonly alerts = new Map<AlertCode, HTMLElement>();

  private readonly overlay = new FaceOverlay($('overlay'));
  private readonly cropper = new MouthCropper();
  private readonly segmenter: SpeechSegmenter;
  private readonly socket: TranscribeSocket;

  private landmarker: FaceLandmarker | null = null;
  private stream: MediaStream | null = null;
  private running = false;
  private raf = 0;
  private lastVideoTime = -1;
  private lastTs = 0;
  private nextSample = 0;
  private face: Face | null = null;

  private noFaceFrames = 0;
  private multiFrames = 0;
  private brightness = 128;
  private meterValue = 0;
  private status: Status | null = null;
  private fpsCount = 0;
  private fpsSince = 0;
  private readonly inflight = new Set<number>();
  private readonly frameProbe = new OffscreenCanvas(32, 18).getContext('2d', { willReadFrequently: true })!;
  private resizeObserver = new ResizeObserver(() => this.updateScale());

  constructor(
    private readonly transcript: Transcript,
    private readonly onModelStatus: (model: ModelStatus) => void,
  ) {
    for (const li of $('live-alerts').querySelectorAll<HTMLElement>('[data-alert]')) {
      this.alerts.set(li.dataset.alert as AlertCode, li);
    }
    this.segmenter = new SpeechSegmenter({
      onStart: () => this.refresh(),
      onSegment: (seg) => this.sendSegment(seg),
      onDiscard: () => this.refresh(),
    });
    this.socket = new TranscribeSocket({
      onState: (state) => {
        this.setAlert('offline', state === 'offline');
        if (state === 'open') {
          // Zurückgehaltene Segmente wurden gerade gesendet
          this.transcript.updateWhere((e) => e.status === 'queued', { status: 'pending' });
        } else if (state === 'offline') {
          for (const id of this.inflight) this.transcript.update(id, { status: 'error', text: 'Verbindung unterbrochen' });
          this.inflight.clear();
        }
        this.refresh();
      },
      onMessage: (msg) => this.handleMessage(msg),
      onDropped: (id) => this.transcript.update(id, { status: 'error', text: 'Verworfen – Server offline' }),
    });

    this.btnCamera.addEventListener('click', () => void this.start());
    $('btn-camera-off').addEventListener('click', () => this.stop());
    this.btnRecord.addEventListener('click', () => {
      if (this.segmenter.isRecording) this.segmenter.stop();
      else this.segmenter.startManual();
      this.refresh();
    });
    $<HTMLInputElement>('auto-toggle').addEventListener('change', (e) => {
      this.segmenter.auto = (e.target as HTMLInputElement).checked;
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.running) {
        this.segmenter.stop(); // Bisheriges abschicken, im Hintergrund läuft rAF nicht
      } else if (!document.hidden) {
        this.nextSample = performance.now();
      }
    });
  }

  setSensitivity(value: number): void {
    this.segmenter.sensitivity = value;
  }

  get isRunning(): boolean {
    return this.running;
  }

  // ------------------------------------------------------------- Kamera
  async start(): Promise<void> {
    if (this.running) return;
    this.cameraError.hidden = true;
    this.btnCamera.disabled = true;
    this.btnCamera.textContent = 'Startet …';
    try {
      const [stream, landmarker] = await Promise.all([
        openCamera(),
        this.landmarker ? Promise.resolve(this.landmarker) : createLandmarker(),
      ]);
      this.landmarker = landmarker;
      this.stream = stream;
      this.video.srcObject = stream;
      await this.video.play();
      if (!this.video.videoWidth) {
        await new Promise((r) => this.video.addEventListener('loadedmetadata', r, { once: true }));
      }
    } catch (err) {
      stopStream(this.stream);
      this.stream = null;
      this.cameraError.textContent =
        err instanceof CameraError
          ? err.message
          : 'Gesichtserkennung konnte nicht geladen werden. Lade die Seite neu oder probiere einen anderen Browser.';
      this.cameraError.hidden = false;
      this.btnCamera.disabled = false;
      this.btnCamera.textContent = 'Erneut versuchen';
      if (!(err instanceof CameraError)) console.error(err);
      return;
    }

    this.viewport.style.aspectRatio = `${this.video.videoWidth} / ${this.video.videoHeight}`;
    this.intro.hidden = true;
    this.viewport.hidden = false;
    this.controls.hidden = false;
    this.resizeObserver.observe(this.viewport);
    this.updateScale();

    this.running = true;
    this.socket.connect();
    this.nextSample = performance.now();
    this.fpsSince = performance.now();
    this.raf = requestAnimationFrame(this.loop);
    this.refresh();
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.segmenter.stop();
    this.segmenter.reset();
    this.cropper.reset();
    this.overlay.setTarget(null, null);
    this.overlay.render();
    stopStream(this.stream);
    this.stream = null;
    this.video.srcObject = null;
    this.resizeObserver.disconnect();
    this.viewport.hidden = true;
    this.controls.hidden = true;
    this.intro.hidden = false;
    this.btnCamera.disabled = false;
    this.btnCamera.textContent = 'Kamera starten';
    for (const code of ['noface', 'multiface', 'dark'] as const) this.setAlert(code, false);
  }

  private updateScale(): void {
    if (this.video.videoWidth) this.overlay.setScale(this.viewport.clientWidth / this.video.videoWidth);
  }

  // ---------------------------------------------------------- Schleife
  private readonly loop = (now: number): void => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.loop);
    const video = this.video;
    if (video.readyState < 2 || !this.landmarker) return;

    // Erkennung nur bei neuem Kamerabild
    if (video.currentTime !== this.lastVideoTime) {
      this.lastVideoTime = video.currentTime;
      const ts = now > this.lastTs ? now : this.lastTs + 1;
      this.lastTs = ts;
      this.face = largestFace(this.landmarker.detectForVideo(video, ts));
      this.fpsCount++;
    }

    // Mund-Ausschnitt im festen 25-fps-Raster
    if (now >= this.nextSample) {
      if (now - this.nextSample > 250) this.nextSample = now; // nach Hängern neu einrasten
      this.nextSample += 1000 / FPS;
      this.sample();
    }

    this.overlay.render();
    this.meterFill.style.transform = `scaleX(${this.meterValue})`;

    if (now - this.fpsSince >= 500) {
      const fps = Math.round((this.fpsCount * 1000) / (now - this.fpsSince));
      this.fpsEl.textContent = `${fps} fps`;
      this.fpsEl.dataset.low = String(fps < 24);
      this.fpsCount = 0;
      this.fpsSince = now;
    }
  };

  private sample(): void {
    const video = this.video;
    const face = this.face;
    let gray: Uint8Array | null = null;
    let features: Float32Array | null = null;

    if (face) {
      const w = video.videoWidth;
      const h = video.videoHeight;
      const crop = this.cropper.crop(video, stablePoints(face.landmarks, w, h));
      gray = crop.gray;
      features = mouthFeatures(face.landmarks, w, h);
      this.brightness = 0.9 * this.brightness + 0.1 * crop.brightness;
      this.overlay.setTarget({ x: face.box.x * w, y: face.box.y * h, w: face.box.w * w, h: face.box.h * h }, crop.roi);
      this.drawPreview(gray);
      this.noFaceFrames = 0;
      this.multiFrames = face.count > 1 ? FPS : Math.max(0, this.multiFrames - 1);
    } else {
      this.cropper.reset();
      this.overlay.setTarget(null, null);
      this.noFaceFrames++;
      this.multiFrames = 0;
      if (this.noFaceFrames % 12 === 1) this.brightness = this.frameBrightness();
    }

    const tick = this.segmenter.push(gray, features);
    // Markierung im Balken sitzt bei 1/3 = Startschwelle
    this.meterValue = Math.min(1, tick.motion / (tick.threshold * 3));

    this.setAlert('noface', this.noFaceFrames > FPS / 2);
    this.setAlert('multiface', this.multiFrames > 0);
    this.setAlert('dark', this.brightness < DARK_LEVEL);
    this.refresh();
  }

  private frameBrightness(): number {
    const ctx = this.frameProbe;
    ctx.drawImage(this.video, 0, 0, 32, 18);
    const d = ctx.getImageData(0, 0, 32, 18).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    return sum / (d.length / 4);
  }

  private drawPreview(gray: Uint8Array): void {
    const px = this.previewData.data;
    for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
      px[j] = px[j + 1] = px[j + 2] = gray[i];
      px[j + 3] = 255;
    }
    this.preview.putImageData(this.previewData, 0, 0);
  }

  // ---------------------------------------------------------- Segmente
  private sendSegment(seg: Segment): void {
    const seconds = (seg.frames.length / FPS).toLocaleString('de-DE', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
    const entry = this.transcript.add({
      at: seg.startedAt,
      status: 'pending',
      text: '',
      source: 'live',
      detail: `${seconds} s${seg.manual ? ' · manuell' : ''}`,
    });
    const result = this.socket.send(entry.id, seg.frames);
    if (result === 'queued') this.transcript.update(entry.id, { status: 'queued' });
    else this.inflight.add(entry.id);
    this.refresh();
  }

  private handleMessage(msg: ServerMessage): void {
    switch (msg.type) {
      case 'hello':
      case 'pong':
        this.onModelStatus(msg.model);
        this.setModelAlert(msg.model);
        break;
      case 'processing':
        this.inflight.add(msg.id);
        this.transcript.update(msg.id, { status: 'pending' });
        break;
      case 'result':
        this.inflight.delete(msg.id);
        this.transcript.update(msg.id, { status: msg.text ? 'done' : 'empty', text: msg.text });
        break;
      case 'error':
        if (msg.id !== null) {
          this.inflight.delete(msg.id);
          this.transcript.update(msg.id, { status: 'error', text: msg.message });
        }
        if (msg.code === 'model') this.setModelAlert({ state: 'error', error: msg.message, device: null, checkpoint: '' });
        break;
    }
    this.refresh();
  }

  setModelAlert(model: ModelStatus): void {
    const el = this.alerts.get('model')!;
    if (model.state === 'ready') {
      el.hidden = true;
      return;
    }
    el.textContent =
      model.state === 'loading' || model.state === 'idle'
        ? 'Das Lippenlese-Modell wird auf dem Server noch geladen …'
        : `Modell nicht verfügbar: ${model.error ?? 'unbekannter Fehler'}`;
    el.hidden = false;
  }

  // ------------------------------------------------------------ Anzeige
  private setAlert(code: AlertCode, on: boolean): void {
    const el = this.alerts.get(code);
    if (el && el.hidden === on) el.hidden = !on;
  }

  private refresh(): void {
    const recording = this.segmenter.isRecording;
    const status: Status = recording ? 'reading' : this.inflight.size > 0 || this.transcript.hasPending('live') ? 'processing' : 'ready';
    if (status !== this.status) {
      this.status = status;
      this.statusEl.dataset.state = status;
      this.statusLabel.textContent = STATUS_LABEL[status];
    }
    const label = recording ? 'Stopp' : 'Start';
    if (this.btnRecord.textContent !== label) {
      this.btnRecord.textContent = label;
      this.btnRecord.setAttribute('aria-pressed', String(recording));
    }
  }
}
