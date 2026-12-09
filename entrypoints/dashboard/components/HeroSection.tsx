import React from 'react';
import { useTranslation } from 'react-i18next';
import type {
  FieldDef,
  FieldKind,
  SelectionPreview,
  SessionState,
  TargetTab
} from '../../../shared/types';
import type { AdvancedSettings, UiCrawlMode } from '../hooks/useScraperEngine';

interface HeroSectionProps {
  activeTab: TargetTab | null;
  currentPreview: SelectionPreview | null;
  detectedCount: number;
  candidateIndex: number;
  activeSession: SessionState | null;
  draftFields: FieldDef[];
  isRunning: boolean;
  isPaused: boolean;
  elapsedSeconds: number;
  runMessage: string;
  draftStatus: string;
  recovery: { reason: 'tab-closed'; resumeUrl: string } | null;
  settings: AdvancedSettings;
  advancedOpen: boolean;
  onToggleAdvanced: () => void;
  onUpdateSettings: (patch: Partial<AdvancedSettings>) => void;
  onStartOrResume: () => void;
  onPause: () => void;
  onStop: () => void;
  onTryAnotherTable: () => void;
  onStartPicker: () => void;
  onUpdateField: (fieldId: string, patch: Partial<FieldDef>) => void;
  onRemoveField: (fieldId: string) => void;
  onSaveDraft: () => void;
  onReopenAndResume: () => void;
  onResumeOnCurrentTab: () => void;
}

