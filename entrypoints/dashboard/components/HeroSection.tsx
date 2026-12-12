import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FrameInfo } from '../../../shared/protocol';
import type { SiteAccessState } from '../../../shared/permissions';
import type {
  CapturedApiEndpoint,
  FieldDef,
  SelectionPreview,
  SessionDraft,
  SessionState,
  TargetTab
} from '../../../shared/types';
import { ApiCapturePopover } from './ApiCapturePopover';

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
  scrapeMode: 'list' | 'details';
  detailReady: boolean;
  isSamplingDetails: boolean;
  detailSamplingProgress: { current: number; total: number } | null;
  onScrapeModeChange: (mode: 'list' | 'details') => void;
  onSampleDetails: () => void;
  onToggleAdvanced: () => void;
  onStartOrResume: () => void;
  onPause: () => void;
  onStop: () => void;
  onTryAnotherTable: () => void;
  onStartPicker: () => void;
  onReopenAndResume: () => void;
  siteAccess: SiteAccessState;
  onGrantSiteAccess: () => void;
  ungrantedFrames: FrameInfo[];
  selectedFrameId: number;
  onScanEmbeddedFrame: (frame: FrameInfo) => void;
  onResetToMainFrame: () => void;
  savedDraft: SessionDraft | null;
  onRestoreSavedDraft: () => void;
  onDismissSavedDraft: () => void;
  apiCaptureEnabled: boolean;
  capturedApis: CapturedApiEndpoint[];
  onToggleApiCapture: () => void;
  onSelectCapturedApi: (endpoint: CapturedApiEndpoint) => void;
  onClearCapturedApis: () => void;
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
  scrapeMode,
  detailReady,
  isSamplingDetails,
  detailSamplingProgress,
  onScrapeModeChange,
  onSampleDetails,
  onToggleAdvanced,
  onStartOrResume,
  onPause,
  onStop,
  onTryAnotherTable,
  onStartPicker,
  onReopenAndResume,
  siteAccess,
  onGrantSiteAccess,
  ungrantedFrames,
  selectedFrameId,
  onScanEmbeddedFrame,
  onResetToMainFrame,
  savedDraft,
  onRestoreSavedDraft,
  onDismissSavedDraft,
  apiCaptureEnabled,
  capturedApis,
  onToggleApiCapture,
  onSelectCapturedApi,
  onClearCapturedApis
}) => {
  const { t } = useTranslation();
  const [heroApiOpen, setHeroApiOpen] = useState(false);
  const [heroApiAnchorEl, setHeroApiAnchorEl] = useState<HTMLButtonElement | null>(null);
  const pageTitle = activeTab?.title || activeTab?.url || t('hero.noActivePage');

  const formatElapsed = (seconds: number): string => {
    const s = Math.max(0, seconds);
    if (s < 60) return t('hero.durationSeconds', { seconds: s });
    const mins = Math.floor(s / 60);
    return t('hero.durationMinutesSeconds', { minutes: mins, seconds: s % 60 });
  };

  const detailsSetupNeeded = scrapeMode === 'details' && !detailReady && !isPaused && !isRunning;
  const primaryActionLabel = isRunning
    ? t('hero.pauseAria')
    : isPaused
      ? t('hero.resumeAria')
      : detailsSetupNeeded
        ? (isSamplingDetails ? t('hero.samplingDetailPages') : t('hero.generateDetailColumns'))
        : t('hero.startAria');

  return (
    <header className="hero">
      <div className="hero-player-deck">
        <div className="scrape-mode-switch" role="group" aria-label={t('hero.listMode')}>
          <span className={`scrape-mode-label${scrapeMode === 'list' ? ' is-active' : ''}`}>{t('hero.listMode')}</span>
          <button
            type="button"
            role="switch"
            aria-checked={scrapeMode === 'details'}
            aria-label={t('hero.detailsMode')}
            className={`mode-switch-btn${scrapeMode === 'details' ? ' is-on' : ''}`}
            disabled={isRunning}
            onClick={() => onScrapeModeChange(scrapeMode === 'list' ? 'details' : 'list')}
          >
            <span className="mode-switch-thumb" />
          </button>
          <span className={`scrape-mode-label${scrapeMode === 'details' ? ' is-active' : ''}`}>{t('hero.detailsMode')}</span>
        </div>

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
            <div className={`play-ring${isRunning ? ' is-running' : isPaused ? ' is-paused' : detailsSetupNeeded ? ' is-setup' : ''}`}>
              <button
                type="button"
                className="play-disc-btn"
                disabled={isSamplingDetails || (!isRunning && !currentPreview)}
                aria-label={primaryActionLabel}
                title={primaryActionLabel}
                onClick={isRunning ? onPause : detailsSetupNeeded ? onSampleDetails : onStartOrResume}
              >
                {isSamplingDetails ? (
                  <svg className="spin-icon" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <circle cx="12" cy="12" r="9" opacity="0.25" />
                    <path d="M21 12a9 9 0 0 0-9-9" />
                  </svg>
                ) : isRunning ? (
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <rect x="6" y="5" width="4" height="14" rx="1.2" />
                    <rect x="14" y="5" width="4" height="14" rx="1.2" />
                  </svg>
                ) : detailsSetupNeeded ? (
                  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M5 12h14" />
                    <path d="m12 5 7 7-7 7" />
                  </svg>
                ) : (
                  <svg
                    width="26"
                    height="26"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    className="ms-0.5"
                    aria-hidden="true"
                  >
                    <path d="M7.5 5.25a1 1 0 0 1 1.52-.85l10.25 6.75a1 1 0 0 1 0 1.7L9.02 19.6a1 1 0 0 1-1.52-.85V5.25Z" />
                  </svg>
                )}
              </button>
            </div>
            {detailsSetupNeeded && detailSamplingProgress && (
              <span className="sampling-progress">{detailSamplingProgress.current}/{detailSamplingProgress.total}</span>
            )}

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
          {!recovery && siteAccess.needsGrant && activeTab && !isRunning && (
            <div className="hero-recovery-actions" role="status">
              <button
                type="button"
                className="btn btn-sm btn-primary hero-permission-btn"
                onClick={onGrantSiteAccess}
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
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                </svg>
                <span>
                  {siteAccess.hostname
                    ? t('hero.grantSiteAccess', { host: siteAccess.hostname })
                    : t('hero.grantSiteAccessGeneric')}
                </span>
              </button>
            </div>
          )}
          {!recovery && !siteAccess.needsGrant && activeTab && !isRunning && (ungrantedFrames.length > 0 || selectedFrameId > 0) && (
            <div className="hero-recovery-actions">
              {ungrantedFrames.map((frame) => (
                <button
                  key={frame.frameId}
                  type="button"
                  className="btn btn-sm btn-secondary hero-permission-btn"
                  onClick={() => onScanEmbeddedFrame(frame)}
                >
                  {t('hero.scanEmbeddedFrame', { host: frame.hostname || 'iframe' })}
                </button>
              ))}
              {selectedFrameId > 0 && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={onResetToMainFrame}
                >
                  {t('hero.scanMainPage')}
                </button>
              )}
            </div>
          )}
          {(!currentPreview || draftFields.length === 0) && activeTab && !siteAccess.needsGrant && (
            <div className="hero-empty-cta flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                disabled={isRunning}
                onClick={onStartPicker}
              >
                {t('hero.pickElement')}
              </button>
              <button
                ref={setHeroApiAnchorEl}
                type="button"
                className={`btn btn-sm tabular-nums ${apiCaptureEnabled ? 'btn-primary' : 'btn-ghost'}`}
                disabled={isRunning}
                onClick={() => setHeroApiOpen((prev) => !prev)}
              >
                {capturedApis.length > 0
                  ? t('grid.apiCapture.buttonCount', { count: capturedApis.length })
                  : apiCaptureEnabled
                    ? t('grid.apiCapture.buttonLive')
                    : t('grid.apiCapture.button')}
              </button>
              <ApiCapturePopover
                open={heroApiOpen}
                anchorEl={heroApiAnchorEl}
                enabled={apiCaptureEnabled}
                endpoints={capturedApis}
                isRunning={isRunning}
                onToggleCapture={onToggleApiCapture}
                onSelectEndpoint={onSelectCapturedApi}
                onClear={onClearCapturedApis}
                onClose={() => setHeroApiOpen(false)}
              />
            </div>
          )}
          {savedDraft && !isRunning && (
            <div className="hero-recovery-actions flex flex-wrap items-center justify-center gap-2" role="status">
              <span className="muted text-xs">
                {t('hero.savedDraftAvailable', { title: savedDraft.pageTitle || savedDraft.sourceUrl })}
              </span>
              <button type="button" className="btn btn-sm btn-secondary" onClick={onRestoreSavedDraft}>
                {t('hero.restoreDraft')}
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={onDismissSavedDraft}>
                {t('hero.dismissDraft')}
              </button>
            </div>
          )}
        </div>
      </div>

    </header>
  );
};
