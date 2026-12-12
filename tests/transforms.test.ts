import { describe, expect, it } from 'vitest';
import {
  applyColumnTransform,
  applyFieldTransforms,
  describeTransform,
  projectRowWithTransforms
} from '../core/transforms';
import type { FieldDef } from '../shared/types';

describe('core/transforms', () => {
  it('applies trim, regex-extract, regex-replace, split, number, date-iso, resolve-url, and affix', () => {
    expect(applyColumnTransform('  Hello   World \n', { type: 'trim' })).toBe('Hello World');
    expect(
      applyColumnTransform('USD $1,249.50 incl. tax', { type: 'regex-extract', pattern: '\\$([0-9,.]+)', group: 1 })
    ).toBe('1,249.50');
    expect(
      applyColumnTransform('SKU: ABC-123', { type: 'regex-replace', pattern: '^SKU:\\s*', replacement: '' })
    ).toBe('ABC-123');
    expect(applyColumnTransform('Hardware / Keyboards / Pro', { type: 'split', separator: '/', index: -1 })).toBe('Pro');
    expect(applyColumnTransform('$1,299.50', { type: 'number', decimals: 2 })).toBe('1299.50');
    expect(applyColumnTransform('€49,95', { type: 'number' })).toBe('49.95');
    expect(applyColumnTransform('2026-05-01T12:30:00Z', { type: 'date-iso' })).toBe('2026-05-01T12:30:00.000Z');
    expect(
      applyColumnTransform('/products/42', { type: 'resolve-url' }, 'https://example.com/catalog/list')
    ).toBe('https://example.com/products/42');
    expect(applyColumnTransform('149', { type: 'affix', prefix: 'USD ', suffix: '.00' })).toBe('USD 149.00');
    expect(applyColumnTransform('', { type: 'affix', prefix: '$', suffix: '' })).toBe('');
  });

  it('chains transforms cleanly and ignores invalid regex safely', () => {
    const out = applyFieldTransforms('  Price: $1,499.90 USD  ', [
      { type: 'trim' },
      { type: 'regex-extract', pattern: '([0-9,.]+)', group: 1 },
      { type: 'number', decimals: 2 }
    ]);
    expect(out).toBe('1499.90');

    expect(
      applyColumnTransform('abc', { type: 'regex-extract', pattern: '([unclosed' })
    ).toBe('abc');
  });

  it('projects a ScrapedRow without mutating the source row object', () => {
    const raw = { col_price: '  $49.50  ', col_name: 'Mouse' };
    const fields: FieldDef[] = [
      {
        id: 'col_price',
        name: 'Price',
        kind: 'text',
        selector: '.price',
        transforms: [{ type: 'number', decimals: 2 }]
      },
      { id: 'col_name', name: 'Name', kind: 'text', selector: '.name' }
    ];
    const projected = projectRowWithTransforms(raw, fields);
    expect(projected).toEqual({ col_price: '49.50', col_name: 'Mouse' });
    expect(raw.col_price).toBe('  $49.50  ');
    expect(describeTransform({ type: 'number', decimals: 2 })).toContain('.2f');
  });

  it('supports case (lower/upper/title) and literal replace (case-insensitive and case-sensitive)', () => {
    expect(applyColumnTransform('hello WORLD', { type: 'case', mode: 'lower' })).toBe('hello world');
    expect(applyColumnTransform('hello WORLD', { type: 'case', mode: 'upper' })).toBe('HELLO WORLD');
    expect(applyColumnTransform('hello WORLD from openScrape', { type: 'case', mode: 'title' })).toBe(
      'Hello World From Openscrape'
    );

    expect(
      applyColumnTransform('USD 100 usd', { type: 'replace', search: 'usd', replacement: '$', caseSensitive: false })
    ).toBe('$ 100 $');
    expect(
      applyColumnTransform('USD 100 usd', { type: 'replace', search: 'usd', replacement: '$', caseSensitive: true })
    ).toBe('USD 100 $');
    expect(
      applyColumnTransform('Price ($10)', { type: 'replace', search: '($10)', replacement: '$20', caseSensitive: true })
    ).toBe('Price $20');
  });
});
