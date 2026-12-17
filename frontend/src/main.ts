import './styles.css';
import { FileController } from './file';
import { applyI18n, getLocale, onLocaleChange, setLocale, t, type Locale } from './i18n';
import { LiveController } from './live';
import type { ModelStatus, Spoken } from './lib/socket';
import { Transcript } from './lib/transcript';
import { $, toast } from './ui';

applyI18n();

const transcript = new Transcript($<HTMLOListElement>('entries'), $('transcript-empty'), $('transcript-count'));

// ------------------------------------------------------------- Server-Status
const serverEl = $('server-status');
const serverLabel = $('server-label');
let healthTimer = 0;
let lastModel: ModelStatus | null | undefined;

function showModel(model: ModelStatus | null): void {
  lastModel = model;
  if (!model) {
    serverEl.dataset.state = 'offline';
    serverLabel.textContent = t('server_offline');
    updateLanguageOptions();
    return;
  }
  const langs = (['en', 'de'] as const).filter((l) => model.languages?.[l]).map((l) => l.toUpperCase());
  const usable = model.state === 'ready' || langs.length > 0;
  serverEl.dataset.state = usable ? 'ready' : model.state === 'error' ? 'offline' : 'connecting';
  serverLabel.textContent = usable
    ? t('server_ready', { langs: langs.join(' + ') || '–', device: (model.device ?? 'cpu').toUpperCase() })
    : model.state === 'error'
      ? t('server_missing')
      : t('server_loading');
  serverEl.title = Object.values(model.models ?? {})
    .map((m) => m.error)
    .filter(Boolean)
    .join('\n');
  updateLanguageOptions();
}

function onModel(model: ModelStatus): void {
  showModel(model);
  live.setModelAlert(model);
}

const live = new LiveController(transcript, onModel);
const file = new FileController(transcript);

async function checkHealth(): Promise<void> {
  window.clearTimeout(healthTimer);
  let settled = false;
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}api/health`, { cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    const data = (await res.json()) as { model: ModelStatus; max_upload_mb: number; max_video_seconds: number };
    onModel(data.model);
    file.setLimits(data.max_upload_mb, data.max_video_seconds);
    settled = data.model.state === 'ready' || data.model.state === 'error';
  } catch {
    showModel(null);
  }
  healthTimer = window.setTimeout(checkHealth, settled ? 30000 : 4000);
}

// ------------------------------------------------------ Gesprochene Sprache
const SPOKEN_KEY = 'lipreader.spoken';
const selects = [...document.querySelectorAll<HTMLSelectElement>('select[data-spoken]')];
const storedSpoken = localStorage.getItem(SPOKEN_KEY);
let spoken: Spoken =
  storedSpoken === 'en' || storedSpoken === 'de' || storedSpoken === 'auto'
    ? storedSpoken
    : getLocale() === 'de'
      ? 'de'
      : 'en';

function updateLanguageOptions(): void {
  for (const select of selects) {
    for (const option of select.options) {
      const lang = option.value as Spoken;
      const name = t(`lang_${lang}`);
      const ok = lastModel?.languages?.[lang];
      const loading = lastModel && (lastModel.state === 'loading' || lastModel.state === 'idle');
      option.textContent = !lastModel || ok ? name : t(loading ? 'lang_loading' : 'lang_missing', { lang: name });
    }
    select.value = spoken;
  }
  $('fact-data').textContent = t(`fact_data_${spoken}`);
}

function setSpoken(lang: Spoken): void {
  spoken = lang;
  localStorage.setItem(SPOKEN_KEY, lang);
  live.setLanguage(lang);
  file.language = lang;
  updateLanguageOptions();
}

for (const select of selects) select.addEventListener('change', () => setSpoken(select.value as Spoken));
setSpoken(spoken);
void checkHealth();

// ------------------------------------------------------ Oberflächensprache
const uiButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-ui-lang]')];
function markLocale(): void {
  for (const b of uiButtons) b.setAttribute('aria-pressed', String(b.dataset.uiLang === getLocale()));
}
for (const b of uiButtons) b.addEventListener('click', () => setLocale(b.dataset.uiLang as Locale));
markLocale();
onLocaleChange(() => {
  markLocale();
  live.relabel();
  file.relabel();
  transcript.render();
  if (lastModel !== undefined) showModel(lastModel);
  else serverLabel.textContent = t('server_connecting');
  updateLanguageOptions();
});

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
    toast(t('toast_camera_off'));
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
  if (!text) return toast(t('toast_nothing_copy'));
  try {
    await navigator.clipboard.writeText(text);
    toast(t('toast_copied'));
  } catch {
    toast(t('toast_copy_denied'));
  }
});

$('btn-download').addEventListener('click', () => {
  if (!transcript.recognised.length) return toast(t('toast_nothing_download'));
  transcript.download();
});

$('btn-clear').addEventListener('click', () => {
  if (!transcript.recognised.length) return;
  if (confirm(t('confirm_clear'))) transcript.clear();
});
