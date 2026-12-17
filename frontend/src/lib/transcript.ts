// Transkript: Einträge mit Zeitstempel, neuester oben; Export als .txt und Kopieren.
// Einträge speichern Rohdaten (Dauer, Datei, Sprache) – Texte entstehen erst beim Anzeigen,
// damit ein Wechsel der Oberflächensprache alles mitübersetzt.

import { intlLocale, t, type Key } from '../i18n';

export type EntryStatus = 'queued' | 'pending' | 'done' | 'empty' | 'error';

export interface Entry {
  id: number;
  at: Date;
  status: EntryStatus;
  text: string; // erkannter Text oder Fehlermeldung vom Server
  errorKey?: Key; // lokale Fehlermeldung, wird übersetzt
  source: 'live' | 'file';
  seconds?: number; // Live: Länge des Segments
  manual?: boolean;
  file?: string; // Datei-Modus: Name und Position im Video
  range?: [number, number];
  lang?: string | null; // erkannte Sprache (en/de)
}

export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

const STATUS_KEY: Record<Exclude<EntryStatus, 'done'>, Key> = {
  queued: 'entry_queued',
  pending: 'entry_pending',
  empty: 'entry_empty',
  error: 'entry_error',
};

function timeOf(date: Date): string {
  return date.toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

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

  private where(e: Entry): string {
    if (e.source === 'file' && e.range) return `${e.file ?? ''} · ${clock(e.range[0])}–${clock(e.range[1])}`;
    const secs = (e.seconds ?? 0).toLocaleString(intlLocale(), { maximumFractionDigits: 1, minimumFractionDigits: 1 });
    return `${secs} s${e.manual ? ` · ${t('manual')}` : ''}`;
  }

  /** Chronologisch, eine Zeile pro Satz. */
  toText(): string {
    return this.recognised
      .map((e) => {
        const when = e.source === 'file' ? this.where(e) : timeOf(e.at);
        const lang = e.lang ? ` [${e.lang.toUpperCase()}]` : '';
        return `[${when}]${lang} ${e.text}`;
      })
      .join('\n');
  }

  download(): void {
    const now = new Date();
    const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const header = `${t('export_title')}\n${t('export_date', { date: now.toLocaleString(intlLocale()) })}\n\n`;
    const blob = new Blob([header + this.toText() + '\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = t('export_file', { date: stamp });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  render(): void {
    const frag = document.createDocumentFragment();
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      const li = document.createElement('li');
      li.className = 'entry';
      li.dataset.status = e.status;

      const time = document.createElement('time');
      time.className = 'entry-time';
      time.dateTime = e.at.toISOString();
      time.textContent = e.source === 'file' && e.range ? clock(e.range[0]) : timeOf(e.at);

      const body = document.createElement('div');
      body.className = 'entry-body';
      const text = document.createElement('p');
      text.className = 'entry-text';
      if (e.status === 'done') {
        text.textContent = e.text;
        if (e.lang) text.lang = e.lang;
      } else if (e.status === 'error' && (e.errorKey || e.text)) {
        text.textContent = e.errorKey ? t(e.errorKey) : e.text;
      } else {
        text.textContent = t(STATUS_KEY[e.status as Exclude<EntryStatus, 'done'>]);
      }
      const meta = document.createElement('p');
      meta.className = 'entry-meta';
      if (e.lang) {
        const badge = document.createElement('span');
        badge.className = 'entry-lang';
        badge.textContent = e.lang.toUpperCase();
        meta.append(badge);
      }
      meta.append(`${t(e.source === 'live' ? 'src_live' : 'src_file')} · ${this.where(e)}`);
      body.append(text, meta);

      li.append(time, body);
      frag.appendChild(li);
    }
    this.list.replaceChildren(frag);
    this.empty.hidden = this.entries.length > 0;
    this.count.textContent = String(this.recognised.length);
  }
}
