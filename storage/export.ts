import type { FieldDef, SessionState, StoredRow } from '../shared/types';

export function csvEscape(value: string): string {
  const s = String(value ?? '');
  if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

export function csvHeaderLine(fields: FieldDef[]): string {
  return ['sourceUrl', ...fields.map((f) => f.name)].map(csvEscape).join(',') + '\n';
}

export function rowsToCsv(rows: StoredRow[], fields: FieldDef[], includeHeader = true): string {
  const lines: string[] = [];
  if (includeHeader) lines.push(['sourceUrl', ...fields.map((f) => f.name)].map(csvEscape).join(','));
  for (const row of rows) {
    lines.push([row.sourceUrl, ...fields.map((f) => row.data[f.id] ?? '')].map(csvEscape).join(','));
  }
  return lines.join('\n') + (lines.length ? '\n' : '');
}

export function rowsToJsonl(rows: StoredRow[], fields: FieldDef[]): string {
  return rows
    .map((row) => {
      const obj: Record<string, string> = { sourceUrl: row.sourceUrl };
      for (const f of fields) obj[f.name] = row.data[f.id] ?? '';
      return JSON.stringify(obj);
    })
    .join('\n') + (rows.length ? '\n' : '');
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
