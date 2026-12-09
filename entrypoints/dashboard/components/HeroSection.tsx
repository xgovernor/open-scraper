import React from 'react';
import type {
  ConnectionStatus,
  FieldDef,
  FieldKind,
  SelectionPreview,
  SessionState,
  TargetTab
} from '../../../shared/types';
import { formatDuration, type AdvancedSettings, type UiCrawlMode } from '../hooks/useScraperEngine';

interface HeroSectionProps {
  activeTab: TargetTab | null;
  connectionStatus: ConnectionStatus;
  connectionLabel: string;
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
  settings: AdvancedSettings;
  advancedOpen: boolean;
  settingsOpen: boolean;
  onToggleAdvanced: () => void;
  onToggleSettings: () => void;
  onUpdateSettings: (patch: Partial<AdvancedSettings>) => void;
  onStartOrResume: () => void;
  onPause: () => void;
  onStop: () => void;
  onTryAnotherTable: () => void;
  onStartPicker: () => void;
  onPickNext: () => void;
  onUpdateField: (fieldId: string, patch: Partial<FieldDef>) => void;
  onRemoveField: (fieldId: string) => void;
  onSaveDraft: () => void;
}

export const HeroSection: React.FC<HeroSectionProps> = ({
  activeTab,
  connectionStatus,
  connectionLabel,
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
  settings,
  advancedOpen,
  settingsOpen,
  onToggleAdvanced,
  onToggleSettings,
  onUpdateSettings,
  onStartOrResume,
  onPause,
  onStop,
  onTryAnotherTable,
  onStartPicker,
  onPickNext,
  onUpdateField,
  onRemoveField,
  onSaveDraft
}) => {
  const pageTitle = activeTab?.title || activeTab?.url || 'No active page';
  const pageUrl = activeTab?.url || 'Open an HTTP or HTTPS page in your browser to begin.';

  return (
    <header className="hero">
      <div className="hero-top">
        <div className="hero-brand">
          <span className="eyebrow">OpenScrape</span>
          <span className="hero-url" title={activeTab?.url ?? ''}>
            {pageUrl}
          </span>
        </div>
        <div className="hero-top-actions">
          <div className={`pill pill-${connectionStatus}`}>{connectionLabel}</div>
          <button
            type="button"
            className="pill-icon-btn"
            aria-label="Extension settings"
            aria-expanded={settingsOpen}
            title="Extension settings"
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
      </div>

      <h1 className="hero-title" title={activeTab ? pageTitle : ''}>
        {pageTitle}
      </h1>

      <div className="hero-controls">
        <div className="control-group">
          {!isRunning ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={!currentPreview}
              onClick={onStartOrResume}
            >
              {isPaused ? '▶ Resume' : '▶ Start scraping'}
            </button>
          ) : (
            <>
              <button type="button" className="btn" onClick={onPause}>
                ⏸ Pause
              </button>
              <button type="button" className="btn" onClick={onStop}>
                ⏹ Stop
              </button>
            </>
          )}
        </div>

        <div className="control-group">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={isRunning || detectedCount <= 1}
            onClick={onTryAnotherTable}
          >
            {detectedCount > 1 ? `Try another table (${candidateIndex + 1}/${detectedCount})` : 'Try another table'}
          </button>
          <button type="button" className="btn" disabled={isRunning} onClick={onStartPicker}>
            Pick element
          </button>
          <button type="button" className="btn" disabled={isRunning} onClick={onPickNext}>
            Locate "Next"
          </button>
        </div>

        <button
          id="advanced-toggle-btn"
          type="button"
          className="btn btn-ghost"
          aria-expanded={advancedOpen}
          onClick={onToggleAdvanced}
        >
          ⚙ Advanced options
        </button>
      </div>

      <div className="hero-meta">
        <div className="stats-inline">
          <span>
            Pages: <strong>{activeSession?.totals.pagesVisited ?? 0}</strong>
          </span>
          <span>
            Rows saved: <strong>{activeSession?.totals.rowsSaved ?? 0}</strong>
          </span>
          <span>
            Extracted: <strong>{activeSession?.totals.rowsExtracted ?? 0}</strong>
          </span>
          <span>
            Duplicates: <strong>{activeSession?.totals.duplicates ?? 0}</strong>
          </span>
          <span>
            Time: <strong>{formatDuration(elapsedSeconds)}</strong>
          </span>
        </div>
        <p className="hero-message" title={runMessage}>
          {runMessage}
        </p>
      </div>

      {advancedOpen && (
        <div className="advanced-drawer">
          <div className="form-grid">
            <label>
              Mode
              <select
                className="select"
                value={settings.mode}
                onChange={(e) => onUpdateSettings({ mode: e.target.value as UiCrawlMode })}
              >
                <option value="single-page">Current page</option>
                <option value="url-range">URL range</option>
                <option value="next-button">Next button</option>
                <option value="infinite-scroll">Infinite scroll</option>
              </select>
            </label>

            <label>
              Session name
              <input
                className="input"
                value={settings.sessionName}
                onChange={(e) => onUpdateSettings({ sessionName: e.target.value })}
              />
            </label>

            {settings.mode === 'url-range' && (
              <label>
                URL template
                <input
                  className="input"
                  placeholder="https://example.com/page/{1..10}"
                  value={settings.urlTemplate}
                  onChange={(e) => onUpdateSettings({ urlTemplate: e.target.value })}
                />
              </label>
            )}

            {settings.mode === 'next-button' && (
              <label>
                Next selector
                <input
                  className="input input-mono"
                  placeholder="a.next, button[rel=next]"
                  value={settings.nextSelector}
                  onChange={(e) => onUpdateSettings({ nextSelector: e.target.value })}
                />
              </label>
            )}

            <label>
              Min delay (ms)
              <input
                className="input"
                type="number"
                min={0}
                value={settings.delayMs}
                onChange={(e) => onUpdateSettings({ delayMs: Number(e.target.value || 0) })}
              />
            </label>

            <label>
              Jitter (ms)
              <input
                className="input"
                type="number"
                min={0}
                value={settings.jitterMs}
                onChange={(e) => onUpdateSettings({ jitterMs: Number(e.target.value || 0) })}
              />
            </label>

            <label>
              Timeout (ms)
              <input
                className="input"
                type="number"
                min={1000}
                value={settings.timeoutMs}
                onChange={(e) => onUpdateSettings({ timeoutMs: Number(e.target.value || 15000) })}
              />
            </label>

            <label>
              Max retries
              <input
                className="input"
                type="number"
                min={0}
                value={settings.maxRetries}
                onChange={(e) => onUpdateSettings({ maxRetries: Number(e.target.value || 0) })}
              />
            </label>

            <label>
              Max pages / scrolls
              <input
                className="input"
                type="number"
                min={1}
                value={settings.maxPages}
                onChange={(e) => onUpdateSettings({ maxPages: Number(e.target.value || 1) })}
              />
            </label>

            <label>
              Dedupe key
              <select
                className="select"
                value={settings.dedupeKeyFieldId}
                onChange={(e) => onUpdateSettings({ dedupeKeyFieldId: e.target.value })}
              >
                <option value="">None</option>
                {draftFields.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name || f.id}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <details className="details">
            <summary>Column selectors &amp; draft ({currentPreview?.itemSelector || '-'})</summary>
            <div className="details-body">
              <div className="fields-table-wrap">
                <table className="fields-table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Kind</th>
                      <th>Selector</th>
                      <th>Attribute</th>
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
                            <option value="text">Text</option>
                            <option value="link">Link</option>
                            <option value="image">Image</option>
                            <option value="attribute">Attribute</option>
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
                            placeholder={field.kind === 'attribute' ? 'e.g. alt, title' : ''}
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
                            title="Remove column"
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
                  Save draft
                </button>
                {draftStatus && <span className="muted small">{draftStatus}</span>}
                <span className="muted small">
                  Last checkpoint: {activeSession?.lastCheckpointAt ?? '-'}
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
