import { describe, expect, it } from 'vitest';
import {
  filterPromptableFrames,
  isAdOrAnalyticsFrame,
  isAdOrAnalyticsHost
} from '../core/frame-filter';
import type { FrameInfo } from '../shared/protocol';

function makeFrame(url: string, frameId = 1): FrameInfo {
  const parsed = new URL(url);
  return {
    frameId,
    parentFrameId: 0,
    url,
    origin: `${parsed.origin}/*`,
    hostname: parsed.hostname,
    isCrossOrigin: true,
    requiresPermission: true
  };
}

describe('core/frame-filter', () => {
  it('identifies Google Ads, DoubleClick, Analytics, GTM, ad exchanges, and trackers', () => {
    expect(isAdOrAnalyticsHost('googleads.g.doubleclick.net')).toBe(true);
    expect(isAdOrAnalyticsHost('tpc.googlesyndication.com')).toBe(true);
    expect(isAdOrAnalyticsHost('www.googletagmanager.com')).toBe(true);
    expect(isAdOrAnalyticsHost('www.google-analytics.com')).toBe(true);
    expect(isAdOrAnalyticsHost('aax.amazon-adsystem.com')).toBe(true);
    expect(isAdOrAnalyticsHost('ads.example.com')).toBe(true);
    expect(isAdOrAnalyticsHost('analytics.vendor.io')).toBe(true);
    expect(isAdOrAnalyticsHost('challenges.cloudflare.com')).toBe(true);

    // Legitimate embedded data widgets must not be flagged
    expect(isAdOrAnalyticsHost('catalog.partner-store.com')).toBe(false);
    expect(isAdOrAnalyticsHost('airtable.com')).toBe(false);
    expect(isAdOrAnalyticsHost('docs.google.com')).toBe(false);
    expect(isAdOrAnalyticsHost('embed.example.org')).toBe(false);
  });

  it('detects ad/analytics URL paths even on custom subdomains', () => {
    expect(
      isAdOrAnalyticsFrame(makeFrame('https://cdn.publisher.com/safeframe/1-0-40/html/container.html'))
    ).toBe(true);
    expect(
      isAdOrAnalyticsFrame(makeFrame('https://catalog.publisher.com/listings/embed'))
    ).toBe(false);
  });

  it('filters ad/analytics frames when enabled and preserves all frames when disabled', () => {
    const frames = [
      makeFrame('https://googleads.g.doubleclick.net/pagead/ads', 10),
      makeFrame('https://www.googletagmanager.com/ns.html?id=GTM-123', 11),
      makeFrame('https://airtable.com/embed/shr123456', 12),
      makeFrame('https://jobs.lever.co/acme', 13)
    ];

    const filtered = filterPromptableFrames(frames, true);
    expect(filtered.map((f) => f.hostname)).toEqual(['airtable.com', 'jobs.lever.co']);

    const unfiltered = filterPromptableFrames(frames, false);
    expect(unfiltered).toHaveLength(4);
  });
});
