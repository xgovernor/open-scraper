import React from 'react';
import { useTranslation } from 'react-i18next';
import { isRowCleaningActive } from '../../../core/row-cleaning';
import type { FieldDef, RowCleaningConfig } from '../../../shared/types';

interface GridCleaningBarProps {
  visibleFields: FieldDef[];
  cleaning: RowCleaningConfig;
  hiddenEmptyCount: number;
  duplicateCount: number;
  quickFilteredCount: number;
  hasAgColumnFilter: boolean;
  onChangeCleaning: (patch: Partial<RowCleaningConfig>) => void;
  onResetCleaning: () => void;
}

export const GridCleaningBar: React.FC<GridCleaningBarProps> = ({
  visibleFields,
  cleaning,
  hiddenEmptyCount,
  duplicateCount,
  quickFilteredCount,
  hasAgColumnFilter,
  onChangeCleaning,
  onResetCleaning
}) => {
  const { t } = useTranslation();
  const active = isRowCleaningActive(cleaning) || hasAgColumnFilter;

  const summaryParts: string[] = [];
  if (duplicateCount > 0) {
    summaryParts.push(t('grid.cleaning.duplicatesHidden', { count: duplicateCount }));
  }
  if (hiddenEmptyCount > 0) {
    summaryParts.push(t('grid.cleaning.emptyHidden', { count: hiddenEmptyCount }));
  }
  if (quickFilteredCount > 0) {
    summaryParts.push(t('grid.cleaning.filteredOut', { count: quickFilteredCount }));
  }

  return (
    <div className="grid-cleaning-bar" role="region" aria-label={t('grid.cleaning.barAria')}>
      <div className="grid-cleaning-controls">
        <div className="grid-search-wrap">
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="grid-search-icon"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            type="search"
            className="input grid-search-input"
            value={cleaning.quickFilter}
            placeholder={t('grid.cleaning.searchPlaceholder')}
            aria-label={t('grid.cleaning.searchPlaceholder')}
            onChange={(e) => onChangeCleaning({ quickFilter: e.target.value })}
          />
        </div>

        <button
          type="button"
          className={`btn btn-sm ${cleaning.hideEmptyRows ? 'btn-secondary cleaning-toggle-active' : 'btn-ghost'}`}
          aria-pressed={cleaning.hideEmptyRows}
          onClick={() => onChangeCleaning({ hideEmptyRows: !cleaning.hideEmptyRows })}
        >
          {t('grid.cleaning.hideEmpty')}
        </button>

        <label className="grid-dedupe-field">
          <span className="muted small">{t('grid.cleaning.dedupeLabel')}</span>
          <select
            className="select grid-dedupe-select"
            aria-label={t('grid.cleaning.dedupeLabel')}
            value={cleaning.dedupeFieldId}
            onChange={(e) => onChangeCleaning({ dedupeFieldId: e.target.value })}
          >
            <option value="">{t('grid.cleaning.dedupeOff')}</option>
            <option value="__all__">{t('grid.cleaning.dedupeAllColumns')}</option>
            {visibleFields.map((field) => (
              <option key={field.id} value={field.id}>
                {field.name || field.id}
              </option>
            ))}
          </select>
        </label>

        {active && (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={onResetCleaning}
          >
            {t('grid.cleaning.clear')}
          </button>
        )}
      </div>

      {summaryParts.length > 0 && (
        <div className="grid-cleaning-summary" aria-live="polite">
          {summaryParts.join(' · ')}
        </div>
      )}
    </div>
  );
};
