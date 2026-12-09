import { describe, expect, it } from 'vitest';
import { expandUrlTemplate } from '../core/url-range';
import { rowDedupeKey, rowFingerprint } from '../core/dedupe';
import { rowsToCsv, rowsToJsonl } from '../storage/export';
import type { StoredRow } from '../shared/types';

describe('expandUrlTemplate', () => {
  it('expands numeric ranges', () => {
    expect(expandUrlTemplate('https://x.test/page/{1..3}/')).toEqual([
      'https://x.test/page/1/',
      'https://x.test/page/2/',
      'https://x.test/page/3/'
    ]);
  });

  it('returns original url when no range', () => {
    expect(expandUrlTemplate('https://x.test/page/1/')).toEqual(['https://x.test/page/1/']);
  });
});

describe('dedupe', () => {
  const fields = [
    { id: 'name', name: 'Name', kind: 'text', selector: 'h2' },
    { id: 'link', name: 'Link', kind: 'link', selector: 'a' }
  ] as const;

  it('creates same fingerprint for equivalent normalized rows', () => {
    const a = { name: ' Alpha  Hospital ', link: '/a' };
    const b = { name: 'alpha hospital', link: '/a' };
    expect(rowFingerprint(a, [...fields])).toBe(rowFingerprint(b, [...fields]));
  });

  it('extracts dedupe key when present', () => {
    expect(rowDedupeKey({ name: ' A ', link: '/a' }, 'name')).toBe('a');
    expect(rowDedupeKey({ name: '   ', link: '/a' }, 'name')).toBeNull();
    expect(rowDedupeKey({ name: 'A' }, null)).toBeNull();
  });
});

describe('export formatting options', () => {
  const fields = [
    { id: 'name', name: 'Name', kind: 'text', selector: 'h2' },
    { id: 'phone', name: 'Phone', kind: 'text', selector: 'span' }
  ] as const;

  const rows: StoredRow[] = [
    {
      sessionId: 's1',
      pageIndex: 1,
      sourceUrl: 'https://example.com/1',
      fingerprint: 'f1',
      dedupeKey: null,
      data: { name: 'Alpha; Clinic', phone: '' },
      createdAt: '2026-12-09T00:00:00Z'
    }
  ];

  it('supports custom CSV delimiter, BOM, empty placeholder, and omitting sourceUrl', () => {
    const csv = rowsToCsv(rows, [...fields], true, {
      delimiter: ';',
      includeBom: true,
      includeSourceUrl: false,
      emptyValue: 'N/A'
    });
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv.slice(1)).toBe('Name;Phone\n"Alpha; Clinic";N/A\n');
  });

  it('supports omitting sourceUrl and using empty placeholder in JSONL', () => {
    const jsonl = rowsToJsonl(rows, [...fields], {
      includeSourceUrl: false,
      emptyValue: '-'
    });
    expect(JSON.parse(jsonl.trim())).toEqual({
      Name: 'Alpha; Clinic',
      Phone: '-'
    });
  });
});
