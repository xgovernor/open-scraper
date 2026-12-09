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
  const { fieldId, fieldName, displayName, enableSorting, column, progressSort, onRenameColumn, onRemoveColumn } =
    props;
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
      {enableSorting && (
        <button
          type="button"
          className={`ag-header-sort-btn${sortDir ? ' active' : ''}`}
          title={t('grid.headerSortTitle')}
          aria-label={t('grid.headerSortAria', { name: value })}
          onClick={(e) => {
            e.stopPropagation();
            progressSort(e.shiftKey);
          }}
        >
          {sortDir === 'asc' ? '↑' : sortDir === 'desc' ? '↓' : '↕'}
        </button>
      )}
      <button
        type="button"
        className="col-remove-btn"
        title={t('grid.headerRemoveTitle')}
        aria-label={t('grid.headerRemoveAria', { name: value })}
        onClick={(e) => {
          e.stopPropagation();
          onRemoveColumn(fieldId);
        }}
      >
        ×
      </button>
    </div>
  );
};
