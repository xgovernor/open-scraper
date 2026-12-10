import { describe, expect, it } from 'vitest';
import en from '../shared/i18n/en.json';
import bn from '../shared/i18n/bn.json';
import { resolveLanguage, translateDirect } from '../shared/i18n';

function collectKeys(obj: unknown, prefix = ''): string[] {
  if (!obj || typeof obj !== 'object') return [];
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') {
      keys.push(path);
    } else if (v && typeof v === 'object') {
      keys.push(...collectKeys(v, path));
    }
  }
  return keys.sort();
}

describe('i18n bundles and helpers', () => {
  it('maintains identical key parity across en and bn translation bundles', () => {
    const enKeys = collectKeys(en);
    const bnKeys = collectKeys(bn);
    expect(bnKeys).toEqual(enKeys);
  });

  it('resolves explicit language settings and translates plurals and placeholders', () => {
    expect(resolveLanguage('en')).toBe('en');
    expect(resolveLanguage('bn')).toBe('bn');

    expect(translateDirect('en', 'units.row', { count: 1 })).toBe('1 row');
    expect(translateDirect('en', 'units.row', { count: 5 })).toBe('5 rows');
    expect(translateDirect('bn', 'units.row', { count: 3 })).toBe('3টি সারি');
    expect(translateDirect('bn', 'hero.tryAnotherTableCount', { current: 2, total: 4 })).toBe('অন্য টেবিল দেখুন (2/4)');
    expect(translateDirect('en', 'messages.targetTabClosedPaused', { rows: '12 rows' })).toContain('12 rows');
    expect(translateDirect('bn', 'messages.targetTabClosedPaused', { rows: '12টি সারি' })).toContain('12টি সারি');
    expect(translateDirect('en', 'messages.couldNotReopen', { error: 'Denied' })).toBe('Could not reopen target tab: Denied');
    expect(translateDirect('en', 'messages.finishedWithDetails', { rows: '10 rows', details: '10 detail pages' })).toContain(
      '10 detail pages'
    );
  });

  it('uses double-brace i18next interpolation everywhere without accidental single-brace placeholders', () => {
    const singleBraceRe = /(?<!\{)\{[a-zA-Z0-9_]+\}(?!\})/;
    const checkBundle = (obj: unknown, prefix = ''): string[] => {
      if (!obj || typeof obj !== 'object') return [];
      const bad: string[] = [];
      for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
        const path = prefix ? `${prefix}.${k}` : k;
        if (typeof v === 'string') {
          if (singleBraceRe.test(v)) bad.push(`${path}: ${v}`);
        } else if (v && typeof v === 'object') {
          bad.push(...checkBundle(v, path));
        }
      }
      return bad;
    };
    expect(checkBundle(en)).toEqual([]);
    expect(checkBundle(bn)).toEqual([]);
  });
});
