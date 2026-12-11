import { XMLParser } from 'fast-xml-parser';
import { parseFeed } from 'feedsmith';
import { isSafeHttpUrl } from '../shared/validate';

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  trimValues: true
});

export interface ParsedSitemapResult {
  urls: string[];
  nestedSitemaps: string[];
}

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val == null) return [];
  return Array.isArray(val) ? val : [val];
}

function resolveHttpUrl(candidate: unknown, baseUrl?: string): string | null {
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  if (!trimmed) return null;
  try {
    const resolved = baseUrl ? new URL(trimmed, baseUrl).href : new URL(trimmed).href;
    return isSafeHttpUrl(resolved) ? resolved : null;
  } catch {
    return null;
  }
}

/**
 * Parses an XML `<urlset>` or `<sitemapindex>` payload via `fast-xml-parser`.
 */
export function parseSitemapXml(xmlText: string, baseUrl?: string): ParsedSitemapResult {
  const urls: string[] = [];
  const nestedSitemaps: string[] = [];
  const trimmed = (xmlText || '').trim();
  if (!trimmed || !trimmed.startsWith('<')) return { urls, nestedSitemaps };

  let parsed: Record<string, unknown>;
  try {
    parsed = xmlParser.parse(trimmed) as Record<string, unknown>;
  } catch {
    return { urls, nestedSitemaps };
  }

  const urlset = parsed?.urlset as { url?: unknown } | undefined;
  if (urlset) {
    for (const entry of asArray(urlset.url)) {
      const loc =
        typeof entry === 'string'
          ? entry
          : (entry as Record<string, unknown> | undefined)?.loc;
      const resolved = resolveHttpUrl(loc, baseUrl);
      if (resolved) urls.push(resolved);
    }
  }

  const index = parsed?.sitemapindex as { sitemap?: unknown } | undefined;
  if (index) {
    for (const entry of asArray(index.sitemap)) {
      const loc =
        typeof entry === 'string'
          ? entry
          : (entry as Record<string, unknown> | undefined)?.loc;
      const resolved = resolveHttpUrl(loc, baseUrl);
      if (resolved) nestedSitemaps.push(resolved);
    }
  }

  return {
    urls: Array.from(new Set(urls)),
    nestedSitemaps: Array.from(new Set(nestedSitemaps))
  };
}

/**
 * Parses RSS, Atom, RDF, or JSON Feed documents via `feedsmith` and returns item URLs.
 */
export function parseFeedUrls(rawText: string, baseUrl?: string): string[] {
  const urls: string[] = [];
  const trimmed = (rawText || '').trim();
  if (!trimmed) return urls;

  try {
    const { feed } = parseFeed(trimmed);
    const items =
      (feed as { items?: unknown[] })?.items ??
      (feed as { entries?: unknown[] })?.entries ??
      [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const rawLink =
        (typeof rec.url === 'string' && rec.url) ||
        (typeof rec.link === 'string' && rec.link) ||
        (typeof rec.id === 'string' && /^https?:\/\//i.test(rec.id) ? rec.id : '') ||
        (Array.isArray(rec.links)
          ? (rec.links.find((l) => typeof (l as { href?: unknown })?.href === 'string') as { href?: string } | undefined)?.href
          : '');
      const resolved = resolveHttpUrl(rawLink, baseUrl);
      if (resolved) urls.push(resolved);
    }
  } catch {
    // Not a recognized feed format
  }

  return Array.from(new Set(urls));
}

export function parseRobotsSitemaps(robotsTxt: string, baseUrl?: string): string[] {
  const out: string[] = [];
  for (const line of (robotsTxt || '').split(/\r?\n/)) {
    const match = line.match(/^\s*sitemap\s*:\s*(\S+)/i);
    if (!match) continue;
    const resolved = resolveHttpUrl(match[1], baseUrl);
    if (resolved) out.push(resolved);
  }
  return Array.from(new Set(out));
}

export function extractDocumentFeedAndSitemapLinks(html: string, baseUrl: string): string[] {
  const out: string[] = [];
  const linkRe = /<link\b([^>]+)>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html || '')) !== null) {
    const attrs = m[1];
    const rel = attrs.match(/\brel\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase() ?? '';
    const type = attrs.match(/\btype\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase() ?? '';
    const href = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!href) continue;
    const isSitemap = rel.includes('sitemap');
    const isFeed =
      rel.includes('alternate') &&
      (type.includes('rss') || type.includes('atom') || type.includes('feed+json') || type.includes('xml'));
    if (isSitemap || isFeed) {
      const resolved = resolveHttpUrl(href, baseUrl);
      if (resolved) out.push(resolved);
    }
  }
  return Array.from(new Set(out));
}

/**
 * Parses pasted or `.txt` / `.csv` URL lists, resolving relative paths against `baseUrl`
 * when supplied and dropping headers/non-URLs safely.
 */
export function parseBulkUrlList(rawText: string, baseUrl?: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  for (const rawLine of (rawText || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    // Handle CSV lines: take the first cell matching a URL, or first cell resolved against baseUrl
    const cells = trimmed.split(',').map((c) => c.trim().replace(/^["']|["']$/g, ''));
    const urlCell =
      cells.find((c) => /^https?:\/\//i.test(c)) ??
      cells.find((c) => c.startsWith('/')) ??
      (cells.length === 1 ? cells[0] : '');
    const resolved = resolveHttpUrl(urlCell, baseUrl);
    if (resolved && !seen.has(resolved)) {
      seen.add(resolved);
      out.push(resolved);
    }
  }

  return out;
}

/**
 * Filters a URL queue by either plain substring match or `/pattern/flags` regex,
 * normalizes and deduplicates URLs preserving encounter order.
 */
export function filterAndDedupeUrls(
  urls: string[],
  filterPattern?: string,
  maxUrls = 10000
): string[] {
  const trimmed = (filterPattern || '').trim();
  let predicate: ((u: string) => boolean) | null = null;

  if (trimmed) {
    const slashMatch = trimmed.match(/^\/(.+)\/([gimsuy]*)$/);
    const isRegexLiteral = Boolean(
      slashMatch && (slashMatch[2].length > 0 || /[.*+?^${}()|[\]\\]/.test(slashMatch[1]))
    );
    if (slashMatch && isRegexLiteral) {
      try {
        const re = new RegExp(slashMatch[1], slashMatch[2]);
        predicate = (u) => {
          re.lastIndex = 0;
          return re.test(u);
        };
      } catch {
        const lower = trimmed.toLowerCase();
        predicate = (u) => u.toLowerCase().includes(lower);
      }
    } else if (/[.*+?^${}()|[\]\\]/.test(trimmed)) {
      try {
        const re = new RegExp(trimmed, 'i');
        predicate = (u) => re.test(u);
      } catch {
        const lower = trimmed.toLowerCase();
        predicate = (u) => u.toLowerCase().includes(lower);
      }
    } else {
      const lower = trimmed.toLowerCase();
      predicate = (u) => u.toLowerCase().includes(lower);
    }
  }

  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of urls) {
    if (!isSafeHttpUrl(raw)) continue;
    if (predicate && !predicate(raw)) continue;
    if (seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
    if (out.length >= maxUrls) break;
  }
  return out;
}
