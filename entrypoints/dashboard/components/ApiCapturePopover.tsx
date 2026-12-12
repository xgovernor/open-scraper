import React from 'react';
import { useTranslation } from 'react-i18next';
import type { CapturedApiEndpoint } from '../../../shared/types';
import { PopupPanel } from './PopupPanel';

interface ApiCapturePopoverProps {
  open: boolean;
  anchorEl: HTMLElement | null;
  enabled: boolean;
  endpoints: CapturedApiEndpoint[];
  isRunning: boolean;
  onToggleCapture: () => void;
  onSelectEndpoint: (endpoint: CapturedApiEndpoint) => void;
  onClear: () => void;
  onClose: () => void;
}

function formatEndpointUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const combined = `${parsed.pathname}${parsed.search}`;
    return combined.length > 52 ? `${combined.slice(0, 51)}…` : combined;
  } catch {
    return rawUrl.slice(0, 52);
  }
}

export const ApiCapturePopover: React.FC<ApiCapturePopoverProps> = ({
  open,
  anchorEl,
  enabled,
  endpoints,
  isRunning,
  onToggleCapture,
  onSelectEndpoint,
  onClear,
  onClose
}) => {
  const { t } = useTranslation();

  return (
    <PopupPanel
      open={open}
      anchorEl={anchorEl}
      onClose={onClose}
      ariaLabel={t('grid.apiCapture.title')}
      placement="bottom-start"
      className="w-[380px] max-w-[92vw] p-3"
    >
      <div className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-[var(--text)]">{t('grid.apiCapture.title')}</span>
            <span className="text-[11px] text-[var(--muted)] tabular-nums">
              {enabled ? t('grid.apiCapture.listening') : t('grid.apiCapture.paused')}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {endpoints.length > 0 && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={isRunning}
                onClick={onClear}
              >
                {t('grid.apiCapture.clear')}
              </button>
            )}
            <button
              type="button"
              className={`btn btn-sm ${enabled ? 'btn-secondary' : 'btn-primary'}`}
              disabled={isRunning}
              onClick={onToggleCapture}
            >
              {enabled ? t('grid.apiCapture.stop') : t('grid.apiCapture.start')}
            </button>
          </div>
        </div>

        <p className="m-0 text-xs text-[var(--muted)]">{t('grid.apiCapture.hint')}</p>

        {endpoints.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[var(--border)] px-3 py-4 text-center text-xs text-[var(--muted)]">
            {enabled ? t('grid.apiCapture.emptyListening') : t('grid.apiCapture.emptyIdle')}
          </div>
        ) : (
          <ul className="m-0 flex max-h-[260px] list-none flex-col gap-1 overflow-y-auto p-0">
            {endpoints.map((ep) => (
              <li key={ep.id}>
                <button
                  type="button"
                  disabled={isRunning}
                  className="flex w-full flex-col gap-0.5 rounded-lg border border-[var(--border)] bg-[var(--panel)] px-2.5 py-2 text-left transition-colors hover:border-[var(--accent)] hover:bg-[var(--panel-muted)]"
                  onClick={() => {
                    onSelectEndpoint(ep);
                    onClose();
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-xs font-medium text-[var(--text)]" title={ep.url}>
                      {ep.method} {formatEndpointUrl(ep.url)}
                    </span>
                    <span className="shrink-0 text-[11px] font-medium text-[var(--accent)] tabular-nums">
                      {t('units.row', { count: ep.itemCount })}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--muted)]">
                    <span className="truncate">
                      {t('grid.apiCapture.pathMeta', {
                        path: ep.arrayPath,
                        cols: ep.preview.fields.length
                      })}
                    </span>
                    {ep.cursorPath && <span>{t('grid.apiCapture.cursorDetected')}</span>}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </PopupPanel>
  );
};
