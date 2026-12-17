// Oberflächensprache Deutsch/Englisch. Statischer Text trägt data-i18n="schlüssel",
// Attribute data-i18n-attr="aria-label:schlüssel;title:schlüssel". Alles Dynamische ruft t().

export type Locale = 'de' | 'en';

const de = {
  page_title: 'LipReader – Lippenlesen aus dem Kamerabild',
  brand_home: 'LipReader Startseite',
  tabs_label: 'Modus',
  tab_live: 'Live',
  tab_file: 'Datei',
  ui_lang_label: 'Sprache der Oberfläche',
  server_connecting: 'Verbinde …',
  server_offline: 'Server offline',
  server_ready: 'Bereit · {langs} · {device}',
  server_missing: 'Modell fehlt',
  server_loading: 'Modell lädt …',

  intro_eyebrow: 'Nur Bild, kein Ton',
  intro_title: 'Lippenlesen direkt aus dem Kamerabild',
  intro_lead: 'LipReader erkennt dein Gesicht und liest gesprochene Sätze von den Lippen ab – auf Englisch oder Deutsch.',
  notice_strong: 'Bitte beachten:',
  notice_text: 'Filme nur dein eigenes Gesicht oder Personen, die ausdrücklich eingewilligt haben.',
  fact_mic: 'Kein Mikrofon – die Seite fragt nur die Kamera an.',
  fact_data_en: 'An den Server gehen nur 96 × 96 px große Mund-Ausschnitte in Graustufen.',
  fact_data_de: 'An den Server geht nur das untere Gesicht (Nase bis Kinn), 96 × 96 px in Farbe – Augen und Stirn werden vorher grau übermalt.',
  fact_data_auto: 'An den Server gehen der Mund in Graustufen und das untere Gesicht in Farbe (je 96 × 96 px) – Augen und Stirn werden vorher grau übermalt.',
  fact_store: 'Nichts wird gespeichert, alles läuft im Arbeitsspeicher.',
  btn_camera: 'Kamera starten',
  btn_camera_starting: 'Startet …',
  btn_retry: 'Erneut versuchen',

  spoken_label: 'Gesprochen',
  lang_en: 'Englisch',
  lang_de: 'Deutsch',
  lang_auto: 'Erkennen (EN/DE)',
  lang_loading: '{lang} (lädt …)',
  lang_missing: '{lang} (nicht geladen)',

  preview_caption: 'An Server',
  preview_label: 'Ausschnitt, der an den Server geht',
  status_ready: 'Bereit',
  status_reading: 'Liest ab',
  status_processing: 'Verarbeitet',
  meter_title: 'Lippenbewegung – Markierung = Startschwelle',
  btn_start: 'Start',
  btn_stop: 'Stopp',
  auto_toggle: 'Automatisch',
  sensitivity: 'Empfindlichkeit',
  btn_camera_off: 'Kamera aus',
  alert_noface: 'Kein Gesicht im Bild – schau in die Kamera.',
  alert_multiface: 'Mehrere Gesichter – gelesen wird das größte.',
  alert_dark: 'Zu dunkel – mehr Licht aufs Gesicht.',
  alert_offline: 'Server nicht erreichbar – neuer Versuch läuft.',
  alert_model_loading: 'Das Lippenlese-Modell wird auf dem Server noch geladen …',
  alert_model_error: 'Modell nicht verfügbar: {error}',
  alert_lang_missing: 'Für „{lang}“ ist auf dem Server kein Modell geladen.',
  landmarker_error: 'Gesichtserkennung konnte nicht geladen werden. Lade die Seite neu oder probiere einen anderen Browser.',
  cam_insecure: 'Die Kamera funktioniert nur über HTTPS (oder auf localhost). Öffne die Seite über https://.',
  cam_unsupported: 'Dieser Browser unterstützt keinen Kamerazugriff.',
  cam_denied:
    'Kamerazugriff verweigert. Erlaube die Kamera in den Website-Einstellungen deines Browsers (Schloss-Symbol in der Adressleiste) und versuche es erneut.',
  cam_notfound: 'Keine passende Kamera gefunden.',
  cam_busy: 'Die Kamera wird gerade von einer anderen Anwendung benutzt.',
  cam_unknown: 'Kamera konnte nicht gestartet werden ({name}).',
  toast_camera_off: 'Kamera ausgeschaltet',

  file_eyebrow: 'Datei-Modus',
  file_title: 'Video komplett transkribieren',
  file_lead:
    'MP4 hierher ziehen oder auswählen. Der Server entfernt die Tonspur vor der Verarbeitung, schneidet das Gesicht selbst aus und speichert nichts.',
  btn_choose_file: 'Datei wählen',
  file_limit: 'Max. {mb} MB · bis {min} Minuten',
  btn_transcribe: 'Transkribieren',
  btn_cancel: 'Abbrechen',
  speech_only: 'Nur Sprechpassagen',
  btn_other_file: 'Andere Datei',
  file_not_video: 'Das ist keine Videodatei. Bitte eine .mp4 wählen.',
  file_too_big: 'Die Datei ist {size} groß – erlaubt sind {max}.',
  prog_ready: 'Bereit',
  prog_upload: 'Hochladen {p} %',
  prog_uploaded: 'Hochgeladen',
  prog_queued: 'In Warteschlange …',
  prog_prepare: 'Tonspur wird entfernt …',
  prog_faces: 'Gesicht verfolgen {p} %',
  prog_read: 'Lippen lesen {done}/{total}',
  prog_failed: 'Fehlgeschlagen',
  prog_cancelled: 'Abgebrochen',
  prog_done_one: 'Fertig · 1 Abschnitt in {s} s',
  prog_done_many: 'Fertig · {n} Abschnitte in {s} s',
  info_audio_removed: 'Tonspur entfernt – gelesen wird nur das Bild.',
  info_rotated: 'Video war um {deg}° gedreht und wurde ausgerichtet.',
  upload_server_error: 'Server-Fehler {status}',
  upload_unreachable: 'Server nicht erreichbar.',

  transcript_title: 'Transkript',
  btn_copy: 'Kopieren',
  btn_clear: 'Leeren',
  transcript_empty: 'Noch nichts erkannt. Neue Sätze erscheinen hier oben – live aus der Kamera oder aus einem Video.',
  entry_queued: 'Wartet auf Server …',
  entry_pending: 'Verarbeitet …',
  entry_empty: 'Nichts erkannt',
  entry_error: 'Fehler',
  err_connection_lost: 'Verbindung unterbrochen',
  err_dropped: 'Verworfen – Server offline',
  err_cancelled: 'Abgebrochen',
  err_not_processed: 'Nicht verarbeitet',
  src_live: 'Live',
  src_file: 'Datei',
  manual: 'manuell',
  export_title: 'LipReader – Transkript',
  export_date: 'Exportiert: {date}',
  export_file: 'lipreader-transkript-{date}.txt',
  toast_nothing_copy: 'Noch nichts zum Kopieren',
  toast_copied: 'Transkript kopiert',
  toast_copy_denied: 'Kopieren nicht erlaubt',
  toast_nothing_download: 'Noch nichts zum Herunterladen',
  confirm_clear: 'Transkript leeren? Die erkannten Sätze gehen verloren.',

  footer_html:
    'Englisch liest <a href="https://github.com/mpc001/auto_avsr" rel="noopener noreferrer" target="_blank">Auto-AVSR</a> (LRS3), Deutsch <a href="https://github.com/Sindhu-Hegde/multivsr" rel="noopener noreferrer" target="_blank">MultiVSR</a> (Universität Oxford). Ergebnisse sind Schätzungen und können falsch sein.',
};

