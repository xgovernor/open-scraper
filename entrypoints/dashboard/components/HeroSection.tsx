import React from 'react';
import { useTranslation } from 'react-i18next';
import type {
  FieldDef,
  SelectionPreview,
  SessionState,
  TargetTab
} from '../../../shared/types';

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
  recovery: { reason: 'tab-closed' | 'blocked'; resumeUrl: string; message?: string } | null;
  advancedOpen: boolean;
  onToggleAdvanced: () => void;
  onStartOrResume: () => void;
  onPause: () => void;
  onStop: () => void;
  onTryAnotherTable: () => void;
  onStartPicker: () => void;
  onReopenAndResume: () => void;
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
  recovery,
  advancedOpen,
  onToggleAdvanced,
  onStartOrResume,
  onPause,
  onStop,
  onTryAnotherTable,
  onStartPicker,
  onReopenAndResume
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
                {recovery.reason === 'blocked' ? t('hero.resumeAfterCheck') : t('hero.reopenAndResume')}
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

    </header>
  );
};
