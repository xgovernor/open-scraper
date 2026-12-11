import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  extractDocumentFeedAndSitemapLinks,
  filterAndDedupeUrls,
  parseBulkUrlList,
  parseFeedUrls,
  parseRobotsSitemaps,
  parseSitemapXml
} from '../core/url-queue';
import { discoverSiteUrls } from '../entrypoints/dashboard/engine/url-discovery';

describe('core/url-queue', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('parses XML urlset and sitemapindex files', () => {
    const urlset = `<?xml version="1.0" encoding="UTF-8"?>
      <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
        <url><loc>https://shop.example.com/item/1</loc></url>
        <url><loc>/item/2</loc></url>
        <url><loc>javascript:alert(1)</loc></url>
      </urlset>`;
    const parsed = parseSitemapXml(urlset, 'https://shop.example.com/');
    expect(parsed.urls).toEqual([
      'https://shop.example.com/item/1',
      'https://shop.example.com/item/2'
    ]);
    expect(parsed.nestedSitemaps).toEqual([]);

    const index = `<?xml version="1.0" encoding="UTF-8"?>
      <sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
        <sitemap><loc>https://shop.example.com/sitemap-products.xml</loc></sitemap>
        <sitemap><loc>/sitemap-posts.xml</loc></sitemap>
      </sitemapindex>`;
    const parsedIndex = parseSitemapXml(index, 'https://shop.example.com/');
    expect(parsedIndex.nestedSitemaps).toEqual([
      'https://shop.example.com/sitemap-products.xml',
      'https://shop.example.com/sitemap-posts.xml'
    ]);
  });

  it('parses RSS and Atom feeds via feedsmith', () => {
    const rss = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0">
        <channel>
          <title>Blog</title>
          <link>https://news.example.com/</link>
          <description>News</description>
          <item><title>One</title><link>https://news.example.com/post/1</link></item>
          <item><title>Two</title><link>https://news.example.com/post/2</link></item>
        </channel>
      </rss>`;
    expect(parseFeedUrls(rss, 'https://news.example.com')).toEqual([
      'https://news.example.com/post/1',
      'https://news.example.com/post/2'
    ]);

    const atom = `<?xml version="1.0" encoding="utf-8"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <title>Updates</title>
        <id>urn:uuid:updates</id>
        <updated>2026-01-01T00:00:00Z</updated>
        <entry>
          <title>Entry 1</title>
          <id>https://news.example.com/atom/1</id>
          <updated>2026-01-01T00:00:00Z</updated>
          <link href="https://news.example.com/atom/1" />
        </entry>
      </feed>`;
    expect(parseFeedUrls(atom, 'https://news.example.com')).toEqual([
      'https://news.example.com/atom/1'
    ]);
  });

  it('extracts robots.txt sitemaps and HTML document link alternates', () => {
    expect(parseRobotsSitemaps('User-agent: *\nDisallow: /admin\nSitemap: /sitemap.xml', 'https://example.com')).toEqual([
      'https://example.com/sitemap.xml'
    ]);

    const html = `<head>
      <link rel="sitemap" type="application/xml" href="/sitemap-main.xml" />
      <link rel="alternate" type="application/rss+xml" href="https://example.com/feed.xml" />
      <link rel="stylesheet" href="/app.css" />
    </head>`;
    expect(extractDocumentFeedAndSitemapLinks(html, 'https://example.com/blog')).toEqual([
      'https://example.com/sitemap-main.xml',
      'https://example.com/feed.xml'
    ]);
  });

  it('parses bulk txt/csv URL lists and filters by regex or substring without duplicates', () => {
    const raw = `
      # header comment
      name,url
      First,https://example.com/product/1
      Second,https://example.com/about
      Third,/product/2
      Duplicate,https://example.com/product/1
      Unsafe,javascript:alert(1)
    `;
    const list = parseBulkUrlList(raw, 'https://example.com/');
    expect(list).toEqual([
      'https://example.com/product/1',
      'https://example.com/about',
      'https://example.com/product/2'
    ]);

    expect(filterAndDedupeUrls(list, '/\\/product\\/\\d+$/')).toEqual([
      'https://example.com/product/1',
      'https://example.com/product/2'
    ]);
    expect(filterAndDedupeUrls(list, 'about')).toEqual(['https://example.com/about']);
  });

  it('discovers URLs from page links and nested sitemaps while keeping rawUrls unfiltered for filter clearing', async () => {
    const routes: Record<string, string> = {
      'https://catalog.example.com/': `<html><head><link rel="sitemap" type="application/xml" href="/index.xml" /></head><body>Home</body></html>`,
      'https://catalog.example.com/robots.txt': '',
      'https://catalog.example.com/index.xml': `<sitemapindex><sitemap><loc>https://catalog.example.com/products.xml</loc></sitemap></sitemapindex>`,
      'https://catalog.example.com/products.xml': `<urlset><url><loc>https://catalog.example.com/p/1</loc></url><url><loc>https://catalog.example.com/blog/news</loc></url><url><loc>https://catalog.example.com/p/2</loc></url></urlset>`
    };
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = routes[url];
      if (!body) return new Response('Not found', { status: 404 });
      return new Response(body, { status: 200 });
    }) as typeof fetch;

    const discovered = await discoverSiteUrls('https://catalog.example.com/', '/p/');
    expect(discovered.urls).toEqual([
      'https://catalog.example.com/p/1',
      'https://catalog.example.com/p/2'
    ]);
    expect(discovered.rawUrls).toEqual([
      'https://catalog.example.com/p/1',
      'https://catalog.example.com/blog/news',
      'https://catalog.example.com/p/2'
    ]);
    expect(filterAndDedupeUrls(discovered.rawUrls, '')).toEqual(discovered.rawUrls);
  });
});
