// Datei-Modus: Video hochladen, Server entfernt den Ton, schneidet Mund/Gesicht aus und liest ab.

import { t, type Key } from './i18n';
import type { Spoken } from './lib/socket';
import type { Transcript } from './lib/transcript';
import { uploadVideo, type UploadEvent } from './lib/upload';
import { $, formatBytes } from './ui';

type Params = Record<string, string | number>;

// Anteile am Gesamtfortschritt
const W_UPLOAD = 0.2;
const W_FACES = 0.45;
const W_READ = 0.35;

export class FileController {
  private readonly input = $<HTMLInputElement>('file-input');
  private readonly dropzone = $('dropzone');
  private readonly viewport = $('file-viewport');
  private readonly video = $<HTMLVideoElement>('file-video');
  private readonly controls = $('file-controls');
  private readonly progress = $('file-progress');
  private readonly progressFill = $('file-progress-fill');
  private readonly progressLabel = $('file-progress-label');
  private readonly btnTranscribe = $<HTMLButtonElement>('btn-transcribe');
  private readonly btnOther = $<HTMLButtonElement>('btn-other-file');
  private readonly speechOnly = $<HTMLInputElement>('speech-only');
  private readonly fileName = $('file-name');
  private readonly alerts = $('file-alerts');

  private file: File | null = null;
  private objectUrl = '';
  private job: { abort(): void } | null = null;
  private entries = new Map<number, number>(); // Segment-Index → Transkript-Eintrag
  private maxBytes = 200 * 1024 * 1024;
  private limits: [number, number] | null = null;
  private progressText: [Key, Params?] = ['prog_ready'];
  private alertList: Array<{ kind: 'info' | 'warn' | 'danger'; key?: Key; params?: Params; text?: string }> = [];
  sensitivity = 5;
  language: Spoken = 'en';

