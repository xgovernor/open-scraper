import type { TFunction } from 'i18next';
import { resolveFieldValue } from '../../../core/transforms';
import type {
  BlockReasonCode,
  CrawlMode,
  ExtensionSettings,
  FieldDef,
  PreExtractAction,
  ScrapedRow,
  SessionConfig,
  SessionState,
  UrlQueueConfig
} from '../../../shared/types';
import type { ExportFormatOptions } from '../../../storage/export';

export type UiCrawlMode = CrawlMode | 'single-page';
export type ScrapeMode = 'list' | 'details';

export interface AdvancedSettings {
  mode: UiCrawlMode;
  scrapeMode: ScrapeMode;
  sessionName: string;
  urlTemplate: string;
  urlQueue?: UrlQueueConfig;
  nextSelector: string;
  virtualScroll?: boolean;
  preExtractActions?: PreExtractAction[];
  delayMs: number;
  jitterMs: number;
  timeoutMs: number;
  maxRetries: number;
  maxPages: number;
  concurrency: number;
  dedupeKeyFieldId: string;
  detailUrlFieldId: string;
  detailSampleCount: number;
}

export const DEFAULT_SETTINGS: AdvancedSettings = {
  mode: 'single-page',
  scrapeMode: 'list',
  sessionName: '',
  urlTemplate: '',
  nextSelector: '',
  virtualScroll: false,
  preExtractActions: [],
  delayMs: 1000,
  jitterMs: 400,
  timeoutMs: 15000,
  maxRetries: 3,
  maxPages: 5000,
  concurrency: 1,
  dedupeKeyFieldId: '',
  detailUrlFieldId: '',
  detailSampleCount: 5
};

export interface RecoveryState {
  reason: 'tab-closed' | 'blocked';
  resumeUrl: string;
  message?: string;
}

export interface StorageSummary {
  sessions: number;
  rows: number;
  logs: number;
}

export interface DetailSamplingProgress {
  current: number;
  total: number;
}

export type LabelSpec = { render: (t: TFunction) => string };
export type MessageSetter = (value: string | ((tr: TFunction) => string)) => void;

export class RunInterruptedError extends Error {
  kind: 'stop' | 'pause' | 'tab-lost';

  constructor(kind: 'stop' | 'pause' | 'tab-lost') {
    super(`Run interrupted: ${kind}`);
    this.name = 'RunInterruptedError';
    this.kind = kind;
  }
}

