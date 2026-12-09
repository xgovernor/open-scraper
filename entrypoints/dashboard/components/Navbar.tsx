import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ConnectionStatus, TargetTab } from '../../../shared/types';

interface NavbarProps {
  activeTab: TargetTab | null;
  connectionStatus: ConnectionStatus;
  connectionLabel: string;
  settingsOpen: boolean;
  onToggleSettings: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  activeTab,
  connectionStatus,
  connectionLabel,
  settingsOpen,
  onToggleSettings
}) => {
  const { t } = useTranslation();
  const pageUrl = activeTab?.url || t('hero.openHttpPrompt');

  return (
    <nav className="navbar" aria-label={t('app.name')}>
      <div className="navbar-brand">
        <span className="eyebrow">{t('app.name')}</span>
        <span className="navbar-url" title={activeTab?.url ?? ''}>
          {pageUrl}
        </span>
      </div>
      <div className="navbar-actions">
        <div className={`pill pill-${connectionStatus}`}>{connectionLabel}</div>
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