export type Key = keyof typeof de;

const en: Record<Key, string> = {
  page_title: 'LipReader – lip reading from your camera',
  brand_home: 'LipReader home',
  tabs_label: 'Mode',
  tab_live: 'Live',
  tab_file: 'File',
  ui_lang_label: 'Interface language',
  server_connecting: 'Connecting …',
  server_offline: 'Server offline',
  server_ready: 'Ready · {langs} · {device}',
  server_missing: 'Model missing',
  server_loading: 'Model loading …',

  intro_eyebrow: 'Picture only, no sound',
  intro_title: 'Lip reading straight from your camera',
  intro_lead: 'LipReader finds your face and reads spoken sentences from your lips – in English or German.',
  notice_strong: 'Please note:',
  notice_text: 'Only film your own face or people who have explicitly agreed to it.',
  fact_mic: 'No microphone – the page only asks for the camera.',
  fact_data_en: 'Only 96 × 96 px greyscale crops of your mouth are sent to the server.',
  fact_data_de: 'Only your lower face (nose to chin) is sent, 96 × 96 px in colour – eyes and forehead are painted grey first.',
  fact_data_auto: 'Your mouth in greyscale and your lower face in colour (96 × 96 px each) are sent – eyes and forehead are painted grey first.',
  fact_store: 'Nothing is stored – everything stays in memory.',
  btn_camera: 'Start camera',
  btn_camera_starting: 'Starting …',
  btn_retry: 'Try again',

  spoken_label: 'Spoken',
  lang_en: 'English',
  lang_de: 'German',
  lang_auto: 'Detect (EN/DE)',
  lang_loading: '{lang} (loading …)',
  lang_missing: '{lang} (not loaded)',

  preview_caption: 'To server',
  preview_label: 'Crop that is sent to the server',
  status_ready: 'Ready',
  status_reading: 'Reading',
  status_processing: 'Processing',
  meter_title: 'Lip movement – marker = start threshold',
  btn_start: 'Start',
  btn_stop: 'Stop',
  auto_toggle: 'Automatic',
  sensitivity: 'Sensitivity',
  btn_camera_off: 'Camera off',
  alert_noface: 'No face in view – look at the camera.',
  alert_multiface: 'Several faces – the largest one is read.',
  alert_dark: 'Too dark – put more light on your face.',
  alert_offline: 'Server unreachable – retrying.',
  alert_model_loading: 'The lip-reading model is still loading on the server …',
  alert_model_error: 'Model not available: {error}',
  alert_lang_missing: 'No model for “{lang}” is loaded on the server.',
  landmarker_error: 'Face detection could not be loaded. Reload the page or try another browser.',
  cam_insecure: 'The camera only works over HTTPS (or on localhost). Open the page via https://.',
  cam_unsupported: 'This browser does not support camera access.',
  cam_denied:
    'Camera access denied. Allow the camera in your browser’s site settings (lock icon in the address bar) and try again.',
  cam_notfound: 'No suitable camera found.',
  cam_busy: 'The camera is being used by another application.',
  cam_unknown: 'The camera could not be started ({name}).',
  toast_camera_off: 'Camera turned off',

  file_eyebrow: 'File mode',
  file_title: 'Transcribe a whole video',
  file_lead:
    'Drop an MP4 here or choose one. The server removes the audio track first, crops the face itself and stores nothing.',
  btn_choose_file: 'Choose file',
  file_limit: 'Max. {mb} MB · up to {min} minutes',
  btn_transcribe: 'Transcribe',
  btn_cancel: 'Cancel',
  speech_only: 'Speech only',
  btn_other_file: 'Other file',
  file_not_video: 'That is not a video file. Please choose an .mp4.',
  file_too_big: 'The file is {size} – the limit is {max}.',
  prog_ready: 'Ready',
  prog_upload: 'Uploading {p} %',
  prog_uploaded: 'Uploaded',
  prog_queued: 'Queued …',
  prog_prepare: 'Removing audio track …',
  prog_faces: 'Tracking face {p} %',
  prog_read: 'Reading lips {done}/{total}',
  prog_failed: 'Failed',
  prog_cancelled: 'Cancelled',
  prog_done_one: 'Done · 1 section in {s} s',
  prog_done_many: 'Done · {n} sections in {s} s',
  info_audio_removed: 'Audio track removed – only the picture is read.',
  info_rotated: 'The video was rotated by {deg}° and has been straightened.',
  upload_server_error: 'Server error {status}',
  upload_unreachable: 'Server unreachable.',

  transcript_title: 'Transcript',
  btn_copy: 'Copy',
  btn_clear: 'Clear',
  transcript_empty: 'Nothing recognised yet. New sentences appear here at the top – live from the camera or from a video.',
  entry_queued: 'Waiting for server …',
  entry_pending: 'Processing …',
  entry_empty: 'Nothing recognised',
  entry_error: 'Error',
  err_connection_lost: 'Connection lost',
  err_dropped: 'Dropped – server offline',
  err_cancelled: 'Cancelled',
  err_not_processed: 'Not processed',
  src_live: 'Live',
  src_file: 'File',
  manual: 'manual',
  export_title: 'LipReader – transcript',
  export_date: 'Exported: {date}',
  export_file: 'lipreader-transcript-{date}.txt',
  toast_nothing_copy: 'Nothing to copy yet',
  toast_copied: 'Transcript copied',
  toast_copy_denied: 'Copying not allowed',
  toast_nothing_download: 'Nothing to download yet',
  confirm_clear: 'Clear the transcript? The recognised sentences will be lost.',

  footer_html:
    'English is read by <a href="https://github.com/mpc001/auto_avsr" rel="noopener noreferrer" target="_blank">Auto-AVSR</a> (LRS3), German by <a href="https://github.com/Sindhu-Hegde/multivsr" rel="noopener noreferrer" target="_blank">MultiVSR</a> (University of Oxford). Results are estimates and can be wrong.',
};

