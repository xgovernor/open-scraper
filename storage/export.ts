import { getVisibleFields, resolveFieldValue } from '../core/transforms';
import type { CsvDelimiter, FieldDef, SessionState, StoredRow } from '../shared/types';

export interface ExportFormatOptions {
  delimiter?: CsvDelimiter;
  includeBom?: boolean;
  includeSourceUrl?: boolean;
  emptyValue?: string;
}

export function csvEscape(value: string, delimiter: CsvDelimiter = ','): string {
  const s = String(value ?? '');
  if (s.includes('"') || s.includes('\n') || s.includes('\r') || s.includes(delimiter)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

export function csvHeaderLine(fields: FieldDef[], options: ExportFormatOptions = {}): string {
  const delimiter = options.delimiter ?? ',';
  const includeSourceUrl = options.includeSourceUrl ?? true;
  const visible = getVisibleFields(fields);
  const cols = includeSourceUrl ? ['sourceUrl', ...visible.map((f) => f.name)] : visible.map((f) => f.name);
  const line = cols.map((c) => csvEscape(c, delimiter)).join(delimiter) + '\n';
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
  const visible = getVisibleFields(fields);
  const lines: string[] = [];
  if (includeHeader) {
    const cols = includeSourceUrl ? ['sourceUrl', ...visible.map((f) => f.name)] : visible.map((f) => f.name);
    lines.push(cols.map((c) => csvEscape(c, delimiter)).join(delimiter));
  }
  for (const row of rows) {
    const vals = visible.map((f) => {
      const v = resolveFieldValue(row.data, f, fields, row.sourceUrl);
      return v === undefined || v === '' ? emptyValue : v;
    });
    const full = includeSourceUrl ? [row.sourceUrl, ...vals] : vals;
    lines.push(full.map((v) => csvEscape(v, delimiter)).join(delimiter));
  }
  const body = lines.join('\n') + (lines.length ? '\n' : '');
  return includeHeader && options.includeBom ? '\uFEFF' + body : body;
}

export function rowsToJsonl(
  rows: StoredRow[],
  fields: FieldDef[],
  options: Pick<ExportFormatOptions, 'includeSourceUrl' | 'emptyValue'> = {}
): string {
  const includeSourceUrl = options.includeSourceUrl ?? true;
  const emptyValue = options.emptyValue ?? '';
  const visible = getVisibleFields(fields);
  return (
    rows
      .map((row) => {
        const obj: Record<string, string> = includeSourceUrl ? { sourceUrl: row.sourceUrl } : {};
        for (const f of visible) {
          const v = resolveFieldValue(row.data, f, fields, row.sourceUrl);
          obj[f.name] = v === undefined || v === '' ? emptyValue : v;
        }
        return JSON.stringify(obj);
      })
      .join('\n') + (rows.length ? '\n' : '')
  );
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
