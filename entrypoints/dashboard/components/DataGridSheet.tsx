import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { AgGridReact } from 'ag-grid-react';
import {
  themeQuartz,
  type ColDef,
  type GridApi,
  type GridOptions,
  type GridReadyEvent
} from 'ag-grid-community';
import type { BuiltInAiAvailability } from '../../../core/built-in-ai';
import { cleanRowsPreview, isRowCleaningActive } from '../../../core/row-cleaning';
import {
  ensureTransformParsersLoaded,
  subscribeTransformParsersLoaded
} from '../../../core/transform-parsers';
import { getVisibleFields, resolveFieldValue } from '../../../core/transforms';
import {
  VALID_GRID_PAGE_SIZES,
  type AiLanguage,
  type CapturedApiEndpoint,
  type ColumnTransform,
  type FieldDef,
  type GridPageSize,
  type RowCleaningConfig,
  type ScrapedRow,
  type SelectionPreview,
  type SessionState,
  type SiteRecipe
} from '../../../shared/types';
import type {
  ExportRunOptions,
  MediaZipExportOptions,
  WebhookExportOptions
} from '../engine/exporters';
import { AG_GRID_LOCALE_BN } from '../i18n';
import { ApiCapturePopover } from './ApiCapturePopover';
import { ColumnManagerPopover } from './ColumnManagerPopover';
import { EditableHeader } from './EditableHeader';
import { GridCleaningBar } from './GridCleaningBar';
import { AddColumnHeader, SerialSelectCell, SerialSelectHeader } from './GridSerialCells';
import { MediaZipModal } from './MediaZipModal';
import { PopupPanel } from './PopupPanel';
import { TransformPopover } from './TransformPopover';
import { WebhookExportModal } from './WebhookExportModal';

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

