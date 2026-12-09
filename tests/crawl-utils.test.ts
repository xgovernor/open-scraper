import { describe, expect, it } from 'vitest';
import { expandUrlTemplate } from '../core/url-range';
import { rowDedupeKey, rowFingerprint } from '../core/dedupe';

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
