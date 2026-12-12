import { getVisibleFields, resolveFieldValue } from '../core/transforms';
import type { CsvDelimiter, FieldDef, SessionState, StoredRow } from '../shared/types';

export interface ExportFormatOptions {
  delimiter?: CsvDelimiter;
  includeBom?: boolean;
  includeSourceUrl?: boolean;
  emptyValue?: string;
  formulaGuard?: boolean;
}

const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/;
const SAFE_SIGNED_NUMBER_RE = /^[+-]\d+(?:[.,]\d+)?$/;

export function sanitizeCsvFormula(value: string): string {
  const s = String(value ?? '');
  if (!s) return s;
  if (FORMULA_TRIGGER_RE.test(s) && !SAFE_SIGNED_NUMBER_RE.test(s)) {
    return `'${s}`;
  }
  return s;
}

export function csvEscape(value: string, delimiter: CsvDelimiter = ',', formulaGuard = false): string {
  const raw = String(value ?? '');
  const s = formulaGuard ? sanitizeCsvFormula(raw) : raw;
  if (s.includes('"') || s.includes('\n') || s.includes('\r') || s.includes(delimiter)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

export function csvHeaderLine(fields: FieldDef[], options: ExportFormatOptions = {}): string {
  const delimiter = options.delimiter ?? ',';
  const includeSourceUrl = options.includeSourceUrl ?? true;
  const formulaGuard = Boolean(options.formulaGuard);
  const visible = getVisibleFields(fields);
  const cols = includeSourceUrl ? ['sourceUrl', ...visible.map((f) => f.name)] : visible.map((f) => f.name);
  const line = cols.map((c) => csvEscape(c, delimiter, formulaGuard)).join(delimiter) + '\n';
  return options.includeBom ? '\uFEFF' + line : line;
}

export function rowsToCsv(
  rows: StoredRow[],
  fields: FieldDef[],
  includeHeader = true,
  options: ExportFormatOptions = {}
): string {
  const delimiter = options.delimiter ?? ',';
  const includeSourceUrl = options.includeSourceUrl ?? true;
  const emptyValue = options.emptyValue ?? '';
  const formulaGuard = Boolean(options.formulaGuard);
  const visible = getVisibleFields(fields);
  const lines: string[] = [];
  if (includeHeader) {
    const cols = includeSourceUrl ? ['sourceUrl', ...visible.map((f) => f.name)] : visible.map((f) => f.name);
    lines.push(cols.map((c) => csvEscape(c, delimiter, formulaGuard)).join(delimiter));
  }
  for (const row of rows) {
    const vals = visible.map((f) => {
      const v = resolveFieldValue(row.data, f, fields, row.sourceUrl);
      return v === undefined || v === '' ? emptyValue : v;
    });
    const full = includeSourceUrl ? [row.sourceUrl, ...vals] : vals;
    lines.push(full.map((v) => csvEscape(v, delimiter, formulaGuard)).join(delimiter));
  }
  const body = lines.join('\n') + (lines.length ? '\n' : '');
  return includeHeader && options.includeBom ? '\uFEFF' + body : body;
}

export function rowsToJsonObjects(
  rows: StoredRow[],
  fields: FieldDef[],
  options: Pick<ExportFormatOptions, 'includeSourceUrl' | 'emptyValue'> = {}
): Array<Record<string, string>> {
  const includeSourceUrl = options.includeSourceUrl ?? true;
  const emptyValue = options.emptyValue ?? '';
  const visible = getVisibleFields(fields);
  return rows.map((row) => {
    const obj: Record<string, string> = includeSourceUrl ? { sourceUrl: row.sourceUrl } : {};
    for (const f of visible) {
      const v = resolveFieldValue(row.data, f, fields, row.sourceUrl);
      obj[f.name] = v === undefined || v === '' ? emptyValue : v;
    }
    return obj;
  });
}

export function rowsToJsonl(
  rows: StoredRow[],
  fields: FieldDef[],
  options: Pick<ExportFormatOptions, 'includeSourceUrl' | 'emptyValue'> = {}
): string {
  const objects = rowsToJsonObjects(rows, fields, options);
  return objects.map((obj) => JSON.stringify(obj)).join('\n') + (objects.length ? '\n' : '');
}

export function rowsToJsonArray(
  rows: StoredRow[],
  fields: FieldDef[],
  options: Pick<ExportFormatOptions, 'includeSourceUrl' | 'emptyValue'> = {}
): string {
  return JSON.stringify(rowsToJsonObjects(rows, fields, options), null, 2) + '\n';
}

function escapeMarkdownCell(value: string): string {
  return String(value ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n+/g, ' ')
    .trim();
}

export function rowsToMarkdownTable(
  rows: StoredRow[],
  fields: FieldDef[],
  options: Pick<ExportFormatOptions, 'includeSourceUrl' | 'emptyValue'> = {}
): string {
  const includeSourceUrl = options.includeSourceUrl ?? false;
  const emptyValue = options.emptyValue ?? '';
  const visible = getVisibleFields(fields);
  const headers = includeSourceUrl ? ['sourceUrl', ...visible.map((f) => f.name)] : visible.map((f) => f.name);
  if (headers.length === 0) return '';
  const headerLine = `| ${headers.map(escapeMarkdownCell).join(' | ')} |`;
  const sepLine = `| ${headers.map(() => '---').join(' | ')} |`;
  const bodyLines = rows.map((row) => {
    const vals = visible.map((f) => {
      const v = resolveFieldValue(row.data, f, fields, row.sourceUrl);
      return escapeMarkdownCell(v === undefined || v === '' ? emptyValue : v);
    });
    const full = includeSourceUrl ? [escapeMarkdownCell(row.sourceUrl), ...vals] : vals;
    return `| ${full.join(' | ')} |`;
  });
  return [headerLine, sepLine, ...bodyLines].join('\n');
}

export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function makeExportName(session: SessionState, ext: string): string {
  const base = (session.config.name || 'openscrape').replace(/[^a-z0-9-_]+/gi, '_').slice(0, 40);
  return `${base}-${session.id.slice(0, 8)}.${ext}`;
}
