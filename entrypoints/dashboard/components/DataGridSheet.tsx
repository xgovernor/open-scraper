import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { AgGridReact, type CustomCellRendererProps, type CustomHeaderProps } from 'ag-grid-react';
import {
  themeQuartz,
  type ColDef,
  type GridApi,
  type GridOptions,
  type GridReadyEvent
} from 'ag-grid-community';
import type { FieldDef, ScrapedRow, SelectionPreview } from '../../../shared/types';
import { AG_GRID_LOCALE_BN } from '../i18n';
import { EditableHeader } from './EditableHeader';

const excelQuartzLightTheme = themeQuartz.withParams({
  spacing: 5,
  fontSize: 12.5,
  headerHeight: 34,
  rowHeight: 30,
  backgroundColor: '#ffffff',
  headerBackgroundColor: '#eef3ef',
  oddRowBackgroundColor: '#ffffff',
  rowHoverColor: '#f2f9f4',
  selectedRowBackgroundColor: '#e4f3ea',
  borderColor: '#cfd8d2',
  rowBorder: { style: 'solid', width: 1, color: '#d7e0da' },
  columnBorder: { style: 'solid', width: 1, color: '#d7e0da' },
  headerRowBorder: { style: 'solid', width: 1, color: '#bfc9c2' },
  headerColumnBorder: { style: 'solid', width: 1, color: '#c8d2cc' },
  wrapperBorder: false,
  wrapperBorderRadius: 0
});

const excelQuartzDarkTheme = themeQuartz.withParams({
  spacing: 5,
  fontSize: 12.5,
  headerHeight: 34,
  rowHeight: 30,
  backgroundColor: '#18211d',
  foregroundColor: '#e6efea',
  headerBackgroundColor: '#1e2a26',
  headerTextColor: '#e6efea',
  oddRowBackgroundColor: '#18211d',
  rowHoverColor: '#22302b',
  selectedRowBackgroundColor: '#1e3a2d',
  borderColor: '#33423c',
  rowBorder: { style: 'solid', width: 1, color: '#33423c' },
  columnBorder: { style: 'solid', width: 1, color: '#33423c' },
  headerRowBorder: { style: 'solid', width: 1, color: '#3a4a44' },
  headerColumnBorder: { style: 'solid', width: 1, color: '#3a4a44' },
  wrapperBorder: false,
  wrapperBorderRadius: 0,
  chromeBackgroundColor: '#18211d'
});

interface AddColumnHeaderParams {
  onAddColumn: () => void;
}

