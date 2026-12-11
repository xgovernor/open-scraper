import React, { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import type { BuiltInAiAvailability } from '../../../core/built-in-ai';
import { SUPPORTED_LANGUAGES } from '../../../shared/i18n';
import type { CsvDelimiter, ExtensionSettings, LanguageSetting } from '../../../shared/types';
import { BottomDrawer } from './BottomDrawer';

interface SettingsDrawerProps {
  open: boolean;
  settings: ExtensionSettings;
  incognitoAllowed: boolean;
  builtInAiAvailability: BuiltInAiAvailability;
  isBuiltInAiDownloading: boolean;
  builtInAiProgress: number | null;
  onDownloadBuiltInAi: () => void;
  storageSummary: { sessions: number; rows: number; logs?: number };
  grantedOrigins: string[];
  isRunning: boolean;
  onClose: () => void;
  onUpdate: (patch: Partial<ExtensionSettings>) => void;
  onReset: () => void;
  onClearHistory: () => Promise<void>;
  onDownloadLogs: () => Promise<string>;
  onOpenExtensionSettings: () => void;
  onRevokeOrigin: (origin: string) => void;
  onRevokeAllOrigins: () => void;
}

type SettingsTabId = 'general' | 'crawl' | 'export' | 'data';

const SETTINGS_TABS: readonly SettingsTabId[] = ['general', 'crawl', 'export', 'data'];

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  open,
  settings,
  incognitoAllowed,
  builtInAiAvailability,
  isBuiltInAiDownloading,
  builtInAiProgress,
  onDownloadBuiltInAi,
  storageSummary,
  grantedOrigins,
  isRunning,
  onClose,
  onUpdate,
  onReset,
  onClearHistory,
  onDownloadLogs,
  onOpenExtensionSettings,
  onRevokeOrigin,
  onRevokeAllOrigins
}) => {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<SettingsTabId>('general');
  const [confirmClear, setConfirmClear] = useState(false);
  const [logsStatus, setLogsStatus] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setConfirmClear(false);
      setLogsStatus(null);
    }
  }, [open]);

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const delta = event.key === 'ArrowRight' ? 1 : -1;
    const nextIndex = (currentIndex + delta + SETTINGS_TABS.length) % SETTINGS_TABS.length;
    setActiveTab(SETTINGS_TABS[nextIndex]);
  };

  return (
    <BottomDrawer
      open={open}
      title={t('settings.title')}
      ariaLabel={t('settings.title')}
      onClose={onClose}
      initialHeightVh={82}
      minHeightPx={360}
      headerActions={
        <button type="button" className="btn btn-sm btn-secondary" onClick={onReset}>
          {t('settings.resetDefaults')}
        </button>
      }
    >
      <div className="settings-tabs-layout">
        <div className="settings-tablist" role="tablist" aria-label={t('settings.tabsAria')}>
          {SETTINGS_TABS.map((tabId, index) => {
            const isActive = activeTab === tabId;
            return (
              <button
                key={tabId}
                id={`settings-tab-${tabId}`}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-controls={`settings-panel-${tabId}`}
                tabIndex={isActive ? 0 : -1}
                className={`settings-tab-btn${isActive ? ' is-active' : ''}`}
                onClick={() => setActiveTab(tabId)}
                onKeyDown={(e) => handleTabKeyDown(e, index)}
              >
                {t(`settings.tabs.${tabId}`)}
              </button>
            );
          })}
        </div>

        <div
          id={`settings-panel-${activeTab}`}
          role="tabpanel"
          aria-labelledby={`settings-tab-${activeTab}`}
          className="settings-tabpanel"
        >
          {activeTab === 'general' && (
            <div className="settings-grid">
              <section className="settings-group settings-group-full">
                <h3>{t('settings.languageGroup')}</h3>
                <div className="setting-lang-row">
                  <label className="setting-field">
                    <span>{t('settings.languageLabel')}</span>
                    <select
                      className="select"
                      value={settings.language}
                      onChange={(e) => onUpdate({ language: e.target.value as LanguageSetting })}
                    >
                      <option value="auto">{t('settings.languageAuto')}</option>
                      {SUPPORTED_LANGUAGES.map((lang) => (
                        <option key={lang.code} value={lang.code}>
                          {lang.nativeLabel}
                        </option>
                      ))}
                    </select>
                  </label>
                  <span className="muted small">{t('settings.languageHint')}</span>
                </div>
              </section>

              <section className="settings-group settings-group-full">
                <h3>{t('settings.inspectionGroup')}</h3>
                <div className="settings-check-grid">
                  <label className="setting-check">
                    <input
                      type="checkbox"
                      checked={settings.autoInspectOnOpen}
                      onChange={(e) => onUpdate({ autoInspectOnOpen: e.target.checked })}
                    />
                    <span>{t('settings.autoInspectOnOpen')}</span>
                  </label>
                  <label className="setting-check">
                    <input
                      type="checkbox"
                      checked={settings.highlightOnInspect}
                      onChange={(e) => onUpdate({ highlightOnInspect: e.target.checked })}
                    />
                    <span>{t('settings.highlightOnInspect')}</span>
                  </label>
                  <label className="setting-check">
                    <input
                      type="checkbox"
                      checked={settings.autoDetectNext}
                      onChange={(e) => onUpdate({ autoDetectNext: e.target.checked })}
                    />
                    <span>{t('settings.autoDetectNext')}</span>
                  </label>
                  <div className="setting-check-stack">
                    <label className="setting-check">
                      <input
                        type="checkbox"
                        checked={settings.skipAdAnalyticsFrames !== false}
                        onChange={(e) => onUpdate({ skipAdAnalyticsFrames: e.target.checked })}
                      />
                      <span>{t('settings.skipAdAnalyticsFrames')}</span>
                    </label>
                    <span className="muted small setting-subhint">
                      {t('settings.skipAdAnalyticsFramesHint')}
                    </span>
                  </div>
                </div>
                <label className="setting-field setting-field-narrow">
                  <span>{t('settings.previewRowLimit')}</span>
                  <select
                    className="select"
                    value={settings.maxPreviewRows}
                    onChange={(e) => onUpdate({ maxPreviewRows: Number(e.target.value) })}
                  >
                    <option value={25}>{t('settings.previewRowsOption', { count: 25 })}</option>
                    <option value={50}>{t('settings.previewRowsOption', { count: 50 })}</option>
                    <option value={100}>{t('settings.previewRowsOption', { count: 100 })}</option>
                    <option value={250}>{t('settings.previewRowsOption', { count: 250 })}</option>
                  </select>
                </label>
              </section>
            </div>
          )}

          {activeTab === 'crawl' && (
            <div className="settings-grid">
              <section className="settings-group settings-group-full">
                <h3>{t('settings.crawlGroup')}</h3>
                <div className="setting-row-3">
                  <label className="setting-field">
                    <span>{t('settings.defaultDelay')}</span>
                    <input
                      className="input"
                      type="number"
                      min={0}
                      value={settings.defaultDelayMs}
                      onChange={(e) => onUpdate({ defaultDelayMs: Math.max(0, Number(e.target.value || 0)) })}
                    />
                  </label>
                  <label className="setting-field">
                    <span>{t('settings.defaultJitter')}</span>
                    <input
                      className="input"
                      type="number"
                      min={0}
                      value={settings.defaultJitterMs}
                      onChange={(e) => onUpdate({ defaultJitterMs: Math.max(0, Number(e.target.value || 0)) })}
                    />
                  </label>
                  <label className="setting-field">
                    <span>{t('settings.defaultTimeout')}</span>
                    <input
                      className="input"
                      type="number"
                      min={1000}
                      value={settings.defaultTimeoutMs}
                      onChange={(e) =>
                        onUpdate({ defaultTimeoutMs: Math.max(1000, Number(e.target.value || 15000)) })
                      }
                    />
                  </label>
                  <label className="setting-field">
                    <span>{t('settings.defaultMaxRetries')}</span>
                    <input
                      className="input"
                      type="number"
                      min={0}
                      value={settings.defaultMaxRetries}
                      onChange={(e) => onUpdate({ defaultMaxRetries: Math.max(0, Number(e.target.value || 0)) })}
                    />
                  </label>
                  <label className="setting-field">
                    <span>{t('settings.defaultConcurrency')}</span>
                    <input
                      className="input"
                      type="number"
                      min={1}
                      max={5}
                      value={settings.defaultConcurrency ?? 1}
                      onChange={(e) =>
                        onUpdate({
                          defaultConcurrency: Math.max(1, Math.min(5, Math.floor(Number(e.target.value || 1))))
                        })
                      }
                    />
                  </label>
                </div>

                <div className="settings-check-grid">
                  <label className="setting-check">
                    <input
                      type="checkbox"
                      checked={settings.blockHeavyAssets !== false}
                      onChange={(e) => onUpdate({ blockHeavyAssets: e.target.checked })}
                    />
                    <span>{t('settings.blockHeavyAssets')}</span>
                  </label>
                  <label className="setting-check">
                    <input
                      type="checkbox"
                      checked={settings.enableFastFetch !== false}
                      onChange={(e) => onUpdate({ enableFastFetch: e.target.checked })}
                    />
                    <span>{t('settings.enableFastFetch')}</span>
                  </label>
                  <label className="setting-check">
                    <input
                      type="checkbox"
                      checked={settings.stopOnBlock}
                      onChange={(e) => onUpdate({ stopOnBlock: e.target.checked })}
                    />
                    <span>{t('settings.stopOnBlock')}</span>
                  </label>
                  <label className="setting-check">
                    <input
                      type="checkbox"
                      checked={settings.sandboxIncognito}
                      onChange={(e) => onUpdate({ sandboxIncognito: e.target.checked })}
                    />
                    <span>{t('settings.sandboxIncognito')}</span>
                  </label>
                </div>

                <div className="setting-hint-row">
                  <span className={`pill ${incognitoAllowed ? 'pill-connected' : 'pill-connecting'}`}>
                    {incognitoAllowed ? t('settings.incognitoAllowed') : t('settings.incognitoDisabled')}
                  </span>
                  {!incognitoAllowed && (
                    <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenExtensionSettings}>
                      {t('settings.configureExtensions')}
                    </button>
                  )}
                </div>
              </section>

              <section className="settings-group settings-group-full">
                <h3>{t('settings.aiGroup')}</h3>
                <label className="setting-check">
                  <input
                    type="checkbox"
                    checked={Boolean(settings.enableBuiltInAiFallback)}
                    onChange={(e) => onUpdate({ enableBuiltInAiFallback: e.target.checked })}
                  />
                  <span>
                    {t('settings.enableBuiltInAiFallback')}{' '}
                    <span className="muted small">
                      ({t(`settings.builtInAiStatus.${builtInAiAvailability}`)})
                    </span>
                  </span>
                </label>
                {(builtInAiAvailability === 'downloadable' || isBuiltInAiDownloading) && (
                  <div className="setting-hint-row">
                    <button
                      type="button"
                      className="btn btn-sm btn-secondary"
                      disabled={isBuiltInAiDownloading}
                      onClick={onDownloadBuiltInAi}
                    >
                      {isBuiltInAiDownloading
                        ? t('settings.downloadingAiModel', { percent: builtInAiProgress ?? 0 })
                        : t('settings.downloadAiModel')}
                    </button>
                  </div>
                )}
              </section>
            </div>
          )}

          {activeTab === 'export' && (
            <div className="settings-grid">
              <section className="settings-group settings-group-full">
                <h3>{t('settings.exportGroup')}</h3>
                <div className="setting-row-2">
                  <label className="setting-field">
                    <span>{t('settings.csvDelimiter')}</span>
                    <select
                      className="select"
                      value={settings.csvDelimiter}
                      onChange={(e) => onUpdate({ csvDelimiter: e.target.value as CsvDelimiter })}
                    >
                      <option value=",">{t('settings.delimiterComma')}</option>
                      <option value=";">{t('settings.delimiterSemicolon')}</option>
                      <option value={'\t'}>{t('settings.delimiterTab')}</option>
                    </select>
                  </label>
                  <label className="setting-field">
                    <span>{t('settings.emptyPlaceholderLabel')}</span>
                    <input
                      className="input"
                      placeholder={t('settings.emptyPlaceholderInput')}
                      value={settings.emptyCellValue}
                      onChange={(e) => onUpdate({ emptyCellValue: e.target.value })}
                    />
                  </label>
                </div>
                <label className="setting-check">
                  <input
                    type="checkbox"
                    checked={settings.csvIncludeBom}
                    onChange={(e) => onUpdate({ csvIncludeBom: e.target.checked })}
                  />
                  <span>{t('settings.csvIncludeBom')}</span>
                </label>
                <label className="setting-check">
                  <input
                    type="checkbox"
                    checked={settings.includeSourceUrl}
                    onChange={(e) => onUpdate({ includeSourceUrl: e.target.checked })}
                  />
                  <span>{t('settings.includeSourceUrl')}</span>
                </label>
              </section>
            </div>
          )}

          {activeTab === 'data' && (
            <div className="settings-grid">
              <section className="settings-group">
                <h3>{t('settings.loggingGroup')}</h3>
                <label className="setting-check">
                  <input
                    type="checkbox"
                    checked={settings.detailedLogging}
                    onChange={(e) => onUpdate({ detailedLogging: e.target.checked })}
                  />
                  <span>{t('settings.detailedLogging')}</span>
                </label>
                <span className="muted small">{t('settings.detailedLoggingHint')}</span>
                <div className="row-actions">
                  <button
                    type="button"
                    className="btn btn-sm btn-secondary"
                    onClick={() => {
                      setLogsStatus(t('settings.logsDownloading'));
                      void onDownloadLogs()
                        .then((msg) => setLogsStatus(msg))
                        .catch(() => setLogsStatus(t('settings.logsDownloadFailed')));
                    }}
                  >
                    {t('settings.downloadLogs')}
                  </button>
                  {logsStatus && <span className="muted small">{logsStatus}</span>}
                </div>
              </section>

              <section className="settings-group">
                <h3>{t('settings.storageGroup')}</h3>
                <p className="muted small" style={{ margin: 0 }}>
                  <Trans
                    i18nKey="settings.storageSummary"
                    values={{
                      sessions: storageSummary.sessions,
                      sessionLabel: t('units.sessionWord', { count: storageSummary.sessions }),
                      rows: storageSummary.rows,
                      rowLabel: t('units.rowWord', { count: storageSummary.rows })
                    }}
                    components={{ strong: <strong /> }}
                  />
                </p>
                {typeof storageSummary.logs === 'number' && storageSummary.logs > 0 && (
                  <p className="muted small" style={{ margin: 0 }}>
                    {t('settings.logsSummary', { count: storageSummary.logs })}
                  </p>
                )}
                <div className="row-actions">
                  {!confirmClear ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-secondary"
                      disabled={isRunning || (storageSummary.sessions === 0 && storageSummary.rows === 0)}
                      onClick={() => setConfirmClear(true)}
                    >
                      {t('settings.clearHistory')}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        disabled={isRunning}
                        onClick={() => {
                          void onClearHistory().then(() => setConfirmClear(false));
                        }}
                      >
                        {t('settings.confirmClear')}
                      </button>
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => setConfirmClear(false)}>
                        {t('settings.cancel')}
                      </button>
                    </>
                  )}
                </div>
              </section>

              <section className="settings-group settings-group-full">
                <h3>{t('settings.siteAccessGroup')}</h3>
                <p className="muted small" style={{ margin: 0 }}>
                  {t('settings.siteAccessHint')}
                </p>
                {grantedOrigins.length === 0 ? (
                  <p className="muted small" style={{ margin: 0 }}>
                    {t('settings.siteAccessEmpty')}
                  </p>
                ) : (
                  <>
                    <ul className="site-access-list">
                      {grantedOrigins.map((origin) => (
                        <li key={origin} className="site-access-row">
                          <span className="site-access-origin" title={origin}>
                            {origin.replace(/\/\*$/, '')}
                          </span>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            disabled={isRunning}
                            aria-label={t('settings.revokeOriginAria', { origin })}
                            onClick={() => onRevokeOrigin(origin)}
                          >
                            {t('settings.revokeOrigin')}
                          </button>
                        </li>
                      ))}
                    </ul>
                    <div className="row-actions">
                      <button
                        type="button"
                        className="btn btn-sm btn-secondary"
                        disabled={isRunning}
                        onClick={onRevokeAllOrigins}
                      >
                        {t('settings.revokeAllOrigins')}
                      </button>
                    </div>
                  </>
                )}
              </section>
            </div>
          )}
        </div>
      </div>
    </BottomDrawer>
  );
};
