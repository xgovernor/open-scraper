import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import type { BuiltInAiAvailability } from '../../../core/built-in-ai';
import { SUPPORTED_LANGUAGES } from '../../../shared/i18n';
import {
  AI_LANGUAGES,
  type AiLanguage,
  type CsvDelimiter,
  type ExtensionSettings,
  type LanguageSetting,
  type ScrapeLogEntry,
  type SessionState,
  type ThemeSetting
} from '../../../shared/types';
import { clearSessionLogs, getAllSessions, getSessionLogs } from '../../../storage/db';
import { formatByteSize } from '../../../storage/session-size';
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
  activeSessionId?: string | null;
  grantedOrigins: string[];
  isRunning: boolean;
  onClose: () => void;
  onUpdate: (patch: Partial<ExtensionSettings>) => void;
  onReset: () => void;
  onClearHistory: () => Promise<void>;
  onDownloadLogs: () => Promise<string>;
  onRefreshStorage?: () => void;
  onOpenExtensionSettings: () => void;
  onRevokeOrigin: (origin: string) => void;
  onRevokeAllOrigins: () => void;
}

type SettingsTabId = 'general' | 'appearance' | 'scraping' | 'ai' | 'export' | 'logs' | 'data';
type LogLevelFilter = 'all' | 'info' | 'warn' | 'error';

const SETTINGS_TABS: readonly SettingsTabId[] = [
  'general',
  'appearance',
  'scraping',
  'ai',
  'export',
  'logs',
  'data'
];

function formatLogTime(ts: string): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return ts;
  return date.toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

