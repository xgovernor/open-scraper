import type { FieldDef, ScrapedRow } from '../shared/types';

function normalize(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function rowFingerprint(row: ScrapedRow, fields: FieldDef[]): string {
  const parts = fields.map((f) => `${f.id}=${normalize(row[f.id] ?? '')}`);
  // simple stable hash (djb2)
  let hash = 5381;
  const input = parts.join('|');
  for (let i = 0; i < input.length; i++) hash = ((hash << 5) + hash) ^ input.charCodeAt(i);
  return (hash >>> 0).toString(16);
}

export function rowDedupeKey(row: ScrapedRow, fieldId: string | null | undefined): string | null {
  if (!fieldId) return null;
  const v = normalize(row[fieldId] ?? '');
  return v ? v : null;
}
