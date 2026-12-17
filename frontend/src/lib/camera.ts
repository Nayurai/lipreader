// Kamera über getUserMedia – ausdrücklich ohne Audio.

import { t } from '../i18n';

type CameraCode = 'insecure' | 'unsupported' | 'denied' | 'notfound' | 'busy' | 'unknown';

export class CameraError extends Error {
  constructor(
    readonly code: CameraCode,
    readonly detail = '',
  ) {
    super(code);
  }

  /** Übersetzt erst beim Anzeigen – die Sprache kann sich inzwischen geändert haben. */
  get text(): string {
    return t(`cam_${this.code}`, { name: this.detail });
  }
}

export async function openCamera(): Promise<MediaStream> {
  if (!window.isSecureContext) {
    throw new CameraError('insecure');
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new CameraError('unsupported');
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: 'user',
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 },
      },
    });
  } catch (err) {
    const name = (err as DOMException)?.name;
    switch (name) {
      case 'NotAllowedError':
      case 'SecurityError':
        throw new CameraError('denied');
      case 'NotFoundError':
      case 'OverconstrainedError':
        throw new CameraError('notfound');
      case 'NotReadableError':
      case 'AbortError':
        throw new CameraError('busy');
      default:
        throw new CameraError('unknown', name ?? '?');
    }
  }
}

export function stopStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((t) => t.stop());
}