  constructor(private readonly transcript: Transcript) {
    this.input.addEventListener('change', () => {
      const f = this.input.files?.[0];
      if (f) this.select(f);
      this.input.value = '';
    });
    this.dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.dropzone.dataset.drag = 'true';
    });
    this.dropzone.addEventListener('dragleave', () => (this.dropzone.dataset.drag = 'false'));
    this.dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      this.dropzone.dataset.drag = 'false';
      const f = e.dataTransfer?.files?.[0];
      if (f) this.select(f);
    });
    this.btnTranscribe.addEventListener('click', () => (this.job ? this.cancel() : this.start()));
    this.btnOther.addEventListener('click', () => this.input.click());
  }

  setLimits(maxUploadMb: number, maxVideoSeconds: number): void {
    this.maxBytes = maxUploadMb * 1024 * 1024;
    this.limits = [maxUploadMb, maxVideoSeconds];
    $('file-limit').textContent = t('file_limit', { mb: maxUploadMb, min: Math.round(maxVideoSeconds / 60) });
  }

  /** Nach Wechsel der Oberflächensprache alle selbst gesetzten Texte neu schreiben. */
  relabel(): void {
    if (this.limits) this.setLimits(...this.limits);
    this.btnTranscribe.textContent = t(this.job ? 'btn_cancel' : 'btn_transcribe');
    this.setProgress(this.progressValue, ...this.progressText);
    const list = this.alertList;
    this.clearAlerts();
    for (const a of list) this.alert(a.kind, a.key, a.params, a.text);
  }

  private select(file: File): void {
    if (this.job) return;
    this.clearAlerts();
    const isVideo = file.type.startsWith('video/') || /\.(mp4|m4v|mov|webm|mkv)$/i.test(file.name);
    if (!isVideo) {
      this.showControls();
      this.alert('danger', 'file_not_video');
      return;
    }
    if (file.size > this.maxBytes) {
      this.showControls();
      this.alert('danger', 'file_too_big', { size: formatBytes(file.size), max: formatBytes(this.maxBytes) });
      return;
    }
    this.file = file;
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = URL.createObjectURL(file);
    this.video.src = this.objectUrl;
    this.video.muted = true;
    this.dropzone.hidden = true;
    this.viewport.hidden = false;
    this.showControls();
    this.fileName.textContent = `${file.name} · ${formatBytes(file.size)}`;
    this.btnTranscribe.disabled = false;
    this.setProgress(0, 'prog_ready');
  }

  private showControls(): void {
    this.controls.hidden = false;
    this.btnTranscribe.disabled = !this.file;
  }

  private start(): void {
    if (!this.file) return;
    const file = this.file;
    this.clearAlerts();
    this.entries.clear();
    this.btnTranscribe.textContent = t('btn_cancel');
    this.btnOther.disabled = true;
    this.speechOnly.disabled = true;
    this.setProgress(0, 'prog_upload', { p: 0 });

    const job = uploadVideo(
      file,
      { sensitivity: this.sensitivity, mode: this.speechOnly.checked ? 'activity' : 'full', lang: this.language },
      (ev) => this.onEvent(file.name, ev),
    );
    this.job = job;
    void job.done.then(() => {
      if (this.job === job) this.finish();
    });
  }

  private cancel(): void {
    this.job?.abort();
    this.transcript.updateWhere(
      (e) => [...this.entries.values()].includes(e.id) && e.status === 'pending',
      { status: 'error', errorKey: 'err_cancelled' },
    );
    this.setProgress(0, 'prog_cancelled');
    this.finish();
  }

  private finish(): void {
    this.job = null;
    this.btnTranscribe.textContent = t('btn_transcribe');
    this.btnOther.disabled = false;
    this.speechOnly.disabled = false;
  }

  private onEvent(name: string, ev: UploadEvent): void {
    switch (ev.type) {
      case 'upload': {
        const p = ev.loaded / ev.total;
        if (p < 1) this.setProgress(W_UPLOAD * p, 'prog_upload', { p: Math.round(p * 100) });
        else this.setProgress(W_UPLOAD, 'prog_uploaded');
        break;
      }
      case 'stage':
        this.setProgress(W_UPLOAD, ev.stage === 'queued' ? 'prog_queued' : 'prog_prepare');
        break;
      case 'info':
        if (ev.audio_removed) this.alert('info', 'info_audio_removed');
        if (ev.rotation) this.alert('info', 'info_rotated', { deg: ev.rotation });
        break;
      case 'progress':
        if (ev.stage === 'faces') {
          const p = Math.min(1, ev.done / Math.max(ev.total, 1));
          this.setProgress(W_UPLOAD + W_FACES * p, 'prog_faces', { p: Math.round(p * 100) });
        } else {
          const p = ev.done / Math.max(ev.total, 1);
          this.setProgress(W_UPLOAD + W_FACES + W_READ * p, 'prog_read', { done: ev.done, total: ev.total });
        }
        break;
      case 'segments':
        ev.ranges.forEach(([start, end], i) => {
          const entry = this.transcript.add({
            at: new Date(),
            status: 'pending',
            text: '',
            source: 'file',
            file: name,
            range: [start, end],
          });
          this.entries.set(i, entry.id);
        });
        break;
      case 'segment': {
        const id = this.entries.get(ev.index);
        if (id !== undefined) this.transcript.update(id, { status: ev.text ? 'done' : 'empty', text: ev.text, lang: ev.lang });
        break;
      }
      case 'warning':
        this.alert(ev.code === 'no_speech' ? 'warn' : 'info', undefined, undefined, ev.message);
        break;
      case 'error':
        this.alert('danger', undefined, undefined, ev.message);
        this.setProgress(0, 'prog_failed');
        this.transcript.updateWhere(
          (e) => [...this.entries.values()].includes(e.id) && e.status === 'pending',
          { status: 'error', errorKey: 'err_not_processed' },
        );
        break;
      case 'done':
        this.setProgress(1, ev.segments === 1 ? 'prog_done_one' : 'prog_done_many', {
          n: ev.segments,
          s: Math.round(ev.elapsed),
        });
        break;
    }
  }

  private progressValue = 0;

  private setProgress(value: number, key: Key, params?: Params): void {
    const v = Math.max(0, Math.min(1, value));
    this.progressValue = v;
    this.progressText = [key, params];
    this.progressFill.style.transform = `scaleX(${v})`;
    this.progress.setAttribute('aria-valuenow', String(Math.round(v * 100)));
    this.progressLabel.textContent = t(key, params);
  }

  /** key: eigener Text (übersetzbar) · text: fertiger Text vom Server (schon in der Oberflächensprache). */
  private alert(kind: 'info' | 'warn' | 'danger', key?: Key, params?: Params, text?: string): void {
    this.alertList.push({ kind, key, params, text });
    const li = document.createElement('li');
    li.className = `alert alert--${kind}`;
    li.textContent = key ? t(key, params) : (text ?? '');
    this.alerts.appendChild(li);
  }

  private clearAlerts(): void {
    this.alertList = [];
    this.alerts.replaceChildren();
  }
}
