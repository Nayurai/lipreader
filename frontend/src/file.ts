// Datei-Modus: Video hochladen, Server entfernt den Ton, schneidet den Mund aus und liest ab.

import { clock, type Transcript } from './lib/transcript';
import { uploadVideo, type UploadEvent } from './lib/upload';
import { $, formatBytes } from './ui';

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
  sensitivity = 5;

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
    $('file-limit').textContent = `Max. ${maxUploadMb} MB · bis ${Math.round(maxVideoSeconds / 60)} Minuten`;
  }

  private select(file: File): void {
    if (this.job) return;
    this.clearAlerts();
    const isVideo = file.type.startsWith('video/') || /\.(mp4|m4v|mov|webm|mkv)$/i.test(file.name);
    if (!isVideo) {
      this.showControls();
      this.alert('danger', 'Das ist keine Videodatei. Bitte eine .mp4 wählen.');
      return;
    }
    if (file.size > this.maxBytes) {
      this.showControls();
      this.alert('danger', `Die Datei ist ${formatBytes(file.size)} groß – erlaubt sind ${formatBytes(this.maxBytes)}.`);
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
    this.setProgress(0, 'Bereit');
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
    this.btnTranscribe.textContent = 'Abbrechen';
    this.btnOther.disabled = true;
    this.speechOnly.disabled = true;
    this.setProgress(0, 'Hochladen 0 %');

    const job = uploadVideo(
      file,
      { sensitivity: this.sensitivity, mode: this.speechOnly.checked ? 'activity' : 'full' },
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
      { status: 'error', text: 'Abgebrochen' },
    );
    this.setProgress(0, 'Abgebrochen');
    this.finish();
  }

  private finish(): void {
    this.job = null;
    this.btnTranscribe.textContent = 'Transkribieren';
    this.btnOther.disabled = false;
    this.speechOnly.disabled = false;
  }

  private onEvent(name: string, ev: UploadEvent): void {
    switch (ev.type) {
      case 'upload': {
        const p = ev.loaded / ev.total;
        this.setProgress(W_UPLOAD * p, p < 1 ? `Hochladen ${Math.round(p * 100)} %` : 'Hochgeladen');
        break;
      }
      case 'stage':
        this.setProgress(W_UPLOAD, ev.stage === 'queued' ? 'In Warteschlange …' : 'Tonspur wird entfernt …');
        break;
      case 'info':
        if (ev.audio_removed) this.alert('info', 'Tonspur entfernt – gelesen wird nur das Bild.');
        if (ev.rotation) this.alert('info', `Video war um ${ev.rotation}° gedreht und wurde ausgerichtet.`);
        break;
      case 'progress':
        if (ev.stage === 'faces') {
          const p = Math.min(1, ev.done / Math.max(ev.total, 1));
          this.setProgress(W_UPLOAD + W_FACES * p, `Gesicht verfolgen ${Math.round(p * 100)} %`);
        } else {
          const p = ev.done / Math.max(ev.total, 1);
          this.setProgress(W_UPLOAD + W_FACES + W_READ * p, `Lippen lesen ${ev.done}/${ev.total}`);
        }
        break;
      case 'segments':
        ev.ranges.forEach(([start, end], i) => {
          const entry = this.transcript.add({
            at: new Date(),
            status: 'pending',
            text: '',
            source: 'file',
            detail: `${name} · ${clock(start)}–${clock(end)}`,
            stamp: clock(start),
          });
          this.entries.set(i, entry.id);
        });
        break;
      case 'segment': {
        const id = this.entries.get(ev.index);
        if (id !== undefined) this.transcript.update(id, { status: ev.text ? 'done' : 'empty', text: ev.text });
        break;
      }
      case 'warning':
        this.alert(ev.code === 'no_speech' ? 'warn' : 'info', ev.message);
        break;
      case 'error':
        this.alert('danger', ev.message);
        this.setProgress(0, 'Fehlgeschlagen');
        this.transcript.updateWhere(
          (e) => [...this.entries.values()].includes(e.id) && e.status === 'pending',
          { status: 'error', text: 'Nicht verarbeitet' },
        );
        break;
      case 'done':
        this.setProgress(1, `Fertig · ${ev.segments} ${ev.segments === 1 ? 'Abschnitt' : 'Abschnitte'} in ${Math.round(ev.elapsed)} s`);
        break;
    }
  }

  private setProgress(value: number, label: string): void {
    const v = Math.max(0, Math.min(1, value));
    this.progressFill.style.transform = `scaleX(${v})`;
    this.progress.setAttribute('aria-valuenow', String(Math.round(v * 100)));
    this.progressLabel.textContent = label;
  }

  private alert(kind: 'info' | 'warn' | 'danger', message: string): void {
    const li = document.createElement('li');
    li.className = `alert alert--${kind}`;
    li.textContent = message;
    this.alerts.appendChild(li);
  }

  private clearAlerts(): void {
    this.alerts.replaceChildren();
  }
}
