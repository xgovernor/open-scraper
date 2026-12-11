import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ROW_CLEANING,
  cleanRowsPreview,
  createStreamingRowCleaner,
  isRowCleaningActive
} from '../core/row-cleaning';
import type { FieldDef, RowCleaningConfig, ScrapedRow, StoredRow } from '../shared/types';

const fields: FieldDef[] = [
  { id: 'f_name', name: 'Name', kind: 'text', selector: '.name' },
  {
    id: 'f_price',
    name: 'Price',
    kind: 'text',
    selector: '.price',
    transforms: [{ type: 'number' }]
  }
];

const sampleRows: ScrapedRow[] = [
  { f_name: 'Alpha Widget', f_price: '$10.00' },
  { f_name: '   ', f_price: '' },
  { f_name: 'Alpha Widget', f_price: '$10' },
  { f_name: 'Beta Gadget', f_price: '$25.00' },
  { f_name: 'Alpha Widget', f_price: '$15.00' }
];

function toStored(rows: ScrapedRow[]): StoredRow[] {
  return rows.map((data, i) => ({
    sessionId: 'sess_clean',
    pageIndex: 1,
    sourceUrl: 'https://example.com/list',
    fingerprint: `fp_${i}`,
    dedupeKey: null,
    data,
    createdAt: '2026-12-11T00:00:00.000Z'
  }));
}

describe('core/row-cleaning', () => {
  it('detects active cleaning flags accurately', () => {
    expect(isRowCleaningActive(DEFAULT_ROW_CLEANING)).toBe(false);
    expect(isRowCleaningActive({ ...DEFAULT_ROW_CLEANING, hideEmptyRows: true })).toBe(true);
    expect(isRowCleaningActive({ ...DEFAULT_ROW_CLEANING, quickFilter: 'beta' })).toBe(true);
    expect(isRowCleaningActive({ ...DEFAULT_ROW_CLEANING, dedupeFieldId: 'f_name' })).toBe(true);
  });

  it('filters empty rows, deduplicates by column or all columns, and matches quick search', () => {
    const config: RowCleaningConfig = {
      quickFilter: '',
      hideEmptyRows: true,
      dedupeFieldId: '__all__'
    };
    const res = cleanRowsPreview(sampleRows, fields, config);
    expect(res.hiddenEmptyCount).toBe(1);
    expect(res.duplicateCount).toBe(1); // "$10.00" and "$10" both normalize to "10"
    expect(res.rows).toHaveLength(3);

    const byName = cleanRowsPreview(sampleRows, fields, {
      quickFilter: 'alpha',
      hideEmptyRows: true,
      dedupeFieldId: 'f_name'
    });
    expect(byName.rows).toHaveLength(1);
    expect(byName.quickFilteredCount).toBe(1); // Beta filtered out
    expect(byName.duplicateCount).toBe(2); // 2 duplicate Alpha rows
  });

  it('matches streaming batch cleaning output identically to in-memory preview cleaning', () => {
    const config: RowCleaningConfig = {
      quickFilter: '',
      hideEmptyRows: true,
      dedupeFieldId: 'f_name'
    };
    const previewRes = cleanRowsPreview(sampleRows, fields, config);

    const stored = toStored(sampleRows);
    const filterBatch = createStreamingRowCleaner(fields, config);
    const out = [
      ...filterBatch(stored.slice(0, 2)),
      ...filterBatch(stored.slice(2, 4)),
      ...filterBatch(stored.slice(4))
    ];

    expect(out.map((r) => r.data)).toEqual(previewRes.rows);
  });
});
