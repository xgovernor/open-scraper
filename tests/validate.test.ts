import { describe, expect, it } from 'vitest';
import { DEFAULT_EXTENSION_SETTINGS } from '../shared/types';
import { isFieldDef, isFieldDefArray, isSessionDraft, normalizeExtensionSettings } from '../shared/validate';

describe('shared/validate', () => {
  it('validates field defs', () => {
    expect(isFieldDef({ id: 'a', name: 'A', kind: 'text', selector: '.a' })).toBe(true);
    expect(isFieldDef({ id: 'a', name: 'A', kind: 'nope', selector: '.a' })).toBe(false);
    expect(isFieldDefArray([{ id: 'a', name: 'A', kind: 'link', selector: 'a', fallbacks: ['x'] }])).toBe(true);
    expect(isFieldDefArray([{ id: 'a', name: 'A', kind: 'text', selector: '.a', fallbacks: [1] }])).toBe(false);
  });

  it('validates session draft shape', () => {
    const draft = {
      version: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      sourceUrl: 'https://example.com',
      pageTitle: 'Example',
      itemSelector: '.item',
      fields: [{ id: 'f1', name: 'Title', kind: 'text', selector: '.t' }],
      dedupeKeyFieldId: null,
      previewRows: [{ f1: 'x' }]
    };
    expect(isSessionDraft(draft)).toBe(true);
    expect(isSessionDraft({ ...draft, fields: [{}] })).toBe(false);
  });

  it('normalizes extension settings with bounds/defaults', () => {
    const normalized = normalizeExtensionSettings({
      language: 'bn',
      theme: 'dark',
      maxPreviewRows: 9999,
      defaultDelayMs: -5,
      detailedLogging: true,
      csvDelimiter: '\t',
      emptyCellValue: ''
    });
    expect(normalized.language).toBe('bn');
    expect(normalized.theme).toBe('dark');
    expect(normalized.maxPreviewRows).toBe(500);
    expect(normalized.defaultDelayMs).toBe(0);
    expect(normalized.detailedLogging).toBe(true);
    expect(normalized.csvDelimiter).toBe('\t');
    expect(normalized.version).toBe(1);

    const fallback = normalizeExtensionSettings({ language: 'xx', csvDelimiter: 'x' });
    expect(fallback.language).toBe(DEFAULT_EXTENSION_SETTINGS.language);
    expect(fallback.csvDelimiter).toBe(DEFAULT_EXTENSION_SETTINGS.csvDelimiter);
  });
});