export const HeroSection: React.FC<HeroSectionProps> = ({
  activeTab,
  currentPreview,
  detectedCount,
  candidateIndex,
  activeSession,
  draftFields,
  isRunning,
  isPaused,
  elapsedSeconds,
  runMessage,
  draftStatus,
  recovery,
  settings,
  advancedOpen,
  onToggleAdvanced,
  onUpdateSettings,
  onStartOrResume,
  onPause,
  onStop,
  onTryAnotherTable,
  onStartPicker,
  onUpdateField,
  onRemoveField,
  onSaveDraft,
  onReopenAndResume,
  onResumeOnCurrentTab
}) => {
  const { t } = useTranslation();
  const pageTitle = activeTab?.title || activeTab?.url || t('hero.noActivePage');

  const formatElapsed = (seconds: number): string => {
    const s = Math.max(0, seconds);
    if (s < 60) return t('hero.durationSeconds', { seconds: s });
    const mins = Math.floor(s / 60);
    return t('hero.durationMinutesSeconds', { minutes: mins, seconds: s % 60 });
  };

  const primaryActionLabel = isRunning
    ? t('hero.pauseAria')
    : isPaused
      ? t('hero.resumeAria')
      : t('hero.startAria');

  return (
    <header className="hero">
      <div className="hero-player-deck">
        <h1 className="hero-title" title={activeTab ? pageTitle : ''}>
          {pageTitle}
        </h1>

        <div className="player-transport">
          <div className="player-flank player-flank-start">
            <button
              type="button"
              className="btn btn-secondary btn-hero-flank"
              disabled={isRunning || detectedCount <= 1}
              onClick={onTryAnotherTable}
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="4" width="14" height="12" rx="2" />
                <path d="M3 9h14" />
                <path d="M8 9v7" />
                <path d="M9 20h9a2 2 0 0 0 2-2V9" />
              </svg>
              <span>
                {detectedCount > 1
                  ? t('hero.tryAnotherTableCount', { current: candidateIndex + 1, total: detectedCount })
                  : t('hero.tryAnotherTable')}
              </span>
            </button>
          </div>

          <div className="player-center">
            <div className={`play-ring${isRunning ? ' is-running' : isPaused ? ' is-paused' : ''}`}>
              <button
                type="button"
                className="play-disc-btn"
                disabled={!isRunning && !currentPreview}
                aria-label={primaryActionLabel}
                title={primaryActionLabel}
                onClick={isRunning ? onPause : onStartOrResume}
              >
                {isRunning ? (
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <rect x="6" y="5" width="4" height="14" rx="1.2" />
                    <rect x="14" y="5" width="4" height="14" rx="1.2" />
                  </svg>
                ) : (
                  <svg
                    width="26"
                    height="26"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    style={{ marginInlineStart: '2px' }}
                    aria-hidden="true"
                  >
                    <path d="M7.5 5.25a1 1 0 0 1 1.52-.85l10.25 6.75a1 1 0 0 1 0 1.7L9.02 19.6a1 1 0 0 1-1.52-.85V5.25Z" />
                  </svg>
                )}
              </button>
            </div>

            {isRunning && (
              <button
                type="button"
                className="stop-disc-btn"
                aria-label={t('hero.stopAria')}
                title={t('hero.stopAria')}
                onClick={onStop}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <rect x="5" y="5" width="14" height="14" rx="2" />
                </svg>
              </button>
            )}
          </div>

          <div className="player-flank player-flank-end">
            <button
              id="advanced-toggle-btn"
              type="button"
              className="btn btn-ghost btn-hero-flank"
              aria-expanded={advancedOpen}
              onClick={onToggleAdvanced}
            >
              {t('hero.advancedOptions')}
            </button>
          </div>
        </div>

        <div className="hero-meta">
          <div className="stats-inline">
            <span>
              {t('hero.stats.pages')} <strong>{activeSession?.totals.pagesVisited ?? 0}</strong>
            </span>
            <span>
              {t('hero.stats.rowsSaved')} <strong>{activeSession?.totals.rowsSaved ?? 0}</strong>
            </span>
            <span>
              {t('hero.stats.extracted')} <strong>{activeSession?.totals.rowsExtracted ?? 0}</strong>
            </span>
            <span>
              {t('hero.stats.duplicates')} <strong>{activeSession?.totals.duplicates ?? 0}</strong>
            </span>
            <span>
              {t('hero.stats.time')} <strong>{formatElapsed(elapsedSeconds)}</strong>
            </span>
          </div>
          <p className="hero-message" title={runMessage}>
            {runMessage}
          </p>
          {recovery && (
            <div className="hero-recovery-actions" role="alert">
              <button type="button" className="btn btn-sm btn-primary" disabled={isRunning} onClick={onReopenAndResume}>
                {t('hero.reopenAndResume')}
              </button>
              <button type="button" className="btn btn-sm btn-secondary" disabled={isRunning} onClick={onResumeOnCurrentTab}>
                {t('hero.resumeOnCurrentTab')}
              </button>
            </div>
          )}
          {(!currentPreview || draftFields.length === 0) && activeTab && (
            <div className="hero-empty-cta">
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                disabled={isRunning}
                onClick={onStartPicker}
              >
                {t('hero.pickElement')}
              </button>
            </div>
          )}
        </div>
      </div>

      {advancedOpen && (
        <div className="advanced-drawer">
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
                <option value="infinite-scroll">{t('hero.advanced.modes.infiniteScroll')}</option>
              </select>
            </label>

            <label>
              {t('hero.advanced.sessionName')}
              <input
                className="input"
                value={settings.sessionName}
                onChange={(e) => onUpdateSettings({ sessionName: e.target.value })}
              />
            </label>

            {settings.mode === 'url-range' && (
              <label>
                {t('hero.advanced.urlTemplate')}
                <input
                  className="input"
                  placeholder={t('hero.advanced.urlTemplatePlaceholder')}
                  value={settings.urlTemplate}
                  onChange={(e) => onUpdateSettings({ urlTemplate: e.target.value })}
                />
              </label>
            )}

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

            <label>
              {t('hero.advanced.minDelay')}
              <input
                className="input"
                type="number"
                min={0}
                value={settings.delayMs}
                onChange={(e) => onUpdateSettings({ delayMs: Number(e.target.value || 0) })}
              />
            </label>

            <label>
              {t('hero.advanced.jitter')}
              <input
                className="input"
                type="number"
                min={0}
                value={settings.jitterMs}
                onChange={(e) => onUpdateSettings({ jitterMs: Number(e.target.value || 0) })}
              />
            </label>

            <label>
              {t('hero.advanced.timeout')}
              <input
                className="input"
                type="number"
                min={1000}
                value={settings.timeoutMs}
                onChange={(e) => onUpdateSettings({ timeoutMs: Number(e.target.value || 15000) })}
              />
            </label>

            <label>
              {t('hero.advanced.maxRetries')}
              <input
                className="input"
                type="number"
                min={0}
                value={settings.maxRetries}
                onChange={(e) => onUpdateSettings({ maxRetries: Number(e.target.value || 0) })}
              />
            </label>

            <label>
              {t('hero.advanced.maxPages')}
              <input
                className="input"
                type="number"
                min={1}
                value={settings.maxPages}
                onChange={(e) => onUpdateSettings({ maxPages: Number(e.target.value || 1) })}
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
          </div>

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
                            onChange={(e) =>
                              onUpdateField(field.id, { attribute: e.target.value || undefined })
                            }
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
      )}
    </header>
  );
};