interface ToggleRowProps {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

const ToggleRow: React.FC<ToggleRowProps> = ({ label, description, checked, onChange }) => (
  <label className="v-toggle-row">
    <span className="v-toggle-copy">
      <span className="v-toggle-label">{label}</span>
      {description && <span className="v-toggle-desc">{description}</span>}
    </span>
    <span className={`v-switch${checked ? ' is-on' : ''}`}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="v-switch-thumb" aria-hidden="true" />
    </span>
  </label>
);

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  open,
  settings,
  incognitoAllowed,
  builtInAiAvailability,
  isBuiltInAiDownloading,
  builtInAiProgress,
  onDownloadBuiltInAi,
  storageSummary,
  activeSessionId,
  grantedOrigins,
  isRunning,
  onClose,
  onUpdate,
  onReset,
  onClearHistory,
  onDownloadLogs,
  onRefreshStorage,
  onOpenExtensionSettings,
  onRevokeOrigin,
  onRevokeAllOrigins
}) => {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<SettingsTabId>('general');
  const [confirmClear, setConfirmClear] = useState(false);
  const [logsStatus, setLogsStatus] = useState<string | null>(null);

  const [logSessions, setLogSessions] = useState<SessionState[]>([]);
  const [selectedLogSessionId, setSelectedLogSessionId] = useState<string>('');
  const [logEntries, setLogEntries] = useState<ScrapeLogEntry[]>([]);
  const [logLevelFilter, setLogLevelFilter] = useState<LogLevelFilter>('all');
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [storageEstimate, setStorageEstimate] = useState<{ usage: number; quota: number } | null>(null);

  useEffect(() => {
    if (!open) {
      setConfirmClear(false);
      setLogsStatus(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open || activeTab !== 'data') return;
    let cancelled = false;
    void (async () => {
      try {
        const est = await navigator.storage?.estimate?.();
        if (!cancelled && est && typeof est.usage === 'number' && typeof est.quota === 'number') {
          setStorageEstimate({ usage: est.usage, quota: est.quota });
        }
      } catch {
        // ignore unsupported storage estimate
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, activeTab, storageSummary.rows, storageSummary.sessions]);

  const loadLogs = useCallback(
    async (explicitSessionId?: string) => {
      setLoadingLogs(true);
      try {
        const sessions = await getAllSessions();
        setLogSessions(sessions);
        const preferred =
          explicitSessionId ||
          selectedLogSessionId ||
          (activeSessionId && sessions.some((s) => s.id === activeSessionId) ? activeSessionId : '') ||
          sessions[0]?.id ||
          '';

        const targetId = sessions.some((s) => s.id === preferred) ? preferred : sessions[0]?.id || '';
        setSelectedLogSessionId(targetId);

        if (!targetId) {
          setLogEntries([]);
          return;
        }
        const entries = await getSessionLogs(targetId, 300);
        setLogEntries(entries.slice(-300).reverse());
      } catch {
        setLogEntries([]);
      } finally {
        setLoadingLogs(false);
      }
    },
    [activeSessionId, selectedLogSessionId]
  );

  useEffect(() => {
    if (open && activeTab === 'logs') {
      void loadLogs();
    }
  }, [open, activeTab, loadLogs]);

  const filteredLogs = useMemo(() => {
    if (logLevelFilter === 'all') return logEntries;
    return logEntries.filter((entry) => entry.level === logLevelFilter);
  }, [logEntries, logLevelFilter]);

  const handleClearSelectedLogs = async () => {
    if (!selectedLogSessionId) return;
    await clearSessionLogs(selectedLogSessionId);
    setLogEntries([]);
    setLogsStatus(t('settings.logsCleared'));
    onRefreshStorage?.();
  };

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    const isNext = event.key === 'ArrowDown' || event.key === 'ArrowRight';
    const isPrev = event.key === 'ArrowUp' || event.key === 'ArrowLeft';
    if (!isNext && !isPrev) return;
    event.preventDefault();
    const delta = isNext ? 1 : -1;
    const nextIndex = (currentIndex + delta + SETTINGS_TABS.length) % SETTINGS_TABS.length;
    setActiveTab(SETTINGS_TABS[nextIndex]);
  };

  const currentTheme: ThemeSetting = settings.theme === 'dark' ? 'dark' : 'light';
  const isFirefox = useMemo(() => {
    try {
      return browser.runtime.getURL('').startsWith('moz-extension://');
    } catch {
      return false;
    }
  }, []);

  return (
    <BottomDrawer
      open={open}
      title={t('settings.title')}
      ariaLabel={t('settings.title')}
      onClose={onClose}
      initialHeightVh={84}
      minHeightPx={380}
      bodyClassName="settings-drawer-body"
      headerActions={
        <button type="button" className="btn btn-sm btn-ghost" onClick={onReset}>
          {t('settings.resetDefaults')}
        </button>
      }
    >
      <div className="v-settings-scroll">
        <div className="v-settings-shell">
          <nav
            className="v-settings-nav"
            role="tablist"
            aria-orientation="vertical"
            aria-label={t('settings.tabsAria')}
          >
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
                  className={`v-nav-link${isActive ? ' is-active' : ''}`}
                  onClick={() => setActiveTab(tabId)}
                  onKeyDown={(e) => handleTabKeyDown(e, index)}
                >
                  {t(`settings.tabs.${tabId}`)}
                </button>
              );
            })}
          </nav>

          <div
            id={`settings-panel-${activeTab}`}
            role="tabpanel"
            aria-labelledby={`settings-tab-${activeTab}`}
            className="v-settings-main"
          >
            {activeTab === 'general' && (
              <>
                <section className="v-section">
                  <h3 className="v-section-title">{t('settings.inspectionGroup')}</h3>
                  <div className="v-toggle-list">
                    <ToggleRow
                      label={t('settings.autoInspectOnOpen')}
                      checked={settings.autoInspectOnOpen}
                      onChange={(checked) => onUpdate({ autoInspectOnOpen: checked })}
                    />
                    <ToggleRow
                      label={t('settings.highlightOnInspect')}
                      checked={settings.highlightOnInspect}
                      onChange={(checked) => onUpdate({ highlightOnInspect: checked })}
                    />
                    <ToggleRow
                      label={t('settings.autoDetectNext')}
                      checked={settings.autoDetectNext}
                      onChange={(checked) => onUpdate({ autoDetectNext: checked })}
                    />
                    <ToggleRow
                      label={t('settings.skipAdAnalyticsFrames')}
                      description={t('settings.skipAdAnalyticsFramesHint')}
                      checked={settings.skipAdAnalyticsFrames !== false}
                      onChange={(checked) => onUpdate({ skipAdAnalyticsFrames: checked })}
                    />
                  </div>
                </section>

                <section className="v-section">
                  <div className="v-inline-row">
                    <div className="v-toggle-copy">
                      <span className="v-toggle-label">{t('settings.previewRowLimit')}</span>
                    </div>
                    <select
                      className="select v-field-compact"
                      aria-label={t('settings.previewRowLimit')}
                      value={settings.maxPreviewRows}
                      onChange={(e) => onUpdate({ maxPreviewRows: Number(e.target.value) })}
                    >
                      <option value={25}>{t('settings.previewRowsOption', { count: 25 })}</option>
                      <option value={50}>{t('settings.previewRowsOption', { count: 50 })}</option>
                      <option value={100}>{t('settings.previewRowsOption', { count: 100 })}</option>
                      <option value={250}>{t('settings.previewRowsOption', { count: 250 })}</option>
                    </select>
                  </div>
                </section>
              </>
            )}

            {activeTab === 'appearance' && (
              <section className="v-section">
                <div className="v-inline-row v-inline-row-bordered">
                  <div className="v-toggle-copy">
                    <span className="v-toggle-label">{t('settings.themeGroup')}</span>
                  </div>
                  <div className="v-segmented" role="radiogroup" aria-label={t('settings.themeGroup')}>
                    {(['light', 'dark'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        role="radio"
                        aria-checked={currentTheme === mode}
                        className={`v-segmented-btn${currentTheme === mode ? ' is-active' : ''}`}
                        onClick={() => onUpdate({ theme: mode })}
                      >
                        {mode === 'light' ? t('settings.themeLight') : t('settings.themeDark')}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="v-inline-row">
                  <div className="v-toggle-copy">
                    <span className="v-toggle-label">{t('settings.languageGroup')}</span>
                    <span className="v-toggle-desc">{t('settings.languageHint')}</span>
                  </div>
                  <select
                    className="select v-field-compact"
                    aria-label={t('settings.languageLabel')}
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
                </div>
              </section>
            )}

            {activeTab === 'scraping' && (
              <>
                <section className="v-section">
                  <h3 className="v-section-title">{t('settings.pacingGroup')}</h3>
                  <div className="v-fields-grid">
                    <label className="v-field">
                      <span>{t('settings.defaultDelay')}</span>
                      <input
                        className="input tabular-nums"
                        type="number"
                        min={0}
                        value={settings.defaultDelayMs}
                        onChange={(e) => onUpdate({ defaultDelayMs: Math.max(0, Number(e.target.value || 0)) })}
                      />
                    </label>
                    <label className="v-field">
                      <span>{t('settings.defaultJitter')}</span>
                      <input
                        className="input tabular-nums"
                        type="number"
                        min={0}
                        value={settings.defaultJitterMs}
                        onChange={(e) => onUpdate({ defaultJitterMs: Math.max(0, Number(e.target.value || 0)) })}
                      />
                    </label>
                    <label className="v-field">
                      <span>{t('settings.defaultTimeout')}</span>
                      <input
                        className="input tabular-nums"
                        type="number"
                        min={1000}
                        value={settings.defaultTimeoutMs}
                        onChange={(e) =>
                          onUpdate({ defaultTimeoutMs: Math.max(1000, Number(e.target.value || 15000)) })
                        }
                      />
                    </label>
                    <label className="v-field">
                      <span>{t('settings.defaultMaxRetries')}</span>
                      <input
                        className="input tabular-nums"
                        type="number"
                        min={0}
                        value={settings.defaultMaxRetries}
                        onChange={(e) => onUpdate({ defaultMaxRetries: Math.max(0, Number(e.target.value || 0)) })}
                      />
                    </label>
                    <label className="v-field">
                      <span>{t('settings.defaultConcurrency')}</span>
                      <input
                        className="input tabular-nums"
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
                </section>

                <section className="v-section">
                  <h3 className="v-section-title">{t('settings.crawlGroup')}</h3>
                  <div className="v-toggle-list">
                    <ToggleRow
                      label={t('settings.blockHeavyAssets')}
                      checked={settings.blockHeavyAssets !== false}
                      onChange={(checked) => onUpdate({ blockHeavyAssets: checked })}
                    />
                    <ToggleRow
                      label={t('settings.enableFastFetch')}
                      checked={settings.enableFastFetch !== false}
                      onChange={(checked) => onUpdate({ enableFastFetch: checked })}
                    />
                    <ToggleRow
                      label={t('settings.stopOnBlock')}
                      checked={settings.stopOnBlock}
                      onChange={(checked) => onUpdate({ stopOnBlock: checked })}
                    />
                    <ToggleRow
                      label={t('settings.sandboxIncognito')}
                      description={
                        incognitoAllowed ? t('settings.incognitoAllowed') : t('settings.incognitoDisabled')
                      }
                      checked={settings.sandboxIncognito}
                      onChange={(checked) => onUpdate({ sandboxIncognito: checked })}
                    />
                  </div>
                  {!incognitoAllowed && (
                    <div className="v-inline-actions">
                      {isFirefox ? (
                        <span className="v-footer-note">{t('settings.configureExtensionsFirefox')}</span>
                      ) : (
                        <button type="button" className="btn btn-sm btn-secondary" onClick={onOpenExtensionSettings}>
                          {t('settings.configureExtensions')}
                        </button>
                      )}
                    </div>
                  )}
                </section>
              </>
            )}

            {activeTab === 'ai' && (
              <section className="v-section">
                <h3 className="v-section-title">{t('settings.aiGroup')}</h3>
                <p className="v-section-desc">{t('settings.aiPrivacyHint')}</p>
                <div className="v-toggle-list">
                  <ToggleRow
                    label={t('settings.enableBuiltInAiFallback')}
                    checked={Boolean(settings.enableBuiltInAiFallback)}
                    onChange={(checked) => onUpdate({ enableBuiltInAiFallback: checked })}
                  />
                </div>
                <div className="v-fields-grid v-fields-2 mt-3">
                  <label className="v-field">
                    <span>{t('settings.aiInputLanguage')}</span>
                    <select
                      className="select"
                      aria-label={t('settings.aiInputLanguage')}
                      value={settings.aiInputLanguage ?? 'en'}
                      onChange={(e) => onUpdate({ aiInputLanguage: e.target.value as AiLanguage })}
                    >
                      {AI_LANGUAGES.map((code) => (
                        <option key={code} value={code}>
                          {t(`settings.aiLanguages.${code}`)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="v-field">
                    <span>{t('settings.aiOutputLanguage')}</span>
                    <select
                      className="select"
                      aria-label={t('settings.aiOutputLanguage')}
                      value={settings.aiOutputLanguage ?? 'en'}
                      onChange={(e) => onUpdate({ aiOutputLanguage: e.target.value as AiLanguage })}
                    >
                      {AI_LANGUAGES.map((code) => (
                        <option key={code} value={code}>
                          {t(`settings.aiLanguages.${code}`)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <p className="v-footer-note mt-2">{t('settings.aiLanguagesHint')}</p>
                <div className="v-inline-meta">
                  <span className="v-footer-note">
                    {t('settings.aiStatusPrefix')}{' '}
                    <strong>{t(`settings.builtInAiStatus.${builtInAiAvailability}`)}</strong>
                  </span>
                  {(builtInAiAvailability === 'downloadable' || isBuiltInAiDownloading) && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={isBuiltInAiDownloading}
                      onClick={onDownloadBuiltInAi}
                    >
                      {isBuiltInAiDownloading
                        ? t('settings.downloadingAiModel', { percent: builtInAiProgress ?? 0 })
                        : t('settings.downloadAiModel')}
                    </button>
                  )}
                </div>
              </section>
            )}

            {activeTab === 'export' && (
              <section className="v-section">
                <h3 className="v-section-title">{t('settings.exportGroup')}</h3>
                <div className="v-fields-grid v-fields-2">
                  <label className="v-field">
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
                  <label className="v-field">
                    <span>{t('settings.emptyPlaceholderLabel')}</span>
                    <input
                      className="input"
                      placeholder={t('settings.emptyPlaceholderInput')}
                      value={settings.emptyCellValue}
                      onChange={(e) => onUpdate({ emptyCellValue: e.target.value })}
                    />
                  </label>
                </div>
                <div className="v-toggle-list">
                  <ToggleRow
                    label={t('settings.csvIncludeBom')}
                    checked={settings.csvIncludeBom}
                    onChange={(checked) => onUpdate({ csvIncludeBom: checked })}
                  />
                  <ToggleRow
                    label={t('settings.csvFormulaGuard')}
                    description={t('settings.csvFormulaGuardHint')}
                    checked={Boolean(settings.csvFormulaGuard)}
                    onChange={(checked) => onUpdate({ csvFormulaGuard: checked })}
                  />
                  <ToggleRow
                    label={t('settings.includeSourceUrl')}
                    checked={settings.includeSourceUrl}
                    onChange={(checked) => onUpdate({ includeSourceUrl: checked })}
                  />
                </div>
              </section>
            )}

            {activeTab === 'logs' && (
              <>
                <section className="v-section">
                  <div className="v-toggle-list v-toggle-list-flush">
                    <ToggleRow
                      label={t('settings.detailedLogging')}
                      description={t('settings.detailedLoggingHint')}
                      checked={settings.detailedLogging}
                      onChange={(checked) => onUpdate({ detailedLogging: checked })}
                    />
                  </div>
                  <div className="v-inline-meta">
                    <span className="v-footer-note tabular-nums">
                      {logsStatus || t('settings.logsSummary', { count: storageSummary.logs ?? 0 })}
                    </span>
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
                  </div>
                </section>

                <section className="v-section">
                  <div className="v-logs-head">
                    <h3 className="v-section-title">{t('settings.recentLogsGroup')}</h3>
                    <div className="v-logs-controls">
                      {logSessions.length > 0 && (
                        <select
                          className="select v-logs-session"
                          aria-label={t('settings.logSessionLabel')}
                          value={selectedLogSessionId}
                          onChange={(e) => {
                            const nextId = e.target.value;
                            setSelectedLogSessionId(nextId);
                            void loadLogs(nextId);
                          }}
                        >
                          {logSessions.map((sess) => (
                            <option key={sess.id} value={sess.id}>
                              {sess.config.name || sess.id}
                            </option>
                          ))}
                        </select>
                      )}
                      <div className="v-segmented v-segmented-sm" role="group" aria-label={t('settings.logLevelLabel')}>
                        {(['all', 'info', 'warn', 'error'] as const).map((level) => (
                          <button
                            key={level}
                            type="button"
                            className={`v-segmented-btn${logLevelFilter === level ? ' is-active' : ''}`}
                            onClick={() => setLogLevelFilter(level)}
                          >
                            {t(`settings.logLevels.${level}`)}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {loadingLogs ? (
                    <p className="v-empty-inline">{t('settings.logsLoading')}</p>
                  ) : filteredLogs.length === 0 ? (
                    <p className="v-empty-inline">{t('settings.logsEmpty')}</p>
                  ) : (
                    <div className="v-logs-box" role="log" aria-live="polite">
                      <ul className="logs-list">
                        {filteredLogs.map((entry) => (
                          <li key={entry.id} className="log-entry-row">
                            <span className="log-entry-time tabular-nums">{formatLogTime(entry.ts)}</span>
                            <span className={`log-entry-level log-level-tag-${entry.level}`}>
                              {entry.level.toUpperCase()}
                            </span>
                            <span className="log-entry-event">{entry.event}</span>
                            <span className="log-entry-msg" title={entry.message}>
                              {entry.message}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="v-inline-meta">
                    <span className="v-footer-note tabular-nums">
                      {t('settings.logsShowing', { count: filteredLogs.length })}
                    </span>
                    <div className="v-footer-actions">
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        disabled={loadingLogs}
                        onClick={() => void loadLogs(selectedLogSessionId)}
                      >
                        {t('settings.refreshLogs')}
                      </button>
                      {selectedLogSessionId && logEntries.length > 0 && (
                        <button
                          type="button"
                          className="btn btn-sm btn-secondary"
                          disabled={isRunning}
                          onClick={() => void handleClearSelectedLogs()}
                        >
                          {t('settings.clearSessionLogs')}
                        </button>
                      )}
                    </div>
                  </div>
                </section>
              </>
            )}

            {activeTab === 'data' && (
              <>
                <section className="v-section">
                  <h3 className="v-section-title">{t('settings.siteAccessGroup')}</h3>
                  <p className="v-section-desc">{t('settings.siteAccessHint')}</p>
                  {grantedOrigins.length === 0 ? (
                    <p className="v-empty-inline">{t('settings.siteAccessEmpty')}</p>
                  ) : (
                    <>
                      <ul className="v-origin-list">
                        {grantedOrigins.map((origin) => (
                          <li key={origin} className="v-origin-row">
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
                      <div className="v-inline-meta">
                        <span className="v-footer-note tabular-nums">
                          {t('settings.grantedOriginsCount', { count: grantedOrigins.length })}
                        </span>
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

                <section className="v-section v-section-danger">
                  <div className="v-danger-row">
                    <div className="v-toggle-copy">
                      <h3 className="v-section-title">{t('settings.storageGroup')}</h3>
                      <p className="v-section-desc">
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
                        {' — '}
                        {t('settings.clearHistoryHint')}
                      </p>
                      {storageEstimate && (
                        <p className="v-footer-note mt-1 tabular-nums">
                          {t('settings.storageQuotaUsage', {
                            used: formatByteSize(storageEstimate.usage),
                            quota: formatByteSize(storageEstimate.quota)
                          })}
                        </p>
                      )}
                    </div>
                    <div className="v-footer-actions">
                      {!confirmClear ? (
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          disabled={isRunning || (storageSummary.sessions === 0 && storageSummary.rows === 0)}
                          onClick={() => setConfirmClear(true)}
                        >
                          {t('settings.clearHistory')}
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => setConfirmClear(false)}
                          >
                            {t('settings.cancel')}
                          </button>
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
                        </>
                      )}
                    </div>
                  </div>
                </section>
              </>
            )}
          </div>
        </div>
      </div>
    </BottomDrawer>
  );
};
