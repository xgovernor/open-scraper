import {
  DEFAULT_EXTENSION_SETTINGS,
  type ExtensionSettings,
  type FieldDef,
  type FieldKind,
  type SessionDraft
} from './types';

const FIELD_KINDS: readonly FieldKind[] = ['text', 'link', 'image', 'attribute'];
const LANGS = ['auto', 'en', 'bn'] as const;
const THEMES = ['light', 'dark'] as const;
const DELIMS = [',', ';', '\t'] as const;

function isObj(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function isStr(value: unknown): value is string {
  return typeof value === 'string';
}
function isBool(value: unknown): value is boolean {
  return typeof value === 'boolean';
}
function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
function isStrArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isStr);
}

export function isFieldDef(value: unknown): value is FieldDef {
  if (!isObj(value)) return false;
  if (!isStr(value.id) || !isStr(value.name) || !isStr(value.selector)) return false;
  if (!isStr(value.kind) || !FIELD_KINDS.includes(value.kind as FieldKind)) return false;
  if (value.attribute !== undefined && !isStr(value.attribute)) return false;
  if (value.fallbacks !== undefined && !isStrArray(value.fallbacks)) return false;
  if (value.source !== undefined && value.source !== 'selector' && value.source !== 'jsonld' && value.source !== 'article-body') return false;
  if (value.path !== undefined && !isStr(value.path)) return false;
  // dna is optional and complex; accept object shape when present
  if (value.dna !== undefined && !isObj(value.dna)) return false;
  return true;
}

export function isFieldDefArray(value: unknown): value is FieldDef[] {
  return Array.isArray(value) && value.every(isFieldDef);
}

export function isSessionDraft(value: unknown): value is SessionDraft {
  if (!isObj(value)) return false;
  if (value.version !== 1) return false;
  if (!isStr(value.createdAt) || !isStr(value.updatedAt)) return false;
  if (!isStr(value.sourceUrl) || !isStr(value.pageTitle)) return false;
  if (!isStr(value.itemSelector)) return false;
  if (value.itemDna !== undefined && !isObj(value.itemDna)) return false;
  if (!isFieldDefArray(value.fields)) return false;
  if (value.dedupeKeyFieldId !== null && !isStr(value.dedupeKeyFieldId)) return false;
  if (!Array.isArray(value.previewRows) || !value.previewRows.every(isObj)) return false;
  return true;
}

export function normalizeExtensionSettings(value: unknown): ExtensionSettings {
  const v = isObj(value) ? value : {};
  const d = DEFAULT_EXTENSION_SETTINGS;
  const lang = isStr(v.language) && (LANGS as readonly string[]).includes(v.language) ? (v.language as ExtensionSettings['language']) : d.language;
  const theme = isStr(v.theme) && (THEMES as readonly string[]).includes(v.theme) ? (v.theme as ExtensionSettings['theme']) : d.theme;
  const delim = isStr(v.csvDelimiter) && (DELIMS as readonly string[]).includes(v.csvDelimiter) ? (v.csvDelimiter as ExtensionSettings['csvDelimiter']) : d.csvDelimiter;
  const num = (x: unknown, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER) =>
    isFiniteNum(x) ? Math.min(max, Math.max(min, Math.floor(x))) : fallback;
  return {
    version: 1,
    language: lang,
    theme,
    autoInspectOnOpen: isBool(v.autoInspectOnOpen) ? v.autoInspectOnOpen : d.autoInspectOnOpen,
    highlightOnInspect: isBool(v.highlightOnInspect) ? v.highlightOnInspect : d.highlightOnInspect,
    maxPreviewRows: num(v.maxPreviewRows, d.maxPreviewRows, 1, 500),
    autoDetectNext: isBool(v.autoDetectNext) ? v.autoDetectNext : d.autoDetectNext,
    defaultDelayMs: num(v.defaultDelayMs, d.defaultDelayMs, 0, 60000),
    defaultJitterMs: num(v.defaultJitterMs, d.defaultJitterMs, 0, 60000),
    defaultTimeoutMs: num(v.defaultTimeoutMs, d.defaultTimeoutMs, 1000, 120000),
    defaultMaxRetries: num(v.defaultMaxRetries, d.defaultMaxRetries, 0, 20),
    stopOnBlock: isBool(v.stopOnBlock) ? v.stopOnBlock : d.stopOnBlock,
    sandboxIncognito: isBool(v.sandboxIncognito) ? v.sandboxIncognito : d.sandboxIncognito,
    detailedLogging: isBool(v.detailedLogging) ? v.detailedLogging : d.detailedLogging,
    csvDelimiter: delim,
    csvIncludeBom: isBool(v.csvIncludeBom) ? v.csvIncludeBom : d.csvIncludeBom,
    includeSourceUrl: isBool(v.includeSourceUrl) ? v.includeSourceUrl : d.includeSourceUrl,
    emptyCellValue: isStr(v.emptyCellValue) ? v.emptyCellValue : d.emptyCellValue
  };
}
