import { describe, expect, it } from 'vitest';
import { hasActiveAgFilterModel, matchesAgFilterModel } from '../core/ag-filter-eval';
import {
  buildNextApiUrl,
  extractJsonApiCandidates,
  extractRowsFromApiPayload,
  resolveJsonPath
} from '../core/json-api';
import { getRowDetailUrl } from '../entrypoints/dashboard/engine/types';
import type { FieldDef, ScrapedRow, StoredRow } from '../shared/types';
import {
  rowsToCsv,
  rowsToJsonArray,
  rowsToMarkdownTable,
  sanitizeCsvFormula
} from '../storage/export';
import { buildZipBytes, crc32, sanitizeZipFilename } from '../storage/zip';

function makeStoredRow(data: ScrapedRow, idx = 0): StoredRow {
  return {
    sessionId: 'sess_test',
    pageIndex: 1,
    sourceUrl: 'https://example.com/list',
    fingerprint: `fp_${idx}`,
    dedupeKey: `dk_${idx}`,
    data,
    createdAt: '2026-01-01T00:00:00.000Z'
  };
}

describe('storage/export enhancements', () => {
  const fields: FieldDef[] = [
    { id: 'name', name: 'Name', kind: 'text', selector: '.name' },
    { id: 'note', name: 'Note', kind: 'text', selector: '.note' }
  ];

  it('neutralizes CSV spreadsheet formula prefixes when formulaGuard is enabled', () => {
    expect(sanitizeCsvFormula('=HYPERLINK("http://evil")')).toBe("'=HYPERLINK(\"http://evil\")");
    expect(sanitizeCsvFormula('+1+1')).toBe("'+1+1");
    expect(sanitizeCsvFormula('-2*3')).toBe("'-2*3");
    expect(sanitizeCsvFormula('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");
    expect(sanitizeCsvFormula('Normal text')).toBe('Normal text');

    const guarded = rowsToCsv(
      [makeStoredRow({ name: '=CMD()', note: 'safe' })],
      fields,
      true,
      { includeBom: false, formulaGuard: true }
    );
    expect(guarded).toContain("'=CMD()");
  });

  it('exports valid JSON arrays and GitHub-flavored Markdown tables', () => {
    const rows = [
      makeStoredRow({ name: 'Alpha | Beta', note: 'Line 1\nLine 2' }, 1),
      makeStoredRow({ name: 'Gamma', note: '' }, 2)
    ];
    const jsonText = rowsToJsonArray(rows, fields, { includeSourceUrl: false, emptyValue: '-' });
    const parsed = JSON.parse(jsonText) as Array<Record<string, string>>;
    expect(parsed).toEqual([
      { Name: 'Alpha | Beta', Note: 'Line 1\nLine 2' },
      { Name: 'Gamma', Note: '-' }
    ]);

    const md = rowsToMarkdownTable(rows, fields, { includeSourceUrl: false, emptyValue: '-' });
    expect(md).toContain('| Name | Note |');
    expect(md).toContain('| --- | --- |');
    expect(md).toContain('Alpha \\| Beta');
    expect(md).toContain('Line 1 Line 2');
  });
});

describe('core/ag-filter-eval', () => {
  const fields: FieldDef[] = [
    { id: 'title', name: 'Title', kind: 'text', selector: '.title' },
    {
      id: 'price',
      name: 'Price',
      kind: 'text',
      selector: '.price',
      transforms: [{ type: 'number', decimals: 2 }]
    }
  ];

  it('evaluates text, number, blank, and AND/OR AG Grid filter models against transformed values', () => {
    expect(hasActiveAgFilterModel(null)).toBe(false);
    expect(hasActiveAgFilterModel({})).toBe(false);

    const model = {
      title: {
        filterType: 'text',
        operator: 'OR' as const,
        conditions: [
          { filterType: 'text', type: 'contains', filter: 'pro' },
          { filterType: 'text', type: 'startsWith', filter: 'ultra' }
        ]
      },
      price: {
        filterType: 'number',
        type: 'greaterThanOrEqual',
        filter: 100
      }
    };

    expect(hasActiveAgFilterModel(model)).toBe(true);
    expect(matchesAgFilterModel(makeStoredRow({ title: 'Mouse Pro', price: '$149.99' }), fields, model)).toBe(true);
    expect(matchesAgFilterModel(makeStoredRow({ title: 'Ultra Pad', price: '$250' }), fields, model)).toBe(true);
    expect(matchesAgFilterModel(makeStoredRow({ title: 'Mouse Pro', price: '$49.99' }), fields, model)).toBe(false);
    expect(matchesAgFilterModel(makeStoredRow({ title: 'Basic Mouse', price: '$299' }), fields, model)).toBe(false);
  });
});

describe('core/json-api', () => {
  it('detects repeating arrays, extracts rows, and advances URL templates / cursors / page params', () => {
    const payload = {
      meta: { nextCursor: 'cur_abc123' },
      data: {
        items: [
          { id: 1, title: 'Desk Lamp', price: { amount: 39 } },
          { id: 2, title: 'Monitor Arm', price: { amount: 89 } }
        ]
      }
    };

    expect(resolveJsonPath(payload, 'meta.nextCursor')).toBe('cur_abc123');
    const candidates = extractJsonApiCandidates(payload, 'https://api.example.com/v1/items?page=1', 'GET');
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates[0].arrayPath).toBe('data.items');
    expect(candidates[0].cursorPath).toBe('meta.nextCursor');

    const extracted = extractRowsFromApiPayload(payload, candidates[0].arrayPath, candidates[0].preview.fields);
    expect(extracted).toHaveLength(2);
    expect(Object.values(extracted[0])).toContain('Desk Lamp');

    const nextByCursor = buildNextApiUrl('https://api.example.com/v1/items?page=1', 2, {
      cursorPath: 'meta.nextCursor',
      cursorParam: 'cursor',
      lastPayload: payload
    });
    expect(nextByCursor).toContain('cursor=cur_abc123');

    const nextByPage = buildNextApiUrl('https://api.example.com/v1/items?page=1', 2, {});
    expect(nextByPage).toBe('https://api.example.com/v1/items?page=2');

    const nextByTemplate = buildNextApiUrl('https://api.example.com/v1/items?p=1', 3, {
      urlTemplate: 'https://api.example.com/v1/items?p={page}'
    });
    expect(nextByTemplate).toBe('https://api.example.com/v1/items?p=3');
  });
});

describe('storage/zip', () => {
  it('computes standard CRC32 and builds valid STORE ZIP archive with deduplicated sanitized filenames', () => {
    const hello = new TextEncoder().encode('123456789');
    expect(crc32(hello)).toBe(0xcbf43926);

    expect(sanitizeZipFilename('../foo/bar:baz?.jpg')).toBe('bar_baz_.jpg');

    const zip = buildZipBytes([
      { name: 'photo.jpg', data: new Uint8Array([1, 2, 3, 4]) },
      { name: 'photo.jpg', data: new Uint8Array([5, 6, 7]) }
    ]);
    // Local file header signature PK\x03\x04
    expect(zip[0]).toBe(0x50);
    expect(zip[1]).toBe(0x4b);
    expect(zip[2]).toBe(0x03);
    expect(zip[3]).toBe(0x04);
    // Archive contains deduplicated second filename
    const ascii = new TextDecoder('latin1').decode(zip);
    expect(ascii).toContain('photo.jpg');
    expect(ascii).toContain('photo_2.jpg');
  });
});

describe('getRowDetailUrl with transformed/derived link fields', () => {
  it('resolves detail URL through column transforms (e.g., affix / resolve-url)', () => {
    const fields: FieldDef[] = [
      {
        id: 'slug',
        name: 'Slug',
        kind: 'text',
        selector: '.slug',
        transforms: [{ type: 'affix', prefix: '/products/', suffix: '' }]
      }
    ];
    const url = getRowDetailUrl({ slug: 'widget-9' }, 'slug', 'https://shop.example.com/catalog', fields);
    expect(url).toBe('https://shop.example.com/products/widget-9');
  });
});
