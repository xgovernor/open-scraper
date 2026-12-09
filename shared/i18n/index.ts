import en from './en.json';
import bn from './bn.json';
import type { LanguageSetting, SupportedLocale } from '../types';

export type TranslationResources = typeof en;

export const LOCALE_RESOURCES: Record<SupportedLocale, TranslationResources> = {
  en,
  bn
};

export const SUPPORTED_LANGUAGES: Array<{ code: SupportedLocale; nativeLabel: string }> = [
  { code: 'en', nativeLabel: 'English' },
  { code: 'bn', nativeLabel: 'বাংলা' }
];

export const RTL_LOCALES = new Set<string>(['ar', 'he', 'fa', 'ur']);

export function getDirection(locale: SupportedLocale): 'ltr' | 'rtl' {
  return RTL_LOCALES.has(locale) ? 'rtl' : 'ltr';
}

export function detectBrowserLocale(): SupportedLocale {
  const browserApi = (globalThis as { browser?: { i18n?: { getUILanguage?: () => string } } }).browser;
  const raw =
    browserApi?.i18n?.getUILanguage?.() ||
    (typeof navigator !== 'undefined' ? navigator.language : '') ||
    'en';
  const base = raw.toLowerCase().split(/[-_]/)[0];
  return base === 'bn' ? 'bn' : 'en';
}

export function resolveLanguage(setting?: LanguageSetting): SupportedLocale {
  if (setting === 'en' || setting === 'bn') return setting;
  return detectBrowserLocale();
}

function lookupPath(obj: unknown, key: string): string | undefined {
  const parts = key.split('.');
  let cur: unknown = obj;
  for (const part of parts) {
    if (!cur || typeof cur !== 'object' || !(part in cur)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return typeof cur === 'string' ? cur : undefined;
}

/**
 * Lightweight, synchronous translator shared by background worker and tests
 * without requiring full i18next initialization in non-UI contexts.
 */
export function translateDirect(
  locale: SupportedLocale,
  key: string,
  params?: Record<string, string | number>
): string {
  const dict = LOCALE_RESOURCES[locale] ?? LOCALE_RESOURCES.en;
  let template: string | undefined;

  if (params && typeof params.count === 'number') {
    const suffix = params.count === 1 ? '_one' : '_other';
    template = lookupPath(dict, `${key}${suffix}`) ?? lookupPath(LOCALE_RESOURCES.en, `${key}${suffix}`);
  }
  if (template === undefined) {
    template = lookupPath(dict, key) ?? lookupPath(LOCALE_RESOURCES.en, key) ?? key;
  }

  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_, token: string) =>
    token in params ? String(params[token]) : `{{${token}}}`
  );
}
