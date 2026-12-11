import { filterAndDedupeUrls } from '../../../core/url-queue';
import { expandUrlTemplate } from '../../../core/url-range';
import type { SessionConfig } from '../../../shared/types';

/**
 * Resolves the unified URL queue for `'url-range'` crawl runs. Uses explicitly
 * imported/discovered queue URLs when present (sitemap, RSS/Atom, or bulk list),
 * otherwise falls back to numeric `{start..end}` template expansion.
 */
export function resolveSessionUrlQueue(config: SessionConfig): string[] {
  const queue = config.urlQueue;
  if (queue && queue.source !== 'range' && Array.isArray(queue.urls) && queue.urls.length > 0) {
    return filterAndDedupeUrls(queue.urls, queue.filterPattern, 50000);
  }
  return expandUrlTemplate(config.urlTemplate || config.startUrl);
}