interface DataGridSheetProps {
  themeMode: 'light' | 'dark';
  hasActiveTab: boolean;
  currentPreview: SelectionPreview | null;
  draftFields: FieldDef[];
  columnsRevision: number;
  rows: ScrapedRow[];
  totalCount: number;
  showingCollected: boolean;
  currentPage: number;
  pageSize: GridPageSize;
  isLoadingPage?: boolean;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: GridPageSize) => void;
  isRunning: boolean;
  detectedCount: number;
  candidateIndex: number;
  rowCleaning: RowCleaningConfig;
  viewingSavedSession: SessionState | null;
  suggestedRecipe: SiteRecipe | null;
  onChangeRowCleaning: (patch: Partial<RowCleaningConfig>) => void;
  onResetRowCleaning: () => void;
  onCloseSavedSessionView: () => void;
  onResumeSavedSession: (session: SessionState) => void;
  onApplySuggestedRecipe: (recipe: SiteRecipe) => void;
  onDismissSuggestedRecipe: () => void;
  onRefreshPreview: () => void;
  onStartPicker: () => void;
  onPickListColumn: () => void;
  onPickNext: () => void;
  onAddField: () => void;
  onResetColumns: () => void;
  onRenameField: (fieldId: string, name: string) => void;
  onUpdateField: (fieldId: string, patch: Partial<FieldDef>) => void;
  onToggleFieldHidden: (fieldId: string) => void;
  onShowAllFields: () => void;
  onReorderField: (fieldId: string, direction: 'up' | 'down') => void;
  onRemoveField: (fieldId: string) => void;
  onExportCsv: (opts?: ExportRunOptions) => void;
  onExportXlsx: (opts?: ExportRunOptions) => void;
  onExportJsonl: (opts?: ExportRunOptions) => void;
  onExportJson: (opts?: ExportRunOptions) => void;
  onCopyAll: (opts?: ExportRunOptions) => void;
  onCopyMarkdown: (opts?: ExportRunOptions) => void;
  onExportMediaZip: (opts: MediaZipExportOptions) => Promise<{ downloaded: number; failed: number; total: number }>;
  onSendWebhook: (opts: WebhookExportOptions) => Promise<{ sentRows: number; batches: number; lastStatus: number }>;
  onExportSelected: (selectedRows: ScrapedRow[]) => void;
  onCopySelected: (selectedRows: ScrapedRow[]) => void;
  onDeleteSelected: (selectedIndices: number[]) => Promise<void>;
  onUpdateFieldTransforms: (fieldId: string, transforms: ColumnTransform[]) => void;
  onSplitFieldIntoColumns: (
    sourceFieldId: string,
    separator: string,
    columnNames: string[],
    hideOriginal: boolean
  ) => void;
  builtInAiAvailability: BuiltInAiAvailability;
  isBuiltInAiDownloading: boolean;
  builtInAiProgress: number | null;
  aiOutputLanguage: AiLanguage;
  onDownloadBuiltInAi: () => void;
  onEnrichColumnWithAi: (
    sourceFieldId: string,
    newColumnName: string,
    instruction: string,
    onProgress: (completed: number, total: number) => void,
    signal: AbortSignal
  ) => Promise<void>;
  apiCaptureEnabled: boolean;
  capturedApis: CapturedApiEndpoint[];
  onToggleApiCapture: () => void;
  onSelectCapturedApi: (endpoint: CapturedApiEndpoint) => void;
  onClearCapturedApis: () => void;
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
  currentPage,
  pageSize,
  isLoadingPage = false,
  onPageChange,
  onPageSizeChange,
  isRunning,
  detectedCount,
  candidateIndex,
  rowCleaning,
  viewingSavedSession,
  suggestedRecipe,
  onChangeRowCleaning,
  onResetRowCleaning,
  onCloseSavedSessionView,
  onResumeSavedSession,
  onApplySuggestedRecipe,
  onDismissSuggestedRecipe,
  onRefreshPreview,
  onStartPicker,
  onPickListColumn,
  onPickNext,
  onAddField,
  onResetColumns,
  onRenameField,
  onUpdateField,
  onToggleFieldHidden,
  onShowAllFields,
  onReorderField,
  onRemoveField,
  onExportCsv,
  onExportXlsx,
  onExportJsonl,
  onExportJson,
  onCopyAll,
  onCopyMarkdown,
  onExportMediaZip,
  onSendWebhook,
  onExportSelected,
  onCopySelected,
  onDeleteSelected,
  onUpdateFieldTransforms,
  onSplitFieldIntoColumns,
  builtInAiAvailability,
  isBuiltInAiDownloading,
  builtInAiProgress,
  aiOutputLanguage,
  onDownloadBuiltInAi,
  onEnrichColumnWithAi,
  apiCaptureEnabled,
  capturedApis,
  onToggleApiCapture,
  onSelectCapturedApi,
  onClearCapturedApis
}) => {
  const { t, i18n } = useTranslation();
  const [panelHeight, setPanelHeight] = useState<number | null>(null);
  const [isResizing, setIsResizing] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportAnchorEl, setExportAnchorEl] = useState<HTMLButtonElement | null>(null);
  const [mediaZipOpen, setMediaZipOpen] = useState(false);
  const [webhookOpen, setWebhookOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [columnsAnchorEl, setColumnsAnchorEl] = useState<HTMLButtonElement | null>(null);
  const [apiCaptureOpen, setApiCaptureOpen] = useState(false);
  const [apiCaptureAnchorEl, setApiCaptureAnchorEl] = useState<HTMLButtonElement | null>(null);
  const [transformTarget, setTransformTarget] = useState<{ fieldId: string; anchorEl: HTMLElement } | null>(null);
  const [selectedCount, setSelectedCount] = useState(0);
  const [parserTick, setParserTick] = useState(0);
  const [hasAgColumnFilter, setHasAgColumnFilter] = useState(false);
  const [agDisplayedCount, setAgDisplayedCount] = useState<number | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const gridApiRef = useRef<GridApi<ScrapedRow> | null>(null);
  const lastSelectedIndexRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  useEffect(() => {
    return subscribeTransformParsersLoaded(() => {
      setParserTick((n) => n + 1);
      gridApiRef.current?.refreshCells({ force: true });
    });
  }, []);

  useEffect(() => {
    void ensureTransformParsersLoaded(draftFields);
  }, [draftFields]);

  const handleCloseExport = useCallback(() => setExportOpen(false), []);
  const handleCloseTransform = useCallback(() => setTransformTarget(null), []);

  const baseUrl = currentPreview?.pageUrl || viewingSavedSession?.config.startUrl;
  const visibleFields = useMemo(() => getVisibleFields(draftFields), [draftFields]);

  const cleanedResult = useMemo(() => {
    void parserTick;
    return cleanRowsPreview(rows, draftFields, rowCleaning, baseUrl);
  }, [baseUrl, draftFields, parserTick, rowCleaning, rows]);

  const syncGridState = useCallback(() => {
    const api = gridApiRef.current;
    if (!api) return;
    const count = api.getSelectedNodes().length;
    setSelectedCount(count);
    if (count === 0) lastSelectedIndexRef.current = null;
    const filterModel = api.getFilterModel();
    const filterActive = Boolean(filterModel && Object.keys(filterModel).length > 0);
    setHasAgColumnFilter(filterActive);
    setAgDisplayedCount(filterActive ? api.getDisplayedRowCount() : null);
  }, []);

  const handleGridReady = useCallback(
    (event: GridReadyEvent<ScrapedRow>) => {
      gridApiRef.current = event.api;
      syncGridState();
    },
    [syncGridState]
  );

  const handleResetAllCleaning = useCallback(() => {
    gridApiRef.current?.setFilterModel(null);
    setHasAgColumnFilter(false);
    setAgDisplayedCount(null);
    onResetRowCleaning();
  }, [onResetRowCleaning]);

  const buildFilteredExportOptions = useCallback((): ExportRunOptions | undefined => {
    const api = gridApiRef.current;
    if (!hasAgColumnFilter || !api) return undefined;
    const filterModel = api.getFilterModel();
    const visible: ScrapedRow[] = [];
    api.forEachNodeAfterFilterAndSort((node) => {
      if (!node.group && node.data) {
        visible.push(node.data);
      }
    });
    return {
      gridFilteredRows: visible,
      agFilterModel: filterModel && Object.keys(filterModel).length > 0 ? filterModel : null
    };
  }, [hasAgColumnFilter]);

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

  const badgeText = viewingSavedSession
    ? t('datasets.badgeSavedDataset')
    : showingCollected
      ? isRunning
        ? t('grid.badgeScrapingLive')
        : t('grid.badgeCollected')
      : t('grid.badgePreview');

  const candidateInfo = viewingSavedSession
    ? viewingSavedSession.config.name || viewingSavedSession.id
    : detectedCount > 1
      ? t('grid.tableIndex', { current: candidateIndex + 1, total: detectedCount })
      : currentPreview
        ? t('grid.autoDetected')
        : '';

  const inlineMetaParts: string[] = [];
  if (candidateInfo) inlineMetaParts.push(candidateInfo);
  if (!viewingSavedSession) {
    if (currentPreview?.sourceKind === 'shadow') {
      inlineMetaParts.push(t('grid.sourceKinds.shadow'));
    } else if (currentPreview?.sourceKind === 'iframe' || (currentPreview?.frameId && currentPreview.frameId > 0)) {
      inlineMetaParts.push(t('grid.sourceKinds.iframe'));
    } else if (currentPreview?.sourceKind === 'embedded-json') {
      inlineMetaParts.push(
        currentPreview.sourceDetail
          ? t('grid.sourceKinds.embeddedJsonNamed', { framework: currentPreview.sourceDetail })
          : t('grid.sourceKinds.embeddedJson')
      );
    } else if (currentPreview?.sourceKind === 'api-json') {
      inlineMetaParts.push(
        currentPreview.sourceDetail
          ? t('grid.sourceKinds.apiJsonNamed', { endpoint: currentPreview.sourceDetail })
          : t('grid.sourceKinds.apiJson')
      );
    }
  }
  if (draftFields.some((f) => (f.transforms && f.transforms.length > 0) || Boolean(f.derivedFrom))) {
    inlineMetaParts.push(t('grid.transformedTag'));
  }
  const inlineMetaText = inlineMetaParts.join(' · ');

  const fieldIdsKey = visibleFields.map((f) => f.id).join('\u0001');
  const transformsKey = draftFields
    .map((f) => `${f.id}:${f.hidden ? 1 : 0}:${JSON.stringify(f.derivedFrom ?? null)}:${JSON.stringify(f.transforms ?? [])}`)
    .join('|');
  const activeTransformField = transformTarget
    ? draftFields.find((f) => f.id === transformTarget.fieldId) ?? null
    : null;
  const sampleTransformValue = activeTransformField
    ? String(
        rows.find((r) => resolveFieldValue(r, { ...activeTransformField, transforms: undefined }, draftFields, baseUrl).trim())
          ? resolveFieldValue(
              rows.find((r) => resolveFieldValue(r, { ...activeTransformField, transforms: undefined }, draftFields, baseUrl).trim())!,
              { ...activeTransformField, transforms: undefined },
              draftFields,
              baseUrl
            )
          : activeTransformField.sampleValue ?? ''
      )
    : '';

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
      valueGetter: (params) => {
        if (params.node?.rowIndex == null) return '';
        const baseOffset = showingCollected && !isRunning ? (currentPage - 1) * pageSize : 0;
        return baseOffset + params.node.rowIndex + 1;
      }
    };

    const dataCols: ColDef<ScrapedRow>[] = visibleFields.map((field) => {
      const hasComputed = Boolean((field.transforms && field.transforms.length > 0) || field.derivedFrom);
      return {
        colId: field.id,
        field: field.id,
        headerName: field.name || field.id,
        headerComponent: EditableHeader,
        headerComponentParams: {
          fieldId: field.id,
          fieldName: field.name || field.id,
          hasTransforms: hasComputed,
          onRenameColumn: onRenameField,
          onRemoveColumn: onRemoveField,
          onOpenTransforms: (id: string, anchorEl: HTMLElement) =>
            setTransformTarget((prev) => (prev?.fieldId === id ? null : { fieldId: id, anchorEl }))
        },
        flex: 1,
        minWidth: 150,
        sortable: true,
        filter: true,
        resizable: true,
        ...(hasComputed
          ? {
              valueGetter: (params) =>
                params.data ? resolveFieldValue(params.data, field, draftFields, baseUrl) : '',
              tooltipValueGetter: (params) =>
                params.data ? resolveFieldValue(params.data, field, draftFields, baseUrl) : ''
            }
          : { tooltipField: field.id })
      };
    });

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fieldIdsKey, transformsKey, columnsRevision, parserTick, baseUrl, currentPage, pageSize, showingCollected, isRunning, onRenameField, onRemoveField, onAddField]);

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

  const filtersActive = isRowCleaningActive(rowCleaning) || hasAgColumnFilter;
  const visibleRowCount = agDisplayedCount ?? cleanedResult.rows.length;
  const canResumeViewingSession = Boolean(
    viewingSavedSession &&
      (viewingSavedSession.status === 'paused' ||
        viewingSavedSession.status === 'stopped' ||
        (viewingSavedSession.config.detail?.enabled &&
          viewingSavedSession.totals.detailsSaved + viewingSavedSession.totals.detailsFailed <
            viewingSavedSession.totals.rowsSaved))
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

      {viewingSavedSession && (
        <div className="context-banner" role="status">
          <div className="context-banner-text">
            <strong>{t('datasets.viewingBannerTitle', { name: viewingSavedSession.config.name || viewingSavedSession.id })}</strong>
            <span className="datasets-meta-sep" aria-hidden="true">·</span>
            <span className="muted small tabular-nums">
              {t('units.row', { count: viewingSavedSession.totals.rowsSaved })}
            </span>
          </div>
          <div className="context-banner-actions">
            {canResumeViewingSession && !isRunning && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => onResumeSavedSession(viewingSavedSession)}
              >
                {t('datasets.resumeScrape')}
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={onCloseSavedSessionView}
            >
              {t('datasets.backToLiveTab')}
            </button>
          </div>
        </div>
      )}

      {!viewingSavedSession && suggestedRecipe && !isRunning && (
        <div className="context-banner context-banner-recipe" role="status">
          <div className="context-banner-text">
            <span>{t('recipes.matchedBanner', { name: suggestedRecipe.name })}</span>
          </div>
          <div className="context-banner-actions">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => onApplySuggestedRecipe(suggestedRecipe)}
            >
              {t('recipes.applyNow')}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={onDismissSuggestedRecipe}
            >
              {t('recipes.dismiss')}
            </button>
          </div>
        </div>
      )}

      <div className="sheet-toolbar">
        <div className="toolbar-left">
          <span className="badge">{badgeText}</span>
          <span className="toolbar-count tabular-nums">
            {filtersActive ? (
              t('grid.cleaning.showingOfTotal', { shown: visibleRowCount, total: totalCount })
            ) : (
              <Trans i18nKey="grid.rowsCount" values={{ count: totalCount }} components={{ strong: <strong /> }} />
            )}
          </span>
          {inlineMetaText && <span className="muted small">{inlineMetaText}</span>}
          {!viewingSavedSession && (
            <>
              <span className="toolbar-sep" aria-hidden="true" />
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                disabled={isRunning}
                onClick={onStartPicker}
              >
                {t('hero.pickElement')}
              </button>
              {currentPreview && currentPreview.sourceKind !== 'embedded-json' && currentPreview.sourceKind !== 'api-json' && (
                <button
                  type="button"
                  className="btn btn-sm btn-secondary"
                  disabled={isRunning}
                  title={t('grid.pickColumnTitle')}
                  onClick={onPickListColumn}
                >
                  {t('grid.pickColumn')}
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                disabled={isRunning}
                onClick={onPickNext}
              >
                {t('hero.locateNext')}
              </button>
              <button
                ref={setApiCaptureAnchorEl}
                type="button"
                className={`btn btn-sm tabular-nums ${apiCaptureEnabled ? 'btn-primary' : 'btn-ghost'}`}
                aria-haspopup="dialog"
                aria-expanded={apiCaptureOpen}
                title={t('grid.apiCapture.buttonTitle')}
                onClick={() => setApiCaptureOpen((prev) => !prev)}
              >
                {capturedApis.length > 0
                  ? t('grid.apiCapture.buttonCount', { count: capturedApis.length })
                  : apiCaptureEnabled
                    ? t('grid.apiCapture.buttonLive')
                    : t('grid.apiCapture.button')}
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
            </>
          )}
          <button
            ref={setColumnsAnchorEl}
            type="button"
            className="btn btn-sm btn-ghost tabular-nums"
            aria-haspopup="dialog"
            aria-expanded={columnsOpen}
            title={t('grid.columnsManager.buttonTitle')}
            onClick={() => setColumnsOpen((prev) => !prev)}
          >
            {visibleFields.length < draftFields.length
              ? t('grid.columnsManager.buttonCount', { visible: visibleFields.length, total: draftFields.length })
              : t('grid.columnsManager.button')}
          </button>

          {selectedCount > 0 && (
            <>
              <span className="toolbar-sep" aria-hidden="true" />
              <div className="selection-actions" role="group" aria-label={t('grid.selectedCount', { count: selectedCount })}>
                <span className="selection-count-badge tabular-nums">
                  {t('grid.selectedCount', { count: selectedCount })}
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-secondary selection-action-btn"
                  title={t('grid.copySelected')}
                  onClick={handleCopySelected}
                >
                  <span>{t('grid.copySelected')}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-secondary selection-action-btn"
                  title={t('grid.exportSelected')}
                  onClick={handleExportSelected}
                >
                  <span>{t('grid.exportSelected')}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm selection-action-btn selection-action-danger"
                  disabled={isRunning}
                  title={t('grid.deleteSelected')}
                  onClick={() => void handleDeleteSelected()}
                >
                  <span>{t('grid.deleteSelected')}</span>
                </button>
                <button
                  type="button"
                  className="selection-clear-btn"
                  title={t('grid.clearSelection')}
                  aria-label={t('grid.clearSelection')}
                  onClick={handleClearSelection}
                >
                  ×
                </button>
              </div>
            </>
          )}
        </div>

        <div className="toolbar-right">
          <div className="export-dropdown">
            <button
              ref={setExportAnchorEl}
              type="button"
              className="btn btn-sm btn-export export-trigger"
              aria-haspopup="menu"
              aria-expanded={exportOpen}
              onClick={() => setExportOpen((prev) => !prev)}
            >
              <span>
                {filtersActive
                  ? t('grid.exportFilteredTrigger', { count: visibleRowCount })
                  : t('grid.exportMenu')}
              </span>
              <span className="export-caret" aria-hidden="true">
                ▾
              </span>
            </button>
            <PopupPanel
              open={exportOpen}
              anchorEl={exportAnchorEl}
              onClose={handleCloseExport}
              ariaLabel={t('grid.exportMenu')}
              role="menu"
              placement="bottom-end"
              className="export-menu-panel"
            >
              <button
                type="button"
                role="menuitem"
                className="export-menu-item"
                onClick={() => {
                  setExportOpen(false);
                  onExportCsv(buildFilteredExportOptions());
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
                  onExportXlsx(buildFilteredExportOptions());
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
                  onExportJsonl(buildFilteredExportOptions());
                }}
              >
                {t('grid.exportJsonl')}
              </button>
              <button
                type="button"
                role="menuitem"
                className="export-menu-item"
                onClick={() => {
                  setExportOpen(false);
                  onExportJson(buildFilteredExportOptions());
                }}
              >
                {t('grid.exportJson')}
              </button>
              <div className="export-menu-divider" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="export-menu-item"
                onClick={() => {
                  setExportOpen(false);
                  onCopyAll(buildFilteredExportOptions());
                }}
              >
                {t('grid.copy')}
              </button>
              <button
                type="button"
                role="menuitem"
                className="export-menu-item"
                onClick={() => {
                  setExportOpen(false);
                  onCopyMarkdown(buildFilteredExportOptions());
                }}
              >
                {t('grid.copyMarkdown')}
              </button>
              <div className="export-menu-divider" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="export-menu-item"
                onClick={() => {
                  setExportOpen(false);
                  setMediaZipOpen(true);
                }}
              >
                {t('grid.exportMediaZip')}
              </button>
              <button
                type="button"
                role="menuitem"
                className="export-menu-item"
                onClick={() => {
                  setExportOpen(false);
                  setWebhookOpen(true);
                }}
              >
                {t('grid.sendWebhook')}
              </button>
              {filtersActive && (
                <>
                  <div className="export-menu-divider" role="separator" />
                  <button
                    type="button"
                    role="menuitem"
                    className="export-menu-item muted"
                    onClick={() => {
                      setExportOpen(false);
                      onExportCsv({ unfiltered: true });
                    }}
                  >
                    {t('grid.exportAllUnfilteredCsv')}
                  </button>
                </>
              )}
            </PopupPanel>
          </div>
        </div>
      </div>

      {visibleFields.length > 0 && (
        <GridCleaningBar
          visibleFields={visibleFields}
          cleaning={rowCleaning}
          hiddenEmptyCount={cleanedResult.hiddenEmptyCount}
          duplicateCount={cleanedResult.duplicateCount}
          quickFilteredCount={cleanedResult.quickFilteredCount}
          hasAgColumnFilter={hasAgColumnFilter}
          onChangeCleaning={onChangeRowCleaning}
          onResetCleaning={handleResetAllCleaning}
        />
      )}

      {(!currentPreview && !viewingSavedSession) || visibleFields.length === 0 ? (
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
        <div className="ag-grid-full-wrap flex flex-col">
          <div className="ag-grid-inner flex-1 min-h-0">
            <AgGridReact<ScrapedRow>
              theme={themeMode === 'dark' ? excelQuartzDarkTheme : excelQuartzLightTheme}
              rowData={cleanedResult.rows}
              columnDefs={columnDefs}
              defaultColDef={defaultColDef}
              gridOptions={gridOptions}
              onGridReady={handleGridReady}
              onSelectionChanged={syncGridState}
              onFilterChanged={syncGridState}
              onModelUpdated={syncGridState}
              localeText={i18n.language === 'bn' ? AG_GRID_LOCALE_BN : undefined}
              overlayNoRowsTemplate={`<span class='muted'>${t('grid.noRowsOverlay')}</span>`}
            />
          </div>
          {showingCollected && totalCount > 0 && (() => {
            const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
            const safePage = Math.max(1, Math.min(currentPage, totalPages));
            const rangeStart = isRunning
              ? Math.max(1, totalCount - rows.length + 1)
              : Math.min(totalCount, (safePage - 1) * pageSize + 1);
            const rangeEnd = isRunning
              ? totalCount
              : Math.min(totalCount, rangeStart + Math.max(0, rows.length - 1));
            return (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--panel-muted)] px-3 py-1.5 text-xs text-[var(--muted)]">
                <span className="tabular-nums">
                  {t('grid.pagination.showingRange', {
                    start: rangeStart.toLocaleString(),
                    end: rangeEnd.toLocaleString(),
                    total: totalCount.toLocaleString()
                  })}
                </span>
                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-1.5">
                    <span>{t('grid.pagination.pageSize')}</span>
                    <select
                      className="select !h-7 !min-w-0 !px-2 !py-0 text-xs tabular-nums"
                      aria-label={t('grid.pagination.pageSize')}
                      disabled={isRunning || isLoadingPage}
                      value={pageSize}
                      onChange={(e) => onPageSizeChange(Number(e.target.value) as GridPageSize)}
                    >
                      {VALID_GRID_PAGE_SIZES.map((sz) => (
                        <option key={sz} value={sz}>
                          {sz}
                        </option>
                      ))}
                    </select>
                  </label>
                  {totalPages > 1 && (
                    <div className="flex items-center gap-1" role="navigation" aria-label={t('grid.pagination.aria')}>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost !px-2 tabular-nums"
                        disabled={isRunning || isLoadingPage || safePage <= 1}
                        title={t('grid.pagination.first')}
                        onClick={() => onPageChange(1)}
                      >
                        «
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost !px-2"
                        disabled={isRunning || isLoadingPage || safePage <= 1}
                        title={t('grid.pagination.prev')}
                        onClick={() => onPageChange(safePage - 1)}
                      >
                        {t('grid.pagination.prev')}
                      </button>
                      <span className="px-1.5 font-medium text-[var(--text)] tabular-nums">
                        {t('grid.pagination.pageOf', { page: safePage, totalPages })}
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost !px-2"
                        disabled={isRunning || isLoadingPage || safePage >= totalPages}
                        title={t('grid.pagination.next')}
                        onClick={() => onPageChange(safePage + 1)}
                      >
                        {t('grid.pagination.next')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost !px-2 tabular-nums"
                        disabled={isRunning || isLoadingPage || safePage >= totalPages}
                        title={t('grid.pagination.last')}
                        onClick={() => onPageChange(totalPages)}
                      >
                        »
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })()}
        </div>
      )}
      <ColumnManagerPopover
        open={columnsOpen}
        anchorEl={columnsAnchorEl}
        fields={draftFields}
        isRunning={isRunning}
        canPickColumn={Boolean(
          !viewingSavedSession &&
            currentPreview &&
            currentPreview.sourceKind !== 'embedded-json' &&
            currentPreview.sourceKind !== 'api-json'
        )}
        onToggleHidden={onToggleFieldHidden}
        onShowAll={onShowAllFields}
        onReorder={onReorderField}
        onUpdateField={onUpdateField}
        onPickColumn={onPickListColumn}
        onAddField={onAddField}
        onResetColumns={onResetColumns}
        onClose={() => setColumnsOpen(false)}
      />
      <ApiCapturePopover
        open={apiCaptureOpen}
        anchorEl={apiCaptureAnchorEl}
        enabled={apiCaptureEnabled}
        endpoints={capturedApis}
        isRunning={isRunning}
        onToggleCapture={onToggleApiCapture}
        onSelectEndpoint={onSelectCapturedApi}
        onClear={onClearCapturedApis}
        onClose={() => setApiCaptureOpen(false)}
      />
      {activeTransformField && transformTarget && (
        <TransformPopover
          field={activeTransformField}
          anchorEl={transformTarget.anchorEl}
          sampleValue={sampleTransformValue}
          baseUrl={baseUrl}
          builtInAiAvailability={builtInAiAvailability}
          isBuiltInAiDownloading={isBuiltInAiDownloading}
          builtInAiProgress={builtInAiProgress}
          aiOutputLanguage={aiOutputLanguage}
          onDownloadBuiltInAi={onDownloadBuiltInAi}
          onEnrichColumnWithAi={onEnrichColumnWithAi}
          onUpdateTransforms={onUpdateFieldTransforms}
          onSplitIntoColumns={onSplitFieldIntoColumns}
          onClose={handleCloseTransform}
        />
      )}
      <MediaZipModal
        open={mediaZipOpen}
        fields={draftFields}
        runOpts={buildFilteredExportOptions()}
        onExportMediaZip={onExportMediaZip}
        onClose={() => setMediaZipOpen(false)}
      />
      <WebhookExportModal
        open={webhookOpen}
        runOpts={buildFilteredExportOptions()}
        onSendWebhook={onSendWebhook}
        onClose={() => setWebhookOpen(false)}
      />
    </section>
  );
};
