import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CustomHeaderProps } from 'ag-grid-react';
import type { SortDirection } from 'ag-grid-community';

export interface EditableHeaderParams extends CustomHeaderProps {
  fieldId: string;
  fieldName: string;
  hasTransforms?: boolean;
  onRenameColumn: (fieldId: string, name: string) => void;
  onRemoveColumn: (fieldId: string) => void;
  onOpenTransforms?: (fieldId: string, anchorEl: HTMLElement) => void;
}

export const EditableHeader: React.FC<EditableHeaderParams> = (props) => {
  const { t } = useTranslation();
  const {
    fieldId,
    fieldName,
    hasTransforms,
    displayName,
    enableSorting,
    column,
    progressSort,
    onRenameColumn,
    onRemoveColumn,
    onOpenTransforms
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
        {onOpenTransforms && (
          <button
            type="button"
            className={`ag-header-icon-btn${hasTransforms ? ' active' : ''}`}
            title={t('grid.transforms.buttonTitle')}
            aria-label={t('grid.transforms.buttonAria', { name: value })}
            onClick={(e) => {
              e.stopPropagation();
              onOpenTransforms(fieldId, e.currentTarget);
            }}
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
              <line x1="4" y1="21" x2="4" y2="14" />
              <line x1="4" y1="10" x2="4" y2="3" />
              <line x1="12" y1="21" x2="12" y2="12" />
              <line x1="12" y1="8" x2="12" y2="3" />
              <line x1="20" y1="21" x2="20" y2="16" />
              <line x1="20" y1="12" x2="20" y2="3" />
              <line x1="1" y1="14" x2="7" y2="14" />
              <line x1="9" y1="8" x2="15" y2="8" />
              <line x1="17" y1="16" x2="23" y2="16" />
            </svg>
          </button>
        )}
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
