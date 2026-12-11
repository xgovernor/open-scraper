import { describe, expect, it } from 'vitest';
import {
  applyColumnTransform,
  getVisibleFields,
  parseLocaleNumber,
  resolveFieldValue
} from '../core/transforms';
import { loadDateParser, loadPhoneParser } from '../core/transform-parsers';
import { rowsToCsv, rowsToJsonl } from '../storage/export';
import { buildXlsxBlob } from '../storage/xlsx';
import type { FieldDef, StoredRow } from '../shared/types';

function makeStoredRow(data: Record<string, string>): StoredRow {
  return {
    sessionId: 'sess_t',
    pageIndex: 1,
    sourceUrl: 'https://example.com/listings',
    fingerprint: 'fp_1',
    dedupeKey: null,
    data,
    createdAt: '2026-12-11T00:00:00.000Z'
  };
}

describe('upgraded column transforms & split columns', () => {
  it('parses US, European, space-grouped, and currency numbers accurately', () => {
    expect(parseLocaleNumber('$1,299.00')).toBe(1299);
    expect(parseLocaleNumber('€1.299,50')).toBe(1299.5);
    expect(parseLocaleNumber('1 299,50 €')).toBe(1299.5);
    expect(parseLocaleNumber('BDT 4,500')).toBe(4500);
    expect(parseLocaleNumber('-£250.75')).toBe(-250.75);
    expect(parseLocaleNumber('1.234.567')).toBe(1234567);
    expect(applyColumnTransform('$1,299.00', { type: 'number' })).toBe('1299');
    expect(applyColumnTransform('€1.299,50', { type: 'number', decimals: 2 })).toBe('1299.50');
  });

  it('extracts emails cleanly from noisy contact strings', () => {
    expect(applyColumnTransform('Contact: Sales.Team+us@Acme-Corp.co.uk (24/7)', { type: 'email' })).toBe(
      'sales.team+us@acme-corp.co.uk'
    );
    expect(applyColumnTransform('mailto:hello@example.org?subject=Hi', { type: 'email' })).toBe(
      'hello@example.org'
    );
    expect(applyColumnTransform('No email here', { type: 'email' })).toBe('');
  });

  it('cleans and formats phone numbers using selected country and output format', async () => {
    await loadPhoneParser();

    expect(
      applyColumnTransform('(415) 555-0199', { type: 'phone', country: 'US', format: 'e164' })
    ).toBe('+14155550199');
    expect(
      applyColumnTransform('Call us: 415.555.0199', { type: 'phone', country: 'US', format: 'international' })
    ).toBe('+1 415 555 0199');
    expect(
      applyColumnTransform('Call us: 415.555.0199 ext 12', { type: 'phone', country: 'US', format: 'international' })
    ).toBe('+1 415 555 0199 ext. 12');
    expect(
      applyColumnTransform('+1 415-555-0199', { type: 'phone', country: 'US', format: 'national' })
    ).toBe('(415) 555-0199');
    expect(
      applyColumnTransform('01711-000000', { type: 'phone', country: 'BD', format: 'e164' })
    ).toBe('+8801711000000');
    expect(
      applyColumnTransform('+44 20 7946 0958', { type: 'phone', country: '', format: 'e164' })
    ).toBe('+442079460958');
  });

  it('normalizes natural-language dates via chrono-node fallback', async () => {
    await loadDateParser();

    const parsed = applyColumnTransform('Published on Jan 15, 2026', { type: 'date-iso' });
    expect(parsed.startsWith('2026-01-15')).toBe(true);

    const relative = applyColumnTransform('2 days ago', { type: 'date-iso' });
    expect(Number.isNaN(Date.parse(relative))).toBe(false);
  });

  it('resolves non-destructive derivedFrom split columns across CSV, JSONL, and XLSX even when original is hidden', async () => {
    const fields: FieldDef[] = [
      { id: 'col_loc', name: 'Location', kind: 'text', selector: '.loc', hidden: true },
      {
        id: 'col_city',
        name: 'City',
        kind: 'text',
        selector: '.loc',
        derivedFrom: { sourceFieldId: 'col_loc', separator: ',', index: 0 }
      },
      {
        id: 'col_state',
        name: 'State',
        kind: 'text',
        selector: '.loc',
        derivedFrom: { sourceFieldId: 'col_loc', separator: ',', index: 1 }
      }
    ];

    const row = makeStoredRow({ col_loc: 'Austin, TX' });
    expect(getVisibleFields(fields).map((f) => f.id)).toEqual(['col_city', 'col_state']);
    expect(resolveFieldValue(row.data, fields[1], fields)).toBe('Austin');
    expect(resolveFieldValue(row.data, fields[2], fields)).toBe('TX');

    const csv = rowsToCsv([row], fields, true, { includeSourceUrl: false, includeBom: false });
    expect(csv).toBe('City,State\nAustin,TX\n');

    const jsonl = rowsToJsonl([row], fields, { includeSourceUrl: false });
    expect(JSON.parse(jsonl.trim())).toEqual({ City: 'Austin', State: 'TX' });

    const xlsxBlob = await buildXlsxBlob([row], fields, { includeSourceUrl: false });
    expect(xlsxBlob.size).toBeGreaterThan(200);
  });
});
