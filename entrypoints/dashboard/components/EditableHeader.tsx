import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CustomHeaderProps } from 'ag-grid-react';
import type { SortDirection } from 'ag-grid-community';

export interface EditableHeaderParams extends CustomHeaderProps {
  fieldId: string;
  fieldName: string;
  onRenameColumn: (fieldId: string, name: string) => void;
  onRemoveColumn: (fieldId: string) => void;
}

export const EditableHeader: React.FC<EditableHeaderParams> = (props) => {
  const { t } = useTranslation();
  const {
    fieldId,
    fieldName,
    displayName,
    enableSorting,
    column,
    progressSort,
    onRenameColumn,
    onRemoveColumn
  } = props;
  const [value, setValue] = useState<string>(fieldName ?? displayName ?? fieldId);
  const [sortDir, setSortDir] = useState<SortDirection>(column.getSort() ?? null);

  useEffect(() => {
    setValue(fieldName ?? displayName ?? fieldId);
  }, [fieldName, displayName, fieldId]);

  useEffect(() => {
    const listener = () => {
      setSortDir(column.getSort() ?? null);
    };
    column.addEventListener('sortChanged', listener);
    return () => {
      column.removeEventListener('sortChanged', listener);
    };
  }, [column]);

  return (
    <div className="ag-editable-header">
      <input
        type="text"
        className="ag-header-name-input"
        value={value}
        title={t('grid.headerRenameTitle')}
        aria-label={t('grid.headerInputAria', { name: value })}
        onChange={(e) => {
          const next = e.target.value;
          setValue(next);
          onRenameColumn(fieldId, next);
        }}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      />
      <div className="ag-header-actions">
        {enableSorting && (
          <button
            type="button"
            className={`ag-header-icon-btn${sortDir ? ' active' : ''}`}
            title={t('grid.headerSortTitle')}
            aria-label={t('grid.headerSortAria', { name: value })}
            onClick={(e) => {
              e.stopPropagation();
              progressSort(e.shiftKey);
            }}
          >
            {sortDir === 'asc' ? (
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 19V5" />
                <path d="m6 11 6-6 6 6" />
              </svg>
            ) : sortDir === 'desc' ? (
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 5v14" />
                <path d="m6 13 6 6 6-6" />
              </svg>
            ) : (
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
                <path d="m7 15 5 5 5-5" />
                <path d="m7 9 5-5 5 5" />
              </svg>
            )}
          </button>
        )}
        <button
          type="button"
          className="ag-header-icon-btn ag-header-icon-btn-danger"
          title={t('grid.headerRemoveTitle')}
          aria-label={t('grid.headerRemoveAria', { name: value })}
          onClick={(e) => {
            e.stopPropagation();
            onRemoveColumn(fieldId);
          }}
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M18 6 6 18" />
            <path d="m6 6 12 12" />
          </svg>
        </button>
      </div>
    </div>
  );
};
