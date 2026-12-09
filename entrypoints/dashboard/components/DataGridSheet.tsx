import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { AgGridReact } from 'ag-grid-react';
import { themeQuartz, type ColDef, type GridOptions } from 'ag-grid-community';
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
      +
    </button>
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
  onCopyAll
}) => {
  const { t, i18n } = useTranslation();
  const [panelHeight, setPanelHeight] = useState<number | null>(null);
  const [isResizing, setIsResizing] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const sectionRef = useRef<HTMLElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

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
      if (event.key === "Escape") setExportOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [exportOpen]);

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
            {t("hero.pickElement")}
          </button>
          <button
            type="button"
            className="btn btn-sm bg-(--ink)"
            disabled={isRunning}
            onClick={onPickNext}
          >
            {t("hero.locateNext")}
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
              <span>{t("grid.exportMenu")}</span>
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
                  {t("grid.exportCsv")}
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
                  {t("grid.exportExcel")}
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
                  {t("grid.exportJsonl")}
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
                  {t("grid.copy")}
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
              localeText={i18n.language === 'bn' ? AG_GRID_LOCALE_BN : undefined}
              overlayNoRowsTemplate={`<span class='muted'>${t('grid.noRowsOverlay')}</span>`}
            />
          </div>
        </div>
      )}
    </section>
  );
};
