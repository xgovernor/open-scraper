import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ConnectionStatus, SessionState, TargetTab } from '../../../shared/types';
import { DatasetsMenu } from './DatasetsMenu';

interface NavbarProps {
  activeTab: TargetTab | null;
  connectionStatus: ConnectionStatus;
  connectionLabel: string;
  theme: 'light' | 'dark';
  settingsOpen: boolean;
  savedSessions: SessionState[];
  activeRunningSessionId: string | null;
  onRefreshSavedSessions: () => Promise<void>;
  onDownloadSavedSession: (session: SessionState) => Promise<void>;
  onDeleteSavedSession: (session: SessionState) => Promise<void>;
  onToggleSettings: () => void;
  onToggleTheme: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  activeTab,
  connectionStatus,
  connectionLabel,
  theme,
  settingsOpen,
  savedSessions,
  activeRunningSessionId,
  onRefreshSavedSessions,
  onDownloadSavedSession,
  onDeleteSavedSession,
  onToggleSettings,
  onToggleTheme
}) => {
  const { t } = useTranslation();
  const pageUrl = activeTab?.url || t('hero.openHttpPrompt');

  return (
    <nav className="navbar" aria-label={t('app.name')}>
      <div className="navbar-brand">
        <img
          src="/icon/32.png"
          alt=""
          width={18}
          height={18}
          className="navbar-logo"
          aria-hidden="true"
        />
        <span className="eyebrow">{t('app.name')}</span>
        <span className="navbar-url" title={activeTab?.url ?? ''}>
          {pageUrl}
        </span>
      </div>
      <div className="navbar-actions">
        <div className={`pill pill-${connectionStatus}`}>{connectionLabel}</div>
        <DatasetsMenu
          sessions={savedSessions}
          activeRunningSessionId={activeRunningSessionId}
          onRefresh={onRefreshSavedSessions}
          onDownload={onDownloadSavedSession}
          onDelete={onDeleteSavedSession}
        />
        <button
          type="button"
          className="pill-icon-btn"
          aria-label={theme === 'dark' ? t('hero.themeLightAria') : t('hero.themeDarkAria')}
          title={theme === 'dark' ? t('hero.themeLightAria') : t('hero.themeDarkAria')}
          onClick={onToggleTheme}
        >
          {theme === 'dark' ? (
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2.5M12 19.5V22M4.22 4.22l1.77 1.77M17.01 17.01l1.77 1.77M2 12h2.5M19.5 12H22M4.22 19.78l1.77-1.77M17.01 6.99l1.77-1.77" />
            </svg>
          ) : (
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 12.79A9 9 0 1 1 11.21 3c.2 0 .4 0 .6.02A7 7 0 0 0 21 12.17c0 .21.01.41 0 .62Z" />
            </svg>
          )}
        </button>
        <button
          type="button"
          className="pill-icon-btn"
          aria-label={t('hero.settingsAria')}
          aria-expanded={settingsOpen}
          title={t('hero.settingsAria')}
          onClick={onToggleSettings}
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>
    </nav>
  );
};
