import type { TFunction } from 'i18next';
import { hasActiveAgFilterModel, matchesAgFilterModel } from '../../../core/ag-filter-eval';
import { runBoundedPool } from '../../../core/fast-fetch';
import { createStreamingRowCleaner, isRowCleaningActive } from '../../../core/row-cleaning';
import { ensureTransformParsersLoaded } from '../../../core/transform-parsers';
import { getVisibleFields, resolveFieldValue } from '../../../core/transforms';
import { isSafeHttpUrl } from '../../../shared/validate';
import type {
  DashboardExtractPageResponse,
  DashboardFetchBinaryResponse
} from '../../../shared/protocol';
import type {
  ContainerDna,
  DatasetExportFormat,
  ExtensionSettings,
  FieldDef,
  RowCleaningConfig,
  ScrapedRow,
  SelectionPreview,
  SessionState,
  StoredRow,
  TargetTab
} from '../../../shared/types';
import {
  getAllSessions,
  getSessionLogs,
  iterateSessionRows,
  iterateSessionRowsSync
} from '../../../storage/db';
import {
  csvHeaderLine,
  downloadBlob,
  makeExportName,
  rowsToCsv,
  rowsToJsonArray,
  rowsToJsonObjects,
  rowsToJsonl,
  rowsToMarkdownTable,
  type ExportFormatOptions
} from '../../../storage/export';
import {
  appendTextFile,
  clearFile,
  deleteFile,
  deleteFilesByPrefix,
  downloadOpfsFile,
  hasOpfsFile
} from '../../../storage/opfs-export';
import { buildXlsxBlob, createXlsxSheetBuilder } from '../../../storage/xlsx';
import { buildZipBlob, sanitizeZipFilename, type ZipEntry } from '../../../storage/zip';
import {
  buildExportSignature,
  csvName,
  getExportFormatOptions,
  getSessionExportFields,
  jsonlName,
  mergeDetailPreviewIntoRows,
  nowIso,
  type AdvancedSettings,
  type MessageSetter
} from './types';

export interface OpfsExportTracker {
  signature: string | null;
}

export interface ExportRunOptions {
  unfiltered?: boolean;
  /** Exact visible rows from AG Grid when per-column filters are active and all rows are loaded in grid. */
  gridFilteredRows?: ScrapedRow[] | null;
  /** Raw AG Grid filter model evaluated across all IndexedDB pages when rows exceed the loaded grid page. */
  agFilterModel?: Record<string, unknown> | null;
}

export async function ensureSessionOpfsExports(
  session: SessionState,
  opts: ExportFormatOptions,
  tracker: OpfsExportTracker
): Promise<void> {
  const exportFields = getSessionExportFields(session);
  await ensureTransformParsersLoaded(exportFields);
  const hasCsv = await hasOpfsFile(csvName(session));
  if (!hasCsv) {
    await clearFile(csvName(session));
    await appendTextFile(csvName(session), csvHeaderLine(exportFields, opts));
  }
  const hasJsonl = await hasOpfsFile(jsonlName(session));
  if (!hasJsonl) {
    await clearFile(jsonlName(session));
  }
  tracker.signature = buildExportSignature(session.id, exportFields, opts);
}

export async function appendRowsToSessionOpfs(
  session: SessionState,
  rows: StoredRow[],
  opts: ExportFormatOptions
): Promise<void> {
  if (rows.length === 0) return;
  const exportFields = getSessionExportFields(session);
  await ensureTransformParsersLoaded(exportFields);
  await appendTextFile(csvName(session), rowsToCsv(rows, exportFields, false, opts));
  await appendTextFile(jsonlName(session), rowsToJsonl(rows, exportFields, opts));
}

export async function rebuildSessionOpfsExports(
  session: SessionState,
  opts: ExportFormatOptions,
  tracker: OpfsExportTracker
): Promise<void> {
  const exportFields = getSessionExportFields(session);
  await ensureTransformParsersLoaded(exportFields);
  await clearFile(csvName(session));
  await appendTextFile(csvName(session), csvHeaderLine(exportFields, opts));
  await clearFile(jsonlName(session));

  await iterateSessionRows(session.id, async (batch) => {
    await appendTextFile(csvName(session), rowsToCsv(batch, exportFields, false, opts));
    await appendTextFile(jsonlName(session), rowsToJsonl(batch, exportFields, opts));
  });

  tracker.signature = buildExportSignature(session.id, exportFields, opts);
}

export async function deleteSessionOpfsExports(
  session: SessionState,
  tracker: OpfsExportTracker
): Promise<void> {
  if (tracker.signature?.startsWith(`${session.id}|`)) {
    tracker.signature = null;
  }
  await Promise.all([deleteFile(csvName(session)), deleteFile(jsonlName(session))]);
}

