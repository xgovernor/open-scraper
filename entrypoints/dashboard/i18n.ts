import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../../shared/i18n/en.json';
import bn from '../../shared/i18n/bn.json';
import { getDirection, resolveLanguage, type TranslationResources } from '../../shared/i18n';
import type { LanguageSetting, SupportedLocale } from '../../shared/types';

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation';
    resources: {
      translation: TranslationResources;
    };
  }
}

export const AG_GRID_LOCALE_BN: Record<string, string> = {
  filterOoo: 'ফিল্টার...',
  equals: 'সমান',
  notEqual: 'সমান নয়',
  blank: 'খালি',
  notBlank: 'খালি নয়',
  contains: 'ধারণ করে',
  notContains: 'ধারণ করে না',
  startsWith: 'শুরু হয়',
  endsWith: 'শেষ হয়',
  andCondition: 'এবং',
  orCondition: 'অথবা',
  applyFilter: 'প্রয়োগ',
  resetFilter: 'রিসেট',
  clearFilter: 'মুছুন',
  cancelFilter: 'বাতিল',
  noRowsToShow: 'দেখানোর মতো কোনো সারি নেই',
  loadingOoo: 'লোড হচ্ছে...',
  pinColumn: 'কলাম পিন করুন',
  autosizeThiscolumn: 'এই কলাম অটো-সাইজ',
  autosizeAllColumns: 'সব কলাম অটো-সাইজ',
  resetColumns: 'কলাম রিসেট',
  sortAscending: 'আরোহী ক্রম',
  sortDescending: 'অবরোহী ক্রম',
  clearSort: 'সাজানো বাতিল'
};

export function applyDocumentLocale(locale: SupportedLocale): void {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = locale;
  document.documentElement.dir = getDirection(locale);
}

export function setActiveLanguage(setting: LanguageSetting): SupportedLocale {
  const resolved = resolveLanguage(setting);
  if (i18next.language !== resolved) {
    void i18next.changeLanguage(resolved);
  }
  applyDocumentLocale(resolved);
  return resolved;
}

const initialLocale = resolveLanguage('auto');
applyDocumentLocale(initialLocale);

void i18next.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    bn: { translation: bn }
  },
  lng: initialLocale,
  fallbackLng: 'en',
  interpolation: {
    escapeValue: false
  }
});

export default i18next;
