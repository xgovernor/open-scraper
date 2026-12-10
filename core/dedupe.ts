import type { FieldDef, ScrapedRow } from '../shared/types';

function normalize(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function rowFingerprint(row: ScrapedRow, fields: FieldDef[]): string {
  const parts = fields.map((f) => `${f.id}=${normalize(row[f.id] ?? '')}`);
  const input = parts.join('|');
  // Two independent 32-bit hashes reduce accidental collision risk vs a single
  // 32-bit hash (which becomes likely on large crawls).
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 = Math.imul(h2 ^ ch, 0x1591aefa) + 0x4d2c6df1;
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function rowDedupeKey(row: ScrapedRow, fieldId: string | null | undefined): string | null {
  if (!fieldId) return null;
  const v = normalize(row[fieldId] ?? '');
  return v ? v : null;
}
