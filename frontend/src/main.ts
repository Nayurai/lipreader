import './styles.css';
import { FileController } from './file';
import { LiveController } from './live';
import type { ModelStatus } from './lib/socket';
import { Transcript } from './lib/transcript';
import { $, toast } from './ui';

const transcript = new Transcript($<HTMLOListElement>('entries'), $('transcript-empty'), $('transcript-count'));

// ------------------------------------------------------------- Server-Status
const serverEl = $('server-status');
const serverLabel = $('server-label');
let healthTimer = 0;

function showModel(model: ModelStatus | null): void {
  if (!model) {
    serverEl.dataset.state = 'offline';
    serverLabel.textContent = 'Server offline';
    return;
  }
  serverEl.dataset.state = model.state === 'ready' ? 'ready' : model.state === 'error' ? 'offline' : 'connecting';
  serverLabel.textContent =
    model.state === 'ready'
      ? `Modell bereit · ${(model.device ?? 'cpu').toUpperCase()}`
      : model.state === 'error'
        ? 'Modell fehlt'
        : 'Modell lädt …';
  serverEl.title = model.error ?? model.checkpoint;
}

const live = new LiveController(transcript, showModel);
const file = new FileController(transcript);

async function checkHealth(): Promise<void> {
  window.clearTimeout(healthTimer);
  let ready = false;
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}api/health`, { cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    const data = (await res.json()) as { model: ModelStatus; max_upload_mb: number; max_video_seconds: number };
    showModel(data.model);
    live.setModelAlert(data.model);
    file.setLimits(data.max_upload_mb, data.max_video_seconds);
    ready = data.model.state === 'ready';
  } catch {
    showModel(null);
  }
  healthTimer = window.setTimeout(checkHealth, ready ? 30000 : 4000);
}
void checkHealth();

// -------------------------------------------------------------------- Tabs
const tabs = [$<HTMLButtonElement>('tab-live'), $<HTMLButtonElement>('tab-file')];
const panels = [$('panel-live'), $('panel-file')];
const indicator = document.querySelector<HTMLElement>('.tabs-indicator')!;

function selectTab(index: number): void {
  tabs.forEach((tab, i) => {
    const active = i === index;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    panels[i].hidden = !active;
  });
  indicator.style.transform = `translateX(${index * 100}%)`;
  // Kamera nicht unsichtbar im Hintergrund weiterlaufen lassen
  if (index !== 0 && live.isRunning) {
    live.stop();
    toast('Kamera ausgeschaltet');
  }
}

tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => selectTab(i));
  tab.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const next = (i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
    selectTab(next);
    tabs[next].focus();
  });
});

// ---------------------------------------------------------- Empfindlichkeit
const sensitivity = $<HTMLInputElement>('sensitivity');
const stored = Number(localStorage.getItem('lipreader.sensitivity'));
if (stored >= 1 && stored <= 10) sensitivity.value = String(stored);
function applySensitivity(): void {
  const v = Number(sensitivity.value);
  live.setSensitivity(v);
  file.sensitivity = v;
  localStorage.setItem('lipreader.sensitivity', String(v));
}
sensitivity.addEventListener('input', applySensitivity);
applySensitivity();

// --------------------------------------------------------------- Transkript
$('btn-copy').addEventListener('click', async () => {
  const text = transcript.toText();
  if (!text) return toast('Noch nichts zum Kopieren');
  try {
    await navigator.clipboard.writeText(text);
    toast('Transkript kopiert');
  } catch {
    toast('Kopieren nicht erlaubt');
  }
});

$('btn-download').addEventListener('click', () => {
  if (!transcript.recognised.length) return toast('Noch nichts zum Herunterladen');
  transcript.download();
});

$('btn-clear').addEventListener('click', () => {
  if (!transcript.recognised.length) return;
  if (confirm('Transkript leeren? Die erkannten Sätze gehen verloren.')) transcript.clear();
});
