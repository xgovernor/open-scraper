import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DatasetExportFormat, SessionState } from '../../../shared/types';
import { computeSessionStorageBytes, formatByteSize } from '../../../storage/session-size';

interface DatasetsMenuProps {
  sessions: SessionState[];
  activeRunningSessionId: string | null;
  viewingSavedSessionId: string | null;
  onRefresh: () => Promise<void>;
  onOpen: (session: SessionState) => Promise<void>;
  onDownload: (session: SessionState, format: DatasetExportFormat) => Promise<void>;
  onDelete: (session: SessionState) => Promise<void>;
}

function formatHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function formatShortDate(iso: string, locale?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(locale || undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }).format(date);
  } catch {
    return date.toLocaleDateString();
  }
}

export const DatasetsMenu: React.FC<DatasetsMenuProps> = ({
  sessions,
  activeRunningSessionId,
  viewingSavedSessionId,
  onRefresh,
  onOpen,
  onDownload,
  onDelete
}) => {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [sizesById, setSizesById] = useState<Record<string, number>>({});
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  // Compute & cache IndexedDB + OPFS byte sizes for listed sessions when menu opens
  useEffect(() => {
    if (!open || sessions.length === 0) return;
    let cancelled = false;
    void (async () => {
      for (const session of sessions) {
        if (cancelled) return;
        const size = await computeSessionStorageBytes(session);
        if (cancelled) return;
        setSizesById((prev) =>
          prev[session.id] === size.totalBytes ? prev : { ...prev, [session.id]: size.totalBytes }
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, sessions]);

  const handleToggle = () => {
    setOpen((prev) => {
      const next = !prev;
      if (next) void onRefresh();
      return next;
    });
  };

  const handleOpen = async (session: SessionState) => {
    if (busyId) return;
    setBusyId(`open:${session.id}`);
    try {
      await onOpen(session);
      setOpen(false);
    } finally {
      setBusyId(null);
    }
  };

  const handleDownload = async (session: SessionState, format: DatasetExportFormat) => {
    if (busyId) return;
    setBusyId(`dl:${session.id}:${format}`);
    try {
      await onDownload(session, format);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (session: SessionState) => {
    if (busyId) return;
    setBusyId(`del:${session.id}`);
    try {
      await onDelete(session);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="datasets-menu-wrap" ref={wrapRef}>
      <button
        type="button"
        className="pill-icon-btn"
        aria-label={t('datasets.menuAria')}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t('datasets.menuAria')}
        onClick={handleToggle}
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
          <line x1="4" y1="6" x2="20" y2="6" />
          <line x1="4" y1="12" x2="20" y2="12" />
          <line x1="4" y1="18" x2="20" y2="18" />
        </svg>
      </button>

      {open && (
        <div className="datasets-popover datasets-popover-wide" role="menu" aria-label={t('datasets.title')}>
          <div className="datasets-popover-header">
            <span className="datasets-popover-title">{t('datasets.title')}</span>
            <span className="datasets-popover-count">{sessions.length}</span>
          </div>

          {sessions.length === 0 ? (
            <div className="datasets-empty">{t('datasets.empty')}</div>
          ) : (
            <ul className="datasets-list">
              {sessions.map((session) => {
                const host = formatHost(session.config.startUrl);
                const title = session.config.name?.trim() || host || session.id;
                const dateLabel = formatShortDate(session.updatedAt || session.createdAt, i18n.language);
                const rowsCount = session.totals.rowsSaved;
                const byteSize = sizesById[session.id] ?? session.estimatedBytes;
                const isThisRunning = activeRunningSessionId === session.id;
                const isViewing = viewingSavedSessionId === session.id;
                const isPaused = session.status === 'paused';
                const isBusy = busyId?.includes(session.id) ?? false;

                return (
                  <li key={session.id} className={`datasets-item${isViewing ? ' is-matched' : ''}`}>
                    <button
                      type="button"
                      className="datasets-item-open-btn"
                      disabled={isBusy}
                      title={t('datasets.openInGridTitle', { name: title })}
                      onClick={() => void handleOpen(session)}
                    >
                      <div className="datasets-item-name" title={session.config.startUrl || title}>
                        {title}
                      </div>
                      <div className="datasets-item-meta">
                        <span className="tabular-nums">{t('units.row', { count: rowsCount })}</span>
                        {typeof byteSize === 'number' && (
                          <>
                            <span className="datasets-meta-sep" aria-hidden="true">·</span>
                            <span className="tabular-nums">{formatByteSize(byteSize)}</span>
                          </>
                        )}
                        {dateLabel && (
                          <>
                            <span className="datasets-meta-sep" aria-hidden="true">·</span>
                            <span>{dateLabel}</span>
                          </>
                        )}
                        {isPaused && (
                          <>
                            <span className="datasets-meta-sep" aria-hidden="true">·</span>
                            <span className="datasets-meta-warn">{t('datasets.statusPaused')}</span>
                          </>
                        )}
                      </div>
                    </button>

                    <div className="datasets-item-actions">
                      {(['csv', 'xlsx', 'jsonl'] as DatasetExportFormat[]).map((fmt) => (
                        <button
                          key={fmt}
                          type="button"
                          className="dataset-format-btn"
                          aria-label={t('datasets.downloadFormatAria', {
                            name: title,
                            format: fmt.toUpperCase()
                          })}
                          title={
                            rowsCount === 0
                              ? t('datasets.noRowsToDownload')
                              : t('datasets.downloadFormatTitle', { format: fmt.toUpperCase() })
                          }
                          disabled={rowsCount === 0 || isBusy}
                          onClick={() => void handleDownload(session, fmt)}
                        >
                          {fmt === 'xlsx' ? 'XLSX' : fmt.toUpperCase()}
                        </button>
                      ))}

                      <button
                        type="button"
                        className="dataset-action-btn dataset-action-btn-danger"
                        aria-label={t('datasets.deleteAria', { name: title })}
                        title={isThisRunning ? t('datasets.cannotDeleteRunning') : t('datasets.deleteTitle')}
                        disabled={isThisRunning || isBusy}
                        onClick={() => void handleDelete(session)}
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
                          <polyline points="3 6 5 6 21 6" />
                          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                          <line x1="10" y1="11" x2="10" y2="17" />
                          <line x1="14" y1="11" x2="14" y2="17" />
                        </svg>
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};