export async function clearAllOpfsExports(tracker: OpfsExportTracker): Promise<void> {
  tracker.signature = null;
  await deleteFilesByPrefix('openscrape-');
}

export type ExportSource =
  | {
      kind: 'session';
      session: SessionState;
      fields: FieldDef[];
      filenameBase: string;
    }
  | {
      kind: 'preview';
      rows: StoredRow[];
      fields: FieldDef[];
      filenameBase: string;
    };

export interface ExportContext {
  getActiveSession: () => SessionState | null;
  getViewingSavedSessionId?: () => string | null;
  getCurrentPreview: () => SelectionPreview | null;
  getDraftFields: () => FieldDef[];
  getDetailFields: () => FieldDef[];
  getDetailPreviewByUrl?: () => Record<string, ScrapedRow>;
  getActiveTab: () => TargetTab | null;
  getSettings: () => AdvancedSettings;
  getExtensionSettings: () => ExtensionSettings;
  getRowCleaning?: () => RowCleaningConfig;
  getLoadedPageSize?: () => number;
  opfsTracker: OpfsExportTracker;
  sessionMatchesCurrent: (session: SessionState | null, preview: SelectionPreview | null) => boolean;
  isRecoveryPaused: (session: SessionState | null) => boolean;
  extractPage: (
    tabId: number,
    itemSelector: string,
    fields: FieldDef[],
    itemDna?: ContainerDna
  ) => Promise<DashboardExtractPageResponse>;
  setRunMessage: MessageSetter;
  translate: TFunction;
}

function toStoredPreviewRows(rows: ScrapedRow[], sourceUrl: string): StoredRow[] {
  const ts = nowIso();
  return rows.map((data, idx) => ({
    sessionId: 'preview',
    pageIndex: 1,
    sourceUrl,
    fingerprint: String(idx),
    dedupeKey: null,
    data,
    createdAt: ts
  }));
}

export async function resolveExportSource(
  ctx: ExportContext,
  runOpts?: ExportRunOptions
): Promise<ExportSource | null> {
  const sess = ctx.getActiveSession();
  const preview = ctx.getCurrentPreview();
  const fields = ctx.getDraftFields();
  const viewingSavedId = ctx.getViewingSavedSessionId?.() ?? null;
  const isViewingSaved = Boolean(sess && viewingSavedId && sess.id === viewingSavedId);

  if (
    sess &&
    (isViewingSaved || ctx.sessionMatchesCurrent(sess, preview) || ctx.isRecoveryPaused(sess)) &&
    sess.totals.rowsSaved > 0
  ) {
    const effective = getSessionExportFields(sess, fields);
    const baseName = makeExportName(sess, 'tmp').replace(/\.tmp$/, '');
    const loadedPageSize = ctx.getLoadedPageSize?.() ?? ctx.getExtensionSettings().gridPageSize ?? 500;
    if (!runOpts?.unfiltered && runOpts?.gridFilteredRows && sess.totals.rowsSaved <= loadedPageSize) {
      return {
        kind: 'preview',
        rows: toStoredPreviewRows(runOpts.gridFilteredRows, sess.config.startUrl || ''),
        fields: effective,
        filenameBase: baseName
      };
    }
    return {
      kind: 'session',
      session: sess,
      fields: effective,
      filenameBase: baseName
    };
  }

  if (!preview || fields.length === 0) {
    ctx.setRunMessage((tr) => tr('messages.noDataExport'));
    return null;
  }

  const detailFields = ctx.getDetailFields();
  const settings = ctx.getSettings();
  const effective =
    settings.scrapeMode === 'details' && detailFields.length > 0
      ? [
          ...fields.filter((f) => !(f as { __detail?: boolean }).__detail),
          ...detailFields.filter((f) => !fields.some((x) => x.id === f.id))
        ]
      : fields;

  const activeTab = ctx.getActiveTab();
  const slug =
    (activeTab?.title || 'openscrape').replace(/[^a-z0-9-_]+/gi, '_').slice(0, 40) || 'openscrape';

  if (!runOpts?.unfiltered && runOpts?.gridFilteredRows) {
    return {
      kind: 'preview',
      rows: toStoredPreviewRows(runOpts.gridFilteredRows, preview.pageUrl),
      fields: effective,
      filenameBase: slug
    };
  }

  let rawRows = preview.rows;
  let sourceUrl = preview.pageUrl;
  if (activeTab) {
    const extractableFields = fields.filter((f) => !f.derivedFrom);
    if (extractableFields.length > 0) {
      const res = await ctx.extractPage(activeTab.id, preview.itemSelector, extractableFields, preview.itemDna);
      if (res.ok) {
        rawRows = res.value.extraction.rows;
        sourceUrl = res.value.extraction.url;
      }
    }
  }

  const detailPreviewByUrl = ctx.getDetailPreviewByUrl?.() ?? {};
  const detailUrlFieldId = settings.detailUrlFieldId || fields.find((f) => f.kind === 'link')?.id || '';
  const mergedRawRows =
    settings.scrapeMode === 'details' && detailFields.length > 0
      ? mergeDetailPreviewIntoRows(rawRows, detailPreviewByUrl, detailFields, detailUrlFieldId, sourceUrl, fields)
      : rawRows;

  return {
    kind: 'preview',
    rows: toStoredPreviewRows(mergedRawRows, sourceUrl),
    fields: effective,
    filenameBase: slug
  };
}

