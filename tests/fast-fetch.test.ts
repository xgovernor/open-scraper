// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  AdaptiveSpaTracker,
  evaluateFastDetailHtml,
  evaluateFastListHtml,
  evaluateFastSuggestHtml,
  isLikelySpaShell,
  parseHtmlDocument,
  runBoundedPool
} from '../core/fast-fetch';
import type { FieldDef } from '../shared/types';

const SAMPLE_DETAIL_FIELDS: FieldDef[] = [
  { id: 'f_title', name: 'Title', kind: 'text', selector: 'h1' },
  { id: 'f_price', name: 'Price', kind: 'text', selector: '.price' },
  { id: 'f_sku', name: 'SKU', kind: 'text', selector: '.sku' },
  { id: 'f_meta', name: 'Meta Title', kind: 'text', selector: 'title' }
];

describe('fast-fetch HTML parsing and SPA detection', () => {
  it('injects <base href> so relative URLs resolve against the fetched page URL', () => {
    const html = '<!doctype html><html><head><title>Item</title></head><body><a href="/items/42">View</a></body></html>';
    const doc = parseHtmlDocument(html, 'https://shop.example.com/category/books');
    const base = doc.querySelector('base');
    expect(base?.getAttribute('href')).toBe('https://shop.example.com/category/books');
  });

  it('detects empty SPA shells while allowing server-rendered pages', () => {
    const spaDoc = parseHtmlDocument(
      '<!doctype html><html><head><title>App</title></head><body><div id="root"></div><noscript>Please enable JavaScript to run this app.</noscript></body></html>',
      'https://spa.example.com/item/1'
    );
    expect(isLikelySpaShell(spaDoc)).toBe(true);

    const ssrDoc = parseHtmlDocument(
      `<!doctype html><html><head><title>Widget Pro</title></head><body><main><h1>Widget Pro</h1><p>${'Detailed product description text. '.repeat(8)}</p></main></body></html>`,
      'https://ssr.example.com/item/1'
    );
    expect(isLikelySpaShell(ssrDoc)).toBe(false);
  });
});

describe('evaluateFastDetailHtml', () => {
  it('extracts fields and marks SSR detail HTML as usable', () => {
    const html = `<!doctype html>
      <html>
        <head><title>Widget Pro — Shop</title></head>
        <body>
          <main>
            <h1>Widget Pro</h1>
            <span class="price">$199.00</span>
            <span class="sku">WGT-99</span>
            <p>${'High quality anodized aluminum widget built for reliability. '.repeat(5)}</p>
          </main>
        </body>
      </html>`;
    const res = evaluateFastDetailHtml(html, 'https://shop.example.com/p/1', SAMPLE_DETAIL_FIELDS);
    expect(res.usable).toBe(true);
    expect(res.row.f_title).toBe('Widget Pro');
    expect(res.row.f_price).toBe('$199.00');
    expect(res.row.f_sku).toBe('WGT-99');
    expect(res.populatedCount).toBe(4);
  });

  it('falls back on SPA shell even if <title> metadata matches', () => {
    const html = `<!doctype html>
      <html>
        <head><title>Loading Item</title></head>
        <body><div id="root"></div><noscript>Enable JavaScript</noscript></body>
      </html>`;
    const res = evaluateFastDetailHtml(html, 'https://spa.example.com/p/1', SAMPLE_DETAIL_FIELDS);
    expect(res.usable).toBe(false);
    expect(res.reason).toBe('spa-shell');
  });

  it('falls back when too few non-meta fields populate', () => {
    const html = `<!doctype html>
      <html>
        <head><title>Sparse Page</title></head>
        <body><main><p>${'Some generic boilerplate text without the expected detail selectors. '.repeat(6)}</p></main></body>
      </html>`;
    const res = evaluateFastDetailHtml(html, 'https://shop.example.com/p/2', SAMPLE_DETAIL_FIELDS);
    expect(res.usable).toBe(false);
    expect(res.reason).toBe('insufficient-fields');
  });

  it('detects anti-bot challenge pages and refuses fast-path', () => {
    const html = `<!doctype html>
      <html>
        <head><title>Just a moment...</title></head>
        <body>
          <div id="cf-wrapper">Checking your browser before accessing shop.example.com. Please verify you are human.</div>
        </body>
      </html>`;
    const res = evaluateFastDetailHtml(html, 'https://shop.example.com/p/3', SAMPLE_DETAIL_FIELDS);
    expect(res.usable).toBe(false);
    expect(res.reason).toBe('blocked');
    expect(res.blocked).toBeTruthy();
  });

  it('populates compactText only when includeCompactText is true and some detail fields are missing', () => {
    const partialHtml = `<!doctype html>
      <html>
        <head><title>Widget Lite</title></head>
        <body>
          <main>
            <h1>Widget Lite</h1>
            <span class="price">$99.00</span>
            <p>${'Precision machined travel widget manufactured by PrecisionCo. '.repeat(5)}</p>
          </main>
        </body>
      </html>`;
    const withoutAiText = evaluateFastDetailHtml(partialHtml, 'https://shop.example.com/p/4', SAMPLE_DETAIL_FIELDS, false);
    expect(withoutAiText.usable).toBe(true);
    expect(withoutAiText.compactText).toBeUndefined();

    const withAiText = evaluateFastDetailHtml(partialHtml, 'https://shop.example.com/p/4', SAMPLE_DETAIL_FIELDS, true);
    expect(withAiText.usable).toBe(true);
    expect(withAiText.compactText).toContain('Widget Lite');

    const fullHtml = `<!doctype html>
      <html>
        <head><title>Widget Full</title></head>
        <body>
          <main>
            <h1>Widget Full</h1>
            <span class="price">$199.00</span>
            <span class="sku">WF-01</span>
            <p>${'Full detail product description copy. '.repeat(5)}</p>
          </main>
        </body>
      </html>`;
    const completeEval = evaluateFastDetailHtml(fullHtml, 'https://shop.example.com/p/5', SAMPLE_DETAIL_FIELDS, true);
    expect(completeEval.usable).toBe(true);
    expect(completeEval.compactText).toBeUndefined();
  });
});