export function uid(): string {
  return `field_${Math.random().toString(36).slice(2, 8)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function csvName(session: SessionState): string {
  return `openscrape-${session.id}.csv`;
}

export function jsonlName(session: SessionState): string {
  return `openscrape-${session.id}.jsonl`;
}

export function ensureTotals(totals?: Partial<SessionState['totals']> | null): SessionState['totals'] {
  return {
    pagesVisited: totals?.pagesVisited ?? 0,
    rowsExtracted: totals?.rowsExtracted ?? 0,
    rowsSaved: totals?.rowsSaved ?? 0,
    duplicates: totals?.duplicates ?? 0,
    detailsVisited: totals?.detailsVisited ?? 0,
    detailsSaved: totals?.detailsSaved ?? 0,
    detailsFailed: totals?.detailsFailed ?? 0
  };
}

export function buildSession(config: SessionConfig): SessionState {
  const ts = nowIso();
  return {
    id: crypto.randomUUID(),
    config,
    status: 'idle',
    phase: 'list',
    createdAt: ts,
    updatedAt: ts,
    currentPageIndex: 0,
    detailCursor: 0,
    totals: ensureTotals()
  };
}

const BLOCK_REASON_CODES = new Set<BlockReasonCode>([
  'captcha',
  'access_denied',
  'rate_limit',
  'bot_verification',
  'login_wall'
]);

export function formatBlockedReason(t: TFunction, reason: string): string {
  if (BLOCK_REASON_CODES.has(reason as BlockReasonCode)) {
    return t(`blocked.${reason as BlockReasonCode}`);
  }
  return reason;
}

export function isTabGoneError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
  return (
    msg.includes('no tab with id') ||
    (msg.includes('tab') && (msg.includes('not found') || msg.includes('closed') || msg.includes('was removed'))) ||
    msg.includes('receiving end does not exist') ||
    msg.includes('could not establish connection') ||
    msg.includes('message channel closed') ||
    msg.includes('message port closed') ||
    msg.includes('extension context invalidated') ||
    (msg.includes('frame with id') && msg.includes('removed'))
  );
}

export function formatRuntimeError(t: TFunction, raw: string): string {
  if (raw === 'PICKER_CANCELLED') return t('picker.cancelled');
  if (raw === 'Invalid URL range') return t('messages.invalidUrlRange');
  return raw;
}

export function normalizeDetailUrl(value: string, baseUrl: string): string | null {
  const raw = String(value || '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw, baseUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.hash = '';
    return u.toString();
  } catch {
    return null;
  }
}

export function getRowDetailUrl(
  row: ScrapedRow,
  fieldId: string,
  baseUrl: string,
  fields?: FieldDef[]
): string | null {
  if (!fieldId) return null;
  const field = fields?.find((f) => f.id === fieldId);
  const raw = field && fields ? resolveFieldValue(row, field, fields, baseUrl) : row[fieldId] ?? '';
  return normalizeDetailUrl(raw, baseUrl);
}

export function mergeDetailPreviewIntoRows(
  rows: ScrapedRow[],
  detailPreviewByUrl: Record<string, ScrapedRow>,
  detailFields: FieldDef[],
  detailUrlFieldId: string,
  baseUrl: string,
  listFields?: FieldDef[]
): ScrapedRow[] {
  if (
    rows.length === 0 ||
    detailFields.length === 0 ||
    !detailUrlFieldId ||
    Object.keys(detailPreviewByUrl).length === 0
  ) {
    return rows;
  }

  const activeDetailIds = new Set(detailFields.map((f) => f.id));
  let changed = false;

  const next = rows.map((row) => {
    const url = getRowDetailUrl(row, detailUrlFieldId, baseUrl, listFields);
    if (!url) return row;
    const sampled = detailPreviewByUrl[url];
    if (!sampled) return row;

    let mergedRow: ScrapedRow | null = null;
    for (const [key, val] of Object.entries(sampled)) {
      if (!activeDetailIds.has(key) || !val) continue;
      if (row[key] && String(row[key]).trim()) continue;
      if (!mergedRow) mergedRow = { ...row };
      mergedRow[key] = val;
    }
    if (!mergedRow) return row;
    changed = true;
    return mergedRow;
  });

  return changed ? next : rows;
}

export function getSessionExportFields(session: SessionState, overrideListFields?: FieldDef[]): FieldDef[] {
  const baseFields = overrideListFields && overrideListFields.length > 0 ? overrideListFields : session.config.fields;
  if (!session.config.detail?.enabled) return baseFields;
  const existingIds = new Set(baseFields.map((f) => f.id));
  const detailCols = (session.config.detail.fields || []).filter((f) => !existingIds.has(f.id));
  return [...baseFields, ...detailCols];
}

export function getExportFormatOptions(ext: ExtensionSettings): ExportFormatOptions {
  return {
    delimiter: ext.csvDelimiter,
    includeBom: ext.csvIncludeBom,
    includeSourceUrl: ext.includeSourceUrl,
    emptyValue: ext.emptyCellValue,
    formulaGuard: Boolean(ext.csvFormulaGuard)
  };
}

export function buildExportSignature(
  sessionId: string,
  fields: FieldDef[],
  opts: ExportFormatOptions
): string {
  return JSON.stringify({
    sessionId,
    fields: fields.map((f) => [f.id, f.name, f.transforms ?? null, f.derivedFrom ?? null, Boolean(f.hidden)]),
    delimiter: opts.delimiter ?? ',',
    includeBom: Boolean(opts.includeBom),
    includeSourceUrl: opts.includeSourceUrl ?? true,
    emptyValue: opts.emptyValue ?? '',
    formulaGuard: Boolean(opts.formulaGuard)
  });
}