function getEffectiveCleaning(
  ctx: ExportContext,
  source: ExportSource,
  runOpts?: ExportRunOptions
): RowCleaningConfig | null {
  if (runOpts?.unfiltered) return null;
  // When source is preview from gridFilteredRows, AG Grid already rendered post-cleaning rows
  if (source.kind === 'preview' && runOpts?.gridFilteredRows) return null;
  const cleaning = ctx.getRowCleaning?.();
  return isRowCleaningActive(cleaning) ? cleaning! : null;
}

function getEffectiveAgFilterModel(
  source: ExportSource,
  runOpts?: ExportRunOptions
): Record<string, unknown> | null {
  if (runOpts?.unfiltered) return null;
  if (source.kind === 'preview' && runOpts?.gridFilteredRows) return null;
  return hasActiveAgFilterModel(runOpts?.agFilterModel) ? runOpts!.agFilterModel! : null;
}

function createExportBatchFilter(
  fields: FieldDef[],
  cleaning: RowCleaningConfig | null,
  agFilterModel: Record<string, unknown> | null
): (batch: StoredRow[]) => StoredRow[] {
  const cleanBatch = createStreamingRowCleaner(fields, cleaning);
  if (!agFilterModel) return cleanBatch;
  return (batch: StoredRow[]) => {
    const cleaned = cleanBatch(batch);
    return cleaned.filter((row) => matchesAgFilterModel(row, fields, agFilterModel));
  };
}

export async function exportCsvData(ctx: ExportContext, runOpts?: ExportRunOptions): Promise<void> {
  const source = await resolveExportSource(ctx, runOpts);
  if (!source) return;
  await ensureTransformParsersLoaded(source.fields);
  const opts = getExportFormatOptions(ctx.getExtensionSettings());
  const cleaning = getEffectiveCleaning(ctx, source, runOpts);
  const agFilter = getEffectiveAgFilterModel(source, runOpts);
  const filterBatch = createExportBatchFilter(source.fields, cleaning, agFilter);

  if (source.kind === 'session') {
    const expectedSig = buildExportSignature(source.session.id, source.fields, opts);
    if (!cleaning && !agFilter && ctx.opfsTracker.signature === expectedSig) {
      const downloaded = await downloadOpfsFile(
        csvName(source.session),
        `${source.filenameBase}.csv`,
        'text/csv;charset=utf-8'
      );
      if (downloaded) {
        const count = source.session.totals.rowsSaved;
        ctx.setRunMessage((tr) => tr('messages.exportedCsv', { rows: tr('units.row', { count }) }));
        return;
      }
    }

    const parts: BlobPart[] = [csvHeaderLine(source.fields, opts)];
    let exportedCount = 0;
    await iterateSessionRowsSync(source.session.id, (batch) => {
      const cleaned = filterBatch(batch);
      if (cleaned.length > 0) {
        exportedCount += cleaned.length;
        parts.push(rowsToCsv(cleaned, source.fields, false, opts));
      }
    });
    downloadBlob(`${source.filenameBase}.csv`, new Blob(parts, { type: 'text/csv;charset=utf-8' }));
    ctx.setRunMessage((tr) => tr('messages.exportedCsv', { rows: tr('units.row', { count: exportedCount }) }));
    return;
  }

  const cleanedRows = filterBatch(source.rows);
  downloadBlob(
    `${source.filenameBase}.csv`,
    new Blob([rowsToCsv(cleanedRows, source.fields, true, opts)], { type: 'text/csv;charset=utf-8' })
  );
  ctx.setRunMessage((tr) => tr('messages.exportedCsv', { rows: tr('units.row', { count: cleanedRows.length }) }));
}

