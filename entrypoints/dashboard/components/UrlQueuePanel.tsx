import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { UrlQueueConfig, UrlQueueSource } from '../../../shared/types';

interface UrlQueuePanelProps {
  urlTemplate: string;
  urlQueue?: UrlQueueConfig;
  defaultSeedUrl: string;
  isRunning: boolean;
  isDiscoveringUrls: boolean;
  queueError: string | null;
  onUpdateTemplate: (value: string) => void;
  onSelectSource: (source: UrlQueueSource) => void;
  onDiscoverUrls: (seedUrl: string, filterPattern?: string) => void;
  onImportUrlList: (rawText: string, filterPattern?: string) => void;
  onUpdateFilter: (filterPattern: string) => void;
}

export const UrlQueuePanel: React.FC<UrlQueuePanelProps> = ({
  urlTemplate,
  urlQueue,
  defaultSeedUrl,
  isRunning,
  isDiscoveringUrls,
  queueError,
  onUpdateTemplate,
  onSelectSource,
  onDiscoverUrls,
  onImportUrlList,
  onUpdateFilter
}) => {
  const { t } = useTranslation();
  const activeSource: UrlQueueSource = urlQueue?.source ?? 'range';
  const [seedUrl, setSeedUrl] = useState(urlQueue?.discoveredFrom || defaultSeedUrl || '');
  const [rawList, setRawList] = useState(() =>
    urlQueue?.rawUrls?.length
      ? urlQueue.rawUrls.join('\n')
      : urlQueue?.urls?.length
        ? urlQueue.urls.join('\n')
        : ''
  );

  useEffect(() => {
    if (!seedUrl && defaultSeedUrl) {
      setSeedUrl(defaultSeedUrl);
    }
  }, [defaultSeedUrl, seedUrl]);

  useEffect(() => {
    if (activeSource === 'list' && !rawList && (urlQueue?.rawUrls?.length || urlQueue?.urls?.length)) {
      const restored = urlQueue.rawUrls?.length ? urlQueue.rawUrls : urlQueue.urls;
      setRawList(restored.join('\n'));
    }
  }, [activeSource, rawList, urlQueue?.rawUrls, urlQueue?.urls]);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      setRawList(content);
      onImportUrlList(content, urlQueue?.filterPattern);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  return (
    <div className="url-queue-panel">
      <div className="url-queue-tabs" role="tablist" aria-label={t('hero.advanced.urlQueueLabel')}>
        <button
          type="button"
          role="tab"
          aria-selected={activeSource === 'range'}
          className={`btn btn-sm ${activeSource === 'range' ? 'btn-secondary queue-tab-active' : 'btn-ghost'}`}
          disabled={isRunning}
          onClick={() => onSelectSource('range')}
        >
          {t('hero.advanced.queueSources.range')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeSource === 'sitemap'}
          className={`btn btn-sm ${activeSource === 'sitemap' ? 'btn-secondary queue-tab-active' : 'btn-ghost'}`}
          disabled={isRunning}
          onClick={() => onSelectSource('sitemap')}
        >
          {t('hero.advanced.queueSources.sitemap')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeSource === 'list'}
          className={`btn btn-sm ${activeSource === 'list' ? 'btn-secondary queue-tab-active' : 'btn-ghost'}`}
          disabled={isRunning}
          onClick={() => onSelectSource('list')}
        >
          {t('hero.advanced.queueSources.list')}
        </button>
      </div>

      {activeSource === 'range' && (
        <label>
          {t('hero.advanced.urlTemplate')}
          <input
            className="input"
            placeholder={t('hero.advanced.urlTemplatePlaceholder')}
            value={urlTemplate}
            disabled={isRunning}
            onChange={(e) => onUpdateTemplate(e.target.value)}
          />
        </label>
      )}

      {activeSource === 'sitemap' && (
        <div className="url-queue-fields">
          <label>
            {t('hero.advanced.sitemapSeed')}
            <input
              className="input"
              placeholder={t('hero.advanced.sitemapSeedPlaceholder')}
              value={seedUrl}
              disabled={isRunning || isDiscoveringUrls}
              onChange={(e) => setSeedUrl(e.target.value)}
            />
          </label>
          <label>
            {t('hero.advanced.queueFilter')}
            <input
              className="input input-mono"
              placeholder={t('hero.advanced.queueFilterPlaceholder')}
              value={urlQueue?.filterPattern ?? ''}
              disabled={isRunning || isDiscoveringUrls}
              onChange={(e) => onUpdateFilter(e.target.value)}
            />
          </label>
          <div className="row-actions">
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              disabled={isRunning || isDiscoveringUrls || !seedUrl.trim()}
              onClick={() => onDiscoverUrls(seedUrl, urlQueue?.filterPattern)}
            >
              {isDiscoveringUrls ? t('hero.advanced.discoveringUrls') : t('hero.advanced.discoverUrls')}
            </button>
            <span className="muted small">
              {t('hero.advanced.queueCount', { count: urlQueue?.urls?.length ?? 0 })}
            </span>
          </div>
          {queueError && <p className="queue-error-text">{queueError}</p>}
        </div>
      )}

      {activeSource === 'list' && (
        <div className="url-queue-fields">
          <label>
            {t('hero.advanced.pasteUrls')}
            <textarea
              className="input input-mono url-list-textarea"
              rows={3}
              placeholder={t('hero.advanced.pasteUrlsPlaceholder')}
              value={rawList}
              disabled={isRunning}
              onChange={(e) => {
                setRawList(e.target.value);
                onImportUrlList(e.target.value, urlQueue?.filterPattern);
              }}
            />
          </label>
          <div className="row-actions">
            <label className="btn btn-sm btn-secondary file-upload-btn">
              <input
                type="file"
                accept=".txt,.csv,text/plain,text/csv"
                hidden
                disabled={isRunning}
                onChange={handleFileUpload}
              />
              {t('hero.advanced.importUrlFile')}
            </label>
            <input
              className="input input-mono queue-filter-inline"
              placeholder={t('hero.advanced.queueFilterPlaceholder')}
              value={urlQueue?.filterPattern ?? ''}
              disabled={isRunning}
              onChange={(e) => {
                if (rawList.trim()) {
                  onImportUrlList(rawList, e.target.value);
                } else {
                  onUpdateFilter(e.target.value);
                }
              }}
            />
            <span className="muted small">
              {t('hero.advanced.queueCount', { count: urlQueue?.urls?.length ?? 0 })}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
