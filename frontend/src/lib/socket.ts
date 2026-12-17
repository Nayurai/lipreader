// WebSocket zum Backend: schickt fertige Segmente (binär), empfängt Text.
// Format siehe backend/app/protocol.py ("LRV2": JSON-Kopf + Bildspuren).

import { getLocale } from '../i18n';
import { CROP } from './mouth';
import { FPS } from './segmenter';

export type Spoken = 'en' | 'de' | 'auto';
export type Track = 'mouth' | 'face';

export interface ModelStatus {
  state: 'idle' | 'loading' | 'ready' | 'error';
  device: string | null;
  languages?: Record<Spoken, boolean>;
  tracks?: Record<Spoken, Track[]>;
  models?: Record<string, { state: string; error: string | null; device: string | null }>;
}

export type ServerMessage =
  | { type: 'hello' | 'pong'; model: ModelStatus }
  | { type: 'processing'; id: number }
  | { type: 'result'; id: number; text: string; raw: string; lang: string | null; frames: number; ms: number }
  | { type: 'error'; id: number | null; code: string; message: string };

export type ConnectionState = 'connecting' | 'open' | 'offline';

/** Ein Frame: je nach Sprache Mund (Graustufen) und/oder unteres Gesicht (RGBA, wird JPEG). */
export interface Sample {
  mouth?: Uint8Array;
  face?: ImageData;
}

interface Handlers {
  onState(state: ConnectionState): void;
  onMessage(msg: ServerMessage): void;
  onDropped(id: number): void;
}

const MAX_QUEUE = 4;
const JPEG_QUALITY = 0.9;

// ------------------------------------------------------------ JPEG-Kodierung
let worker: Worker | null | undefined;
let jobId = 0;
const jobs = new Map<number, { resolve(j: Uint8Array[]): void; reject(e: Error): void }>();

function jpegWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL('./jpeg.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent<{ id: number; jpegs?: Uint8Array[]; error?: string }>) => {
      const job = jobs.get(ev.data.id);
      jobs.delete(ev.data.id);
      if (ev.data.jpegs) job?.resolve(ev.data.jpegs);
      else job?.reject(new Error(ev.data.error));
    };
    worker.onerror = () => {
      // Worker unbrauchbar (z. B. kein OffscreenCanvas im Worker): ab jetzt im Hauptthread
      worker = null;
      for (const job of jobs.values()) job.reject(new Error('jpeg worker failed'));
      jobs.clear();
    };
  } catch {
    worker = null;
  }
  return worker;
}

let fallbackCanvas: HTMLCanvasElement | null = null;

/** Synchron im Hauptthread – toDataURL kodiert sofort (~0,2 ms je 96×96-Bild). */
function jpegsSync(frames: ImageData[]): Uint8Array[] {
  fallbackCanvas ??= Object.assign(document.createElement('canvas'), { width: CROP, height: CROP });
  const ctx = fallbackCanvas.getContext('2d')!;
  return frames.map((img) => {
    ctx.putImageData(img, 0, 0);
    const bin = atob(fallbackCanvas!.toDataURL('image/jpeg', JPEG_QUALITY).split(',')[1]);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  });
}

async function toJpegs(frames: ImageData[]): Promise<Uint8Array[]> {
  const w = jpegWorker();
  if (w) {
    try {
      return await new Promise<Uint8Array[]>((resolve, reject) => {
        const id = ++jobId;
        jobs.set(id, { resolve, reject });
        w.postMessage({ id, frames, quality: JPEG_QUALITY });
      });
    } catch {
      worker = null;
    }
  }
  return jpegsSync(frames);
}

export async function encodeSegment(id: number, lang: Spoken, frames: Sample[]): Promise<ArrayBuffer> {
  const tracks: object[] = [];
  const parts: Uint8Array[] = [];
  if (frames.every((f) => f.mouth)) {
    const raw = new Uint8Array(frames.length * CROP * CROP);
    frames.forEach((f, i) => raw.set(f.mouth!, i * CROP * CROP));
    tracks.push({ kind: 'mouth', size: CROP, channels: 1, enc: 'raw' });
    parts.push(raw);
  }
  if (frames.every((f) => f.face)) {
    const jpegs = await toJpegs(frames.map((f) => f.face!));
    tracks.push({ kind: 'face', size: CROP, channels: 3, enc: 'jpeg', sizes: jpegs.map((j) => j.length) });
    parts.push(...jpegs);
  }
  const head = new TextEncoder().encode(JSON.stringify({ id, lang, fps: FPS, frames: frames.length, tracks }));
  const total = 8 + head.length + parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  out.set([0x4c, 0x52, 0x56, 0x32]); // "LRV2"
  new DataView(out.buffer).setUint32(4, head.length, true);
  out.set(head, 8);
  let pos = 8 + head.length;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out.buffer;
}

export class TranscribeSocket {
  state: ConnectionState = 'offline';
  private ws: WebSocket | null = null;
  private retry = 0;
  private timer = 0;
  private pingTimer = 0;
  private queue: Array<{ id: number; data: ArrayBuffer }> = [];
  private closed = true;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly handlers: Handlers) {}

  private get url(): string {
    const custom = import.meta.env.VITE_WS_URL as string | undefined;
    const base = custom || `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws/transcribe`;
    return `${base}${base.includes('?') ? '&' : '?'}ui=${getLocale()}`;
  }

  connect(): void {
    this.closed = false;
    if (this.ws) return;
    this.setState('connecting');
    const ws = new WebSocket(this.url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      this.retry = 0;
      this.setState('open');
      for (const item of this.queue.splice(0)) ws.send(item.data);
      this.pingTimer = window.setInterval(() => this.sendJson({ type: 'ping' }), 15000);
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      try {
        this.handlers.onMessage(JSON.parse(ev.data) as ServerMessage);
      } catch {
        /* ungültige Nachricht ignorieren */
      }
    };
    ws.onclose = () => {
      window.clearInterval(this.pingTimer);
      this.ws = null;
      this.setState('offline');
      if (!this.closed) {
        const delay = Math.min(1000 * 2 ** this.retry, 15000);
        this.retry++;
        this.timer = window.setTimeout(() => this.connect(), delay);
      }
    };
    ws.onerror = () => ws.close();
  }

  close(): void {
    this.closed = true;
    window.clearTimeout(this.timer);
    this.ws?.close();
    this.ws = null;
  }

  /** Neu verbinden, z. B. nach Wechsel der Oberflächensprache (Fehlertexte kommen vom Server). */
  reconnect(): void {
    if (this.closed) return;
    this.ws?.close();
  }

  /** Kodiert (JPEG braucht einen Moment), sendet in Reihenfolge oder hält zurück, bis die Verbindung steht. */
  send(id: number, lang: Spoken, frames: Sample[]): Promise<'sent' | 'queued'> {
    const job = this.chain.then(async () => {
      const data = await encodeSegment(id, lang, frames);
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(data);
        return 'sent' as const;
      }
      this.queue.push({ id, data });
      while (this.queue.length > MAX_QUEUE) this.handlers.onDropped(this.queue.shift()!.id);
      if (!this.ws) {
        window.clearTimeout(this.timer);
        this.connect();
      }
      return 'queued' as const;
    });
    this.chain = job.catch(() => undefined);
    return job;
  }

  private sendJson(payload: object): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(payload));
  }

  private setState(state: ConnectionState): void {
    if (state === this.state) return;
    this.state = state;
    this.handlers.onState(state);
  }
}