export async function exportSavedSession(
  session: SessionState,
  format: DatasetExportFormat,
  extensionSettings: ExtensionSettings,
  setRunMessage: MessageSetter
): Promise<void> {
  const fields = getSessionExportFields(session);
  await ensureTransformParsersLoaded(fields);
  const opts = getExportFormatOptions(extensionSettings);

  if (format === 'csv') {
    const filename = makeExportName(session, 'csv');
    const parts: BlobPart[] = [csvHeaderLine(fields, opts)];
    const count = await iterateSessionRowsSync(session.id, (batch) => {
      parts.push(rowsToCsv(batch, fields, false, opts));
    });
    if (count === 0) {
      setRunMessage((tr) => tr('messages.noDataExport'));
      return;
    }
    downloadBlob(filename, new Blob(parts, { type: 'text/csv;charset=utf-8' }));
    setRunMessage((tr) => tr('messages.exportedCsv', { rows: tr('units.row', { count }) }));
    return;
  }

  if (format === 'jsonl') {
    const filename = makeExportName(session, 'jsonl');
    const parts: BlobPart[] = [];
    const count = await iterateSessionRowsSync(session.id, (batch) => {
      parts.push(rowsToJsonl(batch, fields, opts));
    });
    if (count === 0) {
      setRunMessage((tr) => tr('messages.noDataExport'));
      return;
    }
    downloadBlob(filename, new Blob(parts, { type: 'application/x-ndjson;charset=utf-8' }));
    setRunMessage((tr) => tr('messages.exportedJsonl', { rows: tr('units.row', { count }) }));
    return;
  }

  if (format === 'json') {
    const filename = makeExportName(session, 'json');
    const parts: BlobPart[] = ['['];
    let count = 0;
    await iterateSessionRowsSync(session.id, (batch) => {
      const objs = rowsToJsonObjects(batch, fields, opts);
      for (const obj of objs) {
        parts.push(count === 0 ? '\n  ' : ',\n  ', JSON.stringify(obj));
        count++;
      }
    });
    if (count === 0) {
      setRunMessage((tr) => tr('messages.noDataExport'));
      return;
    }
    parts.push('\n]\n');
    downloadBlob(filename, new Blob(parts, { type: 'application/json;charset=utf-8' }));
    setRunMessage((tr) => tr('messages.exportedJson', { rows: tr('units.row', { count }) }));
    return;
  }

  const filename = makeExportName(session, 'xlsx');
  const builder = createXlsxSheetBuilder(fields, {
    includeSourceUrl: opts.includeSourceUrl,
    emptyValue: opts.emptyValue,
    sheetName: session.config.name || 'Data'
  });
  const count = await iterateSessionRowsSync(session.id, (batch) => {
    builder.appendRows(batch);
  });
  if (count === 0) {
    setRunMessage((tr) => tr('messages.noDataExport'));
    return;
  }
  const blob = await builder.finish();
  downloadBlob(filename, blob);
  setRunMessage((tr) => tr('messages.exportedExcel', { rows: tr('units.row', { count }) }));
}

export async function exportSavedSessionCsv(
  session: SessionState,
  extensionSettings: ExtensionSettings,
  setRunMessage: MessageSetter
): Promise<void> {
  return exportSavedSession(session, 'csv', extensionSettings, setRunMessage);
}

export async function exportJsonlData(ctx: ExportContext, runOpts?: ExportRunOptions): Promise<void> {
  const source = await resolveExportSource(ctx, runOpts);
  if (!source) return;
  await ensureTransformParsersLoaded(source.fields);
  const opts = getExportFormatOptions(ctx.getExtensionSettings());
  const cleaning = getEffectiveCleaning(ctx, source, runOpts);
  const agFilter = getEffectiveAgFilterModel(source, runOpts);
  const filterBatch = createExportBatchFilter(source.fields, cleaning, agFilter);

  if (source.kind === 'session') {
    const expectedSig = buildExportSignature(source.session.id, source.fields, opts);
    if (!cleaning && !agFilter && ctx.opfsTracker.signature === expectedSig) {
      const downloaded = await downloadOpfsFile(
        jsonlName(source.session),
        `${source.filenameBase}.jsonl`,
        'application/x-ndjson;charset=utf-8'
      );
      if (downloaded) {
        const count = source.session.totals.rowsSaved;
        ctx.setRunMessage((tr) => tr('messages.exportedJsonl', { rows: tr('units.row', { count }) }));
        return;
      }
    }

    const parts: BlobPart[] = [];
    let exportedCount = 0;
    await iterateSessionRowsSync(source.session.id, (batch) => {
      const cleaned = filterBatch(batch);
      if (cleaned.length > 0) {
        exportedCount += cleaned.length;
        parts.push(rowsToJsonl(cleaned, source.fields, opts));
      }
    });
    downloadBlob(`${source.filenameBase}.jsonl`, new Blob(parts, { type: 'application/x-ndjson;charset=utf-8' }));
    ctx.setRunMessage((tr) => tr('messages.exportedJsonl', { rows: tr('units.row', { count: exportedCount }) }));
    return;
  }

  const cleanedRows = filterBatch(source.rows);
  downloadBlob(
    `${source.filenameBase}.jsonl`,
    new Blob([rowsToJsonl(cleanedRows, source.fields, opts)], { type: 'application/x-ndjson;charset=utf-8' })
  );
  ctx.setRunMessage((tr) => tr('messages.exportedJsonl', { rows: tr('units.row', { count: cleanedRows.length }) }));
}

