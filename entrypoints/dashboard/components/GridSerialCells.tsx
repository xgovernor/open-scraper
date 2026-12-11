import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CustomCellRendererProps, CustomHeaderProps } from 'ag-grid-react';
import type { ScrapedRow } from '../../../shared/types';

interface AddColumnHeaderParams {
  onAddColumn: () => void;
}

export const AddColumnHeader: React.FC<AddColumnHeaderParams> = ({ onAddColumn }) => {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="ag-add-col-btn"
      title={t('grid.addColumn')}
      aria-label={t('grid.addColumn')}
      onClick={(e) => {
        e.stopPropagation();
        onAddColumn();
      }}
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 5v14" />
        <path d="M5 12h14" />
      </svg>
    </button>
  );
};

interface SerialSelectCellParams extends CustomCellRendererProps<ScrapedRow> {
  lastSelectedIndexRef: React.MutableRefObject<number | null>;
}

export const SerialSelectCell: React.FC<SerialSelectCellParams> = ({ node, api, lastSelectedIndexRef }) => {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<boolean>(() => Boolean(node.isSelected()));
  const rowIndex = node.rowIndex ?? 0;

  useEffect(() => {
    setSelected(Boolean(node.isSelected()));
    const onRowSelected = () => {
      setSelected(Boolean(node.isSelected()));
    };
    node.addEventListener('rowSelected', onRowSelected);
    return () => {
      node.removeEventListener('rowSelected', onRowSelected);
    };
  }, [node]);

  const handleToggle = (event: React.MouseEvent<HTMLInputElement>) => {
    event.stopPropagation();
    const nextChecked = !selected;
    if (event.shiftKey && lastSelectedIndexRef.current !== null) {
      const start = Math.min(lastSelectedIndexRef.current, rowIndex);
      const end = Math.max(lastSelectedIndexRef.current, rowIndex);
      for (let i = start; i <= end; i++) {
        api.getDisplayedRowAtIndex(i)?.setSelected(nextChecked);
      }
    } else {
      node.setSelected(nextChecked);
    }
    lastSelectedIndexRef.current = rowIndex;
  };

  return (
    <div className={`row-serial-swap${selected ? ' is-selected' : ''}`}>
      <span className="row-serial-num">{rowIndex + 1}</span>
      <span className="row-serial-check-wrap">
        <input
          type="checkbox"
          className="row-serial-checkbox"
          checked={selected}
          aria-label={t('grid.selectRowAria', { row: rowIndex + 1 })}
          onClick={handleToggle}
          onChange={() => {
            // Handled in onClick so shiftKey range selection works reliably.
          }}
        />
      </span>
    </div>
  );
};

export const SerialSelectHeader: React.FC<CustomHeaderProps<ScrapedRow>> = ({ api }) => {
  const { t } = useTranslation();
  const checkboxRef = useRef<HTMLInputElement | null>(null);
  const [counts, setCounts] = useState<{ selected: number; total: number }>({
    selected: 0,
    total: 0
  });

  useEffect(() => {
    const sync = () => {
      const total = api.getDisplayedRowCount();
      const selected = api.getSelectedNodes().length;
      setCounts({ selected, total });
    };
    sync();
    api.addEventListener('selectionChanged', sync);
    api.addEventListener('modelUpdated', sync);
    return () => {
      api.removeEventListener('selectionChanged', sync);
      api.removeEventListener('modelUpdated', sync);
    };
  }, [api]);

  const allSelected = counts.total > 0 && counts.selected >= counts.total;
  const someSelected = counts.selected > 0 && counts.selected < counts.total;

  useEffect(() => {
    if (checkboxRef.current) {
      checkboxRef.current.indeterminate = someSelected;
    }
  }, [someSelected]);

  const handleToggleAll = (e: React.ChangeEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.target.checked) {
      api.selectAllFiltered();
    } else {
      api.deselectAll();
    }
  };

  return (
    <div className={`row-serial-swap row-serial-header-swap${counts.selected > 0 ? ' is-selected' : ''}`}>
      <span className="row-serial-num">#</span>
      <span className="row-serial-check-wrap">
        <input
          ref={checkboxRef}
          type="checkbox"
          className="row-serial-checkbox"
          checked={allSelected}
          disabled={counts.total === 0}
          aria-label={t('grid.selectAllAria')}
          title={t('grid.selectAllAria')}
          onClick={(e) => e.stopPropagation()}
          onChange={handleToggleAll}
        />
      </span>
    </div>
  );
};