const DICT: Record<Locale, Record<Key, string>> = { de, en };
const STORE = 'lipreader.ui';
const listeners = new Set<(locale: Locale) => void>();

function initial(): Locale {
  const saved = localStorage.getItem(STORE);
  if (saved === 'de' || saved === 'en') return saved;
  return navigator.language?.toLowerCase().startsWith('de') ? 'de' : 'en';
}

let locale: Locale = initial();

export function getLocale(): Locale {
  return locale;
}

/** Für Intl: Zahlen und Uhrzeiten im passenden Format. */
export function intlLocale(): string {
  return locale === 'de' ? 'de-DE' : 'en-GB';
}

export function t(key: Key, params?: Record<string, string | number>): string {
  let text = DICT[locale][key] ?? DICT.de[key] ?? key;
  if (params) for (const [k, v] of Object.entries(params)) text = text.replaceAll(`{${k}}`, String(v));
  return text;
}

export function applyI18n(root: ParentNode = document): void {
  document.documentElement.lang = locale;
  document.title = t('page_title');
  for (const el of root.querySelectorAll<HTMLElement>('[data-i18n]')) {
    el.textContent = t(el.dataset.i18n as Key);
  }
  // Nur für eigene, feste Texte (Links im Fuß) – nie für Server- oder Nutzerdaten
  for (const el of root.querySelectorAll<HTMLElement>('[data-i18n-html]')) {
    el.innerHTML = t(el.dataset.i18nHtml as Key);
  }
  for (const el of root.querySelectorAll<HTMLElement>('[data-i18n-attr]')) {
    for (const pair of el.dataset.i18nAttr!.split(';')) {
      const [attr, key] = pair.split(':');
      el.setAttribute(attr.trim(), t(key.trim() as Key));
    }
  }
}

export function setLocale(next: Locale): void {
  if (next === locale) return;
  locale = next;
  localStorage.setItem(STORE, next);
  applyI18n();
  for (const fn of listeners) fn(next);
}

export function onLocaleChange(fn: (locale: Locale) => void): void {
  listeners.add(fn);
}