export async function exportXlsxData(ctx: ExportContext, runOpts?: ExportRunOptions): Promise<void> {
  const source = await resolveExportSource(ctx, runOpts);
  if (!source) return;
  await ensureTransformParsersLoaded(source.fields);
  const opts = getExportFormatOptions(ctx.getExtensionSettings());
  const cleaning = getEffectiveCleaning(ctx, source, runOpts);
  const agFilter = getEffectiveAgFilterModel(source, runOpts);
  const filterBatch = createExportBatchFilter(source.fields, cleaning, agFilter);

  if (source.kind === 'session') {
    const builder = createXlsxSheetBuilder(source.fields, {
      includeSourceUrl: opts.includeSourceUrl,
      emptyValue: opts.emptyValue,
      sheetName: source.session.config.name || 'Data'
    });
    let exportedCount = 0;
    await iterateSessionRowsSync(source.session.id, (batch) => {
      const cleaned = filterBatch(batch);
      if (cleaned.length > 0) {
        exportedCount += cleaned.length;
        builder.appendRows(cleaned);
      }
    });
    const blob = await builder.finish();
    downloadBlob(`${source.filenameBase}.xlsx`, blob);
    ctx.setRunMessage((tr) => tr('messages.exportedExcel', { rows: tr('units.row', { count: exportedCount }) }));
    return;
  }

  const cleanedRows = filterBatch(source.rows);
  const blob = await buildXlsxBlob(cleanedRows, source.fields, {
    includeSourceUrl: opts.includeSourceUrl,
    emptyValue: opts.emptyValue,
    sheetName: source.filenameBase || 'Data'
  });
  downloadBlob(`${source.filenameBase}.xlsx`, blob);
  ctx.setRunMessage((tr) => tr('messages.exportedExcel', { rows: tr('units.row', { count: cleanedRows.length }) }));
}

export async function copyDataToClipboard(ctx: ExportContext, runOpts?: ExportRunOptions): Promise<void> {
  const source = await resolveExportSource(ctx, runOpts);
  if (!source) return;
  await ensureTransformParsersLoaded(source.fields);
  const { emptyValue = '' } = getExportFormatOptions(ctx.getExtensionSettings());
  const cleaning = getEffectiveCleaning(ctx, source, runOpts);
  const agFilter = getEffectiveAgFilterModel(source, runOpts);
  const filterBatch = createExportBatchFilter(source.fields, cleaning, agFilter);
  const visibleFields = getVisibleFields(source.fields);
  const cleanCell = (v: string) => String(v ?? '').replace(/[\t\r\n]+/g, ' ');
  const chunks: string[] = [visibleFields.map((f) => cleanCell(f.name)).join('\t')];
  let count = 0;

  const formatChunk = (batch: StoredRow[]) => {
    const cleaned = filterBatch(batch);
    if (cleaned.length === 0) return;
    count += cleaned.length;
    const lines = cleaned.map((r) =>
      visibleFields
        .map((f) => {
          const v = resolveFieldValue(r.data, f, source.fields, r.sourceUrl);
          return cleanCell(v === undefined || v === '' ? emptyValue : v);
        })
        .join('\t')
    );
    if (lines.length > 0) chunks.push(lines.join('\n'));
  };

  if (source.kind === 'session') {
    await iterateSessionRowsSync(source.session.id, formatChunk);
  } else {
    formatChunk(source.rows);
  }

  await navigator.clipboard.writeText(chunks.join('\n'));
  ctx.setRunMessage((tr) => tr('messages.copiedRows', { rows: tr('units.row', { count }) }));
}

