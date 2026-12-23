import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { isRtl, isSupportedLocale, type Locale } from '@amos/shared';
import en from './locales/en.json';
import ar from './locales/ar.json';

const STORAGE_KEY = 'amos.locale';

/** localStorage can throw (privacy modes, disabled storage); never let that break the UI. */
function readStored(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeStored(value: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch {
    /* storage unavailable: locale simply is not persisted */
  }
}

function initialLocale(): Locale {
  const stored = readStored();
  return isSupportedLocale(stored) ? stored : 'en';
}

/** Applies language and text direction to the document root (RTL support for Arabic). */
export function applyLocale(locale: Locale): void {
  document.documentElement.lang = locale;
  document.documentElement.dir = isRtl(locale) ? 'rtl' : 'ltr';
  writeStored(locale);
}

export async function initI18n(): Promise<typeof i18next> {
  const lng = initialLocale();
  await i18next.use(initReactI18next).init({
    resources: { en: { translation: en }, ar: { translation: ar } },
    lng,
    fallbackLng: 'en',
    interpolation: { escapeValue: false }, // React already escapes output (XSS-safe).
  });
  applyLocale(lng);
  i18next.on('languageChanged', (l) => {
    if (isSupportedLocale(l)) applyLocale(l);
  });
  return i18next;
}
