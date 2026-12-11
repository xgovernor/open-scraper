import React from 'react';
import { useTranslation } from 'react-i18next';
import type { BuiltInAiAvailability } from '../../../core/built-in-ai';
import type { FieldDef, FieldKind, SelectionPreview, SessionState, UrlQueueSource } from '../../../shared/types';
import type { AdvancedSettings, UiCrawlMode } from '../hooks/useScraperEngine';
import { BottomDrawer } from './BottomDrawer';
import { PreActionsPanel } from './PreActionsPanel';
import { UrlQueuePanel } from './UrlQueuePanel';


function toNonNegativeInt(raw: string, fallback = 0): number {
  if (raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

interface AdvancedRunDrawerProps {
  open: boolean;
  onClose: () => void;
  settings: AdvancedSettings;
  enableBuiltInAiFallback: boolean;
  builtInAiAvailability: BuiltInAiAvailability;
  isBuiltInAiDownloading: boolean;
  builtInAiProgress: number | null;
  onToggleBuiltInAiFallback: (enabled: boolean) => void;
  onDownloadBuiltInAi: () => void;
  currentPreview: SelectionPreview | null;
  draftFields: FieldDef[];
  detailFields: FieldDef[];
  draftStatus: string;
  activeSession: SessionState | null;
  isRunning: boolean;
  isDiscoveringUrls: boolean;
  queueError: string | null;
  onUpdateSettings: (patch: Partial<AdvancedSettings>) => void;
  onRegenerateSessionName: () => void;
  onUpdateField: (fieldId: string, patch: Partial<FieldDef>) => void;
  onRemoveField: (fieldId: string) => void;
  onSaveDraft: () => void;
  onSampleDetails: () => void;
  onPickDetailField: (fieldId?: string) => void;
  isSamplingDetails: boolean;
  onUpdateDetailField: (fieldId: string, patch: Partial<FieldDef>) => void;
  onRemoveDetailField: (fieldId: string) => void;
  onAddDetailField: () => void;
  onResetDetailFields: () => void;
  onSelectQueueSource: (source: UrlQueueSource) => void;
  onDiscoverUrls: (seedUrl: string, filterPattern?: string) => void;
  onImportUrlList: (rawText: string, filterPattern?: string) => void;
  onUpdateQueueFilter: (filterPattern: string) => void;
  onPickPreAction: (type: 'click' | 'dismiss') => void;
  onAddWaitAction: (waitMs: number) => void;
  onRemovePreAction: (index: number) => void;
}

type DetailSourceKey =
  | 'jsonld'
  | 'embeddedJson'
  | 'articleBody'
  | 'microdata'
  | 'labelValue'
  | 'meta'
  | 'aiFallback'
  | 'dna'
  | 'selector';

function detailSourceKey(field: FieldDef): DetailSourceKey {
  if (field.source === 'jsonld' || field.selector.startsWith('jsonld:')) return 'jsonld';
  if (field.source === 'embedded-json' || field.selector.startsWith('embedded:')) return 'embeddedJson';
  if (field.source === 'article-body' || field.selector === '@article-body') return 'articleBody';
  if (field.source === 'microdata') return 'microdata';
  if (field.source === 'label-value' || field.labelAnchor) return 'labelValue';
  if (field.source === 'meta' || field.selector.startsWith('meta[') || field.selector.startsWith('link[')) return 'meta';
  if (field.source === 'ai-fallback') return 'aiFallback';
  if (field.dna) return 'dna';
  return 'selector';
}

export const AdvancedRunDrawer: React.FC<AdvancedRunDrawerProps> = ({
  open,
  onClose,
  settings,
  enableBuiltInAiFallback,
  builtInAiAvailability,
  isBuiltInAiDownloading,
  builtInAiProgress,
  onToggleBuiltInAiFallback,
  onDownloadBuiltInAi,
  currentPreview,
  draftFields,
  detailFields,
  draftStatus,
  activeSession,
  isRunning,
  isDiscoveringUrls,
  queueError,
  onUpdateSettings,
  onRegenerateSessionName,
  onUpdateField,
  onRemoveField,
  onSaveDraft,
  onSampleDetails,
  onPickDetailField,
  isSamplingDetails,
  onUpdateDetailField,
  onRemoveDetailField,
  onAddDetailField,
  onResetDetailFields,
  onSelectQueueSource,
  onDiscoverUrls,
  onImportUrlList,
  onUpdateQueueFilter,
  onPickPreAction,
  onAddWaitAction,
  onRemovePreAction
}) => {
  const { t } = useTranslation();

  return (
    <BottomDrawer
      open={open}
      title={t('hero.advancedOptionsTitle')}
      ariaLabel={t('hero.advancedOptionsTitle')}
      onClose={onClose}
      initialHeightVh={56}
    >
      <div className="advanced-drawer-body">
        <div className="form-grid">
          <label>
            {t('hero.advanced.mode')}
            <select
              className="select"
              value={settings.mode}
              onChange={(e) => onUpdateSettings({ mode: e.target.value as UiCrawlMode })}
            >
              <option value="single-page">{t('hero.advanced.modes.singlePage')}</option>
              <option value="url-range">{t('hero.advanced.modes.urlRange')}</option>
              <option value="next-button">{t('hero.advanced.modes.nextButton')}</option>
              <option value="load-more">{t('hero.advanced.modes.loadMore')}</option>
              <option value="infinite-scroll">{t('hero.advanced.modes.infiniteScroll')}</option>
            </select>
          </label>

          <label>
            {t('hero.advanced.sessionName')}
            <div className="session-name-input-row">
              <input
                className="input"
                placeholder={t('hero.advanced.sessionNamePlaceholder')}
                value={settings.sessionName}
                onChange={(e) => onUpdateSettings({ sessionName: e.target.value })}
              />
              <button
                type="button"
                className="btn btn-sm btn-ghost session-name-regen-btn"
                title={t('hero.advanced.regenerateSessionName')}
                aria-label={t('hero.advanced.regenerateSessionName')}
                onClick={onRegenerateSessionName}
              >
                ↻
              </button>
            </div>
          </label>

          {settings.mode === 'next-button' && (
            <label>
              {t('hero.advanced.nextSelector')}
              <input
                className="input input-mono"
                placeholder={t('hero.advanced.nextSelectorPlaceholder')}
                value={settings.nextSelector}
                onChange={(e) => onUpdateSettings({ nextSelector: e.target.value })}
              />
            </label>
          )}

          {settings.mode === 'load-more' && (
            <label>
              {t('hero.advanced.loadMoreSelector')}
              <input
                className="input input-mono"
                placeholder={t('hero.advanced.loadMoreSelectorPlaceholder')}
                value={settings.nextSelector}
                onChange={(e) => onUpdateSettings({ nextSelector: e.target.value })}
              />
            </label>
          )}

          <label>
            {t('hero.advanced.minDelay')}
            <input
              className="input"
              type="number"
              min={0}
              value={settings.delayMs}
              onChange={(e) => onUpdateSettings({ delayMs: toNonNegativeInt(e.target.value) })}
            />
          </label>

          <label>
            {t('hero.advanced.jitter')}
            <input
              className="input"
              type="number"
              min={0}
              value={settings.jitterMs}
              onChange={(e) => onUpdateSettings({ jitterMs: toNonNegativeInt(e.target.value) })}
            />
          </label>

          <label>
            {t('hero.advanced.timeout')}
            <input
              className="input"
              type="number"
              min={1000}
              value={settings.timeoutMs}
              onChange={(e) => onUpdateSettings({ timeoutMs: toNonNegativeInt(e.target.value, 1000) })}
              onBlur={() => { if (settings.timeoutMs < 1000) onUpdateSettings({ timeoutMs: 1000 }); }}
            />
          </label>

          <label>
            {t('hero.advanced.maxRetries')}
            <input
              className="input"
              type="number"
              min={0}
              value={settings.maxRetries}
              onChange={(e) => onUpdateSettings({ maxRetries: toNonNegativeInt(e.target.value) })}
            />
          </label>

          <label>
            {t('hero.advanced.maxPages')}
            <input
              className="input"
              type="number"
              min={1}
              value={settings.maxPages}
              onChange={(e) => onUpdateSettings({ maxPages: toNonNegativeInt(e.target.value, 1) })}
              onBlur={() => { if (settings.maxPages < 1) onUpdateSettings({ maxPages: 1 }); }}
            />
          </label>

          <label>
            {t('hero.advanced.concurrency')}
            <input
              className="input"
              type="number"
              min={1}
              max={5}
              disabled={isRunning}
              value={settings.concurrency}
              onChange={(e) =>
                onUpdateSettings({
                  concurrency: Math.max(1, Math.min(5, toNonNegativeInt(e.target.value, 1)))
                })
              }
              onBlur={() => {
                if (settings.concurrency < 1 || settings.concurrency > 5) {
                  onUpdateSettings({ concurrency: Math.max(1, Math.min(5, settings.concurrency || 1)) });
                }
              }}
            />
          </label>

          <label>
            {t('hero.advanced.dedupeKey')}
            <select
              className="select"
              value={settings.dedupeKeyFieldId}
              onChange={(e) => onUpdateSettings({ dedupeKeyFieldId: e.target.value })}
            >
              <option value="">{t('hero.advanced.dedupeNone')}</option>
              {draftFields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name || f.id}
                </option>
              ))}
            </select>
          </label>

          {settings.scrapeMode === 'details' && (
            <>
              <label>
                {t('hero.advanced.detailUrlColumn')}
                <select
                  className="select"
                  disabled={isRunning}
                  value={settings.detailUrlFieldId}
                  onChange={(e) => onUpdateSettings({ detailUrlFieldId: e.target.value })}
                >
                  <option value="">{t('hero.advanced.detailUrlPlaceholder')}</option>
                  {draftFields.map((f) => (
                    <option key={f.id} value={f.id}>{f.name || f.id}</option>
                  ))}
                </select>
              </label>
              <label>
                {t('hero.advanced.samplePages')}
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={10}
                  disabled={isRunning}
                  value={settings.detailSampleCount}
                  onChange={(e) => onUpdateSettings({ detailSampleCount: Math.max(1, Math.min(10, toNonNegativeInt(e.target.value, 1))) })}
                />
              </label>
            </>
          )}
        </div>

        {settings.mode === 'url-range' && (
          <UrlQueuePanel
            urlTemplate={settings.urlTemplate}
            urlQueue={settings.urlQueue}
            defaultSeedUrl={currentPreview?.pageUrl ?? ''}
            isRunning={isRunning}
            isDiscoveringUrls={isDiscoveringUrls}
            queueError={queueError}
            onUpdateTemplate={(val) => onUpdateSettings({ urlTemplate: val })}
            onSelectSource={onSelectQueueSource}
            onDiscoverUrls={onDiscoverUrls}
            onImportUrlList={onImportUrlList}
            onUpdateFilter={onUpdateQueueFilter}
          />
        )}

        <PreActionsPanel
          mode={settings.mode}
          virtualScroll={Boolean(settings.virtualScroll)}
          suggestedVirtualScroll={Boolean(currentPreview?.suggestedVirtualScroll)}
          actions={settings.preExtractActions ?? []}
          isRunning={isRunning}
          onToggleVirtualScroll={(enabled) => onUpdateSettings({ virtualScroll: enabled })}
          onPickAction={onPickPreAction}
          onAddWait={onAddWaitAction}
          onRemoveAction={onRemovePreAction}
        />

        {settings.scrapeMode === 'details' && (
          <details className="details" open>
            <summary>{t('hero.advanced.detailColumnsSummary', { count: detailFields.length })}</summary>
            <div className="details-body">
              <div style={{display:'flex', gap:8, alignItems:'center', flexWrap:'wrap'}}>
                <button type="button" className="btn btn-secondary btn-sm" onClick={onSampleDetails} disabled={isRunning || isSamplingDetails || !currentPreview || !settings.detailUrlFieldId}>{t('hero.advanced.generateDetailColumns')}</button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => onPickDetailField()} disabled={isRunning || isSamplingDetails}>{t('hero.advanced.pickDetailField')}</button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={onAddDetailField} disabled={isRunning}>{t('hero.advanced.addDetailColumn')}</button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={onResetDetailFields} disabled={isRunning}>{t('hero.advanced.clearDetailColumns')}</button>
                <span className="muted" style={{fontSize:12}}>{t('hero.advanced.detailSampleHint', { count: settings.detailSampleCount })}</span>
              </div>
              <div className="row-actions">
                <label className="setting-check">
                  <input
                    type="checkbox"
                    checked={enableBuiltInAiFallback}
                    disabled={isRunning}
                    onChange={(e) => onToggleBuiltInAiFallback(e.target.checked)}
                  />
                  <span>
                    {t('settings.enableBuiltInAiFallback')}
                    {' · '}
                    <span className="muted small">
                      {t(`settings.builtInAiStatus.${builtInAiAvailability}`)}
                    </span>
                  </span>
                </label>
                {(builtInAiAvailability === 'downloadable' || isBuiltInAiDownloading) && (
                  <button
                    type="button"
                    className="btn btn-sm btn-secondary"
                    disabled={isRunning || isBuiltInAiDownloading}
                    onClick={onDownloadBuiltInAi}
                  >
                    {isBuiltInAiDownloading
                      ? t('settings.downloadingAiModel', { percent: builtInAiProgress ?? 0 })
                      : t('settings.downloadAiModel')}
                  </button>
                )}
              </div>
              <div className="fields-table-wrap">
                <table className="fields-table">
                  <thead><tr><th>{t('hero.advanced.tableHeaders.name')}</th><th>{t('hero.advanced.tableHeaders.kind')}</th><th>{t('hero.advanced.tableHeaders.selector')}</th><th>{t('hero.advanced.tableHeaders.attribute')}</th><th /></tr></thead>
                  <tbody>
                    {detailFields.length === 0 && (
                      <tr><td colSpan={5} className="muted">{t('hero.advanced.noDetailColumns')}</td></tr>
                    )}
                    {detailFields.map((field) => {
                      const sourceKey = detailSourceKey(field);
                      return (
                        <tr key={field.id}>
                          <td>
                            <input className="input" value={field.name} onChange={(e) => onUpdateDetailField(field.id, { name: e.target.value })} />
                            {field.sampleValue && (
                              <div className="detail-sample-preview" title={field.sampleValue}>
                                {field.sampleValue}
                              </div>
                            )}
                          </td>
                          <td>
                            <select className="select" value={field.kind} onChange={(e) => onUpdateDetailField(field.id, { kind: e.target.value as FieldKind })}>
                              <option value="text">{t('hero.advanced.fieldKinds.text')}</option>
                              <option value="link">{t('hero.advanced.fieldKinds.link')}</option>
                              <option value="image">{t('hero.advanced.fieldKinds.image')}</option>
                              <option value="attribute">{t('hero.advanced.fieldKinds.attribute')}</option>
                            </select>
                          </td>
                          <td>
                            <input className="input input-mono" value={field.selector} onChange={(e) => onUpdateDetailField(field.id, { selector: e.target.value })} />
                            <div className="detail-field-meta">
                              <span className="detail-source-tag">{t(`hero.advanced.detailSources.${sourceKey}`)}</span>
                              {field.labelAnchor && (
                                <span className="muted">{field.labelAnchor}</span>
                              )}
                            </div>
                          </td>
                          <td><input className="input" placeholder={field.kind === 'attribute' ? t('hero.advanced.attributePlaceholder') : ''} value={field.attribute ?? ''} onChange={(e) => onUpdateDetailField(field.id, { attribute: e.target.value || undefined })} /></td>
                          <td>
                            <div className="detail-row-actions">
                              <button type="button" className="btn btn-secondary btn-sm" disabled={isRunning || isSamplingDetails} onClick={() => onPickDetailField(field.id)}>{t('hero.advanced.repickDetailField')}</button>
                              <button type="button" className="btn btn-secondary btn-sm" disabled={isRunning} onClick={() => onRemoveDetailField(field.id)}>{t('hero.advanced.remove')}</button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </details>
        )}

        <details className="details">
          <summary>
            {t('hero.advanced.columnSelectorsSummary', { selector: currentPreview?.itemSelector || '-' })}
          </summary>
          <div className="details-body">
            <div className="fields-table-wrap">
              <table className="fields-table">
                <thead>
                  <tr>
                    <th>{t('hero.advanced.tableHeaders.name')}</th>
                    <th>{t('hero.advanced.tableHeaders.kind')}</th>
                    <th>{t('hero.advanced.tableHeaders.selector')}</th>
                    <th>{t('hero.advanced.tableHeaders.attribute')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {draftFields.map((field) => (
                    <tr key={field.id}>
                      <td>
                        <input
                          className="input"
                          value={field.name}
                          onChange={(e) => onUpdateField(field.id, { name: e.target.value })}
                        />
                      </td>
                      <td>
                        <select
                          className="select"
                          value={field.kind}
                          onChange={(e) => onUpdateField(field.id, { kind: e.target.value as FieldKind })}
                        >
                          <option value="text">{t('hero.advanced.fieldKinds.text')}</option>
                          <option value="link">{t('hero.advanced.fieldKinds.link')}</option>
                          <option value="image">{t('hero.advanced.fieldKinds.image')}</option>
                          <option value="attribute">{t('hero.advanced.fieldKinds.attribute')}</option>
                        </select>
                      </td>
                      <td>
                        <input
                          className="input input-mono"
                          value={field.selector}
                          onChange={(e) => onUpdateField(field.id, { selector: e.target.value })}
                        />
                      </td>
                      <td>
                        <input
                          className="input"
                          placeholder={field.kind === 'attribute' ? t('hero.advanced.attributePlaceholder') : ''}
                          value={field.attribute ?? ''}
                          onChange={(e) => onUpdateField(field.id, { attribute: e.target.value || undefined })}
                        />
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-sm"
                          title={t('hero.advanced.removeColumn')}
                          onClick={() => onRemoveField(field.id)}
                        >
                          ×
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="row-actions">
              <button type="button" className="btn btn-sm btn-secondary" onClick={onSaveDraft}>
                {t('hero.advanced.saveDraft')}
              </button>
              {draftStatus && <span className="muted small">{draftStatus}</span>}
              <span className="muted small">
                {t('hero.advanced.lastCheckpoint', { time: activeSession?.lastCheckpointAt ?? '-' })}
                {activeSession?.lastError ? ` | ${activeSession.lastError}` : ''}
              </span>
            </div>
          </div>
        </details>
      </div>
    </BottomDrawer>
  );
};
