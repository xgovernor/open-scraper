import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import type { BuiltInAiAvailability } from '../../../core/built-in-ai';
import { SUPPORTED_LANGUAGES } from '../../../shared/i18n';
import type {
  CsvDelimiter,
  ExtensionSettings,
  LanguageSetting,
  ScrapeLogEntry,
  SessionState,
  ThemeSetting
} from '../../../shared/types';
import { clearSessionLogs, getAllSessions, getSessionLogs } from '../../../storage/db';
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

function renderNavIcon(tabId: SettingsTabId): React.ReactNode {
  switch (tabId) {
    case 'general':
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <line x1="4" y1="6" x2="20" y2="6" />
          <circle cx="9" cy="6" r="2" fill="currentColor" />
          <line x1="4" y1="12" x2="20" y2="12" />
          <circle cx="15" cy="12" r="2" fill="currentColor" />
          <line x1="4" y1="18" x2="20" y2="18" />
          <circle cx="11" cy="18" r="2" fill="currentColor" />
        </svg>
      );
    case 'appearance':
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
        </svg>
      );
    case 'scraping':
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
        </svg>
      );
    case 'ai':
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="7" y="7" width="10" height="10" rx="2" />
          <path d="M9 1v3M15 1v3M9 20v3M15 20v3M1 9h3M1 15h3M20 9h3M20 15h3" />
        </svg>
      );
    case 'export':
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="7 10 12 15 17 10" />
          <line x1="12" y1="15" x2="12" y2="3" />
        </svg>
      );
    case 'logs':
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="4 17 10 11 4 5" />
          <line x1="12" y1="19" x2="20" y2="19" />
        </svg>
      );
    case 'data':
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <ellipse cx="12" cy="5" rx="8" ry="3" />
          <path d="M4 5v6c0 1.66 3.58 3 8 3s8-1.34 8-3V5" />
          <path d="M4 11v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6" />
        </svg>
      );
  }
}