export async function exportJsonArrayData(ctx: ExportContext, runOpts?: ExportRunOptions): Promise<void> {
  const source = await resolveExportSource(ctx, runOpts);
  if (!source) return;
  await ensureTransformParsersLoaded(source.fields);
  const opts = getExportFormatOptions(ctx.getExtensionSettings());
  const cleaning = getEffectiveCleaning(ctx, source, runOpts);
  const agFilter = getEffectiveAgFilterModel(source, runOpts);
  const filterBatch = createExportBatchFilter(source.fields, cleaning, agFilter);

  if (source.kind === 'session') {
    const parts: BlobPart[] = ['['];
    let exportedCount = 0;
    await iterateSessionRowsSync(source.session.id, (batch) => {
      const cleaned = filterBatch(batch);
      if (cleaned.length === 0) return;
      const objs = rowsToJsonObjects(cleaned, source.fields, opts);
      for (const obj of objs) {
        parts.push(exportedCount === 0 ? '\n  ' : ',\n  ', JSON.stringify(obj));
        exportedCount++;
      }
    });
    parts.push(exportedCount > 0 ? '\n]\n' : ']\n');
    downloadBlob(`${source.filenameBase}.json`, new Blob(parts, { type: 'application/json;charset=utf-8' }));
    ctx.setRunMessage((tr) => tr('messages.exportedJson', { rows: tr('units.row', { count: exportedCount }) }));
    return;
  }

  const cleanedRows = filterBatch(source.rows);
  downloadBlob(
    `${source.filenameBase}.json`,
    new Blob([rowsToJsonArray(cleanedRows, source.fields, opts)], { type: 'application/json;charset=utf-8' })
  );
  ctx.setRunMessage((tr) => tr('messages.exportedJson', { rows: tr('units.row', { count: cleanedRows.length }) }));
}

export async function copyMarkdownTableToClipboard(ctx: ExportContext, runOpts?: ExportRunOptions): Promise<void> {
  const source = await resolveExportSource(ctx, runOpts);
  if (!source) return;
  await ensureTransformParsersLoaded(source.fields);
  const opts = getExportFormatOptions(ctx.getExtensionSettings());
  const cleaning = getEffectiveCleaning(ctx, source, runOpts);
  const agFilter = getEffectiveAgFilterModel(source, runOpts);
  const filterBatch = createExportBatchFilter(source.fields, cleaning, agFilter);

  const collected: StoredRow[] = [];
  if (source.kind === 'session') {
    await iterateSessionRowsSync(source.session.id, (batch) => {
      collected.push(...filterBatch(batch));
    });
  } else {
    collected.push(...filterBatch(source.rows));
  }

  const md = rowsToMarkdownTable(collected, source.fields, {
    includeSourceUrl: false,
    emptyValue: opts.emptyValue
  });
  await navigator.clipboard.writeText(md);
  ctx.setRunMessage((tr) => tr('messages.copiedMarkdown', { rows: tr('units.row', { count: collected.length }) }));
}

function base64ToUint8Array(base64: string): Uint8Array {
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function inferExtensionFromUrlOrType(url: string, contentType: string): string {
  const ct = contentType.toLowerCase();
  if (ct.includes('image/jpeg') || ct.includes('image/jpg')) return '.jpg';
  if (ct.includes('image/png')) return '.png';
  if (ct.includes('image/webp')) return '.webp';
  if (ct.includes('image/gif')) return '.gif';
  if (ct.includes('image/avif')) return '.avif';
  if (ct.includes('image/svg')) return '.svg';
  if (ct.includes('application/pdf')) return '.pdf';
  try {
    const pathname = new URL(url).pathname;
    const match = pathname.match(/\.(avif|bmp|gif|ico|jpe?g|png|svg|webp|pdf)$/i);
    if (match) return `.${match[1].toLowerCase()}`;
  } catch {
    // ignore URL parse error
  }
  return '.bin';
}

export interface MediaZipExportOptions {
  fieldId: string;
  filenameFieldId?: string;
  maxFiles?: number;
  runOpts?: ExportRunOptions;
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number, failed: number) => void;
}

