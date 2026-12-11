import type { TFunction } from 'i18next';
import { applyFieldTransforms } from '../../../core/transforms';
import type { DashboardExtractPageResponse } from '../../../shared/protocol';
import type {
  ContainerDna,
  ExtensionSettings,
  FieldDef,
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
  rowsToJsonl,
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

export async function ensureSessionOpfsExports(
  session: SessionState,
  opts: ExportFormatOptions,
  tracker: OpfsExportTracker
): Promise<void> {
  const exportFields = getSessionExportFields(session);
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
  await appendTextFile(csvName(session), rowsToCsv(rows, exportFields, false, opts));
  await appendTextFile(jsonlName(session), rowsToJsonl(rows, exportFields, opts));
}

export async function rebuildSessionOpfsExports(
  session: SessionState,
  opts: ExportFormatOptions,
  tracker: OpfsExportTracker
): Promise<void> {
  const exportFields = getSessionExportFields(session);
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
  getCurrentPreview: () => SelectionPreview | null;
  getDraftFields: () => FieldDef[];
  getDetailFields: () => FieldDef[];
  getDetailPreviewByUrl?: () => Record<string, ScrapedRow>;
  getActiveTab: () => TargetTab | null;
  getSettings: () => AdvancedSettings;
  getExtensionSettings: () => ExtensionSettings;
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

export async function resolveExportSource(ctx: ExportContext): Promise<ExportSource | null> {
  const sess = ctx.getActiveSession();
  const preview = ctx.getCurrentPreview();
  const fields = ctx.getDraftFields();

  if (
    sess &&
    (ctx.sessionMatchesCurrent(sess, preview) || ctx.isRecoveryPaused(sess)) &&
    sess.totals.rowsSaved > 0
  ) {
    const effective = getSessionExportFields(sess, fields);
    return {
      kind: 'session',
      session: sess,
      fields: effective,
      filenameBase: makeExportName(sess, 'tmp').replace(/\.tmp$/, '')
    };
  }

  if (!preview || fields.length === 0) {
    ctx.setRunMessage((tr) => tr('messages.noDataExport'));
    return null;
  }

  let rawRows = preview.rows;
  let sourceUrl = preview.pageUrl;
  const activeTab = ctx.getActiveTab();
  if (activeTab) {
    const res = await ctx.extractPage(activeTab.id, preview.itemSelector, fields, preview.itemDna);
    if (res.ok) {
      rawRows = res.value.extraction.rows;
      sourceUrl = res.value.extraction.url;
    }
  }

  const detailFields = ctx.getDetailFields();
  const settings = ctx.getSettings();
  const detailPreviewByUrl = ctx.getDetailPreviewByUrl?.() ?? {};
  const detailUrlFieldId = settings.detailUrlFieldId || fields.find((f) => f.kind === 'link')?.id || '';
  const mergedRawRows =
    settings.scrapeMode === 'details' && detailFields.length > 0
      ? mergeDetailPreviewIntoRows(rawRows, detailPreviewByUrl, detailFields, detailUrlFieldId, sourceUrl)
      : rawRows;

  const ts = nowIso();
  const rows: StoredRow[] = mergedRawRows.map((data, idx) => ({
    sessionId: 'preview',
    pageIndex: 1,
    sourceUrl,
    fingerprint: String(idx),
    dedupeKey: null,
    data,
    createdAt: ts
  }));
  const slug =
    (activeTab?.title || 'openscrape').replace(/[^a-z0-9-_]+/gi, '_').slice(0, 40) || 'openscrape';

  const effective =
    settings.scrapeMode === 'details' && detailFields.length > 0
      ? [
          ...fields.filter((f) => !(f as { __detail?: boolean }).__detail),
          ...detailFields.filter((f) => !fields.some((x) => x.id === f.id))
        ]
      : fields;

  return { kind: 'preview', rows, fields: effective, filenameBase: slug };
}

export async function exportCsvData(ctx: ExportContext): Promise<void> {
  const source = await resolveExportSource(ctx);
  if (!source) return;
  const opts = getExportFormatOptions(ctx.getExtensionSettings());

  if (source.kind === 'session') {
    const expectedSig = buildExportSignature(source.session.id, source.fields, opts);
    if (ctx.opfsTracker.signature === expectedSig) {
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
    const count = await iterateSessionRowsSync(source.session.id, (batch) => {
      parts.push(rowsToCsv(batch, source.fields, false, opts));
    });
    downloadBlob(`${source.filenameBase}.csv`, new Blob(parts, { type: 'text/csv;charset=utf-8' }));
    ctx.setRunMessage((tr) => tr('messages.exportedCsv', { rows: tr('units.row', { count }) }));
    return;
  }

  downloadBlob(
    `${source.filenameBase}.csv`,
    new Blob([rowsToCsv(source.rows, source.fields, true, opts)], { type: 'text/csv;charset=utf-8' })
  );
  ctx.setRunMessage((tr) => tr('messages.exportedCsv', { rows: tr('units.row', { count: source.rows.length }) }));
}

export async function exportSavedSessionCsv(
  session: SessionState,
  extensionSettings: ExtensionSettings,
  setRunMessage: MessageSetter
): Promise<void> {
  const fields = getSessionExportFields(session);
  const opts = getExportFormatOptions(extensionSettings);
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
}

export async function exportJsonlData(ctx: ExportContext): Promise<void> {
  const source = await resolveExportSource(ctx);
  if (!source) return;
  const opts = getExportFormatOptions(ctx.getExtensionSettings());

  if (source.kind === 'session') {
    const expectedSig = buildExportSignature(source.session.id, source.fields, opts);
    if (ctx.opfsTracker.signature === expectedSig) {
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
    const count = await iterateSessionRowsSync(source.session.id, (batch) => {
      parts.push(rowsToJsonl(batch, source.fields, opts));
    });
    downloadBlob(`${source.filenameBase}.jsonl`, new Blob(parts, { type: 'application/x-ndjson;charset=utf-8' }));
    ctx.setRunMessage((tr) => tr('messages.exportedJsonl', { rows: tr('units.row', { count }) }));
    return;
  }

  downloadBlob(
    `${source.filenameBase}.jsonl`,
    new Blob([rowsToJsonl(source.rows, source.fields, opts)], { type: 'application/x-ndjson;charset=utf-8' })
  );
  ctx.setRunMessage((tr) => tr('messages.exportedJsonl', { rows: tr('units.row', { count: source.rows.length }) }));
}

export async function exportXlsxData(ctx: ExportContext): Promise<void> {
  const source = await resolveExportSource(ctx);
  if (!source) return;
  const opts = getExportFormatOptions(ctx.getExtensionSettings());

  if (source.kind === 'session') {
    const builder = createXlsxSheetBuilder(source.fields, {
      includeSourceUrl: opts.includeSourceUrl,
      emptyValue: opts.emptyValue,
      sheetName: source.session.config.name || 'Data'
    });
    const count = await iterateSessionRowsSync(source.session.id, (batch) => {
      builder.appendRows(batch);
    });
    const blob = await builder.finish();
    downloadBlob(`${source.filenameBase}.xlsx`, blob);
    ctx.setRunMessage((tr) => tr('messages.exportedExcel', { rows: tr('units.row', { count }) }));
    return;
  }

  const blob = await buildXlsxBlob(source.rows, source.fields, {
    includeSourceUrl: opts.includeSourceUrl,
    emptyValue: opts.emptyValue,
    sheetName: source.filenameBase || 'Data'
  });
  downloadBlob(`${source.filenameBase}.xlsx`, blob);
  ctx.setRunMessage((tr) => tr('messages.exportedExcel', { rows: tr('units.row', { count: source.rows.length }) }));
}

export async function copyDataToClipboard(ctx: ExportContext): Promise<void> {
  const source = await resolveExportSource(ctx);
  if (!source) return;
  const { emptyValue = '' } = getExportFormatOptions(ctx.getExtensionSettings());
  const cleanCell = (v: string) => String(v ?? '').replace(/[\t\r\n]+/g, ' ');
  const chunks: string[] = [source.fields.map((f) => cleanCell(f.name)).join('\t')];
  const formatChunk = (batch: StoredRow[]) => {
    const lines = batch.map((r) =>
      source.fields
        .map((f) => {
          const v = applyFieldTransforms(r.data[f.id], f.transforms, r.sourceUrl);
          return cleanCell(v === undefined || v === '' ? emptyValue : v);
        })
        .join('\t')
    );
    if (lines.length > 0) chunks.push(lines.join('\n'));
  };

  let count = 0;
  if (source.kind === 'session') {
    count = await iterateSessionRowsSync(source.session.id, formatChunk);
  } else {
    count = source.rows.length;
    formatChunk(source.rows);
  }

  await navigator.clipboard.writeText(chunks.join('\n'));
  ctx.setRunMessage((tr) => tr('messages.copiedRows', { rows: tr('units.row', { count }) }));
}

export function exportSelectedRowsCsv(
  selectedRows: ScrapedRow[],
  fields: FieldDef[],
  extensionSettings: ExtensionSettings,
  sourceUrl: string,
  baseName: string,
  setRunMessage: MessageSetter
): void {
  if (selectedRows.length === 0 || fields.length === 0) return;
  const opts = getExportFormatOptions(extensionSettings);
  const ts = nowIso();
  const stored: StoredRow[] = selectedRows.map((data, idx) => ({
    sessionId: 'selected',
    pageIndex: 1,
    sourceUrl,
    fingerprint: String(idx),
    dedupeKey: null,
    data,
    createdAt: ts
  }));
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
  const { emptyValue = '' } = getExportFormatOptions(extensionSettings);
  const cleanCell = (v: string) => String(v ?? '').replace(/[\t\r\n]+/g, ' ');
  const header = fields.map((f) => cleanCell(f.name)).join('\t');
  const lines = selectedRows.map((row) =>
    fields
      .map((f) => {
        const v = applyFieldTransforms(row[f.id], f.transforms, sourceUrl);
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