function formatLogTime(ts: string): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return ts;
  return date.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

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

  // Logs tab state
  const [logSessions, setLogSessions] = useState<SessionState[]>([]);
  const [selectedLogSessionId, setSelectedLogSessionId] = useState<string>('');
  const [logEntries, setLogEntries] = useState<ScrapeLogEntry[]>([]);
  const [logLevelFilter, setLogLevelFilter] = useState<LogLevelFilter>('all');
  const [loadingLogs, setLoadingLogs] = useState(false);

  useEffect(() => {
    if (!open) {
      setConfirmClear(false);
      setLogsStatus(null);
    }
  }, [open]);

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

  return (
    <BottomDrawer
      open={open}
      title={t('settings.title')}
      ariaLabel={t('settings.title')}
      onClose={onClose}
      initialHeightVh={82}
      minHeightPx={380}
      bodyClassName="settings-drawer-body"
      headerActions={
        <button type="button" className="btn btn-sm btn-secondary" onClick={onReset}>
          {t('settings.resetDefaults')}
        </button>
      }
    >
      <div className="settings-sidebar-layout">
        <nav
          className="settings-sidebar"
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
                className={`settings-nav-item${isActive ? ' is-active' : ''}`}
                onClick={() => setActiveTab(tabId)}
                onKeyDown={(e) => handleTabKeyDown(e, index)}
              >
                <span className="settings-nav-icon">{renderNavIcon(tabId)}</span>
                <span className="settings-nav-label">{t(`settings.tabs.${tabId}`)}</span>
                {tabId === 'logs' && typeof storageSummary.logs === 'number' && storageSummary.logs > 0 && (
                  <span className="settings-nav-count tabular-nums">{storageSummary.logs}</span>
                )}
              </button>
            );
          })}
        </nav>

        <div
          id={`settings-panel-${activeTab}`}
          role="tabpanel"
          aria-labelledby={`settings-tab-${activeTab}`}
          className="settings-content"
        >
          <header className="settings-panel-header">
            <h3 className="settings-panel-title">{t(`settings.tabs.${activeTab}`)}</h3>
            <p className="settings-panel-desc">{t(`settings.tabDescriptions.${activeTab}`)}</p>
          </header>

          {activeTab === 'general' && (
            <div className="settings-stack">
              <section className="settings-group">
                <h4>{t('settings.inspectionGroup')}</h4>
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

          {activeTab === 'appearance' && (
            <div className="settings-stack">
              <section className="settings-group">
                <h4>{t('settings.themeGroup')}</h4>
                <div className="theme-choice-grid" role="radiogroup" aria-label={t('settings.themeGroup')}>
                  {(['light', 'dark'] as const).map((mode) => {
                    const selected = currentTheme === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className={`theme-choice-card${selected ? ' is-selected' : ''}`}
                        onClick={() => onUpdate({ theme: mode })}
                      >
                        <div className={`theme-preview theme-preview-${mode}`} aria-hidden="true">
                          <span className="theme-preview-bar" />
                          <span className="theme-preview-rows">
                            <span />
                            <span />
                          </span>
                        </div>
                        <div className="theme-choice-meta">
                          <span className="theme-choice-title">
                            {mode === 'light' ? t('settings.themeLight') : t('settings.themeDark')}
                          </span>
                          <span className="muted small">
                            {mode === 'light' ? t('settings.themeLightHint') : t('settings.themeDarkHint')}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="settings-group">
                <h4>{t('settings.languageGroup')}</h4>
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
            </div>
          )}

          {activeTab === 'scraping' && (
            <div className="settings-stack">
              <section className="settings-group">
                <h4>{t('settings.crawlGroup')}</h4>
                <div className="setting-row-3">
                  <label className="setting-field">
                    <span>{t('settings.defaultDelay')}</span>
                    <input
                      className="input tabular-nums"
                      type="number"
                      min={0}
                      value={settings.defaultDelayMs}
                      onChange={(e) => onUpdate({ defaultDelayMs: Math.max(0, Number(e.target.value || 0)) })}
                    />
                  </label>
                  <label className="setting-field">
                    <span>{t('settings.defaultJitter')}</span>
                    <input
                      className="input tabular-nums"
                      type="number"
                      min={0}
                      value={settings.defaultJitterMs}
                      onChange={(e) => onUpdate({ defaultJitterMs: Math.max(0, Number(e.target.value || 0)) })}
                    />
                  </label>
                  <label className="setting-field">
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
                  <label className="setting-field">
                    <span>{t('settings.defaultMaxRetries')}</span>
                    <input
                      className="input tabular-nums"
                      type="number"
                      min={0}
                      value={settings.defaultMaxRetries}
                      onChange={(e) => onUpdate({ defaultMaxRetries: Math.max(0, Number(e.target.value || 0)) })}
                    />
                  </label>
                  <label className="setting-field">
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
            </div>
          )}

          {activeTab === 'ai' && (
            <div className="settings-stack">
              <section className="settings-group">
                <h4>{t('settings.aiGroup')}</h4>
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
                <p className="muted small settings-note">{t('settings.aiPrivacyHint')}</p>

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
            <div className="settings-stack">
              <section className="settings-group">
                <h4>{t('settings.exportGroup')}</h4>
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

          {activeTab === 'logs' && (
            <div className="settings-stack">
              <section className="settings-group">
                <h4>{t('settings.loggingGroup')}</h4>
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
                      className="btn btn-sm btn-ghost"
                      disabled={isRunning}
                      onClick={() => void handleClearSelectedLogs()}
                    >
                      {t('settings.clearSessionLogs')}
                    </button>
                  )}
                  {logsStatus && <span className="muted small">{logsStatus}</span>}
                </div>
              </section>

              <section className="settings-group">
                <div className="logs-viewer-toolbar">
                  <h4>{t('settings.recentLogsGroup')}</h4>
                  <div className="logs-viewer-controls">
                    {logSessions.length > 0 && (
                      <select
                        className="select logs-session-select"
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

                    <div className="logs-level-filters" role="group" aria-label={t('settings.logLevelLabel')}>
                      {(['all', 'info', 'warn', 'error'] as const).map((level) => (
                        <button
                          key={level}
                          type="button"
                          className={`logs-level-btn${logLevelFilter === level ? ' is-active' : ''}`}
                          onClick={() => setLogLevelFilter(level)}
                        >
                          {t(`settings.logLevels.${level}`)}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {loadingLogs ? (
                  <p className="muted small settings-note">{t('settings.logsLoading')}</p>
                ) : filteredLogs.length === 0 ? (
                  <p className="muted small settings-note">{t('settings.logsEmpty')}</p>
                ) : (
                  <div className="logs-list-wrap" role="log" aria-live="polite">
                    <ul className="logs-list">
                      {filteredLogs.map((entry) => (
                        <li key={entry.id} className={`log-entry-row log-level-${entry.level}`}>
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
              </section>
            </div>
          )}

          {activeTab === 'data' && (
            <div className="settings-stack">
              <section className="settings-group">
                <h4>{t('settings.storageGroup')}</h4>
                <p className="muted small settings-note">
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
                  <p className="muted small settings-note tabular-nums">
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

              <section className="settings-group">
                <h4>{t('settings.siteAccessGroup')}</h4>
                <p className="muted small settings-note">{t('settings.siteAccessHint')}</p>
                {grantedOrigins.length === 0 ? (
                  <p className="muted small settings-note">{t('settings.siteAccessEmpty')}</p>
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
