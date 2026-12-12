import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { enrichColumnValuesWithBuiltInAi } from '../../../core/built-in-ai';
import { filterPromptableFrames } from '../../../core/frame-filter';
import { extractRowsFromApiPayload } from '../../../core/json-api';
import { DEFAULT_ROW_CLEANING } from '../../../core/row-cleaning';
import { generateSmartSessionName } from '../../../core/session-name';
import {
  canResumePausedSession,
  isRecoveryPausedSession,
  sessionMatchesPreview
} from '../../../core/session-state';
import { resolveFieldValue } from '../../../core/transforms';
import { buildSiteAccessState, toOriginPattern } from '../../../shared/permissions';
import type {
  DashboardAutoInspectResponse,
  DashboardGetActiveTabResponse,
  DashboardGetCapturedApisResponse,
  DashboardGetDraftResponse,
  DashboardGetSettingsResponse,
  DashboardPickActionResponse,
  DashboardPickListColumnResponse,
  DashboardPickNextResponse,
  DashboardPreviewSelectionResponse,
  DashboardReplayApiFetchResponse,
  DashboardSaveDraftResponse,
  DashboardSetApiCaptureResponse,
  DashboardStartPickerResponse,
  FrameInfo
} from '../../../shared/protocol';
import type {
  CapturedApiEndpoint,
  ConnectionStatus,
  DatasetExportFormat,
  ElementDna,
  FieldDef,
  GridPageSize,
  PreExtractAction,
  RowCleaningConfig,
  ScrapedRow,
  SelectionPreview,
  SessionDraft,
  SessionState,
  SiteRecipe,
  StoredRow,
  TargetTab
} from '../../../shared/types';
import {
  clearAllData,
  deleteSession,
  deleteSessionRowsByFingerprints,
  getAllSessionRows,
  getSessionRowsPage,
  putRows,
  putSession
} from '../../../storage/db';
import {
  clearAllOpfsExports,
  copyDataToClipboard,
  copyMarkdownTableToClipboard,
  copySelectedRowsToClipboard,
  deleteSessionOpfsExports,
  downloadLogsForSession,
  exportCsvData,
  exportJsonArrayData,
  exportJsonlData,
  exportMediaZipData,
  exportSavedSession,
  exportSelectedRowsCsv,
  exportXlsxData,
  sendWebhookBatchData,
  type ExportContext,
  type ExportRunOptions,
  type MediaZipExportOptions,
  type OpfsExportTracker,
  type WebhookExportOptions
} from '../engine/exporters';
import { createEngineLogger } from '../engine/logging';
import { extractCurrentPage } from '../engine/runner';
import {
  DEFAULT_SETTINGS,
  formatRuntimeError,
  mergeDetailPreviewIntoRows,
  nowIso,
  type AdvancedSettings,
  type LabelSpec,
  type ScrapeMode,
  type UiCrawlMode
} from '../engine/types';
import i18nInstance, { setActiveLanguage } from '../i18n';
import { useBuiltInAi } from './useBuiltInAi';
import { useDetailDiscovery } from './useDetailDiscovery';
import { useExtensionConfig } from './useExtensionConfig';
import { useFieldDrafts } from './useFieldDrafts';
import { useFrameInspection } from './useFrameInspection';
import { useRecipes } from './useRecipes';
import { useSessionRunner } from './useSessionRunner';
import { useUrlQueue } from './useUrlQueue';

export type { AdvancedSettings, ScrapeMode, UiCrawlMode };

