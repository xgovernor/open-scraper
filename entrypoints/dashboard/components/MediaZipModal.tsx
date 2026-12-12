import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FieldDef } from '../../../shared/types';
import type { ExportRunOptions, MediaZipExportOptions } from '../engine/exporters';

interface MediaZipModalProps {
  open: boolean;
  fields: FieldDef[];
  runOpts?: ExportRunOptions;
  onExportMediaZip: (opts: MediaZipExportOptions) => Promise<{ downloaded: number; failed: number; total: number }>;
  onClose: () => void;
}

export const MediaZipModal: React.FC<MediaZipModalProps> = ({
  open,
  fields,
  runOpts,
  onExportMediaZip,
  onClose
}) => {
  const { t } = useTranslation();
  const visibleFields = useMemo(() => fields.filter((f) => !f.hidden), [fields]);
  const defaultMediaField = useMemo(
    () =>
      visibleFields.find((f) => f.kind === 'image')?.id ||
      visibleFields.find((f) => /img|image|photo|thumb|avatar|media|url|link/i.test(f.name))?.id ||
      visibleFields[0]?.id ||
      '',
    [visibleFields]
  );

  const [fieldId, setFieldId] = useState(defaultMediaField);
  const [filenameFieldId, setFilenameFieldId] = useState('');
  const [maxFiles, setMaxFiles] = useState(250);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ completed: number; total: number; failed: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (open) {
      setFieldId((prev) => (visibleFields.some((f) => f.id === prev) ? prev : defaultMediaField));
      setError(null);
      setProgress(null);
    } else {
      abortRef.current?.abort();
      abortRef.current = null;
      setRunning(false);
    }
  }, [defaultMediaField, open, visibleFields]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !running) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, open, running]);

  if (!open) return null;

  const handleStart = async () => {
    if (!fieldId || running) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setError(null);
    setProgress({ completed: 0, total: 0, failed: 0 });
    try {
      const result = await onExportMediaZip({
        fieldId,
        filenameFieldId: filenameFieldId || undefined,
        maxFiles,
        runOpts,
        signal: controller.signal,
        onProgress: (completed, total, failed) => setProgress({ completed, total, failed })
      });
      if (!controller.signal.aborted && result.downloaded > 0) {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      abortRef.current = null;
      setRunning(false);
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  return (
    <div
      className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('exportModals.mediaZip.title')}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !running) onClose();
      }}
    >
      <div className="w-full max-w-[440px] rounded-xl border border-[var(--border)] bg-[var(--panel)] p-4 text-[var(--text)]">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="m-0 text-sm font-semibold">{t('exportModals.mediaZip.title')}</h2>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={running}
            aria-label={t('settings.cancel')}
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <div className="flex flex-col gap-3">
          <label className="v-field">
            <span>{t('exportModals.mediaZip.urlColumn')}</span>
            <select
              className="select"
              disabled={running}
              value={fieldId}
              onChange={(e) => setFieldId(e.target.value)}
            >
              {visibleFields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name || f.id}
                </option>
              ))}
            </select>
          </label>

          <label className="v-field">
            <span>{t('exportModals.mediaZip.filenameColumn')}</span>
            <select
              className="select"
              disabled={running}
              value={filenameFieldId}
              onChange={(e) => setFilenameFieldId(e.target.value)}
            >
              <option value="">{t('exportModals.mediaZip.filenameAuto')}</option>
              {visibleFields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name || f.id}
                </option>
              ))}
            </select>
          </label>

          <label className="v-field">
            <span>{t('exportModals.mediaZip.maxFiles')}</span>
            <input
              type="number"
              min={1}
              max={2000}
              disabled={running}
              className="input tabular-nums"
              value={maxFiles}
              onChange={(e) => setMaxFiles(Math.max(1, Math.min(2000, Number(e.target.value) || 250)))}
            />
          </label>

          {progress && progress.total > 0 && (
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-xs text-[var(--muted)] tabular-nums">
                <span>
                  {t('exportModals.mediaZip.progress', {
                    done: progress.completed,
                    total: progress.total
                  })}
                </span>
                {progress.failed > 0 && (
                  <span>{t('exportModals.mediaZip.failedCount', { count: progress.failed })}</span>
                )}
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded bg-[var(--panel-muted)]">
                <div
                  className="h-full bg-[var(--accent)] transition-all"
                  style={{ width: `${Math.round((progress.completed / progress.total) * 100)}%` }}
                />
              </div>
            </div>
          )}

          {error && <p className="m-0 text-xs text-[var(--danger)]">{error}</p>}

          <div className="mt-1 flex items-center justify-end gap-2">
            {running ? (
              <button type="button" className="btn btn-sm btn-secondary" onClick={handleCancel}>
                {t('settings.cancel')}
              </button>
            ) : (
              <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
                {t('settings.cancel')}
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={!fieldId || running}
              onClick={() => void handleStart()}
            >
              {running ? t('exportModals.mediaZip.downloading') : t('exportModals.mediaZip.downloadBtn')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
