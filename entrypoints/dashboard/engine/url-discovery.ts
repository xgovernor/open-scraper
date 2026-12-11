import {
  extractDocumentFeedAndSitemapLinks,
  filterAndDedupeUrls,
  parseFeedUrls,
  parseRobotsSitemaps,
  parseSitemapXml
} from '../../../core/url-queue';
import { isSafeHttpUrl } from '../../../shared/validate';

export interface DiscoveredQueueResult {
  urls: string[];
  rawUrls: string[];
  discoveredFrom: string;
}

async function fetchTextSafe(url: string, timeoutMs = 12000): Promise<string | null> {
  if (!isSafeHttpUrl(url)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'follow',
      signal: controller.signal
    });
    if (!res.ok) return null;
    const text = await res.text();
    return text.length > 8_000_000 ? text.slice(0, 8_000_000) : text;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function collectFromPayload(payload: string, baseUrl: string): {
  urls: string[];
  nestedSitemaps: string[];
} {
  const xml = parseSitemapXml(payload, baseUrl);
  const feedUrls = parseFeedUrls(payload, baseUrl);
  return {
    urls: [...xml.urls, ...feedUrls],
    nestedSitemaps: xml.nestedSitemaps
  };
}

/**
 * Discovers crawlable URLs from a sitemap/feed URL directly, or from a page URL
 * via HTML `<link rel="alternate"|"sitemap">`, `/robots.txt`, and standard endpoints
 * (`/sitemap.xml`, `/sitemap_index.xml`, `/rss.xml`, `/feed`).
 */
export async function discoverSiteUrls(
  seedUrl: string,
  filterPattern?: string,
  maxUrls = 5000
): Promise<DiscoveredQueueResult> {
  if (!isSafeHttpUrl(seedUrl)) {
    throw new Error('Invalid seed URL');
  }

  const collected: string[] = [];
  const candidateEndpoints: string[] = [];
  const visitedEndpoints = new Set<string>();
  let discoveredFrom = seedUrl;

  const firstBody = await fetchTextSafe(seedUrl);
  if (firstBody) {
    const direct = collectFromPayload(firstBody, seedUrl);
    if (direct.urls.length > 0 || direct.nestedSitemaps.length > 0) {
      collected.push(...direct.urls);
      candidateEndpoints.push(...direct.nestedSitemaps);
      visitedEndpoints.add(seedUrl);
    } else {
      candidateEndpoints.push(...extractDocumentFeedAndSitemapLinks(firstBody, seedUrl));
    }
  }

  const origin = new URL(seedUrl).origin;
  const robotsText = await fetchTextSafe(`${origin}/robots.txt`);
  if (robotsText) {
    candidateEndpoints.push(...parseRobotsSitemaps(robotsText, origin));
  }

  candidateEndpoints.push(
    `${origin}/sitemap.xml`,
    `${origin}/sitemap_index.xml`,
    `${origin}/rss.xml`,
    `${origin}/feed`
  );

  // Visit up to 6 sitemap/feed documents (including nested sitemapindex children up to 5)
  let processedNested = 0;
  for (let i = 0; i < candidateEndpoints.length && visitedEndpoints.size < 10; i++) {
    const endpoint = candidateEndpoints[i];
    if (!endpoint || visitedEndpoints.has(endpoint)) continue;
    visitedEndpoints.add(endpoint);

    const body = await fetchTextSafe(endpoint);
    if (!body) continue;

    const parsed = collectFromPayload(body, endpoint);
    if (parsed.urls.length > 0 || parsed.nestedSitemaps.length > 0) {
      if (discoveredFrom === seedUrl && collected.length === 0) {
        discoveredFrom = endpoint;
      }
      collected.push(...parsed.urls);
      for (const child of parsed.nestedSitemaps) {
        if (processedNested < 5 && !visitedEndpoints.has(child)) {
          processedNested++;
          candidateEndpoints.push(child);
        }
      }
    }
    if (collected.length >= maxUrls * 2) break;
  }

  const rawUrls = filterAndDedupeUrls(collected, undefined, maxUrls * 2);
  return {
    urls: filterAndDedupeUrls(rawUrls, filterPattern, maxUrls),
    rawUrls,
    discoveredFrom
  };
}
