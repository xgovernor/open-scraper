import {
  AI_LANGUAGES,
  DEFAULT_EXTENSION_SETTINGS,
  VALID_GRID_PAGE_SIZES,
  type AiLanguage,
  type CsvDelimiter,
  type ExtensionSettings,
  type GridPageSize,
  type LanguageSetting,
  type ThemeSetting
} from './types';

const VALID_LANGUAGES = new Set<LanguageSetting>(['auto', 'en', 'bn']);
const VALID_AI_LANGUAGES = new Set<AiLanguage>(AI_LANGUAGES);
const VALID_GRID_PAGE_SIZES_SET = new Set<number>(VALID_GRID_PAGE_SIZES);
const VALID_THEMES = new Set<ThemeSetting>(['light', 'dark']);
const VALID_DELIMITERS = new Set<CsvDelimiter>([',', ';', '\t']);

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(num)));
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function isSafeHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function sanitizeExtensionSettings(input: unknown): ExtensionSettings {
  const raw =
    input && typeof input === 'object' ? (input as Partial<Record<keyof ExtensionSettings, unknown>>) : {};
  const d = DEFAULT_EXTENSION_SETTINGS;

  const language: LanguageSetting =
    typeof raw.language === 'string' && VALID_LANGUAGES.has(raw.language as LanguageSetting)
      ? (raw.language as LanguageSetting)
      : d.language;

  const theme: ThemeSetting =
    typeof raw.theme === 'string' && VALID_THEMES.has(raw.theme as ThemeSetting)
      ? (raw.theme as ThemeSetting)
      : d.theme;

  const aiInputLanguage: AiLanguage =
    typeof raw.aiInputLanguage === 'string' && VALID_AI_LANGUAGES.has(raw.aiInputLanguage as AiLanguage)
      ? (raw.aiInputLanguage as AiLanguage)
      : d.aiInputLanguage;

  const aiOutputLanguage: AiLanguage =
    typeof raw.aiOutputLanguage === 'string' && VALID_AI_LANGUAGES.has(raw.aiOutputLanguage as AiLanguage)
      ? (raw.aiOutputLanguage as AiLanguage)
      : d.aiOutputLanguage;

  const gridPageSize: GridPageSize =
    typeof raw.gridPageSize === 'number' && VALID_GRID_PAGE_SIZES_SET.has(raw.gridPageSize)
      ? (raw.gridPageSize as GridPageSize)
      : d.gridPageSize;

  const csvDelimiter: CsvDelimiter =
    typeof raw.csvDelimiter === 'string' && VALID_DELIMITERS.has(raw.csvDelimiter as CsvDelimiter)
      ? (raw.csvDelimiter as CsvDelimiter)
      : d.csvDelimiter;

  const emptyCellValue =
    typeof raw.emptyCellValue === 'string' ? raw.emptyCellValue.slice(0, 64) : d.emptyCellValue;

  return {
    version: 1,
    language,
    theme,
    autoInspectOnOpen: asBool(raw.autoInspectOnOpen, d.autoInspectOnOpen),
    highlightOnInspect: asBool(raw.highlightOnInspect, d.highlightOnInspect),
    maxPreviewRows: clampInt(raw.maxPreviewRows, 10, 500, d.maxPreviewRows),
    autoDetectNext: asBool(raw.autoDetectNext, d.autoDetectNext),
    skipAdAnalyticsFrames: asBool(raw.skipAdAnalyticsFrames, d.skipAdAnalyticsFrames),
    defaultDelayMs: clampInt(raw.defaultDelayMs, 0, 120000, d.defaultDelayMs),
    defaultJitterMs: clampInt(raw.defaultJitterMs, 0, 60000, d.defaultJitterMs),
    defaultTimeoutMs: clampInt(raw.defaultTimeoutMs, 1000, 120000, d.defaultTimeoutMs),
    defaultMaxRetries: clampInt(raw.defaultMaxRetries, 0, 10, d.defaultMaxRetries),
    defaultConcurrency: clampInt(raw.defaultConcurrency, 1, 5, d.defaultConcurrency),
    blockHeavyAssets: asBool(raw.blockHeavyAssets, d.blockHeavyAssets),
    enableFastFetch: asBool(raw.enableFastFetch, d.enableFastFetch),
    enableBuiltInAiFallback: asBool(raw.enableBuiltInAiFallback, d.enableBuiltInAiFallback),
    aiInputLanguage,
    aiOutputLanguage,
    stopOnBlock: asBool(raw.stopOnBlock, d.stopOnBlock),
    sandboxIncognito: asBool(raw.sandboxIncognito, d.sandboxIncognito),
    detailedLogging: asBool(raw.detailedLogging, d.detailedLogging),
    gridPageSize,
    csvDelimiter,
    csvIncludeBom: asBool(raw.csvIncludeBom, d.csvIncludeBom),
    csvFormulaGuard: asBool(raw.csvFormulaGuard, d.csvFormulaGuard),
    includeSourceUrl: asBool(raw.includeSourceUrl, d.includeSourceUrl),
    emptyCellValue
  };
}
