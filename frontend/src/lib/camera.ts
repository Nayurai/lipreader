// Kamera über getUserMedia – ausdrücklich ohne Audio.

export class CameraError extends Error {
  constructor(
    readonly code: 'insecure' | 'unsupported' | 'denied' | 'notfound' | 'busy' | 'unknown',
    message: string,
  ) {
    super(message);
  }
}

export async function openCamera(): Promise<MediaStream> {
  if (!window.isSecureContext) {
    throw new CameraError(
      'insecure',
      'Die Kamera funktioniert nur über HTTPS (oder auf localhost). Öffne die Seite über https://.',
    );
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new CameraError('unsupported', 'Dieser Browser unterstützt keinen Kamerazugriff.');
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
        throw new CameraError(
          'denied',
          'Kamerazugriff verweigert. Erlaube die Kamera in den Website-Einstellungen deines Browsers (Schloss-Symbol in der Adressleiste) und versuche es erneut.',
        );
      case 'NotFoundError':
      case 'OverconstrainedError':
        throw new CameraError('notfound', 'Keine passende Kamera gefunden.');
      case 'NotReadableError':
      case 'AbortError':
        throw new CameraError('busy', 'Die Kamera wird gerade von einer anderen Anwendung benutzt.');
      default:
        throw new CameraError('unknown', `Kamera konnte nicht gestartet werden (${name ?? 'unbekannter Fehler'}).`);
    }
  }
}

export function stopStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((t) => t.stop());
}
