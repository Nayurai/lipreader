// Transkript: Einträge mit Zeitstempel, neuester oben; Export als .txt und Kopieren.

export type EntryStatus = 'queued' | 'pending' | 'done' | 'empty' | 'error';

export interface Entry {
  id: number;
  at: Date;
  status: EntryStatus;
  text: string;
  source: 'live' | 'file';
  detail: string; // z. B. "3,2 s" oder "talk.mp4 · 00:12–00:15"
  stamp?: string; // ersetzt die Uhrzeit, z. B. Position im Video "00:12"
}

const time = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

const STATUS_TEXT: Record<Exclude<EntryStatus, 'done'>, string> = {
  queued: 'Wartet auf Server …',
  pending: 'Verarbeitet …',
  empty: 'Nichts erkannt',
  error: 'Fehler',
};

export class Transcript {
  private entries: Entry[] = [];
  private nextId = 1;

  constructor(
    private readonly list: HTMLOListElement,
    private readonly empty: HTMLElement,
    private readonly count: HTMLElement,
  ) {
    this.render();
  }

  add(init: Omit<Entry, 'id'>): Entry {
    const entry: Entry = { ...init, id: this.nextId++ };
    this.entries.push(entry);
    this.render();
    return entry;
  }

  update(id: number, patch: Partial<Omit<Entry, 'id'>>): void {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry) return;
    Object.assign(entry, patch);
    this.render();
  }

  updateWhere(match: (e: Entry) => boolean, patch: Partial<Omit<Entry, 'id'>>): void {
    let changed = false;
    for (const e of this.entries) {
      if (match(e)) {
        Object.assign(e, patch);
        changed = true;
      }
    }
    if (changed) this.render();
  }

  hasPending(source: Entry['source']): boolean {
    return this.entries.some((e) => e.source === source && (e.status === 'pending' || e.status === 'queued'));
  }

  clear(): void {
    this.entries = this.entries.filter((e) => e.status === 'pending' || e.status === 'queued');
    this.render();
  }

  get recognised(): Entry[] {
    return this.entries.filter((e) => e.status === 'done');
  }

  /** Chronologisch, eine Zeile pro Satz. */
  toText(): string {
    return this.recognised
      .map((e) => `[${e.source === 'file' ? e.detail : time.format(e.at)}] ${e.text}`)
      .join('\n');
  }

  download(): void {
    const now = new Date();
    const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const header = `LipReader – Transkript\nExportiert: ${now.toLocaleString('de-DE')}\n\n`;
    const blob = new Blob([header + this.toText() + '\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lipreader-transkript-${stamp}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  private render(): void {
    const frag = document.createDocumentFragment();
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      const li = document.createElement('li');
      li.className = 'entry';
      li.dataset.status = e.status;

      const t = document.createElement('time');
      t.className = 'entry-time';
      t.dateTime = e.at.toISOString();
      t.textContent = e.stamp ?? time.format(e.at);

      const body = document.createElement('div');
      body.className = 'entry-body';
      const text = document.createElement('p');
      text.className = 'entry-text';
      text.textContent = e.status === 'done' ? e.text : e.status === 'error' && e.text ? e.text : STATUS_TEXT[e.status as Exclude<EntryStatus, 'done'>];
      const meta = document.createElement('p');
      meta.className = 'entry-meta';
      meta.textContent = `${e.source === 'live' ? 'Live' : 'Datei'} · ${e.detail}`;
      body.append(text, meta);

      li.append(t, body);
      frag.appendChild(li);
    }
    this.list.replaceChildren(frag);
    this.empty.hidden = this.entries.length > 0;
    this.count.textContent = String(this.recognised.length);
  }
}
