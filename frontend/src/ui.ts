import { intlLocale } from './i18n';

export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} fehlt im Markup`);
  return el as T;
}

let toastTimer = 0;

/** Kurze Rückmeldung unten links; blendet nur über opacity/transform ein und aus. */
export function toast(message: string): void {
  const el = $('toast');
  el.textContent = message;
  el.dataset.show = 'true';
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.dataset.show = 'false'), 2200);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toLocaleString(intlLocale(), { maximumFractionDigits: 1 })} MB`;
}
