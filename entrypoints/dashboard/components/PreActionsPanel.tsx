import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PreExtractAction } from '../../../shared/types';
import type { UiCrawlMode } from '../hooks/useScraperEngine';

interface PreActionsPanelProps {
  mode: UiCrawlMode;
  virtualScroll: boolean;
  suggestedVirtualScroll?: boolean;
  actions: PreExtractAction[];
  isRunning: boolean;
  onToggleVirtualScroll: (enabled: boolean) => void;
  onPickAction: (type: 'click' | 'dismiss') => void;
  onAddWait: (waitMs: number) => void;
  onRemoveAction: (index: number) => void;
}

export const PreActionsPanel: React.FC<PreActionsPanelProps> = ({
  mode,
  virtualScroll,
  suggestedVirtualScroll = false,
  actions,
  isRunning,
  onToggleVirtualScroll,
  onPickAction,
  onAddWait,
  onRemoveAction
}) => {
  const { t } = useTranslation();
  const shouldAutoOpen =
    actions.length > 0 ||
    mode === 'infinite-scroll' ||
    mode === 'load-more';
  const [isOpen, setIsOpen] = useState(shouldAutoOpen);

  useEffect(() => {
    if (shouldAutoOpen) setIsOpen(true);
  }, [shouldAutoOpen]);

  return (
    <details
      className="details"
      open={isOpen}
      onToggle={(e) => setIsOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary>{t('hero.advanced.preActionsSummary', { count: actions.length })}</summary>
      <div className="details-body">
        {mode === 'infinite-scroll' && (
          <div className="virtual-scroll-control">
            <label className="setting-check">
              <input
                type="checkbox"
                checked={virtualScroll}
                disabled={isRunning}
                onChange={(e) => onToggleVirtualScroll(e.target.checked)}
              />
              <span>{t('hero.advanced.virtualScrollLabel')}</span>
            </label>
            {suggestedVirtualScroll && !virtualScroll && (
              <span className="muted small">{t('hero.advanced.virtualScrollSuggested')}</span>
            )}
          </div>
        )}

        <div className="row-actions">
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            disabled={isRunning}
            onClick={() => onPickAction('click')}
          >
            {t('hero.advanced.pickClickAction')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            disabled={isRunning}
            onClick={() => onPickAction('dismiss')}
          >
            {t('hero.advanced.pickDismissAction')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={isRunning}
            onClick={() => onAddWait(600)}
          >
            {t('hero.advanced.addWaitAction')}
          </button>
        </div>

        {actions.length === 0 ? (
          <p className="muted small" style={{ margin: 0 }}>
            {t('hero.advanced.preActionsEmpty')}
          </p>
        ) : (
          <ul className="pre-actions-list">
            {actions.map((action, idx) => (
              <li key={`${action.type}_${idx}`} className="pre-action-item">
                <span className="detail-source-tag">
                  {t(`hero.advanced.actionTypes.${action.type}`)}
                </span>
                <span className="pre-action-target input-mono" title={action.selector || ''}>
                  {action.type === 'wait'
                    ? `${action.waitMs ?? 500} ms`
                    : action.label || action.selector || '-'}
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={isRunning}
                  aria-label={t('hero.advanced.remove')}
                  onClick={() => onRemoveAction(idx)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
};
