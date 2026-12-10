import { describe, expect, it } from 'vitest';
import {
  buildExportSignature,
  ensureTotals,
  getSessionExportFields,
  isTabGoneError,
  normalizeDetailUrl
} from '../entrypoints/dashboard/engine/types';
import type { FieldDef, SessionState } from '../shared/types';

function makeSession(withDetail: boolean): SessionState {
  const listFields: FieldDef[] = [
    { id: 'f_title', name: 'Title', kind: 'text', selector: 'h2' },
    { id: 'f_link', name: 'Link', kind: 'link', selector: 'a' }
  ];
  return {
    id: 'sess-abc',
    config: {
      mode: 'url-range',
      name: 'Test',
      startUrl: 'https://example.com',
      itemSelector: '.item',
      fields: listFields,
      dedupeKeyFieldId: null,
      detail: withDetail
        ? {
            enabled: true,
            urlFieldId: 'f_link',
            fields: [
              { id: 'f_link', name: 'Duplicate Link', kind: 'link', selector: 'a' },
              { id: 'd_phone', name: 'Phone', kind: 'text', selector: '.phone' }
            ],
            sampleCount: 3
          }
        : undefined,
      config: {
        delayMs: 500,
        jitterMs: 100,
        timeoutMs: 10000,
        maxRetries: 2,
        maxPages: 5,
        maxScrollsPerPage: 5
      }
    },
    status: 'idle',
    phase: 'list',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    currentPageIndex: 0,
    totals: ensureTotals()
  };
}

describe('dashboard engine helpers', () => {
  it('merges session list and detail fields without duplicating existing IDs', () => {
    const listOnly = makeSession(false);
    expect(getSessionExportFields(listOnly).map((f) => f.id)).toEqual(['f_title', 'f_link']);

    const withDetail = makeSession(true);
    expect(getSessionExportFields(withDetail).map((f) => f.id)).toEqual(['f_title', 'f_link', 'd_phone']);
  });

  it('changes export signature when column names or formatting options change', () => {
    const fieldsA: FieldDef[] = [{ id: 'f1', name: 'Name', kind: 'text', selector: '.a' }];
    const fieldsB: FieldDef[] = [{ id: 'f1', name: 'Full Name', kind: 'text', selector: '.a' }];
    const opts = { delimiter: ',' as const, includeBom: true, includeSourceUrl: true, emptyValue: '' };

    const sig1 = buildExportSignature('s1', fieldsA, opts);
    const sig2 = buildExportSignature('s1', fieldsB, opts);
    const sig3 = buildExportSignature('s1', fieldsA, { ...opts, delimiter: ';' as const });

    expect(sig1).not.toBe(sig2);
    expect(sig1).not.toBe(sig3);
  });

  it('normalizes relative HTTP(S) detail URLs and rejects unsafe schemes', () => {
    expect(normalizeDetailUrl('/items/42#reviews', 'https://example.com/list')).toBe('https://example.com/items/42');
    expect(normalizeDetailUrl('javascript:void(0)', 'https://example.com/list')).toBeNull();
    expect(normalizeDetailUrl('mailto:info@example.com', 'https://example.com/list')).toBeNull();
    expect(normalizeDetailUrl('', 'https://example.com/list')).toBeNull();
  });

  it('detects tab-closed and disconnected messaging errors', () => {
    expect(isTabGoneError(new Error('No tab with id: 42'))).toBe(true);
    expect(isTabGoneError('Could not establish connection. Receiving end does not exist.')).toBe(true);
    expect(isTabGoneError(new Error('Network timeout'))).toBe(false);
  });
});
