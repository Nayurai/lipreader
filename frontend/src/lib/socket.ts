// WebSocket zum Backend: schickt fertige Mund-Segmente (binär), empfängt Text.
// Format siehe backend/app/protocol.py.

import { CROP } from './mouth';
import { FPS } from './segmenter';

export interface ModelStatus {
  state: 'idle' | 'loading' | 'ready' | 'error';
  error: string | null;
  device: string | null;
  checkpoint: string;
}

export type ServerMessage =
  | { type: 'hello' | 'pong'; model: ModelStatus }
  | { type: 'processing'; id: number }
  | { type: 'result'; id: number; text: string; raw: string; frames: number; ms: number }
  | { type: 'error'; id: number | null; code: string; message: string };

export type ConnectionState = 'connecting' | 'open' | 'offline';

interface Handlers {
  onState(state: ConnectionState): void;
  onMessage(msg: ServerMessage): void;
  onDropped(id: number): void;
}

const HEADER = 20;
const MAX_QUEUE = 4;

export function encodeSegment(id: number, frames: Uint8Array[]): ArrayBuffer {
  const frameSize = CROP * CROP;
  const buf = new ArrayBuffer(HEADER + frames.length * frameSize);
  const view = new DataView(buf);
  new Uint8Array(buf, 0, 4).set([0x4c, 0x52, 0x56, 0x31]); // "LRV1"
  view.setUint32(4, id, true);
  view.setUint16(8, CROP, true);
  view.setUint16(10, CROP, true);
  view.setUint16(12, FPS, true);
  view.setUint16(14, 0, true);
  view.setUint32(16, frames.length, true);
  const bytes = new Uint8Array(buf);
  frames.forEach((f, i) => bytes.set(f, HEADER + i * frameSize));
  return buf;
}

export class TranscribeSocket {
  state: ConnectionState = 'offline';
  private ws: WebSocket | null = null;
  private retry = 0;
  private timer = 0;
  private pingTimer = 0;
  private queue: Array<{ id: number; data: ArrayBuffer }> = [];
  private closed = true;

  constructor(private readonly handlers: Handlers) {}

  private get url(): string {
    const custom = import.meta.env.VITE_WS_URL as string | undefined;
    if (custom) return custom;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}/ws/transcribe`;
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

  /** Sendet sofort oder hält das Segment zurück, bis die Verbindung wieder steht. */
  send(id: number, frames: Uint8Array[]): 'sent' | 'queued' {
    const data = encodeSegment(id, frames);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(data);
      return 'sent';
    }
    this.queue.push({ id, data });
    while (this.queue.length > MAX_QUEUE) this.handlers.onDropped(this.queue.shift()!.id);
    if (!this.ws) {
      window.clearTimeout(this.timer);
      this.connect();
    }
    return 'queued';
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
