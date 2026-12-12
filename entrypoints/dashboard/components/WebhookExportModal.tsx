import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ExportRunOptions, WebhookExportOptions } from '../engine/exporters';

interface WebhookExportModalProps {
  open: boolean;
  runOpts?: ExportRunOptions;
  onSendWebhook: (
    opts: WebhookExportOptions
  ) => Promise<{ sentRows: number; batches: number; lastStatus: number }>;
  onClose: () => void;
}

interface HeaderRow {
  key: string;
  value: string;
}

export const WebhookExportModal: React.FC<WebhookExportModalProps> = ({
  open,
  runOpts,
  onSendWebhook,
  onClose
}) => {
  const { t } = useTranslation();
  const [url, setUrl] = useState('');
  const [batchSize, setBatchSize] = useState(100);
  const [headers, setHeaders] = useState<HeaderRow[]>([]);
  const [running, setRunning] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ sent: number; total: number; batch: number; totalBatches: number } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (open) {
      setError(null);
      setStatusMessage(null);
      setProgress(null);
    } else {
      abortRef.current?.abort();
      abortRef.current = null;
      setRunning(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !running) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, open, running]);

  if (!open) return null;

  const buildHeadersMap = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const h of headers) {
      if (h.key.trim()) out[h.key.trim()] = h.value;
    }
    return out;
  };

  const handleSend = async (testSingleRow: boolean) => {
    if (!url.trim() || running) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setError(null);
    setStatusMessage(null);
    setProgress(null);
    try {
      const res = await onSendWebhook({
        url: url.trim(),
        headers: buildHeadersMap(),
        batchSize,
        testSingleRow,
        runOpts,
        signal: controller.signal,
        onProgress: (sent, total, batch, totalBatches) =>
          setProgress({ sent, total, batch, totalBatches })
      });
      if (!controller.signal.aborted) {
        if (testSingleRow) {
          setStatusMessage(t('exportModals.webhook.testSuccess', { status: res.lastStatus }));
        } else {
          setStatusMessage(
            t('exportModals.webhook.sentSuccess', {
              rows: res.sentRows,
              batches: res.batches,
              status: res.lastStatus
            })
          );
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      abortRef.current = null;
      setRunning(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('exportModals.webhook.title')}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !running) onClose();
      }}
    >
      <div className="w-full max-w-[480px] rounded-xl border border-[var(--border)] bg-[var(--panel)] p-4 text-[var(--text)]">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="m-0 text-sm font-semibold">{t('exportModals.webhook.title')}</h2>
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
            <span>{t('exportModals.webhook.urlLabel')}</span>
            <input
              type="url"
              className="input input-mono"
              disabled={running}
              placeholder="https://hooks.example.com/ingest"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>

          <label className="v-field">
            <span>{t('exportModals.webhook.batchSize')}</span>
            <input
              type="number"
              min={1}
              max={500}
              disabled={running}
              className="input tabular-nums"
              value={batchSize}
              onChange={(e) => setBatchSize(Math.max(1, Math.min(500, Number(e.target.value) || 100)))}
            />
          </label>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[var(--muted)]">
                {t('exportModals.webhook.headersLabel')}
              </span>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={running}
                onClick={() => setHeaders((prev) => [...prev, { key: '', value: '' }])}
              >
                {t('exportModals.webhook.addHeader')}
              </button>
            </div>
            {headers.map((row, idx) => (
              <div key={idx} className="flex items-center gap-1.5">
                <input
                  type="text"
                  className="input input-mono flex-1"
                  disabled={running}
                  placeholder="Authorization"
                  value={row.key}
                  onChange={(e) => {
                    const key = e.target.value;
                    setHeaders((prev) => prev.map((item, i) => (i === idx ? { ...item, key } : item)));
                  }}
                />
                <input
                  type="text"
                  className="input input-mono flex-1"
                  disabled={running}
                  placeholder="Bearer ..."
                  value={row.value}
                  onChange={(e) => {
                    const value = e.target.value;
                    setHeaders((prev) => prev.map((item, i) => (i === idx ? { ...item, value } : item)));
                  }}
                />
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={running}
                  aria-label={t('hero.advanced.remove')}
                  onClick={() => setHeaders((prev) => prev.filter((_, i) => i !== idx))}
                >
                  ×
                </button>
              </div>
            ))}
          </div>

          {progress && progress.total > 0 && (
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-xs text-[var(--muted)] tabular-nums">
                <span>
                  {t('exportModals.webhook.progress', {
                    sent: progress.sent,
                    total: progress.total,
                    batch: progress.batch,
                    totalBatches: progress.totalBatches
                  })}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded bg-[var(--panel-muted)]">
                <div
                  className="h-full bg-[var(--accent)] transition-all"
                  style={{ width: `${Math.round((progress.sent / progress.total) * 100)}%` }}
                />
              </div>
            </div>
          )}

          {statusMessage && <p className="m-0 text-xs text-[var(--accent)]">{statusMessage}</p>}
          {error && <p className="m-0 text-xs text-[var(--danger)]">{error}</p>}

          <div className="mt-1 flex items-center justify-between gap-2">
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              disabled={!url.trim() || running}
              onClick={() => void handleSend(true)}
            >
              {t('exportModals.webhook.testRow')}
            </button>
            <div className="flex items-center gap-2">
              {running ? (
                <button type="button" className="btn btn-sm btn-secondary" onClick={() => abortRef.current?.abort()}>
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
                disabled={!url.trim() || running}
                onClick={() => void handleSend(false)}
              >
                {running ? t('exportModals.webhook.sending') : t('exportModals.webhook.sendBtn')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
