import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgGridReact } from 'ag-grid-react';
import { themeQuartz, type ColDef, type GridOptions } from 'ag-grid-community';
import type { FieldDef, ScrapedRow, SelectionPreview } from '../../../shared/types';
import { EditableHeader } from './EditableHeader';

const excelQuartzTheme = themeQuartz.withParams({
  spacing: 5,
  fontSize: 12.5,
  headerHeight: 34,
  rowHeight: 30,
  backgroundColor: '#ffffff',
  headerBackgroundColor: '#eef3ef',
  oddRowBackgroundColor: '#ffffff',
  rowHoverColor: '#f2f9f4',
  borderColor: '#cfd8d2',
  rowBorder: { style: 'solid', width: 1, color: '#d7e0da' },
  columnBorder: { style: 'solid', width: 1, color: '#d7e0da' },
  headerRowBorder: { style: 'solid', width: 1, color: '#bfc9c2' },
  headerColumnBorder: { style: 'solid', width: 1, color: '#c8d2cc' },
  wrapperBorder: false,
  wrapperBorderRadius: 0
});

interface AddColumnHeaderParams {
  onAddColumn: () => void;
}

const AddColumnHeader: React.FC<AddColumnHeaderParams> = ({ onAddColumn }) => (
  <button
    type="button"
    className="ag-add-col-btn"
    title="Add new column"
    aria-label="Add new column"
    onClick={(e) => {
      e.stopPropagation();
      onAddColumn();
    }}
  >
    +
  </button>
);

interface DataGridSheetProps {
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
  onAddField: () => void;
  onResetColumns: () => void;
  onRenameField: (fieldId: string, name: string) => void;
  onRemoveField: (fieldId: string) => void;
  onExportCsv: () => void;
  onExportXlsx: () => void;
  onExportJsonl: () => void;
  onCopyAll: () => void;
}

export const DataGridSheet: React.FC<DataGridSheetProps> = ({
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
  onAddField,
  onResetColumns,
  onRenameField,
  onRemoveField,
  onExportCsv,
  onExportXlsx,
  onExportJsonl,
  onCopyAll
}) => {
  const [panelHeight, setPanelHeight] = useState<number | null>(null);
  const [isResizing, setIsResizing] = useState(false);
  const sectionRef = useRef<HTMLElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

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

  const badgeText = showingCollected ? (isRunning ? 'Scraping live' : 'Collected') : 'Preview';
  const candidateInfo =
    detectedCount > 1 ? `Table ${candidateIndex + 1}/${detectedCount}` : currentPreview ? 'Auto-detected' : '';

  const fieldIdsKey = draftFields.map((f) => f.id).join('\u0001');

  const columnDefs = useMemo<ColDef<ScrapedRow>[]>(() => {
    const rowNumCol: ColDef<ScrapedRow> = {
      colId: '__row_num__',
      headerName: '#',
      width: 54,
      minWidth: 48,
      maxWidth: 68,
      pinned: 'left',
      sortable: false,
      filter: false,
      resizable: false,
      suppressHeaderMenuButton: true,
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
      width: 46,
      minWidth: 46,
      maxWidth: 46,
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
      animateRows: false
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
        title="Drag to resize datatable height (double-click to reset)"
        onPointerDown={handleResizeStart}
        onDoubleClick={() => setPanelHeight(null)}
      >
        <span className="sheet-resize-grip" />
      </div>

      <div className="sheet-toolbar">
        <div className="toolbar-left">
          <span className="badge">{badgeText}</span>
          <span className="toolbar-count">
            <strong>{totalCount}</strong> rows
          </span>
          {candidateInfo && <span className="muted small">{candidateInfo}</span>}
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            title="Re-extract preview from page"
            onClick={onRefreshPreview}
          >
            ↻ Refresh
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            title="Restore originally detected columns"
            onClick={onResetColumns}
          >
            Reset columns
          </button>
        </div>

        <div className="toolbar-right">
          <button type="button" className="btn btn-sm btn-export" onClick={onExportCsv}>
            ⬇ CSV
          </button>
          <button type="button" className="btn btn-sm btn-export" onClick={onExportXlsx}>
            ⬇ Excel
          </button>
          <button type="button" className="btn btn-sm btn-secondary" onClick={onExportJsonl}>
            ⬇ JSONL
          </button>
          <button type="button" className="btn btn-sm btn-secondary" onClick={onCopyAll}>
            Copy
          </button>
        </div>
      </div>

      {!currentPreview || draftFields.length === 0 ? (
        <div className="excel-empty">
          {!hasActiveTab ? (
            <p>
              Open a normal <strong>http/https</strong> webpage in your browser, then click the OpenScrape icon.
            </p>
          ) : (
            <p>
              No repeating table or list was auto-detected. Click <strong>Pick element</strong> to select items on the
              page.
            </p>
          )}
        </div>
      ) : (
        <div className="ag-grid-full-wrap">
          <div className="ag-grid-inner">
            <AgGridReact<ScrapedRow>
              theme={excelQuartzTheme}
              rowData={rows}
              columnDefs={columnDefs}
              defaultColDef={defaultColDef}
              gridOptions={gridOptions}
              overlayNoRowsTemplate="<span class='muted'>No rows extracted yet for this selection.</span>"
            />
          </div>
        </div>
      )}
    </section>
  );
};