export async function exportMediaZipData(
  ctx: ExportContext,
  options: MediaZipExportOptions
): Promise<{ downloaded: number; failed: number; total: number }> {
  const source = await resolveExportSource(ctx, options.runOpts);
  if (!source) return { downloaded: 0, failed: 0, total: 0 };
  await ensureTransformParsersLoaded(source.fields);

  const targetField = source.fields.find((f) => f.id === options.fieldId);
  if (!targetField) throw new Error('Selected media column not found');
  const nameField = options.filenameFieldId
    ? source.fields.find((f) => f.id === options.filenameFieldId)
    : undefined;

  const cleaning = getEffectiveCleaning(ctx, source, options.runOpts);
  const agFilter = getEffectiveAgFilterModel(source, options.runOpts);
  const filterBatch = createExportBatchFilter(source.fields, cleaning, agFilter);

  const items: Array<{ url: string; stem: string }> = [];
  const seenUrls = new Set<string>();
  const maxFiles = Math.max(1, Math.min(2000, options.maxFiles ?? 500));

  const collectBatch = (batch: StoredRow[]) => {
    for (const row of filterBatch(batch)) {
      if (items.length >= maxFiles) return;
      const rawUrl = resolveFieldValue(row.data, targetField, source.fields, row.sourceUrl).trim();
      if (!rawUrl) continue;
      let resolvedUrl = rawUrl;
      try {
        resolvedUrl = new URL(rawUrl, row.sourceUrl || undefined).toString();
      } catch {
        continue;
      }
      if (!isSafeHttpUrl(resolvedUrl) || seenUrls.has(resolvedUrl)) continue;
      seenUrls.add(resolvedUrl);
      const rawStem = nameField
        ? resolveFieldValue(row.data, nameField, source.fields, row.sourceUrl).trim()
        : '';
      items.push({
        url: resolvedUrl,
        stem: rawStem || `item_${String(items.length + 1).padStart(4, '0')}`
      });
    }
  };

  if (source.kind === 'session') {
    await iterateSessionRowsSync(source.session.id, collectBatch);
  } else {
    collectBatch(source.rows);
  }

  if (items.length === 0) {
    ctx.setRunMessage((tr) => tr('messages.mediaZipNoUrls'));
    return { downloaded: 0, failed: 0, total: 0 };
  }

  const entries: ZipEntry[] = [];
  let completed = 0;
  let failed = 0;
  options.onProgress?.(0, items.length, 0);

  await runBoundedPool(items, 4, async (item) => {
    if (options.signal?.aborted) return;
    try {
      const res = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_FETCH_BINARY',
        url: item.url
      })) as DashboardFetchBinaryResponse;
      if (res?.ok && res.value.base64) {
        const bytes = base64ToUint8Array(res.value.base64);
        const ext = inferExtensionFromUrlOrType(item.url, res.value.contentType);
        const base = sanitizeZipFilename(item.stem, 'media').replace(/\.[^.]+$/, '');
        entries.push({ name: `${base}${ext}`, data: bytes });
      } else {
        failed++;
      }
    } catch {
      failed++;
    } finally {
      completed++;
      options.onProgress?.(completed, items.length, failed);
    }
  });

  if (options.signal?.aborted) {
    return { downloaded: entries.length, failed, total: items.length };
  }

  if (entries.length === 0) {
    throw new Error('Could not download any media files from the selected column');
  }

  const blob = buildZipBlob(entries);
  downloadBlob(`${source.filenameBase}-media.zip`, blob);
  ctx.setRunMessage((tr) =>
    tr('messages.exportedMediaZip', { count: entries.length, failed })
  );
  return { downloaded: entries.length, failed, total: items.length };
}

export interface WebhookExportOptions {
  url: string;
  headers?: Record<string, string>;
  batchSize?: number;
  testSingleRow?: boolean;
  runOpts?: ExportRunOptions;
  signal?: AbortSignal;
  onProgress?: (sentRows: number, totalRows: number, batchIndex: number, totalBatches: number) => void;
}

export async function sendWebhookBatchData(
  ctx: ExportContext,
  options: WebhookExportOptions
): Promise<{ sentRows: number; batches: number; lastStatus: number }> {
  const targetUrl = options.url.trim();
  if (!isSafeHttpUrl(targetUrl)) {
    throw new Error('Webhook URL must start with http:// or https://');
  }
  const source = await resolveExportSource(ctx, options.runOpts);
  if (!source) throw new Error('No data available to send');
  await ensureTransformParsersLoaded(source.fields);
  const opts = getExportFormatOptions(ctx.getExtensionSettings());
  const cleaning = getEffectiveCleaning(ctx, source, options.runOpts);
  const agFilter = getEffectiveAgFilterModel(source, options.runOpts);
  const filterBatch = createExportBatchFilter(source.fields, cleaning, agFilter);

  const objects: Array<Record<string, string>> = [];
  const collect = (batch: StoredRow[]) => {
    const cleaned = filterBatch(batch);
    if (cleaned.length === 0) return;
    if (options.testSingleRow && objects.length >= 1) return;
    const mapped = rowsToJsonObjects(cleaned, source.fields, opts);
    if (options.testSingleRow) {
      if (mapped[0]) objects.push(mapped[0]);
    } else {
      objects.push(...mapped);
    }
  };

  if (source.kind === 'session') {
    await iterateSessionRowsSync(source.session.id, collect);
  } else {
    collect(source.rows);
  }

  if (objects.length === 0) {
    throw new Error('No rows match the current filter to send');
  }

  const batchSize = options.testSingleRow
    ? 1
    : Math.max(1, Math.min(500, Math.floor(options.batchSize ?? 100)));
  const totalBatches = Math.ceil(objects.length / batchSize);
  let sentRows = 0;
  let lastStatus = 0;

  const customHeaders: Record<string, string> = {
    'Content-Type': 'application/json'
  };
  if (options.headers) {
    for (const [k, v] of Object.entries(options.headers)) {
      const key = k.trim();
      if (key) customHeaders[key] = v.trim();
    }
  }

  for (let b = 0; b < totalBatches; b++) {
    if (options.signal?.aborted) break;
    const chunk = objects.slice(b * batchSize, (b + 1) * batchSize);
    const body = JSON.stringify({
      source: 'openscrape',
      dataset: source.filenameBase,
      batchIndex: b + 1,
      totalBatches,
      rowCount: chunk.length,
      rows: chunk
    });
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers: customHeaders,
      body,
      signal: options.signal
    });
    lastStatus = res.status;
    if (!res.ok) {
      const errSnippet = (await res.text().catch(() => '')).slice(0, 140);
      throw new Error(`HTTP ${res.status}${errSnippet ? `: ${errSnippet}` : ''}`);
    }
    sentRows += chunk.length;
    options.onProgress?.(sentRows, objects.length, b + 1, totalBatches);
  }

  if (!options.testSingleRow && !options.signal?.aborted) {
    ctx.setRunMessage((tr) =>
      tr('messages.webhookSent', {
        rows: tr('units.row', { count: sentRows }),
        batches: totalBatches
      })
    );
  }
  return { sentRows, batches: totalBatches, lastStatus };
}