const AddColumnHeader: React.FC<AddColumnHeaderParams> = ({ onAddColumn }) => {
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

const SerialSelectCell: React.FC<SerialSelectCellParams> = ({ node, api, lastSelectedIndexRef }) => {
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

const SerialSelectHeader: React.FC<CustomHeaderProps<ScrapedRow>> = ({ api }) => {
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

interface DataGridSheetProps {
  themeMode: 'light' | 'dark';
  hasActiveTab: boolean;
  currentPreview: SelectionPreview | null;
  draftFields: FieldDef[];
  columnsRevision: number;
  rows: ScrapedRow[];
  totalCount: number;
  showingCollected: boolean;
  isRunning: boolean;
  detectedCount: number;
  candidateIndex: number;
  onRefreshPreview: () => void;
  onStartPicker: () => void;
  onPickNext: () => void;
  onAddField: () => void;
  onResetColumns: () => void;
  onRenameField: (fieldId: string, name: string) => void;
  onRemoveField: (fieldId: string) => void;
  onExportCsv: () => void;
  onExportXlsx: () => void;
  onExportJsonl: () => void;
  onCopyAll: () => void;
  onExportSelected: (selectedRows: ScrapedRow[]) => void;
  onCopySelected: (selectedRows: ScrapedRow[]) => void;
  onDeleteSelected: (selectedIndices: number[]) => Promise<void>;
}

export const DataGridSheet: React.FC<DataGridSheetProps> = ({
  themeMode,
  hasActiveTab,
  currentPreview,
  draftFields,
  columnsRevision,
  rows,
  totalCount,
  showingCollected,
  isRunning,
  detectedCount,
  candidateIndex,
  onRefreshPreview,
  onStartPicker,
  onPickNext,
  onAddField,
  onResetColumns,
  onRenameField,
  onRemoveField,
  onExportCsv,
  onExportXlsx,
  onExportJsonl,
  onCopyAll,
  onExportSelected,
  onCopySelected,
  onDeleteSelected
}) => {
  const { t, i18n } = useTranslation();
  const [panelHeight, setPanelHeight] = useState<number | null>(null);
  const [isResizing, setIsResizing] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [selectedCount, setSelectedCount] = useState(0);
  const sectionRef = useRef<HTMLElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const gridApiRef = useRef<GridApi<ScrapedRow> | null>(null);
  const lastSelectedIndexRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  useEffect(() => {
    if (!exportOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (
        exportMenuRef.current &&
        !exportMenuRef.current.contains(event.target as Node)
      ) {
        setExportOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExportOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [exportOpen]);

  const syncSelectionCount = useCallback(() => {
    const api = gridApiRef.current;
    const count = api ? api.getSelectedNodes().length : 0;
    setSelectedCount(count);
    if (count === 0) lastSelectedIndexRef.current = null;
  }, []);

  const handleGridReady = useCallback(
    (event: GridReadyEvent<ScrapedRow>) => {
      gridApiRef.current = event.api;
      syncSelectionCount();
    },
    [syncSelectionCount]
  );

  const handleClearSelection = useCallback(() => {
    gridApiRef.current?.deselectAll();
    lastSelectedIndexRef.current = null;
    setSelectedCount(0);
  }, []);

  const handleCopySelected = useCallback(() => {
    const selected = gridApiRef.current?.getSelectedRows() ?? [];
    if (selected.length === 0) return;
    onCopySelected(selected);
  }, [onCopySelected]);

  const handleExportSelected = useCallback(() => {
    const selected = gridApiRef.current?.getSelectedRows() ?? [];
    if (selected.length === 0) return;
    onExportSelected(selected);
  }, [onExportSelected]);

  const handleDeleteSelected = useCallback(async () => {
    const selected = gridApiRef.current?.getSelectedRows() ?? [];
    if (selected.length === 0) return;
    const selectedSet = new Set(selected);
    const indices: number[] = [];
    for (let i = 0; i < rows.length; i++) {
      if (selectedSet.has(rows[i])) indices.push(i);
    }
    if (indices.length === 0) return;
    gridApiRef.current?.deselectAll();
    lastSelectedIndexRef.current = null;
    setSelectedCount(0);
    await onDeleteSelected(indices);
  }, [onDeleteSelected, rows]);

  const handleResizeStart = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !sectionRef.current) return;
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = sectionRef.current.getBoundingClientRect().height;
    setIsResizing(true);

    const onMove = (moveEvent: PointerEvent) => {
      const minH = 220;
      const maxH = Math.max(320, Math.round(window.innerHeight * 0.92));
      const next = Math.round(Math.max(minH, Math.min(maxH, startHeight + (startY - moveEvent.clientY))));
      setPanelHeight(next);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      dragCleanupRef.current = null;
      setIsResizing(false);
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  }, []);

  const badgeText = showingCollected
    ? isRunning
      ? t('grid.badgeScrapingLive')
      : t('grid.badgeCollected')
    : t('grid.badgePreview');
  const candidateInfo =
    detectedCount > 1
      ? t('grid.tableIndex', { current: candidateIndex + 1, total: detectedCount })
      : currentPreview
        ? t('grid.autoDetected')
        : '';

  const fieldIdsKey = draftFields.map((f) => f.id).join('\u0001');

  const columnDefs = useMemo<ColDef<ScrapedRow>[]>(() => {
    const rowNumCol: ColDef<ScrapedRow> = {
      colId: '__row_num__',
      headerName: '#',
      headerComponent: SerialSelectHeader,
      cellRenderer: SerialSelectCell,
      cellRendererParams: {
        lastSelectedIndexRef
      },
      width: 50,
      minWidth: 46,
      maxWidth: 64,
      pinned: 'left',
      sortable: false,
      filter: false,
      resizable: false,
      suppressHeaderMenuButton: true,
      suppressMovable: true,
      cellClass: 'ag-row-num-cell',
      headerClass: 'ag-row-num-header',
      valueGetter: (params) => (params.node?.rowIndex != null ? params.node.rowIndex + 1 : '')
    };

    const dataCols: ColDef<ScrapedRow>[] = draftFields.map((field) => ({
      colId: field.id,
      field: field.id,
      headerName: field.name || field.id,
      headerComponent: EditableHeader,
      headerComponentParams: {
        fieldId: field.id,
        fieldName: field.name || field.id,
        onRenameColumn: onRenameField,
        onRemoveColumn: onRemoveField
      },
      flex: 1,
      minWidth: 150,
      sortable: true,
      filter: true,
      resizable: true,
      tooltipField: field.id
    }));

    const addColDef: ColDef<ScrapedRow> = {
      colId: '__add_col__',
      headerName: '+',
      headerComponent: AddColumnHeader,
      headerComponentParams: {
        onAddColumn: onAddField
      },
      width: 44,
      minWidth: 44,
      maxWidth: 44,
      sortable: false,
      filter: false,
      resizable: false,
      suppressHeaderMenuButton: true,
      suppressMovable: true,
      headerClass: 'ag-add-col-header',
      cellClass: 'ag-add-col-cell',
      valueGetter: () => ''
    };

    return [rowNumCol, ...dataCols, addColDef];
    // Rebuild columnDefs only on structural changes / explicit resets so typing in EditableHeader keeps focus
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fieldIdsKey, columnsRevision, onRenameField, onRemoveField, onAddField]);

  const defaultColDef = useMemo<ColDef<ScrapedRow>>(
    () => ({
      resizable: true,
      sortable: true,
      filter: true,
      minWidth: 120
    }),
    []
  );

  const gridOptions = useMemo<GridOptions<ScrapedRow>>(
    () => ({
      suppressDragLeaveHidesColumns: true,
      enableCellTextSelection: true,
      ensureDomOrder: true,
      animateRows: false,
      rowSelection: {
        mode: 'multiRow',
        checkboxes: false,
        headerCheckbox: false,
        enableClickSelection: false
      }
    }),
    []
  );

  return (
    <section
      ref={sectionRef}
      className={`sheet-section${isResizing ? ' is-resizing' : ''}`}
      style={panelHeight !== null ? { height: `${panelHeight}px` } : undefined}
    >
      <div
        className="sheet-resize-handle"
        role="separator"
        aria-orientation="horizontal"
        title={t('grid.resizeHandle')}
        onPointerDown={handleResizeStart}
        onDoubleClick={() => setPanelHeight(null)}
      >
        <span className="sheet-resize-grip" />
      </div>

      <div className="sheet-toolbar">
        <div className="toolbar-left">
          <span className="badge">{badgeText}</span>
          <span className="toolbar-count">
            <Trans i18nKey="grid.rowsCount" values={{ count: totalCount }} components={{ strong: <strong /> }} />
          </span>
          {candidateInfo && <span className="muted small">{candidateInfo}</span>}
          <span className="toolbar-sep" aria-hidden="true" />
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            disabled={isRunning}
            onClick={onStartPicker}
          >
            {t('hero.pickElement')}
          </button>
          <button
            type="button"
            className="btn btn-sm bg-(--ink)"
            disabled={isRunning}
            onClick={onPickNext}
          >
            {t('hero.locateNext')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={isRunning}
            title={t('grid.refreshTitle')}
            onClick={onRefreshPreview}
          >
            {t('grid.refresh')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            title={t('grid.resetColumnsTitle')}
            onClick={onResetColumns}
          >
            {t('grid.resetColumns')}
          </button>

          {selectedCount > 0 && (
            <>
              <span className="toolbar-sep" aria-hidden="true" />
              <div className="selection-actions" role="group" aria-label={t('grid.selectedCount', { count: selectedCount })}>
                <span className="selection-count-badge">
                  {t('grid.selectedCount', { count: selectedCount })}
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-secondary selection-action-btn"
                  title={t('grid.copySelected')}
                  onClick={handleCopySelected}
                >
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
                    <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
                  </svg>
                  <span>{t('grid.copySelected')}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-secondary selection-action-btn"
                  title={t('grid.exportSelected')}
                  onClick={handleExportSelected}
                >
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <polyline points="7 10 12 15 17 10" />
                    <line x1="12" y1="15" x2="12" y2="3" />
                  </svg>
                  <span>{t('grid.exportSelected')}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm selection-action-btn selection-action-danger"
                  disabled={isRunning}
                  title={t('grid.deleteSelected')}
                  onClick={() => void handleDeleteSelected()}
                >
                  <svg
                    width="12"
                    height="12"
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
                  </svg>
                  <span>{t('grid.deleteSelected')}</span>
                </button>
                <button
                  type="button"
                  className="selection-clear-btn"
                  title={t('grid.clearSelection')}
                  aria-label={t('grid.clearSelection')}
                  onClick={handleClearSelection}
                >
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M18 6 6 18" />
                    <path d="m6 6 12 12" />
                  </svg>
                </button>
              </div>
            </>
          )}
        </div>

        <div className="toolbar-right">
          <div ref={exportMenuRef} className="export-dropdown">
            <button
              type="button"
              className="btn btn-sm btn-export export-trigger"
              aria-haspopup="menu"
              aria-expanded={exportOpen}
              onClick={() => setExportOpen((prev) => !prev)}
            >
              <span>{t('grid.exportMenu')}</span>
              <span className="export-caret" aria-hidden="true">
                ▾
              </span>
            </button>
            {exportOpen && (
              <div className="export-menu" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  className="export-menu-item"
                  onClick={() => {
                    setExportOpen(false);
                    onExportCsv();
                  }}
                >
                  {t('grid.exportCsv')}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="export-menu-item"
                  onClick={() => {
                    setExportOpen(false);
                    onExportXlsx();
                  }}
                >
                  {t('grid.exportExcel')}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="export-menu-item"
                  onClick={() => {
                    setExportOpen(false);
                    onExportJsonl();
                  }}
                >
                  {t('grid.exportJsonl')}
                </button>
                <div className="export-menu-divider" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  className="export-menu-item"
                  onClick={() => {
                    setExportOpen(false);
                    onCopyAll();
                  }}
                >
                  {t('grid.copy')}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {!currentPreview || draftFields.length === 0 ? (
        <div className="excel-empty">
          {!hasActiveTab ? (
            <p>
              <Trans i18nKey="grid.emptyNoTab" components={{ strong: <strong /> }} />
            </p>
          ) : (
            <p>
              <Trans i18nKey="grid.emptyNoPreview" components={{ strong: <strong /> }} />
            </p>
          )}
        </div>
      ) : (
        <div className="ag-grid-full-wrap">
          <div className="ag-grid-inner">
            <AgGridReact<ScrapedRow>
              theme={themeMode === 'dark' ? excelQuartzDarkTheme : excelQuartzLightTheme}
              rowData={rows}
              columnDefs={columnDefs}
              defaultColDef={defaultColDef}
              gridOptions={gridOptions}
              onGridReady={handleGridReady}
              onSelectionChanged={syncSelectionCount}
              onModelUpdated={syncSelectionCount}
              localeText={i18n.language === 'bn' ? AG_GRID_LOCALE_BN : undefined}
              overlayNoRowsTemplate={`<span class='muted'>${t('grid.noRowsOverlay')}</span>`}
            />
          </div>
        </div>
      )}
    </section>
  );
};
