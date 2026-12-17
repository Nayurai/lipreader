// Datei-Upload per XHR (für den Upload-Fortschritt) mit NDJSON-Antwort (Verarbeitungsfortschritt).

import { getLocale, t } from '../i18n';
import type { Spoken } from './socket';

export type UploadEvent =
  | { type: 'upload'; loaded: number; total: number }
  | { type: 'stage'; stage: 'queued' | 'prepare' }
  | {
      type: 'info';
      duration: number;
      frames: number;
      width: number;
      height: number;
      source_fps: number;
      rotation: number;
      audio_removed: boolean;
    }
  | { type: 'progress'; stage: 'faces' | 'read'; done: number; total: number }
  | { type: 'segments'; count: number; ranges: Array<[number, number]> }
  | { type: 'segment'; index: number; start: number; end: number; text: string; raw: string; lang: string | null; ms: number }
  | { type: 'warning'; code: string; message: string }
  | { type: 'error'; message: string }
  | { type: 'done'; segments: number; elapsed: number };

export interface UploadOptions {
  sensitivity: number;
  mode: 'activity' | 'full';
  lang: Spoken;
}

export function uploadVideo(
  file: File,
  options: UploadOptions,
  onEvent: (ev: UploadEvent) => void,
): { abort(): void; done: Promise<void> } {
  const xhr = new XMLHttpRequest();
  const params = new URLSearchParams({
    sensitivity: String(options.sensitivity),
    mode: options.mode,
    lang: options.lang,
    ui: getLocale(),
  });
  xhr.open('POST', `${import.meta.env.BASE_URL}api/transcribe-video?${params}`);
  xhr.setRequestHeader('Content-Type', file.type || 'video/mp4');

  let offset = 0;
  const drain = (final: boolean) => {
    const text = xhr.responseText;
    let nl: number;
    while ((nl = text.indexOf('\n', offset)) !== -1) {
      const line = text.slice(offset, nl).trim();
      offset = nl + 1;
      if (!line) continue;
      try {
        onEvent(JSON.parse(line) as UploadEvent);
      } catch {
        /* unvollständige Zeile */
      }
    }
    if (final && offset < text.length) {
      try {
        onEvent(JSON.parse(text.slice(offset)) as UploadEvent);
      } catch {
        /* ignorieren */
      }
    }
  };

  const done = new Promise<void>((resolve) => {
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onEvent({ type: 'upload', loaded: e.loaded, total: e.total });
    };
    xhr.onprogress = () => {
      if (xhr.status === 200) drain(false);
    };
    xhr.onload = () => {
      if (xhr.status === 200) {
        drain(true);
      } else {
        let message = t('upload_server_error', { status: xhr.status });
        try {
          message = (JSON.parse(xhr.responseText) as { detail?: string }).detail ?? message;
        } catch {
          /* kein JSON */
        }
        onEvent({ type: 'error', message });
      }
      resolve();
    };
    xhr.onerror = () => {
      onEvent({ type: 'error', message: t('upload_unreachable') });
      resolve();
    };
    xhr.onabort = () => resolve();
  });

  xhr.send(file);
  return { abort: () => xhr.abort(), done };
}