export function useScraperEngine() {
  const { t, i18n } = useTranslation();

  const [activeTab, setActiveTab] = useState<TargetTab | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('idle');
  const [connectionSpec, setConnectionSpec] = useState<LabelSpec>(() => ({
    render: (tr) => tr('connection.idle')
  }));
  const [activeSession, setActiveSession] = useState<SessionState | null>(null);
  const [viewingSavedSessionId, setViewingSavedSessionId] = useState<string | null>(null);
  const [sessionRows, setSessionRows] = useState<ScrapedRow[]>([]);
  const [sessionRowEntries, setSessionRowEntries] = useState<StoredRow[]>([]);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [isLoadingPage, setIsLoadingPage] = useState<boolean>(false);
  const [rowCleaning, setRowCleaning] = useState<RowCleaningConfig>(DEFAULT_ROW_CLEANING);
  const [runMessageSpec, setRunMessageSpec] = useState<LabelSpec>(() => ({
    render: (tr) => tr('messages.inspectingPage')
  }));
  const [draftStatusSpec, setDraftStatusSpec] = useState<LabelSpec>(() => ({ render: () => '' }));
  const [savedDraft, setSavedDraft] = useState<SessionDraft | null>(null);
  const [apiCaptureEnabled, setApiCaptureEnabled] = useState<boolean>(false);
  const [capturedApis, setCapturedApis] = useState<CapturedApiEndpoint[]>([]);
  const [settings, setSettings] = useState<AdvancedSettings>(DEFAULT_SETTINGS);

  const activeTabRef = useRef<TargetTab | null>(null);
  const activeSessionRef = useRef<SessionState | null>(null);
  const viewingSavedSessionIdRef = useRef<string | null>(null);
  const sessionRowEntriesRef = useRef<StoredRow[]>([]);
  const currentPageRef = useRef<number>(1);
  const rowCleaningRef = useRef<RowCleaningConfig>(DEFAULT_ROW_CLEANING);
  const settingsRef = useRef<AdvancedSettings>(DEFAULT_SETTINGS);
  const nextDnaRef = useRef<ElementDna | undefined>(undefined);
  const opfsTrackerRef = useRef<OpfsExportTracker>({ signature: null });
  const runLoopForwardRef = useRef<Promise<void> | null>(null);

  activeTabRef.current = activeTab;
  activeSessionRef.current = activeSession;
  viewingSavedSessionIdRef.current = viewingSavedSessionId;
  sessionRowEntriesRef.current = sessionRowEntries;
  currentPageRef.current = currentPage;
  rowCleaningRef.current = rowCleaning;
  settingsRef.current = settings;

  const setRunMessage = useCallback((value: string | ((tr: TFunction) => string)) => {
    setRunMessageSpec({
      render: typeof value === 'function' ? value : (tr) => formatRuntimeError(tr, value)
    });
  }, []);

  const setDraftStatus = useCallback((value: string | ((tr: TFunction) => string)) => {
    setDraftStatusSpec({
      render: typeof value === 'function' ? value : () => value
    });
  }, []);

  const setConn = useCallback((status: ConnectionStatus, labelRender?: (tr: TFunction) => string) => {
    setConnectionStatus(status);
    setConnectionSpec({
      render:
        labelRender ??
        ((tr) =>
          tr(
            `connection.${
              status === 'idle'
                ? 'idle'
                : status === 'connecting'
                  ? 'inspecting'
                  : status === 'connected'
                    ? 'connected'
                    : 'error'
            }`
          ))
    });
  }, []);

  const extConfig = useExtensionConfig({
    activeTabRef,
    runLoopRef: runLoopForwardRef,
    settingsRef,
    setSettings,
    setConn,
    setRunMessage
  });

  const drafts = useFieldDrafts({
    activeTabRef,
    activeSessionRef,
    viewingSavedSessionIdRef,
    setActiveSession,
    settingsRef,
    setSettings,
    opfsTrackerRef,
    setRunMessage
  });

  const updateRowCleaning = useCallback((patch: Partial<RowCleaningConfig>) => {
    setRowCleaning((prev) => {
      const next = { ...prev, ...patch };
      rowCleaningRef.current = next;
      return next;
    });
  }, []);

  const resetRowCleaning = useCallback(() => {
    rowCleaningRef.current = DEFAULT_ROW_CLEANING;
    setRowCleaning(DEFAULT_ROW_CLEANING);
  }, []);

  const frameInspector = useFrameInspection();
  const builtInAi = useBuiltInAi(
    true,
    extConfig.extensionSettings.aiInputLanguage ?? 'en',
    extConfig.extensionSettings.aiOutputLanguage ?? 'en'
  );

  const logger = useMemo(
    () => createEngineLogger(() => extConfig.extensionSettingsRef.current),
    [extConfig.extensionSettingsRef]
  );

  const sessionNameCustomRef = useRef(false);
  const lastNamedUrlRef = useRef<string | null>(null);

  const updateTab = useCallback(
    (tab: TargetTab | null) => {
      activeTabRef.current = tab;
      setActiveTab(tab);
      if (tab) {
        if (lastNamedUrlRef.current !== tab.url) {
          lastNamedUrlRef.current = tab.url;
          sessionNameCustomRef.current = false;
        }
        const origin = toOriginPattern(tab.url);
        const granted = Boolean(origin && extConfig.grantedOriginsRef.current.includes(origin));
        extConfig.setSiteAccess((prev) =>
          buildSiteAccessState(tab.url, granted, granted ? false : prev.origin === origin && prev.needsGrant)
        );
        document.title = i18nInstance.t('app.titleWithTab', { title: tab.title || tab.url });
        setSettings((prev) => {
          const patchUrl = !prev.urlTemplate.trim() ? { urlTemplate: tab.url } : null;
          const nextName = !sessionNameCustomRef.current
            ? generateSmartSessionName({
                url: tab.url,
                pageTitle: tab.title,
                scrapeMode: prev.scrapeMode
              })
            : prev.sessionName;
          if (!patchUrl && nextName === prev.sessionName) return prev;
          const next = { ...prev, ...(patchUrl ?? {}), sessionName: nextName };
          settingsRef.current = next;
          return next;
        });
      } else {
        extConfig.setSiteAccess({ origin: null, hostname: null, granted: false, needsGrant: false });
        document.title = i18nInstance.t('app.name');
      }
    },
    [extConfig]
  );

  const updateSettings = useCallback(
    (patch: Partial<AdvancedSettings>) => {
      if (Object.prototype.hasOwnProperty.call(patch, 'sessionName')) {
        sessionNameCustomRef.current = Boolean(patch.sessionName && patch.sessionName.trim().length > 0);
      }
      setSettings((prev) => {
        const next = { ...prev, ...patch };
        if ('nextSelector' in patch && patch.nextSelector !== prev.nextSelector) {
          nextDnaRef.current = undefined;
        }
        const patchTouchesDetailUrl = Object.prototype.hasOwnProperty.call(patch, 'detailUrlFieldId');
        const switchedToDetails = Object.prototype.hasOwnProperty.call(patch, 'scrapeMode') && patch.scrapeMode === 'details';
        if (next.scrapeMode === 'details' && !next.detailUrlFieldId && (!patchTouchesDetailUrl || switchedToDetails)) {
          const preview = drafts.currentPreviewRef.current;
          const linkField =
            preview?.fields.find((f) => f.kind === 'link') || preview?.fields.find((f) => /url|link/i.test(f.name));
          if (linkField) next.detailUrlFieldId = linkField.id;
        }
        settingsRef.current = next;
        return next;
      });
    },
    [drafts.currentPreviewRef]
  );

  const regenerateSessionName = useCallback(() => {
    sessionNameCustomRef.current = false;
    const preview = drafts.currentPreviewRef.current;
    const tab = activeTabRef.current;
    const generated = generateSmartSessionName({
      url: preview?.pageUrl || tab?.url,
      pageTitle: preview?.pageTitle || tab?.title,
      scrapeMode: settingsRef.current.scrapeMode,
      candidateIndex: drafts.candidateIndex
    });
    setSettings((prev) => {
      if (prev.sessionName === generated) return prev;
      const next = { ...prev, sessionName: generated };
      settingsRef.current = next;
      return next;
    });
  }, [drafts.candidateIndex, drafts.currentPreviewRef]);

  useEffect(() => {
    if (sessionNameCustomRef.current || viewingSavedSessionId || runLoopForwardRef.current) return;
    const preview = drafts.currentPreview;
    const url = preview?.pageUrl || activeTab?.url;
    const pageTitle = preview?.pageTitle || activeTab?.title;
    if (!url && !pageTitle) return;
    const generated = generateSmartSessionName({
      url,
      pageTitle,
      scrapeMode: settings.scrapeMode,
      candidateIndex: drafts.candidateIndex
    });
    setSettings((prev) => {
      if (prev.sessionName === generated) return prev;
      const next = { ...prev, sessionName: generated };
      settingsRef.current = next;
      return next;
    });
  }, [
    activeTab?.title,
    activeTab?.url,
    drafts.candidateIndex,
    drafts.currentPreview,
    settings.scrapeMode,
    viewingSavedSessionId
  ]);

  const filteredUngrantedFrames = useMemo(
    () =>
      filterPromptableFrames(
        frameInspector.ungrantedCrossOriginFrames,
        extConfig.extensionSettings.skipAdAnalyticsFrames !== false
      ),
    [extConfig.extensionSettings.skipAdAnalyticsFrames, frameInspector.ungrantedCrossOriginFrames]
  );

  const urlQueueHelper = useUrlQueue(updateSettings);

  useEffect(() => {
    if (activeTab) {
      document.title = t('app.titleWithTab', { title: activeTab.title || activeTab.url });
    } else {
      document.title = t('app.name');
    }
  }, [activeTab, i18n.language, t]);

  const autoInspectTab = useCallback(
    async (tab: TargetTab, explicitFrameId?: number): Promise<SelectionPreview | null> => {
      const session = activeSessionRef.current;
      if (session && session.status === 'paused') {
        setConn('connected', (tr) => tr('connection.ready'));
        return null;
      }
      const targetFrameId =
        explicitFrameId !== undefined
          ? explicitFrameId
          : drafts.currentPreviewRef.current?.pageUrl === tab.url
            ? frameInspector.selectedFrameIdRef.current
            : 0;
      if (explicitFrameId === undefined && targetFrameId !== frameInspector.selectedFrameIdRef.current) {
        frameInspector.selectFrame(0);
      }
      const ext = extConfig.extensionSettingsRef.current;
      setConn('connecting', (tr) => tr('connection.inspecting'));
      setRunMessage((tr) => tr('messages.inspectingTables'));
      const res = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_AUTO_INSPECT',
        tabId: tab.id,
        frameId: targetFrameId > 0 ? targetFrameId : undefined,
        maxRows: ext.maxPreviewRows,
        highlight: ext.highlightOnInspect,
        detectNext: ext.autoDetectNext
      })) as DashboardAutoInspectResponse;

      const freshFrames = await frameInspector.refreshFrames(tab.id);

      if (!res.ok) {
        drafts.setDetectedCandidates([]);
        drafts.setCandidateIndex(0);
        drafts.setCurrentPreview(null);
        drafts.setDraftFields([]);
        if (extConfig.handlePermissionRequiredError(res.error, tab.url)) return null;
        setConn('error', (tr) => tr('connection.disconnected'));
        setRunMessage(res.error);
        return null;
      }

      const tabOrigin = toOriginPattern(tab.url);
      extConfig.setSiteAccess(
        buildSiteAccessState(tab.url, Boolean(tabOrigin && extConfig.grantedOriginsRef.current.includes(tabOrigin)), false)
      );

      const candidates = res.value.candidates;
      if (candidates.length === 0 && explicitFrameId === undefined && targetFrameId === 0) {
        const grantedCrossOrigin = freshFrames.filter((f) => f.frameId > 0 && f.isCrossOrigin && !f.requiresPermission);
        for (const frame of grantedCrossOrigin) {
          const subRes = (await browser.runtime.sendMessage({
            type: 'DASHBOARD_AUTO_INSPECT',
            tabId: tab.id,
            frameId: frame.frameId,
            maxRows: ext.maxPreviewRows,
            highlight: ext.highlightOnInspect,
            detectNext: ext.autoDetectNext
          })) as DashboardAutoInspectResponse;
          if (subRes.ok && subRes.value.candidates.length > 0) {
            frameInspector.selectFrame(frame.frameId);
            drafts.setDetectedCandidates(subRes.value.candidates);
            drafts.setCandidateIndex(0);
            if (subRes.value.suggestedNext && !settingsRef.current.nextSelector.trim()) {
              nextDnaRef.current = subRes.value.suggestedNext.dna;
              setSettings((prev) => {
                const next = { ...prev, nextSelector: subRes.value.suggestedNext!.selector };
                settingsRef.current = next;
                return next;
              });
            }
            const firstSub = subRes.value.candidates[0];
            setConn('connected', (tr) => tr('connection.ready'));
            drafts.applyPreview(firstSub);
            setRunMessage((tr) =>
              tr('messages.foundItems', {
                items: tr('units.item', { count: firstSub.itemCount }),
                columns: tr('units.column', { count: firstSub.fields.length })
              })
            );
            return firstSub;
          }
        }
      }

      drafts.setDetectedCandidates(candidates);
      drafts.setCandidateIndex(0);

      if (res.value.suggestedNext && !settingsRef.current.nextSelector.trim()) {
        nextDnaRef.current = res.value.suggestedNext.dna;
        setSettings((prev) => {
          const next = { ...prev, nextSelector: res.value.suggestedNext!.selector };
          settingsRef.current = next;
          return next;
        });
      }

      if (candidates.length > 0) {
        setConn('connected', (tr) => tr('connection.ready'));
        const first = candidates[0];
        drafts.applyPreview(first);
        setRunMessage((tr) =>
          tr('messages.foundItems', {
            items: tr('units.item', { count: first.itemCount }),
            columns: tr('units.column', { count: first.fields.length })
          })
        );
        return first;
      }

      setConn('connected', (tr) => tr('connection.connected'));
      drafts.setCurrentPreview(null);
      drafts.setDraftFields([]);
      setRunMessage((tr) => tr('messages.noTableDetected'));
      return null;
    },
    [drafts, extConfig, frameInspector, setConn, setRunMessage]
  );

  const refreshActiveTab = useCallback(
    async (forceInspect = false): Promise<SelectionPreview | null> => {
      if (runLoopForwardRef.current) return drafts.currentPreviewRef.current;
      const prevTab = activeTabRef.current;
      setConn('connecting', (tr) => tr('connection.checkingTab'));
      const response = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_GET_ACTIVE_TAB'
      })) as DashboardGetActiveTabResponse;

      if (!response.ok) {
        setConn('error', (tr) => tr('connection.error'));
        updateTab(null);
        setRunMessage((tr) => tr('messages.detectTabFailed', { error: response.error }));
        return null;
      }

      const nextTab = response.value.tab;
      updateTab(nextTab);
      if (!nextTab) {
        frameInspector.clearFrames();
        setConn('idle', (tr) => tr('connection.noTab'));
        drafts.setDetectedCandidates([]);
        drafts.setCurrentPreview(null);
        drafts.setDraftFields([]);
        setRunMessage((tr) => tr('messages.openHttpTab'));
        return null;
      }

      const tabOrUrlChanged = !prevTab || prevTab.id !== nextTab.id || prevTab.url !== nextTab.url;
      if (tabOrUrlChanged && frameInspector.selectedFrameIdRef.current !== 0) {
        frameInspector.selectFrame(0);
      }

      const existingPreview = drafts.currentPreviewRef.current;
      if (
        !forceInspect &&
        existingPreview &&
        (existingPreview.pageUrl === nextTab.url || (Boolean(existingPreview.frameId) && !tabOrUrlChanged))
      ) {
        setConn('connected', (tr) => tr('connection.ready'));
        return existingPreview;
      }

      if (!forceInspect && !extConfig.extensionSettingsRef.current.autoInspectOnOpen) {
        setConn('connected', (tr) => tr('connection.ready'));
        setRunMessage((tr) => tr('messages.autoInspectOff'));
        return null;
      }

      return await autoInspectTab(nextTab);
    },
    [autoInspectTab, drafts, extConfig.extensionSettingsRef, frameInspector, setConn, setRunMessage, updateTab]
  );

  const pickedDetailTabUrlRef = useRef<string | null>(null);

  const runner = useSessionRunner({
    logger,
    opfsTrackerRef,
    activeTabRef,
    activeSessionRef,
    currentPreviewRef: drafts.currentPreviewRef,
    draftFieldsRef: drafts.draftFieldsRef,
    detailFieldsRef: drafts.detailFieldsRef,
    settingsRef,
    extensionSettingsRef: extConfig.extensionSettingsRef,
    siteAccessRef: extConfig.siteAccessRef,
    nextDnaRef,
    selectedFrameIdRef: frameInspector.selectedFrameIdRef,
    pickedDetailTabUrlRef,
    setActiveSession,
    setSessionRows,
    setSessionRowEntries,
    setCurrentPage,
    setDraftFields: drafts.setDraftFields,
    setOriginalFields: drafts.setOriginalFields,
    setDetailFields: drafts.setDetailFields,
    setSettings,
    setConn,
    setRunMessage,
    updateTab,
    ensurePreviewFromSession: drafts.ensurePreviewFromSession,
    ensureOriginsOnGesture: extConfig.ensureOriginsOnGesture,
    refreshActiveTab,
    refreshStorageSummary: extConfig.refreshStorageSummary
  });

  runLoopForwardRef.current = runner.runLoopRef.current;

  const detailDiscovery = useDetailDiscovery({
    runnerContext: runner.runnerContext,
    activeTabRef,
    currentPreviewRef: drafts.currentPreviewRef,
    draftFieldsRef: drafts.draftFieldsRef,
    detailFieldsRef: drafts.detailFieldsRef,
    detailPreviewByUrlRef: drafts.detailPreviewByUrlRef,
    settingsRef,
    runLoopRef: runner.runLoopRef,
    isRunning: runner.isRunning,
    setDetailFields: drafts.setDetailFields,
    setDetailPreviewByUrl: drafts.setDetailPreviewByUrl,
    setSettings,
    setColumnsRevision: drafts.setColumnsRevision,
    setConn,
    setRunMessage,
    updateTab,
    refreshActiveTab,
    ensureOriginsOnGesture: extConfig.ensureOriginsOnGesture,
    handlePermissionRequiredError: extConfig.handlePermissionRequiredError
  });

  pickedDetailTabUrlRef.current = detailDiscovery.pickedDetailTabUrlRef.current;

  const clearHistory = useCallback(async () => {
    if (runner.runLoopRef.current) return;
    await clearAllData();
    await clearAllOpfsExports(opfsTrackerRef.current);
    viewingSavedSessionIdRef.current = null;
    setViewingSavedSessionId(null);
    activeSessionRef.current = null;
    setActiveSession(null);
    setSessionRowEntries([]);
    setSessionRows([]);
    setCurrentPage(1);
    runner.setRecovery(null);
    await extConfig.refreshStorageSummary();
    setRunMessage((tr) => tr('messages.historyCleared'));
  }, [extConfig, runner, setRunMessage]);

  const pageSize: GridPageSize = extConfig.extensionSettings.gridPageSize ?? 500;

  const loadSessionPage = useCallback(
    async (sessionId: string, page: number, size: number) => {
      setIsLoadingPage(true);
      try {
        const stored = await getSessionRowsPage(sessionId, page, size);
        currentPageRef.current = page;
        setCurrentPage(page);
        sessionRowEntriesRef.current = stored;
        setSessionRowEntries(stored);
        setSessionRows(stored.map((r) => r.data));
      } finally {
        setIsLoadingPage(false);
      }
    },
    []
  );

  const goToPage = useCallback(
    async (page: number) => {
      if (runner.runLoopRef.current) return;
      const session = activeSessionRef.current;
      if (!session) return;
      const size = extConfig.extensionSettingsRef.current.gridPageSize ?? 500;
      const totalPages = Math.max(1, Math.ceil(session.totals.rowsSaved / size));
      const clamped = Math.max(1, Math.min(totalPages, Math.floor(page)));
      await loadSessionPage(session.id, clamped, size);
    },
    [extConfig.extensionSettingsRef, loadSessionPage, runner.runLoopRef]
  );

  const changePageSize = useCallback(
    async (nextSize: GridPageSize) => {
      extConfig.updateExtensionSettings({ gridPageSize: nextSize });
      const session = activeSessionRef.current;
      if (session && !runner.runLoopRef.current) {
        await loadSessionPage(session.id, 1, nextSize);
      }
    },
    [extConfig, loadSessionPage, runner.runLoopRef]
  );

  const downloadSavedSession = useCallback(
    async (session: SessionState, format: DatasetExportFormat = 'csv') => {
      await exportSavedSession(session, format, extConfig.extensionSettingsRef.current, setRunMessage);
    },
    [extConfig.extensionSettingsRef, setRunMessage]
  );

  const openSavedSession = useCallback(
    async (session: SessionState) => {
      if (runner.runLoopRef.current) return;
      const size = extConfig.extensionSettingsRef.current.gridPageSize ?? 500;
      const stored = await getSessionRowsPage(session.id, 1, size);
      viewingSavedSessionIdRef.current = session.id;
      setViewingSavedSessionId(session.id);
      activeSessionRef.current = session;
      setActiveSession(session);
      currentPageRef.current = 1;
      setCurrentPage(1);
      sessionRowEntriesRef.current = stored;
      setSessionRowEntries(stored);
      setSessionRows(stored.map((r) => r.data));

      const restoredFields = session.config.fields.map((f) => ({ ...f }));
      drafts.draftFieldsRef.current = restoredFields;
      drafts.setDraftFields(restoredFields);
      drafts.setOriginalFields(restoredFields.map((f) => ({ ...f })));

      const restoredDetails = (session.config.detail?.fields ?? []).map((f) => ({ ...f }));
      drafts.detailFieldsRef.current = restoredDetails;
      drafts.setDetailFields(restoredDetails);
      drafts.setColumnsRevision((r) => r + 1);

      setSettings((prev) => {
        const next: AdvancedSettings = {
          ...prev,
          scrapeMode: session.config.detail?.enabled ? 'details' : 'list',
          detailUrlFieldId: session.config.detail?.urlFieldId ?? prev.detailUrlFieldId
        };
        settingsRef.current = next;
        return next;
      });
      resetRowCleaning();
      setRunMessage((tr) =>
        tr('datasets.openedInGridMessage', {
          name: session.config.name || session.id,
          rows: tr('units.row', { count: session.totals.rowsSaved })
        })
      );
    },
    [drafts, extConfig.extensionSettingsRef, resetRowCleaning, runner.runLoopRef, setRunMessage]
  );

  const closeSavedSessionView = useCallback(async () => {
    viewingSavedSessionIdRef.current = null;
    setViewingSavedSessionId(null);
    resetRowCleaning();
    if (activeSessionRef.current && !sessionMatchesPreview(activeSessionRef.current, drafts.currentPreviewRef.current)) {
      activeSessionRef.current = null;
      setActiveSession(null);
      setSessionRowEntries([]);
      setSessionRows([]);
      setCurrentPage(1);
    }
    await refreshActiveTab(true);
  }, [drafts.currentPreviewRef, refreshActiveTab, resetRowCleaning]);

  const resumeSavedSession = useCallback(
    async (session: SessionState) => {
      if (runner.runLoopRef.current) return;
      const needsDetailResume = Boolean(
        session.config.detail?.enabled &&
          session.status === 'done' &&
          session.totals.detailsSaved + session.totals.detailsFailed < session.totals.rowsSaved
      );
      const prepared: SessionState = {
        ...session,
        status: 'paused',
        phase: needsDetailResume ? 'details' : session.phase ?? 'list',
        updatedAt: nowIso()
      };
      await putSession(prepared);
      viewingSavedSessionIdRef.current = null;
      setViewingSavedSessionId(null);
      activeSessionRef.current = prepared;
      setActiveSession(prepared);
      drafts.ensurePreviewFromSession(prepared);
      await runner.reopenAndResume();
    },
    [drafts, runner]
  );

  const deleteSavedSession = useCallback(
    async (session: SessionState) => {
      if (runner.runLoopRef.current && runner.activeRunSessionIdRef.current === session.id) return;
      await deleteSession(session.id);
      await deleteSessionOpfsExports(session, opfsTrackerRef.current);
      if (viewingSavedSessionIdRef.current === session.id) {
        viewingSavedSessionIdRef.current = null;
        setViewingSavedSessionId(null);
      }
      if (activeSessionRef.current?.id === session.id) {
        activeSessionRef.current = null;
        setActiveSession(null);
        setSessionRows([]);
        runner.setRecovery(null);
      }
      await extConfig.refreshStorageSummary();
      setRunMessage((tr) => tr('messages.datasetDeleted', { name: session.config.name || session.id }));
    },
    [extConfig, runner, setRunMessage]
  );

  const applyRecipeToWorkspace = useCallback(
    async (recipe: SiteRecipe) => {
      if (runner.runLoopRef.current) return;
      viewingSavedSessionIdRef.current = null;
      setViewingSavedSessionId(null);
      resetRowCleaning();

      if (activeSessionRef.current && activeSessionRef.current.status !== 'running') {
        activeSessionRef.current = null;
        setActiveSession(null);
        setSessionRows([]);
      }

      nextDnaRef.current = recipe.nextDna;
      const clonedDetailFields = (recipe.detail?.fields ?? []).map((f) => ({ ...f }));
      drafts.detailFieldsRef.current = clonedDetailFields;
      drafts.setDetailFields(clonedDetailFields);

      setSettings((prev) => {
        const next: AdvancedSettings = {
          ...prev,
          mode: recipe.mode,
          scrapeMode: recipe.scrapeMode,
          sessionName: recipe.name || prev.sessionName,
          urlTemplate: recipe.urlTemplate || activeTabRef.current?.url || prev.urlTemplate,
          nextSelector: recipe.nextSelector ?? '',
          virtualScroll: Boolean(recipe.virtualScroll),
          preExtractActions: recipe.preExtractActions ? recipe.preExtractActions.map((a) => ({ ...a })) : [],
          dedupeKeyFieldId: recipe.dedupeKeyFieldId ?? '',
          detailUrlFieldId: recipe.detail?.urlFieldId ?? prev.detailUrlFieldId,
          detailSampleCount: recipe.detail?.sampleCount ?? prev.detailSampleCount,
          delayMs: recipe.config?.delayMs ?? prev.delayMs,
          jitterMs: recipe.config?.jitterMs ?? prev.jitterMs,
          timeoutMs: recipe.config?.timeoutMs ?? prev.timeoutMs,
          maxRetries: recipe.config?.maxRetries ?? prev.maxRetries,
          maxPages: recipe.config?.maxPages ?? prev.maxPages,
          concurrency: recipe.config?.concurrency ?? prev.concurrency
        };
        settingsRef.current = next;
        return next;
      });

      const tab = activeTabRef.current;
      const extractableFields = recipe.fields.filter((f) => !f.derivedFrom);
      const fullFields = recipe.fields.map((f) => ({ ...f }));

      if (tab && extractableFields.length > 0) {
        const res = (await browser.runtime.sendMessage({
          type: 'DASHBOARD_PREVIEW_SELECTION',
          tabId: tab.id,
          frameId: drafts.currentPreviewRef.current?.frameId,
          itemSelector: recipe.itemSelector,
          itemDna: recipe.itemDna,
          fields: extractableFields,
          maxRows: extConfig.extensionSettingsRef.current.maxPreviewRows
        })) as DashboardPreviewSelectionResponse;

        if (res.ok) {
          const appliedPreview: SelectionPreview = {
            ...res.value.preview,
            fields: fullFields
          };
          drafts.currentPreviewRef.current = appliedPreview;
          drafts.setCurrentPreview(appliedPreview);
          drafts.setOriginalFields(fullFields.map((f) => ({ ...f })));
          drafts.draftFieldsRef.current = fullFields;
          drafts.setDraftFields(fullFields);
          drafts.setColumnsRevision((r) => r + 1);
          return;
        }
      }

      // Fallback if tab not open or selector had 0 current matches: still load recipe fields cleanly
      const fallbackPreview: SelectionPreview = {
        itemSelector: recipe.itemSelector,
        itemDna: recipe.itemDna,
        itemCount: 0,
        fields: fullFields,
        rows: [],
        pageUrl: tab?.url || recipe.sampleUrl,
        pageTitle: tab?.title || recipe.name
      };
      drafts.currentPreviewRef.current = fallbackPreview;
      drafts.setCurrentPreview(fallbackPreview);
      drafts.setOriginalFields(fullFields.map((f) => ({ ...f })));
      drafts.draftFieldsRef.current = fullFields;
      drafts.setDraftFields(fullFields);
      drafts.setColumnsRevision((r) => r + 1);
    },
    [drafts, extConfig.extensionSettingsRef, resetRowCleaning, runner.runLoopRef]
  );

  const recipesState = useRecipes({
    activeTab,
    currentPreviewRef: drafts.currentPreviewRef,
    draftFieldsRef: drafts.draftFieldsRef,
    detailFieldsRef: drafts.detailFieldsRef,
    settingsRef,
    nextDnaRef,
    onApplyRecipeToWorkspace: applyRecipeToWorkspace,
    setRunMessage
  });

  const grantActiveSiteAccess = useCallback(async () => {
    const tab = activeTabRef.current;
    if (!tab) return;
    const ok = await extConfig.ensureOriginsOnGesture([tab.url]);
    if (!ok) return;
    await autoInspectTab(tab);
  }, [autoInspectTab, extConfig]);

  useEffect(() => {
    void (async () => {
      try {
        const res = (await browser.runtime.sendMessage({ type: 'DASHBOARD_GET_SETTINGS' })) as DashboardGetSettingsResponse;
        if (res.ok) {
          const loaded = res.value.settings;
          extConfig.extensionSettingsRef.current = loaded;
          extConfig.setExtensionSettings(loaded);
          setActiveLanguage(loaded.language);
          extConfig.applyTheme(loaded.theme ?? 'light');
          setSettings((prev) => {
            const next: AdvancedSettings = {
              ...prev,
              delayMs: loaded.defaultDelayMs,
              jitterMs: loaded.defaultJitterMs,
              timeoutMs: loaded.defaultTimeoutMs,
              maxRetries: loaded.defaultMaxRetries,
              concurrency: loaded.defaultConcurrency ?? 1
            };
            settingsRef.current = next;
            return next;
          });
        }
      } catch {
        // use defaults
      }
      await extConfig.refreshGrantedOrigins();
      const preview = await refreshActiveTab();
      await runner.restorePausedSessionIfMatching(preview);
      try {
        const draftRes = (await browser.runtime.sendMessage({
          type: 'DASHBOARD_GET_DRAFT'
        })) as DashboardGetDraftResponse;
        if (draftRes?.ok && draftRes.value.draft) {
          setSavedDraft(draftRes.value.draft);
        }
      } catch {
        // ignore draft fetch error
      }
      await extConfig.refreshStorageSummary();
      await extConfig.refreshIncognitoAccess();
    })();

    const onMessage = (msg: unknown) => {
      if (!msg || typeof msg !== 'object') return;
      const m = msg as { type?: string; tabId?: number; endpoints?: CapturedApiEndpoint[] };
      if (m.type === 'DASHBOARD_REFRESH_REQUEST') {
        if (!runner.runLoopRef.current) void refreshActiveTab();
      } else if (
        m.type === 'DASHBOARD_API_CAPTURED_UPDATE' &&
        typeof m.tabId === 'number' &&
        m.tabId === activeTabRef.current?.id &&
        Array.isArray(m.endpoints)
      ) {
        setCapturedApis(m.endpoints);
      }
    };
    const onPermissionsChanged = () => {
      void extConfig.refreshGrantedOrigins();
    };
    browser.runtime.onMessage.addListener(onMessage);
    browser.permissions?.onAdded?.addListener(onPermissionsChanged);
    browser.permissions?.onRemoved?.addListener(onPermissionsChanged);
    return () => {
      browser.runtime.onMessage.removeListener(onMessage);
      browser.permissions?.onAdded?.removeListener(onPermissionsChanged);
      browser.permissions?.onRemoved?.removeListener(onPermissionsChanged);
    };
    // Run initialization once on dashboard mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const exportContext = useMemo<ExportContext>(
    () => ({
      getActiveSession: () => activeSessionRef.current,
      getViewingSavedSessionId: () => viewingSavedSessionIdRef.current,
      getCurrentPreview: () => drafts.currentPreviewRef.current,
      getDraftFields: () => drafts.draftFieldsRef.current,
      getDetailFields: () => drafts.detailFieldsRef.current,
      getDetailPreviewByUrl: () => drafts.detailPreviewByUrlRef.current,
      getActiveTab: () => activeTabRef.current,
      getSettings: () => settingsRef.current,
      getExtensionSettings: () => extConfig.extensionSettingsRef.current,
      getRowCleaning: () => rowCleaningRef.current,
      getLoadedPageSize: () => extConfig.extensionSettingsRef.current.gridPageSize ?? 500,
      opfsTracker: opfsTrackerRef.current,
      sessionMatchesCurrent: sessionMatchesPreview,
      isRecoveryPaused: isRecoveryPausedSession,
      extractPage: (tabId, itemSelector, fields, itemDna) =>
        extractCurrentPage(runner.runnerContext, tabId, itemSelector, fields, itemDna, undefined, {
          frameId: drafts.currentPreviewRef.current?.frameId
        }),
      setRunMessage,
      translate: i18nInstance.t.bind(i18nInstance)
    }),
    [drafts, extConfig.extensionSettingsRef, runner.runnerContext, setRunMessage]
  );

  const tryAnotherTable = useCallback(async () => {
    if (runner.runLoopRef.current || drafts.detectedCandidates.length <= 1 || !activeTabRef.current) return;
    const nextIdx = (drafts.candidateIndex + 1) % drafts.detectedCandidates.length;
    const candidate = drafts.detectedCandidates[nextIdx];
    drafts.setCandidateIndex(nextIdx);
    if (activeSessionRef.current && activeSessionRef.current.status !== 'running') {
      activeSessionRef.current = null;
      setActiveSession(null);
      setSessionRows([]);
    }
    drafts.applyPreview(candidate);
    setRunMessage((tr) =>
      tr('messages.switchedTable', {
        index: nextIdx + 1,
        total: drafts.detectedCandidates.length,
        items: tr('units.item', { count: candidate.itemCount })
      })
    );
    await browser.runtime.sendMessage({
      type: 'DASHBOARD_HIGHLIGHT_SELECTOR',
      tabId: activeTabRef.current.id,
      frameId: candidate.frameId,
      itemSelector: candidate.itemSelector
    });
  }, [drafts, runner.runLoopRef, setRunMessage]);

  const startPicker = useCallback(async () => {
    if (runner.runLoopRef.current) return;
    if (extConfig.siteAccessRef.current.needsGrant && activeTabRef.current?.url) {
      const ok = await extConfig.ensureOriginsOnGesture([activeTabRef.current.url]);
      if (!ok) return;
    }
    if (!activeTabRef.current) await refreshActiveTab();
    const tab = activeTabRef.current;
    if (!tab) return;
    const frameId = frameInspector.selectedFrameIdRef.current;
    setConn('connecting', (tr) => tr('connection.picking'));
    setRunMessage((tr) => tr('messages.clickRepeatingItem'));
    const response = (await browser.runtime.sendMessage({
      type: 'DASHBOARD_START_PICKER',
      tabId: tab.id,
      frameId: frameId > 0 ? frameId : undefined
    })) as DashboardStartPickerResponse;
    if (!response.ok) {
      if (extConfig.handlePermissionRequiredError(response.error, tab.url)) return;
      setConn('connected', (tr) => tr('connection.ready'));
      setRunMessage(response.error);
      return;
    }
    setConn('connected', (tr) => tr('connection.selected'));
    if (activeSessionRef.current && activeSessionRef.current.status !== 'running') {
      activeSessionRef.current = null;
      setActiveSession(null);
      setSessionRows([]);
    }
    drafts.setDetectedCandidates([response.value.preview]);
    drafts.setCandidateIndex(0);
    drafts.applyPreview(response.value.preview);
    setRunMessage((tr) =>
      tr('messages.selectedMatchingItems', {
        items: tr('units.matchingItem', { count: response.value.preview.itemCount })
      })
    );
  }, [drafts, extConfig, frameInspector.selectedFrameIdRef, refreshActiveTab, runner.runLoopRef, setConn, setRunMessage]);

  const pickNextButton = useCallback(async () => {
    if (runner.runLoopRef.current) return;
    if (extConfig.siteAccessRef.current.needsGrant && activeTabRef.current?.url) {
      const ok = await extConfig.ensureOriginsOnGesture([activeTabRef.current.url]);
      if (!ok) return;
    }
    if (!activeTabRef.current) await refreshActiveTab();
    const tab = activeTabRef.current;
    if (!tab) return;
    const frameId = drafts.currentPreviewRef.current?.frameId ?? frameInspector.selectedFrameIdRef.current;
    setConn('connecting', (tr) => tr('connection.locateNext'));
    setRunMessage((tr) => tr('messages.clickNextButton'));
    const response = (await browser.runtime.sendMessage({
      type: 'DASHBOARD_PICK_NEXT',
      tabId: tab.id,
      frameId: frameId > 0 ? frameId : undefined
    })) as DashboardPickNextResponse;
    if (!response.ok) {
      if (extConfig.handlePermissionRequiredError(response.error, tab.url)) return;
      setConn('connected', (tr) => tr('connection.ready'));
      setRunMessage(response.error);
      return;
    }
    setConn('connected', (tr) => tr('connection.ready'));
    nextDnaRef.current = response.value.nextDna;
    setSettings((prev) => {
      const next: AdvancedSettings = {
        ...prev,
        mode: prev.mode === 'load-more' ? 'load-more' : 'next-button',
        nextSelector: response.value.nextSelector
      };
      settingsRef.current = next;
      return next;
    });
    setRunMessage((tr) => tr('messages.nextButtonSelected'));
  }, [drafts.currentPreviewRef, extConfig, frameInspector.selectedFrameIdRef, refreshActiveTab, runner.runLoopRef, setConn, setRunMessage]);

  const refreshPreview = useCallback(async () => {
    const tab = activeTabRef.current;
    const preview = drafts.currentPreviewRef.current;
    if (!tab || !preview) {
      setRunMessage((tr) => tr('messages.inspectOrSelectFirst'));
      return;
    }
    if (extConfig.siteAccessRef.current.needsGrant) {
      const ok = await extConfig.ensureOriginsOnGesture([tab.url]);
      if (!ok) return;
    }
    if (preview.sourceKind === 'api-json' && preview.apiReplay) {
      const apiRes = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_REPLAY_API_FETCH',
        tabId: tab.id,
        url: preview.apiReplay.endpointUrl,
        method: preview.apiReplay.method || 'GET'
      })) as DashboardReplayApiFetchResponse;
      if (!apiRes.ok) {
        setRunMessage((tr) => tr('messages.previewRefreshFailed', { error: apiRes.error }));
        return;
      }
      const rows = extractRowsFromApiPayload(
        apiRes.value.payload,
        preview.apiReplay.arrayPath,
        drafts.draftFieldsRef.current
      );
      const refreshed: SelectionPreview = {
        ...preview,
        itemCount: rows.length,
        rows: rows.slice(0, extConfig.extensionSettingsRef.current.maxPreviewRows),
        fields: drafts.draftFieldsRef.current
      };
      drafts.currentPreviewRef.current = refreshed;
      drafts.setCurrentPreview(refreshed);
      setRunMessage((tr) =>
        tr('messages.previewRefreshed', { items: tr('units.item', { count: refreshed.itemCount }) })
      );
      return;
    }
    const response = (await browser.runtime.sendMessage({
      type: 'DASHBOARD_PREVIEW_SELECTION',
      tabId: tab.id,
      frameId: preview.frameId,
      itemSelector: preview.itemSelector,
      itemDna: preview.itemDna,
      fields: drafts.draftFieldsRef.current,
      maxRows: extConfig.extensionSettingsRef.current.maxPreviewRows
    })) as DashboardPreviewSelectionResponse;
    if (!response.ok) {
      if (extConfig.handlePermissionRequiredError(response.error, tab.url)) return;
      setRunMessage((tr) => tr('messages.previewRefreshFailed', { error: response.error }));
      return;
    }
    drafts.currentPreviewRef.current = response.value.preview;
    drafts.setCurrentPreview(response.value.preview);
    setSettings((prev) => {
      if (prev.detailUrlFieldId && response.value.preview.fields.some((f) => f.id === prev.detailUrlFieldId)) return prev;
      const linkField =
        response.value.preview.fields.find((f) => f.kind === 'link') ||
        response.value.preview.fields.find((f) => /url|link/i.test(f.name));
      if (!linkField) {
        if (!prev.detailUrlFieldId) return prev;
        const next = { ...prev, detailUrlFieldId: '' };
        settingsRef.current = next;
        return next;
      }
      const next = { ...prev, detailUrlFieldId: linkField.id };
      settingsRef.current = next;
      return next;
    });
    setRunMessage((tr) =>
      tr('messages.previewRefreshed', { items: tr('units.item', { count: response.value.preview.itemCount }) })
    );
  }, [drafts, extConfig, setRunMessage]);

  const pickListColumn = useCallback(async () => {
    if (runner.runLoopRef.current) return;
    const preview = drafts.currentPreviewRef.current;
    if (!preview || preview.sourceKind === 'embedded-json' || preview.sourceKind === 'api-json') {
      setRunMessage((tr) => tr('messages.selectTableBeforeAdd'));
      return;
    }
    if (extConfig.siteAccessRef.current.needsGrant && activeTabRef.current?.url) {
      const ok = await extConfig.ensureOriginsOnGesture([activeTabRef.current.url]);
      if (!ok) return;
    }
    if (!activeTabRef.current) await refreshActiveTab();
    const tab = activeTabRef.current;
    if (!tab) return;
    setConn('connecting', (tr) => tr('connection.picking'));
    setRunMessage((tr) => tr('messages.pickingListColumn'));
    const response = (await browser.runtime.sendMessage({
      type: 'DASHBOARD_PICK_LIST_COLUMN',
      tabId: tab.id,
      frameId: preview.frameId,
      itemSelector: preview.itemSelector,
      itemDna: preview.itemDna,
      existingFields: drafts.draftFieldsRef.current
    })) as DashboardPickListColumnResponse;
    if (!response.ok) {
      if (extConfig.handlePermissionRequiredError(response.error, tab.url)) return;
      setConn('connected', (tr) => tr('connection.ready'));
      setRunMessage(response.error);
      return;
    }
    setConn('connected', (tr) => tr('connection.ready'));
    const added = drafts.addPickedListField(response.value.field);
    await refreshPreview();
    setRunMessage((tr) =>
      tr('messages.listColumnPicked', {
        name: added.name,
        value: response.value.sampleValue.slice(0, 60) || '-'
      })
    );
  }, [drafts, extConfig, refreshActiveTab, refreshPreview, runner.runLoopRef, setConn, setRunMessage]);

  const saveDraft = useCallback(async () => {
    const preview = drafts.currentPreviewRef.current;
    if (!preview) {
      setDraftStatus((tr) => tr('messages.selectTableFirst'));
      return;
    }
    const draft: SessionDraft = {
      version: 1,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      sourceUrl: preview.pageUrl,
      pageTitle: preview.pageTitle,
      itemSelector: preview.itemSelector,
      itemDna: preview.itemDna,
      fields: drafts.draftFieldsRef.current,
      dedupeKeyFieldId: settingsRef.current.dedupeKeyFieldId || null,
      previewRows: preview.rows,
      frameId: preview.frameId,
      frameUrl: preview.frameUrl
    };
    const response = (await browser.runtime.sendMessage({
      type: 'DASHBOARD_SAVE_DRAFT',
      draft
    })) as DashboardSaveDraftResponse;
    if (!response.ok) {
      setDraftStatus((tr) => tr('messages.draftSaveFailed', { error: response.error }));
      return;
    }
    setSavedDraft(draft);
    setDraftStatus((tr) => tr('messages.draftSavedAt', { time: new Date().toLocaleTimeString(i18nInstance.language) }));
  }, [drafts.currentPreviewRef, drafts.draftFieldsRef, setDraftStatus]);

  const dismissSavedDraft = useCallback(async () => {
    setSavedDraft(null);
    await browser.runtime.sendMessage({ type: 'DASHBOARD_CLEAR_DRAFT' }).catch(() => {});
  }, []);

  const restoreSavedDraft = useCallback(async () => {
    if (!savedDraft || runner.runLoopRef.current) return;
    viewingSavedSessionIdRef.current = null;
    setViewingSavedSessionId(null);
    if (activeSessionRef.current && activeSessionRef.current.status !== 'running') {
      activeSessionRef.current = null;
      setActiveSession(null);
      setSessionRows([]);
    }
    const restoredFields = savedDraft.fields.map((f) => ({ ...f }));
    const restoredPreview: SelectionPreview = {
      itemSelector: savedDraft.itemSelector,
      itemDna: savedDraft.itemDna,
      itemCount: savedDraft.previewRows.length,
      fields: restoredFields,
      rows: savedDraft.previewRows,
      pageUrl: savedDraft.sourceUrl,
      pageTitle: savedDraft.pageTitle,
      frameId: savedDraft.frameId,
      frameUrl: savedDraft.frameUrl
    };
    drafts.setDetectedCandidates([restoredPreview]);
    drafts.setCandidateIndex(0);
    drafts.currentPreviewRef.current = restoredPreview;
    drafts.setCurrentPreview(restoredPreview);
    drafts.draftFieldsRef.current = restoredFields;
    drafts.setDraftFields(restoredFields);
    drafts.setOriginalFields(restoredFields.map((f) => ({ ...f })));
    drafts.setColumnsRevision((r) => r + 1);
    updateSettings({
      dedupeKeyFieldId: savedDraft.dedupeKeyFieldId ?? ''
    });
    setSavedDraft(null);
    await browser.runtime.sendMessage({ type: 'DASHBOARD_CLEAR_DRAFT' }).catch(() => {});
    setConn('connected', (tr) => tr('connection.ready'));
    setRunMessage((tr) =>
      tr('messages.draftRestored', { title: savedDraft.pageTitle || savedDraft.sourceUrl })
    );
  }, [drafts, runner.runLoopRef, savedDraft, setConn, setRunMessage, updateSettings]);

  const pickPreAction = useCallback(
    async (actionType: 'click' | 'dismiss') => {
      if (runner.runLoopRef.current) return;
      if (extConfig.siteAccessRef.current.needsGrant && activeTabRef.current?.url) {
        const ok = await extConfig.ensureOriginsOnGesture([activeTabRef.current.url]);
        if (!ok) return;
      }
      const tab = activeTabRef.current;
      if (!tab) return;
      const frameId = drafts.currentPreviewRef.current?.frameId ?? frameInspector.selectedFrameIdRef.current;
      setConn('connecting', (tr) => tr('connection.picking'));
      const res = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_PICK_ACTION',
        tabId: tab.id,
        frameId: frameId > 0 ? frameId : undefined
      })) as DashboardPickActionResponse;
      setConn('connected', (tr) => tr('connection.ready'));
      if (!res.ok) {
        if (extConfig.handlePermissionRequiredError(res.error, tab.url)) return;
        setRunMessage(res.error);
        return;
      }
      const nextAction: PreExtractAction = {
        type: actionType,
        selector: res.value.selector,
        dna: res.value.dna,
        label: res.value.label
      };
      updateSettings({ preExtractActions: [...(settingsRef.current.preExtractActions ?? []), nextAction] });
      setRunMessage((tr) => tr('messages.preActionAdded', { label: nextAction.label || nextAction.selector || 'click' }));
    },
    [drafts.currentPreviewRef, extConfig, frameInspector.selectedFrameIdRef, runner.runLoopRef, setConn, setRunMessage, updateSettings]
  );

  const addWaitPreAction = useCallback(
    (waitMs = 600) => {
      updateSettings({ preExtractActions: [...(settingsRef.current.preExtractActions ?? []), { type: 'wait', waitMs }] });
    },
    [updateSettings]
  );

  const removePreAction = useCallback(
    (index: number) => {
      updateSettings({
        preExtractActions: (settingsRef.current.preExtractActions ?? []).filter((_, idx) => idx !== index)
      });
    },
    [updateSettings]
  );

  const scanEmbeddedFrame = useCallback(
    async (frame: FrameInfo) => {
      const tab = activeTabRef.current;
      if (!tab || runner.runLoopRef.current) return;
      const ok = await extConfig.ensureOriginsOnGesture([frame.url], tab.url);
      if (!ok) return;
      frameInspector.selectFrame(frame.frameId);
      await autoInspectTab(tab, frame.frameId);
    },
    [autoInspectTab, extConfig, frameInspector, runner.runLoopRef]
  );

  const resetToMainFrame = useCallback(async () => {
    const tab = activeTabRef.current;
    if (!tab || runner.runLoopRef.current) return;
    frameInspector.selectFrame(0);
    await autoInspectTab(tab, 0);
  }, [autoInspectTab, frameInspector, runner.runLoopRef]);

  const syncCapturedApisForActiveTab = useCallback(async (tabId: number) => {
    try {
      const res = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_GET_CAPTURED_APIS',
        tabId
      })) as DashboardGetCapturedApisResponse;
      if (res?.ok) {
        setApiCaptureEnabled(res.value.enabled);
        setCapturedApis(res.value.endpoints);
      }
    } catch {
      // ignore sync errors
    }
  }, []);

  useEffect(() => {
    if (!activeTab?.id) {
      setApiCaptureEnabled(false);
      setCapturedApis([]);
      return;
    }
    void syncCapturedApisForActiveTab(activeTab.id);
  }, [activeTab?.id, syncCapturedApisForActiveTab]);

  const toggleApiCapture = useCallback(async () => {
    if (runner.runLoopRef.current) return;
    if (!activeTabRef.current) await refreshActiveTab();
    const tab = activeTabRef.current;
    if (!tab) return;
    if (extConfig.siteAccessRef.current.needsGrant && tab.url) {
      const ok = await extConfig.ensureOriginsOnGesture([tab.url]);
      if (!ok) return;
    }
    const nextEnabled = !apiCaptureEnabled;
    const res = (await browser.runtime.sendMessage({
      type: 'DASHBOARD_SET_API_CAPTURE',
      tabId: tab.id,
      enabled: nextEnabled
    })) as DashboardSetApiCaptureResponse;
    if (!res.ok) {
      if (extConfig.handlePermissionRequiredError(res.error, tab.url)) return;
      setRunMessage(res.error);
      return;
    }
    setApiCaptureEnabled(res.value.enabled);
    setRunMessage((tr) =>
      tr(res.value.enabled ? 'messages.apiCaptureStarted' : 'messages.apiCaptureStopped')
    );
  }, [apiCaptureEnabled, extConfig, refreshActiveTab, runner.runLoopRef, setRunMessage]);

  const clearCapturedApis = useCallback(async () => {
    const tab = activeTabRef.current;
    if (!tab) return;
    await browser.runtime.sendMessage({ type: 'DASHBOARD_CLEAR_CAPTURED_APIS', tabId: tab.id }).catch(() => {});
    setCapturedApis([]);
  }, []);

  const selectCapturedApi = useCallback(
    (endpoint: CapturedApiEndpoint) => {
      if (runner.runLoopRef.current) return;
      viewingSavedSessionIdRef.current = null;
      setViewingSavedSessionId(null);
      if (activeSessionRef.current && activeSessionRef.current.status !== 'running') {
        activeSessionRef.current = null;
        setActiveSession(null);
        setSessionRowEntries([]);
        setSessionRows([]);
        setCurrentPage(1);
      }
      drafts.setDetectedCandidates((prev) => {
        const filtered = prev.filter((c) => c.itemSelector !== endpoint.preview.itemSelector || c.sourceDetail !== endpoint.preview.sourceDetail);
        return [endpoint.preview, ...filtered];
      });
      drafts.setCandidateIndex(0);
      drafts.applyPreview(endpoint.preview);
      setSettings((prev) => {
        const next: AdvancedSettings = {
          ...prev,
          urlTemplate: endpoint.url
        };
        settingsRef.current = next;
        return next;
      });
      setConn('connected', (tr) => tr('connection.ready'));
      setRunMessage((tr) =>
        tr('messages.apiEndpointSelected', {
          rows: tr('units.row', { count: endpoint.itemCount }),
          columns: tr('units.column', { count: endpoint.preview.fields.length })
        })
      );
    },
    [drafts, runner.runLoopRef, setConn, setRunMessage]
  );

  const connectionLabel = useMemo(() => connectionSpec.render(t), [connectionSpec, i18n.language, t]);
  const runMessage = useMemo(() => runMessageSpec.render(t), [runMessageSpec, i18n.language, t]);
  const draftStatus = useMemo(() => draftStatusSpec.render(t), [draftStatusSpec, i18n.language, t]);

  const viewingSavedSession =
    activeSession && viewingSavedSessionId && activeSession.id === viewingSavedSessionId ? activeSession : null;

  const showingCollected = Boolean(
    activeSession &&
      (Boolean(viewingSavedSession) ||
        sessionMatchesPreview(activeSession, drafts.currentPreview) ||
        isRecoveryPausedSession(activeSession)) &&
      (Boolean(viewingSavedSession) || activeSession.totals.rowsSaved > 0)
  );
  const displayFields = useMemo(() => {
    const detailFieldDefs = (
      settings.scrapeMode === 'details' ? drafts.detailFields : activeSession?.config.detail?.fields || []
    ).map((f) => ({ ...f }));
    if (detailFieldDefs.length === 0) return drafts.draftFields;
    const existingIds = new Set(drafts.draftFields.map((d) => d.id));
    return [...drafts.draftFields, ...detailFieldDefs.filter((f) => !existingIds.has(f.id))];
  }, [activeSession?.config.detail?.fields, drafts.detailFields, drafts.draftFields, settings.scrapeMode]);

  const baseDisplayRows = showingCollected ? sessionRows : drafts.currentPreview?.rows ?? [];
  const effectiveDetailUrlFieldId =
    settings.detailUrlFieldId || drafts.draftFields.find((f) => f.kind === 'link')?.id || '';
  const displayRows = useMemo(() => {
    if (settings.scrapeMode !== 'details') return baseDisplayRows;
    const baseUrl = drafts.currentPreview?.pageUrl || activeSession?.config.startUrl || '';
    return mergeDetailPreviewIntoRows(
      baseDisplayRows,
      drafts.detailPreviewByUrl,
      drafts.detailFields,
      effectiveDetailUrlFieldId,
      baseUrl,
      drafts.draftFields
    );
  }, [
    activeSession?.config.startUrl,
    baseDisplayRows,
    drafts.currentPreview?.pageUrl,
    drafts.detailFields,
    drafts.detailPreviewByUrl,
    drafts.draftFields,
    effectiveDetailUrlFieldId,
    settings.scrapeMode
  ]);

  const totalCount =
    showingCollected && activeSession ? activeSession.totals.rowsSaved : drafts.currentPreview?.itemCount ?? 0;
  const isPaused = !runner.isRunning && canResumePausedSession(activeSession, drafts.currentPreview);

  const exportCsv = useCallback((opts?: ExportRunOptions) => exportCsvData(exportContext, opts), [exportContext]);
  const exportJsonl = useCallback((opts?: ExportRunOptions) => exportJsonlData(exportContext, opts), [exportContext]);
  const exportJson = useCallback((opts?: ExportRunOptions) => exportJsonArrayData(exportContext, opts), [exportContext]);
  const exportXlsx = useCallback((opts?: ExportRunOptions) => exportXlsxData(exportContext, opts), [exportContext]);
  const copyAll = useCallback((opts?: ExportRunOptions) => copyDataToClipboard(exportContext, opts), [exportContext]);
  const copyMarkdown = useCallback(
    (opts?: ExportRunOptions) => copyMarkdownTableToClipboard(exportContext, opts),
    [exportContext]
  );
  const exportMediaZip = useCallback(
    (opts: MediaZipExportOptions) => exportMediaZipData(exportContext, opts),
    [exportContext]
  );
  const sendWebhook = useCallback(
    (opts: WebhookExportOptions) => sendWebhookBatchData(exportContext, opts),
    [exportContext]
  );

  const enrichColumnWithAi = useCallback(
    async (
      sourceFieldId: string,
      newColumnName: string,
      instruction: string,
      onProgress: (completed: number, total: number) => void,
      signal: AbortSignal
    ) => {
      if (runner.isRunning) return;
      const sourceField = displayFields.find((f) => f.id === sourceFieldId);
      if (!sourceField) return;

      const trimmedName = newColumnName.trim() || `${sourceField.name || sourceField.id} (AI)`;
      const newField: FieldDef = {
        id: `ai_${Date.now().toString(36)}`,
        name: trimmedName,
        kind: 'text',
        selector: '',
        source: 'ai-fallback'
      };
      const inputLanguage = extConfig.extensionSettingsRef.current.aiInputLanguage ?? 'en';
      const outputLanguage = extConfig.extensionSettingsRef.current.aiOutputLanguage ?? 'en';

      if (showingCollected && activeSessionRef.current) {
        const session = activeSessionRef.current;
        const allRows = await getAllSessionRows(session.id);
        allRows.sort((a, b) => {
          if (a.pageIndex !== b.pageIndex) return a.pageIndex - b.pageIndex;
          if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
          return a.fingerprint.localeCompare(b.fingerprint);
        });
        const values = allRows.map((r) => resolveFieldValue(r.data, sourceField, displayFields, r.sourceUrl));
        const enriched = await enrichColumnValuesWithBuiltInAi(values, instruction, {
          inputLanguage,
          outputLanguage,
          onProgress,
          signal
        });
        if (signal.aborted) return;

        const updatedRows: StoredRow[] = allRows.map((row, i) => ({
          ...row,
          data: {
            ...row.data,
            [newField.id]: enriched[i] ?? ''
          }
        }));
        await putRows(updatedRows);

        const nextDraftFields = [...drafts.draftFieldsRef.current, newField];
        drafts.draftFieldsRef.current = nextDraftFields;
        drafts.setDraftFields(nextDraftFields);
        const updatedSession: SessionState = {
          ...session,
          config: {
            ...session.config,
            fields: [...session.config.fields, newField]
          },
          updatedAt: nowIso()
        };
        activeSessionRef.current = updatedSession;
        setActiveSession(updatedSession);
        await putSession(updatedSession);
        opfsTrackerRef.current.signature = null;
        drafts.setColumnsRevision((r) => r + 1);
        const size = extConfig.extensionSettingsRef.current.gridPageSize ?? 500;
        await loadSessionPage(session.id, currentPageRef.current, size);
        setRunMessage((tr) =>
          tr('messages.aiEnrichedColumn', {
            name: newField.name,
            rows: tr('units.row', { count: updatedRows.length })
          })
        );
        return;
      }

      const preview = drafts.currentPreviewRef.current;
      if (!preview) return;
      const baseUrl = preview.pageUrl;
      const values = preview.rows.map((row) => resolveFieldValue(row, sourceField, displayFields, baseUrl));
      const enriched = await enrichColumnValuesWithBuiltInAi(values, instruction, {
        inputLanguage,
        outputLanguage,
        onProgress,
        signal
      });
      if (signal.aborted) return;

      const updatedPreviewRows = preview.rows.map((row, i) => ({
        ...row,
        [newField.id]: enriched[i] ?? ''
      }));
      const nextDraftFields = [...drafts.draftFieldsRef.current, newField];
      const updatedPreview: SelectionPreview = {
        ...preview,
        fields: nextDraftFields,
        rows: updatedPreviewRows
      };
      drafts.draftFieldsRef.current = nextDraftFields;
      drafts.setDraftFields(nextDraftFields);
      drafts.currentPreviewRef.current = updatedPreview;
      drafts.setCurrentPreview(updatedPreview);
      drafts.setColumnsRevision((r) => r + 1);
      setRunMessage((tr) =>
        tr('messages.aiEnrichedColumn', {
          name: newField.name,
          rows: tr('units.row', { count: updatedPreviewRows.length })
        })
      );
    },
    [displayFields, drafts, extConfig.extensionSettingsRef, loadSessionPage, runner.isRunning, setRunMessage, showingCollected]
  );

  const downloadLogs = useCallback(
    () => downloadLogsForSession(activeSessionRef.current, setRunMessage, i18nInstance.t.bind(i18nInstance)),
    [setRunMessage]
  );
  const exportSelectedRows = useCallback(
    (selectedRows: ScrapedRow[]) => {
      const sourceUrl = drafts.currentPreviewRef.current?.pageUrl || activeSessionRef.current?.config.startUrl || '';
      const baseName = activeSessionRef.current?.config.name || activeTabRef.current?.title || 'openscrape';
      void exportSelectedRowsCsv(
        selectedRows,
        displayFields,
        extConfig.extensionSettingsRef.current,
        sourceUrl,
        baseName,
        setRunMessage
      );
    },
    [displayFields, drafts.currentPreviewRef, extConfig.extensionSettingsRef, setRunMessage]
  );
  const copySelectedRows = useCallback(
    (selectedRows: ScrapedRow[]) =>
      copySelectedRowsToClipboard(
        selectedRows,
        displayFields,
        extConfig.extensionSettingsRef.current,
        setRunMessage,
        drafts.currentPreviewRef.current?.pageUrl || activeSessionRef.current?.config.startUrl
      ),
    [displayFields, drafts.currentPreviewRef, extConfig.extensionSettingsRef, setRunMessage]
  );

  const deleteSelectedRows = useCallback(
    async (selectedIndices: number[]) => {
      if (runner.isRunning || selectedIndices.length === 0) return;
      const indexSet = new Set(selectedIndices);

      if (showingCollected && activeSessionRef.current) {
        const session = activeSessionRef.current;
        const size = extConfig.extensionSettingsRef.current.gridPageSize ?? 500;
        const page = currentPageRef.current;
        const stored =
          sessionRowEntriesRef.current.length > 0
            ? sessionRowEntriesRef.current
            : await getSessionRowsPage(session.id, page, size);
        const fingerprintsToDelete = stored.filter((_, idx) => indexSet.has(idx)).map((r) => r.fingerprint);

        if (fingerprintsToDelete.length > 0) {
          const { deletedCount, deletedBytes } = await deleteSessionRowsByFingerprints(
            session.id,
            fingerprintsToDelete
          );
          const removed = deletedCount || fingerprintsToDelete.length;
          opfsTrackerRef.current.signature = null;
          const nextRowsSaved = Math.max(0, session.totals.rowsSaved - removed);
          const updatedSession: SessionState = {
            ...session,
            totals: { ...session.totals, rowsSaved: nextRowsSaved },
            estimatedBytes:
              typeof session.estimatedBytes === 'number'
                ? Math.max(0, session.estimatedBytes - deletedBytes)
                : session.estimatedBytes,
            updatedAt: nowIso()
          };
          activeSessionRef.current = updatedSession;
          setActiveSession(updatedSession);
          await putSession(updatedSession);
          const maxPage = Math.max(1, Math.ceil(nextRowsSaved / size));
          const targetPage = Math.min(page, maxPage);
          await loadSessionPage(session.id, targetPage, size);
          await extConfig.refreshStorageSummary();
          setRunMessage((tr) => tr('messages.deletedRows', { rows: tr('units.row', { count: removed }) }));
        }
        return;
      }

      const preview = drafts.currentPreviewRef.current;
      if (!preview) return;
      const nextRows = preview.rows.filter((_, idx) => !indexSet.has(idx));
      const removedCount = preview.rows.length - nextRows.length;
      if (removedCount === 0) return;
      const updatedPreview: SelectionPreview = {
        ...preview,
        rows: nextRows,
        itemCount: Math.max(0, preview.itemCount - removedCount)
      };
      drafts.currentPreviewRef.current = updatedPreview;
      drafts.setCurrentPreview(updatedPreview);
      setRunMessage((tr) => tr('messages.deletedRows', { rows: tr('units.row', { count: removedCount }) }));
    },
    [drafts, extConfig, loadSessionPage, runner.isRunning, setRunMessage, showingCollected]
  );

  return {
    activeTab,
    connectionStatus,
    connectionLabel,
    detectedCandidates: drafts.detectedCandidates,
    candidateIndex: drafts.candidateIndex,
    currentPreview: drafts.currentPreview,
    draftFields: displayFields,
    listDraftFields: drafts.draftFields,
    detailFields: drafts.detailFields,
    columnsRevision: drafts.columnsRevision,
    activeSession,
    sessionRows,
    isRunning: runner.isRunning,
    runMessage,
    elapsedSeconds: runner.elapsedSeconds,
    recovery: runner.recovery,
    isPaused,
    settings,
    draftStatus,
    extensionSettings: extConfig.extensionSettings,
    incognitoAllowed: extConfig.incognitoAllowed,
    builtInAiAvailability: builtInAi.availability,
    isBuiltInAiDownloading: builtInAi.isDownloading,
    builtInAiProgress: builtInAi.downloadProgress,
    downloadBuiltInAi: builtInAi.triggerDownload,
    storageSummary: extConfig.storageSummary,
    savedSessions: extConfig.savedSessions,
    siteAccess: extConfig.siteAccess,
    grantedOrigins: extConfig.grantedOrigins,
    frames: frameInspector.frames,
    selectedFrameId: frameInspector.selectedFrameId,
    ungrantedFrames: filteredUngrantedFrames,
    isDiscoveringUrls: urlQueueHelper.isDiscoveringUrls,
    queueError: urlQueueHelper.queueError,
    isSamplingDetails: detailDiscovery.isSamplingDetails,
    detailSamplingProgress: detailDiscovery.detailSamplingProgress,

    displayRows,
    totalCount,
    showingCollected,
    currentPage,
    pageSize,
    isLoadingPage,
    goToPage,
    changePageSize,
    viewingSavedSession,
    viewingSavedSessionId,
    rowCleaning,
    recipes: recipesState.recipes,
    matchingRecipes: recipesState.matchingRecipes,
    suggestedRecipe: recipesState.suggestedRecipe,

    refreshRecipes: recipesState.refreshRecipes,
    saveCurrentAsRecipe: recipesState.saveCurrentAsRecipe,
    applyRecipe: recipesState.applyRecipe,
    deleteRecipe: recipesState.removeRecipe,
    exportRecipesJson: recipesState.exportRecipesJson,
    importRecipesJson: recipesState.importRecipesJson,
    dismissSuggestedRecipe: recipesState.dismissSuggestedRecipe,

    updateRowCleaning,
    resetRowCleaning,
    openSavedSession,
    closeSavedSessionView,
    resumeSavedSession,

    refreshStorageSummary: extConfig.refreshStorageSummary,
    refreshSavedSessions: extConfig.refreshSavedSessions,
    refreshIncognitoAccess: extConfig.refreshIncognitoAccess,
    refreshGrantedOrigins: extConfig.refreshGrantedOrigins,
    grantActiveSiteAccess,
    revokeSiteOrigin: extConfig.revokeSiteOrigin,
    revokeAllSiteOrigins: extConfig.revokeAllSiteOrigins,
    scanEmbeddedFrame,
    resetToMainFrame,
    updateSettings,
    regenerateSessionName,
    updateExtensionSettings: extConfig.updateExtensionSettings,
    resetExtensionSettings: extConfig.resetExtensionSettings,
    clearHistory,
    downloadSavedSession,
    deleteSavedSession,
    openExtensionSettings: extConfig.openExtensionSettings,
    toggleTheme: extConfig.toggleTheme,
    tryAnotherTable,
    startPicker,
    pickListColumn,
    pickNextButton,
    renameField: drafts.renameField,
    updateField: drafts.updateField,
    toggleFieldHidden: drafts.toggleFieldHidden,
    showAllFields: drafts.showAllFields,
    reorderField: drafts.reorderField,
    updateFieldTransforms: drafts.updateFieldTransforms,
    splitFieldIntoColumns: drafts.splitFieldIntoColumns,
    removeField: drafts.removeField,
    addField: drafts.addField,
    resetColumns: drafts.resetColumns,
    refreshPreview,
    saveDraft,
    savedDraft,
    restoreSavedDraft,
    dismissSavedDraft,
    apiCaptureEnabled,
    capturedApis,
    toggleApiCapture,
    clearCapturedApis,
    selectCapturedApi,
    sampleDetailFields: detailDiscovery.sampleDetailFields,
    pickDetailField: detailDiscovery.pickDetailField,
    updateDetailField: drafts.updateDetailField,
    removeDetailField: drafts.removeDetailField,
    addDetailField: drafts.addDetailField,
    resetDetailFields: drafts.resetDetailFields,
    selectQueueSource: (source: Parameters<typeof urlQueueHelper.setQueueSource>[0]) =>
      urlQueueHelper.setQueueSource(source, settingsRef.current.urlQueue),
    discoverUrls: (seedUrl: string, filterPattern?: string) =>
      urlQueueHelper.discoverUrls(seedUrl, filterPattern, extConfig.ensureOriginsOnGesture),
    importUrlList: (rawText: string, filterPattern?: string) =>
      urlQueueHelper.importUrlList(rawText, drafts.currentPreviewRef.current?.pageUrl ?? activeTabRef.current?.url, filterPattern),
    updateQueueFilter: (filterPattern: string) =>
      urlQueueHelper.updateFilterPattern(filterPattern, settingsRef.current.urlQueue),
    pickPreAction,
    addWaitPreAction,
    removePreAction,
    startOrResumeRun: runner.startOrResumeRun,
    pauseRun: runner.pauseRun,
    stopRun: runner.stopRun,
    reopenAndResume: runner.reopenAndResume,
    resumeOnCurrentTab: runner.resumeOnCurrentTab,
    exportCsv,
    exportXlsx,
    exportJsonl,
    exportJson,
    copyAll,
    copyMarkdown,
    exportMediaZip,
    sendWebhook,
    enrichColumnWithAi,
    exportSelectedRows,
    copySelectedRows,
    deleteSelectedRows,
    downloadLogs
  };
}
