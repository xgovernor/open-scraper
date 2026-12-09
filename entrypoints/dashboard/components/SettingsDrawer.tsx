import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { CsvDelimiter, ExtensionSettings } from '../../../shared/types';

interface SettingsDrawerProps {
  open: boolean;
  settings: ExtensionSettings;
  incognitoAllowed: boolean;
  storageSummary: { sessions: number; rows: number };
  isRunning: boolean;
  onClose: () => void;
  onUpdate: (patch: Partial<ExtensionSettings>) => void;
  onReset: () => void;
  onClearHistory: () => Promise<void>;
  onOpenExtensionSettings: () => void;
}

const CLOSE_ANIMATION_MS = 180;

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  open,
  settings,
  incognitoAllowed,
  storageSummary,
  isRunning,
  onClose,
  onUpdate,
  onReset,
  onClearHistory,
  onOpenExtensionSettings
}) => {
  const [rendered, setRendered] = useState(open);
  const [closing, setClosing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [drawerHeight, setDrawerHeight] = useState<number | null>(null);
  const [isResizing, setIsResizing] = useState(false);

  const drawerRef = useRef<HTMLElement | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = undefined;
    }

    if (open) {
      setRendered(true);
      setClosing(false);
    } else if (rendered) {
      setClosing(true);
      setConfirmClear(false);
      closeTimerRef.current = setTimeout(() => {
        setRendered(false);
        setClosing(false);
        closeTimerRef.current = undefined;
      }, CLOSE_ANIMATION_MS);
    }
  }, [open, rendered]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
      dragCleanupRef.current?.();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const handleResizeStart = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !drawerRef.current) return;
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = drawerRef.current.getBoundingClientRect().height;
    setIsResizing(true);

    const onMove = (moveEvent: PointerEvent) => {
      const minH = 240;
      const maxH = Math.max(320, Math.round(window.innerHeight * 0.92));
      const next = Math.round(Math.max(minH, Math.min(maxH, startHeight + (startY - moveEvent.clientY))));
      setDrawerHeight(next);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      dragCleanupRef.current = null;
      setIsResizing(false);
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  }, []);

  if (!rendered) return null;

  return (
    <div
      className={`settings-backdrop${closing ? ' is-closing' : ''}`}
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        ref={drawerRef}
        className={`settings-drawer${closing ? ' is-closing' : ''}${isResizing ? ' is-resizing' : ''}`}
        style={drawerHeight !== null ? { height: `${drawerHeight}px`, maxHeight: '92vh' } : undefined}
        role="dialog"
        aria-modal="true"
        aria-label="Extension settings"
      >
        <div
          className="settings-resize-handle"
          role="separator"
          aria-orientation="horizontal"
          title="Drag to resize settings panel (double-click to reset)"
          onPointerDown={handleResizeStart}
          onDoubleClick={() => setDrawerHeight(null)}
        >
          <span className="sheet-resize-grip" />
        </div>

        <div className="settings-header">
          <h2>Extension Settings</h2>
          <div className="settings-header-actions">
            <button type="button" className="btn btn-sm btn-secondary" onClick={onReset}>
              Reset defaults
            </button>
            <button type="button" className="btn btn-sm btn-ghost" aria-label="Close settings" onClick={onClose}>
              ✕
            </button>
          </div>
        </div>

        <div className="settings-body">
          <div className="settings-grid">
            <section className="settings-group">
              <h3>Inspection &amp; Selection</h3>
              <label className="setting-check">
                <input
                  type="checkbox"
                  checked={settings.autoInspectOnOpen}
                  onChange={(e) => onUpdate({ autoInspectOnOpen: e.target.checked })}
                />
                <span>Auto-inspect active page on open</span>
              </label>
              <label className="setting-check">
                <input
                  type="checkbox"
                  checked={settings.highlightOnInspect}
                  onChange={(e) => onUpdate({ highlightOnInspect: e.target.checked })}
                />
                <span>Highlight detected items on page</span>
              </label>
              <label className="setting-check">
                <input
                  type="checkbox"
                  checked={settings.autoDetectNext}
                  onChange={(e) => onUpdate({ autoDetectNext: e.target.checked })}
                />
                <span>Auto-detect &quot;Next&quot; button during inspection</span>
              </label>
              <label className="setting-field">
                <span>Preview row limit</span>
                <select
                  className="select"
                  value={settings.maxPreviewRows}
                  onChange={(e) => onUpdate({ maxPreviewRows: Number(e.target.value) })}
                >
                  <option value={25}>25 rows</option>
                  <option value={50}>50 rows</option>
                  <option value={100}>100 rows</option>
                  <option value={250}>250 rows</option>
                </select>
              </label>
            </section>

            <section className="settings-group">
              <h3>Default Crawl &amp; Safety</h3>
              <div className="setting-row-2">
                <label className="setting-field">
                  <span>Default delay (ms)</span>
                  <input
                    className="input"
                    type="number"
                    min={0}
                    value={settings.defaultDelayMs}
                    onChange={(e) => onUpdate({ defaultDelayMs: Math.max(0, Number(e.target.value || 0)) })}
                  />
                </label>
                <label className="setting-field">
                  <span>Default jitter (ms)</span>
                  <input
                    className="input"
                    type="number"
                    min={0}
                    value={settings.defaultJitterMs}
                    onChange={(e) => onUpdate({ defaultJitterMs: Math.max(0, Number(e.target.value || 0)) })}
                  />
                </label>
                <label className="setting-field">
                  <span>Default timeout (ms)</span>
                  <input
                    className="input"
                    type="number"
                    min={1000}
                    value={settings.defaultTimeoutMs}
                    onChange={(e) => onUpdate({ defaultTimeoutMs: Math.max(1000, Number(e.target.value || 15000)) })}
                  />
                </label>
                <label className="setting-field">
                  <span>Default max retries</span>
                  <input
                    className="input"
                    type="number"
                    min={0}
                    value={settings.defaultMaxRetries}
                    onChange={(e) => onUpdate({ defaultMaxRetries: Math.max(0, Number(e.target.value || 0)) })}
                  />
                </label>
              </div>
              <label className="setting-check">
                <input
                  type="checkbox"
                  checked={settings.stopOnBlock}
                  onChange={(e) => onUpdate({ stopOnBlock: e.target.checked })}
                />
                <span>Stop on CAPTCHA, access block, or login wall</span>
              </label>
              <label className="setting-check">
                <input
                  type="checkbox"
                  checked={settings.sandboxIncognito}
                  onChange={(e) => onUpdate({ sandboxIncognito: e.target.checked })}
                />
                <span>Scrape in incognito window (isolated session, no cookies)</span>
              </label>
              <div className="setting-hint-row">
                <span className={`pill ${incognitoAllowed ? 'pill-connected' : 'pill-connecting'}`}>
                  {incognitoAllowed ? 'Incognito access: Allowed' : 'Incognito access: Disabled'}
                </span>
                {!incognitoAllowed && (
                  <button type="button" className="btn btn-sm btn-ghost" onClick={onOpenExtensionSettings}>
                    Configure in chrome://extensions
                  </button>
                )}
              </div>
            </section>

            <section className="settings-group">
              <h3>Export &amp; Formatting</h3>
              <div className="setting-row-2">
                <label className="setting-field">
                  <span>CSV delimiter</span>
                  <select
                    className="select"
                    value={settings.csvDelimiter}
                    onChange={(e) => onUpdate({ csvDelimiter: e.target.value as CsvDelimiter })}
                  >
                    <option value=",">Comma (,)</option>
                    <option value=";">Semicolon (;)</option>
                    <option value={'\t'}>Tab (\t)</option>
                  </select>
                </label>
                <label className="setting-field">
                  <span>Empty cell placeholder</span>
                  <input
                    className="input"
                    placeholder="Empty"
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
                <span>Include UTF-8 BOM in CSV (for Excel)</span>
              </label>
              <label className="setting-check">
                <input
                  type="checkbox"
                  checked={settings.includeSourceUrl}
                  onChange={(e) => onUpdate({ includeSourceUrl: e.target.checked })}
                />
                <span>Include sourceUrl column</span>
              </label>
            </section>

            <section className="settings-group">
              <h3>Local Storage</h3>
              <p className="muted small" style={{ margin: 0 }}>
                Stored locally: <strong>{storageSummary.sessions}</strong>{' '}
                {storageSummary.sessions === 1 ? 'session' : 'sessions'},{' '}
                <strong>{storageSummary.rows}</strong> {storageSummary.rows === 1 ? 'row' : 'rows'}.
              </p>
              <div className="row-actions">
                {!confirmClear ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-secondary"
                    disabled={isRunning || (storageSummary.sessions === 0 && storageSummary.rows === 0)}
                    onClick={() => setConfirmClear(true)}
                  >
                    Clear scrape history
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
                      Confirm clear
                    </button>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => setConfirmClear(false)}>
                      Cancel
                    </button>
                  </>
                )}
              </div>
            </section>
          </div>
        </div>
      </aside>
    </div>
  );
};