describe('evaluateFastSuggestHtml & evaluateFastListHtml', () => {
  it('discovers fields and preview values on rich SSR detail pages', () => {
    const html = `<!doctype html>
      <html>
        <head>
          <title>Acme Clinic — Directory</title>
          <script type="application/ld+json">
            {"@context":"https://schema.org","@type":"LocalBusiness","name":"Acme Clinic","telephone":"+1-555-0100","priceRange":"$$"}
          </script>
        </head>
        <body>
          <main>
            <h1>Acme Clinic</h1>
            <dl>
              <dt>Phone</dt><dd>+1-555-0100</dd>
              <dt>Address</dt><dd>123 Main St, Austin, TX</dd>
              <dt>Hours</dt><dd>Mon–Fri 8am–6pm</dd>
            </dl>
            <p>${'Full-service community health clinic offering primary and urgent care services. '.repeat(4)}</p>
          </main>
        </body>
      </html>`;
    const res = evaluateFastSuggestHtml(html, 'https://dir.example.com/clinics/acme');
    expect(res.usable).toBe(true);
    expect(res.fields.length).toBeGreaterThanOrEqual(3);
    expect(Object.keys(res.row).length).toBeGreaterThanOrEqual(3);
  });

  it('extracts rows in URL-Range list mode from SSR HTML and rejects SPA shells', () => {
    const fields: FieldDef[] = [
      { id: 'name', name: 'Name', kind: 'text', selector: '.title' },
      { id: 'link', name: 'Link', kind: 'link', selector: 'a' }
    ];
    const ssrHtml = `<!doctype html>
      <html><head><title>Page 2</title></head>
      <body>
        <ul class="items">
          <li class="card"><span class="title">Alpha</span><a href="/a">Open</a></li>
          <li class="card"><span class="title">Beta</span><a href="/b">Open</a></li>
        </ul>
      </body></html>`;
    const listRes = evaluateFastListHtml(ssrHtml, 'https://list.example.com/page/2', 'li.card', fields);
    expect(listRes.usable).toBe(true);
    expect(listRes.rows).toHaveLength(2);
    expect(listRes.rows[0].name).toBe('Alpha');

    const spaRes = evaluateFastListHtml(
      '<!doctype html><html><body><div id="root"></div></body></html>',
      'https://spa.example.com/page/2',
      'li.card',
      fields
    );
    expect(spaRes.usable).toBe(false);
    expect(spaRes.reason).toBe('spa-shell');
  });
});

describe('AdaptiveSpaTracker', () => {
  it('trips SPA circuit breaker after consecutive tab-resolved fallbacks and resets on fast success', () => {
    const tracker = new AdaptiveSpaTracker(2);
    expect(tracker.shouldTryFastFetch()).toBe(true);

    tracker.recordFastFetchFallback(true);
    expect(tracker.shouldTryFastFetch()).toBe(true);

    // A fast-fetch success resets consecutive fallback count
    tracker.recordFastFetchSuccess();
    tracker.recordFastFetchFallback(true);
    expect(tracker.shouldTryFastFetch()).toBe(true);

    // Failed tab fallback does not trip SPA detection
    tracker.recordFastFetchFallback(false);
    expect(tracker.shouldTryFastFetch()).toBe(true);

    // Second consecutive tab-resolved fallback trips SPA mode
    tracker.recordFastFetchFallback(true);
    expect(tracker.shouldTryFastFetch()).toBe(false);
    expect(tracker.isSpaDetected()).toBe(true);
  });
});

describe('runBoundedPool', () => {
  it('respects bounded concurrency and processes all items', async () => {
    let active = 0;
    let peak = 0;
    const processed: number[] = [];

    await runBoundedPool([1, 2, 3, 4, 5, 6, 7], 3, async (item) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 15));
      processed.push(item);
      active--;
    });

    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBeGreaterThanOrEqual(2);
    expect(processed.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('stops launching new work immediately when shouldStop returns true', async () => {
    let stop = false;
    const started: number[] = [];

    await runBoundedPool(
      [1, 2, 3, 4, 5, 6],
      2,
      async (item) => {
        started.push(item);
        if (item === 2) stop = true;
        await new Promise((r) => setTimeout(r, 10));
      },
      () => stop
    );

    expect(started.length).toBeLessThan(6);
  });
});
