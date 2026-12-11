import type { FieldDef, RowCleaningConfig, ScrapedRow, StoredRow } from '../shared/types';
import { getVisibleFields, resolveFieldValue } from './transforms';

export const DEFAULT_ROW_CLEANING: RowCleaningConfig = {
  quickFilter: '',
  hideEmptyRows: false,
  dedupeFieldId: ''
};

export function isRowCleaningActive(cleaning?: RowCleaningConfig | null): boolean {
  if (!cleaning) return false;
  return Boolean(cleaning.quickFilter.trim() || cleaning.hideEmptyRows || cleaning.dedupeFieldId);
}

function getEvaluatedValues(
  data: ScrapedRow,
  visibleFields: FieldDef[],
  allFields: FieldDef[],
  baseUrl?: string
): string[] {
  return visibleFields.map((f) => resolveFieldValue(data, f, allFields, baseUrl));
}

export function isRowEmptyValues(values: string[]): boolean {
  return values.every((v) => v.trim() === '');
}

export function matchesQuickFilterValues(values: string[], queryLower: string): boolean {
  if (!queryLower) return true;
  return values.some((v) => v.toLowerCase().includes(queryLower));
}

export function buildCleaningDedupeKey(
  data: ScrapedRow,
  values: string[],
  dedupeFieldId: string,
  visibleFields: FieldDef[],
  allFields: FieldDef[],
  baseUrl?: string
): string | null {
  if (!dedupeFieldId) return null;
  if (dedupeFieldId === '__all__') {
    const joined = values.map((v) => v.trim().toLowerCase()).join('\u001f');
    return joined.replace(/\u001f/g, '') ? joined : null;
  }
  const idx = visibleFields.findIndex((f) => f.id === dedupeFieldId);
  if (idx >= 0) {
    const key = values[idx].trim().toLowerCase();
    return key || null;
  }
  const fallbackField = allFields.find((f) => f.id === dedupeFieldId);
  if (!fallbackField) return null;
  const key = resolveFieldValue(data, fallbackField, allFields, baseUrl).trim().toLowerCase();
  return key || null;
}

export interface CleanedPreviewResult {
  rows: ScrapedRow[];
  hiddenEmptyCount: number;
  duplicateCount: number;
  quickFilteredCount: number;
}

/**
 * Applies quick filter, empty-row hiding, and column/row deduplication to an
 * in-memory preview array while reporting exact counts for the UI preview bar.
 */
export function cleanRowsPreview(
  rows: ScrapedRow[],
  allFields: FieldDef[],
  cleaning: RowCleaningConfig,
  baseUrl?: string
): CleanedPreviewResult {
  const visibleFields = getVisibleFields(allFields);
  if (!isRowCleaningActive(cleaning) || visibleFields.length === 0) {
    return { rows, hiddenEmptyCount: 0, duplicateCount: 0, quickFilteredCount: 0 };
  }

  const queryLower = cleaning.quickFilter.trim().toLowerCase();
  const seen = new Set<string>();
  const out: ScrapedRow[] = [];
  let hiddenEmptyCount = 0;
  let duplicateCount = 0;
  let quickFilteredCount = 0;

  for (const row of rows) {
    const values = getEvaluatedValues(row, visibleFields, allFields, baseUrl);

    if (cleaning.hideEmptyRows && isRowEmptyValues(values)) {
      hiddenEmptyCount++;
      continue;
    }

    if (queryLower && !matchesQuickFilterValues(values, queryLower)) {
      quickFilteredCount++;
      continue;
    }

    if (cleaning.dedupeFieldId) {
      const key = buildCleaningDedupeKey(row, values, cleaning.dedupeFieldId, visibleFields, allFields, baseUrl);
      if (key !== null) {
        if (seen.has(key)) {
          duplicateCount++;
          continue;
        }
        seen.add(key);
      }
    }

    out.push(row);
  }

  return { rows: out, hiddenEmptyCount, duplicateCount, quickFilteredCount };
}

/**
 * Stateful batch cleaner for streaming exports over large IndexedDB sessions
 * (20k+ rows) so filtering and deduplication match the grid preview identically
 * without materializing the full dataset in memory.
 */
export function createStreamingRowCleaner(
  allFields: FieldDef[],
  cleaning?: RowCleaningConfig | null
): (batch: StoredRow[]) => StoredRow[] {
  if (!cleaning || !isRowCleaningActive(cleaning)) {
    return (batch) => batch;
  }

  const visibleFields = getVisibleFields(allFields);
  const queryLower = cleaning.quickFilter.trim().toLowerCase();
  const seen = new Set<string>();

  return (batch: StoredRow[]): StoredRow[] => {
    if (visibleFields.length === 0) return batch;
    const out: StoredRow[] = [];
    for (const row of batch) {
      const values = getEvaluatedValues(row.data, visibleFields, allFields, row.sourceUrl);
      if (cleaning.hideEmptyRows && isRowEmptyValues(values)) continue;
      if (queryLower && !matchesQuickFilterValues(values, queryLower)) continue;
      if (cleaning.dedupeFieldId) {
        const key = buildCleaningDedupeKey(
          row.data,
          values,
          cleaning.dedupeFieldId,
          visibleFields,
          allFields,
          row.sourceUrl
        );
        if (key !== null) {
          if (seen.has(key)) continue;
          seen.add(key);
        }
      }
      out.push(row);
    }
    return out;
  };
}