export async function exportSelectedRowsCsv(
  selectedRows: ScrapedRow[],
  fields: FieldDef[],
  extensionSettings: ExtensionSettings,
  sourceUrl: string,
  baseName: string,
  setRunMessage: MessageSetter
): Promise<void> {
  if (selectedRows.length === 0 || fields.length === 0) return;
  await ensureTransformParsersLoaded(fields);
  const opts = getExportFormatOptions(extensionSettings);
  const stored = toStoredPreviewRows(selectedRows, sourceUrl);
  const slug =
    (baseName || 'openscrape').replace(/[^a-z0-9-_]+/gi, '_').slice(0, 40) || 'openscrape';
  downloadBlob(
    `${slug}-selected.csv`,
    new Blob([rowsToCsv(stored, fields, true, opts)], { type: 'text/csv;charset=utf-8' })
  );
  setRunMessage((tr) => tr('messages.exportedCsv', { rows: tr('units.row', { count: selectedRows.length }) }));
}

export async function copySelectedRowsToClipboard(
  selectedRows: ScrapedRow[],
  fields: FieldDef[],
  extensionSettings: ExtensionSettings,
  setRunMessage: MessageSetter,
  sourceUrl?: string
): Promise<void> {
  if (selectedRows.length === 0 || fields.length === 0) return;
  await ensureTransformParsersLoaded(fields);
  const { emptyValue = '' } = getExportFormatOptions(extensionSettings);
  const visibleFields = getVisibleFields(fields);
  const cleanCell = (v: string) => String(v ?? '').replace(/[\t\r\n]+/g, ' ');
  const header = visibleFields.map((f) => cleanCell(f.name)).join('\t');
  const lines = selectedRows.map((row) =>
    visibleFields
      .map((f) => {
        const v = resolveFieldValue(row, f, fields, sourceUrl);
        return cleanCell(v === undefined || v === '' ? emptyValue : v);
      })
      .join('\t')
  );
  await navigator.clipboard.writeText([header, ...lines].join('\n'));
  setRunMessage((tr) => tr('messages.copiedRows', { rows: tr('units.row', { count: selectedRows.length }) }));
}

export async function downloadLogsForSession(
  activeSession: SessionState | null,
  setRunMessage: MessageSetter,
  translate: TFunction
): Promise<string> {
  try {
    let session = activeSession;
    if (!session) {
      const sessions = await getAllSessions();
      session = sessions[0] ?? null;
    }
    if (!session) {
      setRunMessage((tr) => tr('messages.noSessionForLogs'));
      return translate('messages.noSessionForLogs');
    }
    const logs = await getSessionLogs(session.id);
    const payload = {
      exportedAt: new Date().toISOString(),
      session: {
        id: session.id,
        name: session.config.name,
        status: session.status,
        phase: session.phase ?? 'list',
        startUrl: session.config.startUrl,
        currentUrl: session.currentUrl,
        totals: session.totals,
        config: session.config,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        startedAt: session.startedAt,
        finishedAt: session.finishedAt,
        lastError: session.lastError ?? null
      },
      logs
    };
    downloadBlob(
      `openscrape-${session.id}-logs.json`,
      new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' })
    );
    if (logs.length > 0) {
      setRunMessage((tr) => tr('messages.logsDownloaded', { count: logs.length }));
      return translate('messages.logsDownloaded', { count: logs.length });
    }
    setRunMessage((tr) => tr('messages.logsDownloadedEmpty'));
    return translate('messages.logsDownloadedEmpty');
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error('[OpenScrape] downloadLogs failed', error);
    setRunMessage((tr) => tr('messages.logsDownloadFailed', { error: msg }));
    throw error instanceof Error ? error : new Error(msg);
  }
}
