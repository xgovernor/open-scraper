import { useCallback, useState } from 'react';
import { filterAndDedupeUrls, parseBulkUrlList } from '../../../core/url-queue';
import type { UrlQueueConfig, UrlQueueSource } from '../../../shared/types';
import { discoverSiteUrls } from '../engine/url-discovery';
import type { AdvancedSettings } from '../engine/types';

export function useUrlQueue(updateSettings: (patch: Partial<AdvancedSettings>) => void) {
  const [isDiscoveringUrls, setIsDiscoveringUrls] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);

  const setQueueSource = useCallback(
    (source: UrlQueueSource, currentQueue?: UrlQueueConfig) => {
      const rawUrls = currentQueue?.rawUrls ?? currentQueue?.urls ?? [];
      updateSettings({
        urlQueue: {
          source,
          urls: currentQueue?.urls ?? [],
          rawUrls,
          filterPattern: currentQueue?.filterPattern ?? '',
          discoveredFrom: currentQueue?.discoveredFrom
        }
      });
      setQueueError(null);
    },
    [updateSettings]
  );

  const discoverUrls = useCallback(
    async (
      seedUrl: string,
      filterPattern?: string,
      ensureOrigin?: (urls: Array<string | undefined | null>, base?: string) => Promise<boolean>
    ) => {
      const trimmed = seedUrl.trim();
      if (!trimmed) return;
      if (ensureOrigin) {
        const ok = await ensureOrigin([trimmed], trimmed);
        if (!ok) return;
      }
      setIsDiscoveringUrls(true);
      setQueueError(null);
      try {
        const found = await discoverSiteUrls(trimmed, filterPattern, 5000);
        updateSettings({
          urlQueue: {
            source: 'sitemap',
            urls: found.urls,
            rawUrls: found.rawUrls,
            filterPattern: filterPattern ?? '',
            discoveredFrom: found.discoveredFrom
          }
        });
      } catch (err) {
        setQueueError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsDiscoveringUrls(false);
      }
    },
    [updateSettings]
  );

  const importUrlList = useCallback(
    (rawText: string, baseUrl?: string, filterPattern?: string) => {
      setQueueError(null);
      const parsed = parseBulkUrlList(rawText, baseUrl);
      const filtered = filterAndDedupeUrls(parsed, filterPattern, 10000);
      updateSettings({
        urlQueue: {
          source: 'list',
          urls: filtered,
          rawUrls: parsed,
          filterPattern: filterPattern ?? ''
        }
      });
      return filtered.length;
    },
    [updateSettings]
  );

  const updateFilterPattern = useCallback(
    (filterPattern: string, currentQueue?: UrlQueueConfig) => {
      if (!currentQueue) {
        updateSettings({
          urlQueue: { source: 'sitemap', urls: [], rawUrls: [], filterPattern }
        });
        return;
      }
      const sourceList = currentQueue.rawUrls ?? currentQueue.urls;
      const filtered = filterAndDedupeUrls(sourceList, filterPattern, 10000);
      updateSettings({
        urlQueue: {
          ...currentQueue,
          rawUrls: sourceList,
          urls: filtered,
          filterPattern
        }
      });
    },
    [updateSettings]
  );

  return {
    isDiscoveringUrls,
    queueError,
    setQueueSource,
    discoverUrls,
    importUrlList,
    updateFilterPattern
  };
}
