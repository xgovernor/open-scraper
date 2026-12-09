import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { SUPPORTED_LANGUAGES } from '../../../shared/i18n';
import type { CsvDelimiter, ExtensionSettings, LanguageSetting } from '../../../shared/types';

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
  const { t } = useTranslation();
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
        aria-label={t('settings.dialogAria')}
      >
        <div
          className="settings-resize-handle"
          role="separator"
          aria-orientation="horizontal"
          title={t('settings.resizeHandle')}
          onPointerDown={handleResizeStart}
          onDoubleClick={() => setDrawerHeight(null)}
        >
          <span className="sheet-resize-grip" />
        </div>

        <div className="settings-header">
          <div className="settings-header-spacer" aria-hidden="true" />
          <h2>{t('settings.title')}</h2>
          <div className="settings-header-actions">
            <button type="button" className="btn btn-sm btn-secondary" onClick={onReset}>
              {t('settings.resetDefaults')}
            </button>
            <button type="button" className="btn btn-sm btn-ghost" aria-label={t('settings.close')} onClick={onClose}>
              ✕
            </button>
          </div>
        </div>

        <div className="settings-body">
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

            <section className="settings-group">
              <h3>{t('settings.inspectionGroup')}</h3>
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
              <label className="setting-field">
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

            <section className="settings-group">
              <h3>{t('settings.crawlGroup')}</h3>
              <div className="setting-row-2">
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
                    onChange={(e) => onUpdate({ defaultTimeoutMs: Math.max(1000, Number(e.target.value || 15000)) })}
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
              </div>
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

            <section className="settings-group">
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
          </div>
        </div>
      </aside>
    </div>
  );
};
