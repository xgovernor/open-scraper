import { describe, expect, it } from 'vitest';
import {
  buildSiteAccessState,
  extractUniqueOrigins,
  formatPermissionRequiredError,
  isPermissionError,
  parsePermissionRequiredError,
  toHostname,
  toOriginPattern
} from '../shared/permissions';

describe('shared/permissions', () => {
  it('normalizes http and https URLs into valid MV3 origin patterns without ports', () => {
    expect(toOriginPattern('https://example.com/products?page=2#top')).toBe('https://example.com/*');
    expect(toOriginPattern('http://127.0.0.1:45678/list/ssr')).toBe('http://127.0.0.1/*');
    expect(toOriginPattern('http://localhost:3000/dashboard')).toBe('http://localhost/*');
    expect(toOriginPattern('https://sub.domain.org/*')).toBe('https://sub.domain.org/*');
  });

  it('resolves relative URLs against baseUrl and rejects unsupported schemes', () => {
    expect(toOriginPattern('/items/42', 'https://shop.example.com/catalog')).toBe('https://shop.example.com/*');
    expect(toOriginPattern('chrome://extensions')).toBeNull();
    expect(toOriginPattern('about:blank')).toBeNull();
    expect(toOriginPattern('file:///tmp/test.html')).toBeNull();
    expect(toOriginPattern('javascript:void(0)')).toBeNull();
    expect(toOriginPattern('')).toBeNull();
  });

  it('extracts hostnames cleanly', () => {
    expect(toHostname('https://news.ycombinator.com/newest')).toBe('news.ycombinator.com');
    expect(toHostname('http://127.0.0.1:8080/*')).toBe('127.0.0.1');
    expect(toHostname('chrome://settings')).toBeNull();
  });

  it('deduplicates multiple list and detail URLs into unique origin patterns', () => {
    const origins = extractUniqueOrigins(
      [
        'https://store.example.com/page/1',
        'https://store.example.com/page/2',
        '/detail/101',
        'https://cdn-details.example.net/item/101',
        'chrome://extensions',
        null,
        undefined
      ],
      'https://store.example.com/page/1'
    );
    expect(origins).toEqual(['https://store.example.com/*', 'https://cdn-details.example.net/*']);
  });

  it('formats and parses structured permission-required errors', () => {
    const formatted = formatPermissionRequiredError('https://example.com/*');
    expect(parsePermissionRequiredError(formatted)).toBe('https://example.com/*');
    expect(parsePermissionRequiredError(`Wrapper: ${formatted}`)).toBe('https://example.com/*');
    expect(parsePermissionRequiredError('Ordinary network timeout')).toBeNull();
  });

  it('detects Chrome and Firefox host permission errors', () => {
    expect(isPermissionError(new Error('Cannot access contents of url "https://example.com/".'))).toBe(true);
    expect(isPermissionError(new Error('Missing host permission for the tab'))).toBe(true);
    expect(isPermissionError(new Error('Extension manifest must request permission to access this host.'))).toBe(true);
    expect(isPermissionError(new Error('PERMISSION_REQUIRED:https://example.com/*'))).toBe(true);
    expect(isPermissionError(new Error('Receiving end does not exist.'))).toBe(false);
  });

  it('builds consistent SiteAccessState objects', () => {
    expect(buildSiteAccessState('https://example.com/list', false, true)).toEqual({
      origin: 'https://example.com/*',
      hostname: 'example.com',
      granted: false,
      needsGrant: true
    });
    expect(buildSiteAccessState('https://example.com/list', true, true)).toEqual({
      origin: 'https://example.com/*',
      hostname: 'example.com',
      granted: true,
      needsGrant: false
    });
    expect(buildSiteAccessState('chrome://extensions', false, true)).toEqual({
      origin: null,
      hostname: null,
      granted: false,
      needsGrant: false
    });
  });
});
