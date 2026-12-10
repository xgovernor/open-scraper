import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import notificationSoundUrl from '../../../assets/notification.mp3';
import {
  BLOCKED_MARKER_PREFIX,
  TAB_CLOSED_MARKER,
  canResumePausedSession,
  isRecoveryPausedSession,
  sessionMatchesPreview
} from '../../../core/session-state';
import type {
  DashboardAutoInspectResponse,
  DashboardCheckIncognitoResponse,
  DashboardGetActiveTabResponse,
  DashboardGetSettingsResponse,
  DashboardNavigateTabResponse,
  DashboardOpenTabResponse,
  DashboardPickDetailFieldResponse,
  DashboardPickNextResponse,
  DashboardPreviewSelectionResponse,
  DashboardSaveDraftResponse,
  DashboardStartPickerResponse
} from '../../../shared/protocol';
import {
  buildSiteAccessState,
  extractUniqueOrigins,
  listGrantedOrigins,
  parsePermissionRequiredError,
  requestOriginPermissions,
  revokeAllOriginPermissions,
  revokeOriginPermission,
  toHostname,
  toOriginPattern,
  type SiteAccessState
} from '../../../shared/permissions';
import {
  DEFAULT_EXTENSION_SETTINGS,
  type ConnectionStatus,
  type ElementDna,
  type ExtensionSettings,
  type FieldDef,
  type ScrapedRow,
  type SelectionPreview,
  type SessionConfig,
  type SessionDraft,
  type SessionState,
  type TargetTab
} from '../../../shared/types';
import {
  clearAllData,
  deleteSession,
  deleteSessionRowsByFingerprints,
  getAllSessions,
  getSessionRows,
  getStorageSummary,
  putSession
} from '../../../storage/db';
import {
  clearAllOpfsExports,
  copyDataToClipboard,
  copySelectedRowsToClipboard,
  deleteSessionOpfsExports,
  downloadLogsForSession,
  ensureSessionOpfsExports,
  exportCsvData,
  exportJsonlData,
  exportSavedSessionCsv,
  exportSelectedRowsCsv,
  exportXlsxData,
  rebuildSessionOpfsExports,
  type ExportContext,
  type OpfsExportTracker
} from '../engine/exporters';
import { createEngineLogger } from '../engine/logging';
import {
  extractCurrentPage,
  handleInterrupt,
  loadSessionSeenKeys,
  navigateTo,
  runDetailPhase,
  runDetailSampling,
  runInfiniteScroll,
  runNextButton,
  runUrlRange,
  waitForReady,
  type CrawlRunnerContext
} from '../engine/runner';
import {
  DEFAULT_SETTINGS,
  RunInterruptedError,
  buildSession,
  formatBlockedReason,
  formatRuntimeError,
  getExportFormatOptions,
  getRowDetailUrl,
  isTabGoneError,
  mergeDetailPreviewIntoRows,
  normalizeDetailUrl,
  nowIso,
  uid,
  type AdvancedSettings,
  type DetailSamplingProgress,
  type LabelSpec,
  type RecoveryState,
  type ScrapeMode,
  type StorageSummary,
  type UiCrawlMode
} from '../engine/types';
import i18nInstance, { setActiveLanguage } from '../i18n';

export type { AdvancedSettings, ScrapeMode, UiCrawlMode };

export function useScraperEngine() {
  const { t, i18n } = useTranslation();

  const [activeTab, setActiveTab] = useState<TargetTab | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('idle');
  const [connectionSpec, setConnectionSpec] = useState<LabelSpec>(() => ({
    render: (tr) => tr('connection.idle')
  }));
  const [detectedCandidates, setDetectedCandidates] = useState<SelectionPreview[]>([]);
  const [candidateIndex, setCandidateIndex] = useState<number>(0);
  const [currentPreview, setCurrentPreview] = useState<SelectionPreview | null>(null);
  const [originalFields, setOriginalFields] = useState<FieldDef[]>([]);
  const [draftFields, setDraftFields] = useState<FieldDef[]>([]);
  const [columnsRevision, setColumnsRevision] = useState<number>(0);
  const [activeSession, setActiveSession] = useState<SessionState | null>(null);
  const [sessionRows, setSessionRows] = useState<ScrapedRow[]>([]);
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
  const [runMessageSpec, setRunMessageSpec] = useState<LabelSpec>(() => ({
    render: (tr) => tr('messages.inspectingPage')
  }));
  const [draftStatusSpec, setDraftStatusSpec] = useState<LabelSpec>(() => ({ render: () => '' }));
  const [recovery, setRecovery] = useState<RecoveryState | null>(null);
  const [settings, setSettings] = useState<AdvancedSettings>(DEFAULT_SETTINGS);
  const [extensionSettings, setExtensionSettings] = useState<ExtensionSettings>(DEFAULT_EXTENSION_SETTINGS);
  const [incognitoAllowed, setIncognitoAllowed] = useState<boolean>(false);
  const [storageSummary, setStorageSummary] = useState<StorageSummary>({ sessions: 0, rows: 0, logs: 0 });
  const [savedSessions, setSavedSessions] = useState<SessionState[]>([]);
  const [detailFields, setDetailFields] = useState<FieldDef[]>([]);
  const [detailPreviewByUrl, setDetailPreviewByUrl] = useState<Record<string, ScrapedRow>>({});
  const [isSamplingDetails, setIsSamplingDetails] = useState(false);
  const [detailSamplingProgress, setDetailSamplingProgress] = useState<DetailSamplingProgress | null>(null);
  const [siteAccess, setSiteAccess] = useState<SiteAccessState>({
    origin: null,
    hostname: null,
    granted: false,
    needsGrant: false
  });
  const [grantedOrigins, setGrantedOrigins] = useState<string[]>([]);

  const activeTabRef = useRef<TargetTab | null>(null);
  const sandboxTabIdRef = useRef<number | null>(null);
  const runTabIdRef = useRef<number | null>(null);
  const tabLostRef = useRef(false);
  const currentPreviewRef = useRef<SelectionPreview | null>(null);
  const draftFieldsRef = useRef<FieldDef[]>([]);
  const detailFieldsRef = useRef<FieldDef[]>([]);
  const detailPreviewByUrlRef = useRef<Record<string, ScrapedRow>>({});
  const activeSessionRef = useRef<SessionState | null>(null);
  const activeRunSessionIdRef = useRef<string | null>(null);
  const settingsRef = useRef<AdvancedSettings>(DEFAULT_SETTINGS);
  const extensionSettingsRef = useRef<ExtensionSettings>(DEFAULT_EXTENSION_SETTINGS);
  const siteAccessRef = useRef<SiteAccessState>(siteAccess);
  const grantedOriginsRef = useRef<string[]>(grantedOrigins);
  const nextDnaRef = useRef<ElementDna | undefined>(undefined);
  const runLoopRef = useRef<Promise<void> | null>(null);
  const stopRequestedRef = useRef<boolean>(false);
  const pauseRequestedRef = useRef<boolean>(false);
  const seenFingerprintsRef = useRef<Set<string>>(new Set());
  const seenDedupeKeysRef = useRef<Set<string>>(new Set());
  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const opfsTrackerRef = useRef<OpfsExportTracker>({ signature: null });
  const notificationAudioRef = useRef<HTMLAudioElement | null>(null);
  const lastNotificationAtRef = useRef(0);
  const pickedDetailTabUrlRef = useRef<string | null>(null);

  activeTabRef.current = activeTab;
  currentPreviewRef.current = currentPreview;
  draftFieldsRef.current = draftFields;
  detailFieldsRef.current = detailFields;
  detailPreviewByUrlRef.current = detailPreviewByUrl;
  activeSessionRef.current = activeSession;
  settingsRef.current = settings;
  extensionSettingsRef.current = extensionSettings;
  siteAccessRef.current = siteAccess;
  grantedOriginsRef.current = grantedOrigins;

  const logger = useMemo(() => createEngineLogger(() => extensionSettingsRef.current), []);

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

  const refreshSavedSessions = useCallback(async () => {
    try {
      const sessions = await getAllSessions();
      setSavedSessions(sessions);
    } catch {
      // ignore
    }
  }, []);

  const refreshStorageSummary = useCallback(async () => {
    try {
      const [summary, sessions] = await Promise.all([getStorageSummary(), getAllSessions()]);
      setStorageSummary(summary);
      setSavedSessions(sessions);
    } catch {
      // ignore
    }
  }, []);

  const refreshIncognitoAccess = useCallback(async () => {
    try {
      const res = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_CHECK_INCOGNITO'
      })) as DashboardCheckIncognitoResponse;
      if (res.ok) setIncognitoAllowed(res.value.allowed);
    } catch {
      // ignore
    }
  }, []);

  const refreshGrantedOrigins = useCallback(async () => {
    try {
      const origins = await listGrantedOrigins();
      grantedOriginsRef.current = origins;
      setGrantedOrigins(origins);
      const tabUrl = activeTabRef.current?.url;
      const tabOrigin = toOriginPattern(tabUrl);
      if (tabOrigin) {
        const isGranted = origins.includes(tabOrigin);
        setSiteAccess((prev) =>
          buildSiteAccessState(tabUrl, isGranted, isGranted ? false : prev.origin === tabOrigin && prev.needsGrant)
        );
      } else {
        setSiteAccess({ origin: null, hostname: null, granted: false, needsGrant: false });
      }
    } catch {
      // ignore
    }
  }, []);

  const applyTheme = useCallback((theme: ExtensionSettings['theme']) => {
    document.documentElement.dataset.theme = theme;
  }, []);

  const updateExtensionSettings = useCallback(
    (patch: Partial<ExtensionSettings>) => {
      setExtensionSettings((prev) => {
        const next: ExtensionSettings = { ...prev, ...patch };
        extensionSettingsRef.current = next;
        if ('language' in patch) setActiveLanguage(next.language);
        if ('theme' in patch) applyTheme(next.theme);
        void browser.runtime.sendMessage({ type: 'DASHBOARD_SAVE_SETTINGS', settings: next });
        if (!runLoopRef.current) {
          setSettings((cur) => {
            const updated: AdvancedSettings = {
              ...cur,
              delayMs: 'defaultDelayMs' in patch ? next.defaultDelayMs : cur.delayMs,
              jitterMs: 'defaultJitterMs' in patch ? next.defaultJitterMs : cur.jitterMs,
              timeoutMs: 'defaultTimeoutMs' in patch ? next.defaultTimeoutMs : cur.timeoutMs,
              maxRetries: 'defaultMaxRetries' in patch ? next.defaultMaxRetries : cur.maxRetries,
              concurrency: 'defaultConcurrency' in patch ? next.defaultConcurrency : cur.concurrency
            };
            settingsRef.current = updated;
            return updated;
          });
        }
        return next;
      });
    },
    [applyTheme]
  );

  const resetExtensionSettings = useCallback(() => {
    const next = { ...DEFAULT_EXTENSION_SETTINGS };
    extensionSettingsRef.current = next;
    setExtensionSettings(next);
    setActiveLanguage(next.language);
    applyTheme(next.theme);
    void browser.runtime.sendMessage({ type: 'DASHBOARD_SAVE_SETTINGS', settings: next });
    if (!runLoopRef.current) {
      setSettings((cur) => {
        const updated: AdvancedSettings = {
          ...cur,
          delayMs: next.defaultDelayMs,
          jitterMs: next.defaultJitterMs,
          timeoutMs: next.defaultTimeoutMs,
          maxRetries: next.defaultMaxRetries,
          concurrency: next.defaultConcurrency
        };
        settingsRef.current = updated;
        return updated;
      });
    }
  }, [applyTheme]);

  const openExtensionSettings = useCallback(async () => {
    try {
      await browser.runtime.sendMessage({ type: 'DASHBOARD_OPEN_EXTENSION_SETTINGS' });
    } catch {
      // ignore
    }
  }, []);

  const clearHistory = useCallback(async () => {
    if (runLoopRef.current) return;
    await clearAllData();
    await clearAllOpfsExports(opfsTrackerRef.current);
    activeSessionRef.current = null;
    setActiveSession(null);
    setSessionRows([]);
    setRecovery(null);
    await refreshStorageSummary();
    setRunMessage((tr) => tr('messages.historyCleared'));
  }, [refreshStorageSummary, setRunMessage]);

  const downloadSavedSession = useCallback(
    async (session: SessionState) => {
      await exportSavedSessionCsv(session, extensionSettingsRef.current, setRunMessage);
    },
    [setRunMessage]
  );

  const deleteSavedSession = useCallback(
    async (session: SessionState) => {
      if (runLoopRef.current && activeRunSessionIdRef.current === session.id) return;
      await deleteSession(session.id);
      await deleteSessionOpfsExports(session, opfsTrackerRef.current);
      if (activeSessionRef.current?.id === session.id) {
        activeSessionRef.current = null;
        setActiveSession(null);
        setSessionRows([]);
        setRecovery(null);
      }
      await refreshStorageSummary();
      setRunMessage((tr) => tr('messages.datasetDeleted', { name: session.config.name || session.id }));
    },
    [refreshStorageSummary, setRunMessage]
  );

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

  const updateSettings = useCallback((patch: Partial<AdvancedSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      if ('nextSelector' in patch && patch.nextSelector !== prev.nextSelector) {
        nextDnaRef.current = undefined;
      }
      const patchTouchesDetailUrl = Object.prototype.hasOwnProperty.call(patch, 'detailUrlFieldId');
      const switchedToDetails = Object.prototype.hasOwnProperty.call(patch, 'scrapeMode') && patch.scrapeMode === 'details';
      if (next.scrapeMode === 'details' && !next.detailUrlFieldId && (!patchTouchesDetailUrl || switchedToDetails)) {
        const preview = currentPreviewRef.current;
        const linkField =
          preview?.fields.find((f) => f.kind === 'link') || preview?.fields.find((f) => /url|link/i.test(f.name));
        if (linkField) next.detailUrlFieldId = linkField.id;
      }
      settingsRef.current = next;
      return next;
    });
  }, []);

  const updateTab = useCallback((tab: TargetTab | null) => {
    activeTabRef.current = tab;
    setActiveTab(tab);
    if (tab) {
      const origin = toOriginPattern(tab.url);
      const granted = Boolean(origin && grantedOriginsRef.current.includes(origin));
      setSiteAccess((prev) =>
        buildSiteAccessState(tab.url, granted, granted ? false : prev.origin === origin && prev.needsGrant)
      );
      document.title = i18nInstance.t('app.titleWithTab', { title: tab.title || tab.url });
      setSettings((prev) => {
        if (prev.urlTemplate.trim()) return prev;
        const next = { ...prev, urlTemplate: tab.url };
        settingsRef.current = next;
        return next;
      });
    } else {
      setSiteAccess({ origin: null, hostname: null, granted: false, needsGrant: false });
      document.title = i18nInstance.t('app.name');
    }
  }, []);

  const handlePermissionRequiredError = useCallback(
    (rawError: string | undefined | null, fallbackUrl?: string): boolean => {
      const missingOrigin = parsePermissionRequiredError(rawError);
      if (!missingOrigin) return false;
      const targetUrl = missingOrigin !== 'site' ? missingOrigin : fallbackUrl ?? activeTabRef.current?.url;
      const next = buildSiteAccessState(targetUrl, false, true);
      siteAccessRef.current = next;
      setSiteAccess(next);
      setConn('idle', (tr) => tr('connection.needsAccess'));
      setRunMessage((tr) => tr('messages.siteAccessRequired', { host: next.hostname || 'this site' }));
      return true;
    },
    [setConn, setRunMessage]
  );

  const ensureOriginsOnGesture = useCallback(
    async (urls: Array<string | undefined | null>, baseUrl?: string): Promise<boolean> => {
      const required = extractUniqueOrigins(urls, baseUrl);
      if (required.length === 0) return true;
      const missing = required.filter((o) => !grantedOriginsRef.current.includes(o));
      if (missing.length === 0) return true;

      const approved = await requestOriginPermissions(missing);
      if (approved) {
        const merged = Array.from(new Set([...grantedOriginsRef.current, ...missing])).sort((a, b) =>
          a.localeCompare(b)
        );
        grantedOriginsRef.current = merged;
        setGrantedOrigins(merged);
        const tabUrl = activeTabRef.current?.url;
        const tabOrigin = toOriginPattern(tabUrl);
        if (tabOrigin && merged.includes(tabOrigin)) {
          const next = buildSiteAccessState(tabUrl, true, false);
          siteAccessRef.current = next;
          setSiteAccess(next);
        }
        return true;
      }

      const firstMissing = missing[0];
      const host = toHostname(firstMissing) || toHostname(activeTabRef.current?.url) || 'this site';
      const next = buildSiteAccessState(activeTabRef.current?.url ?? firstMissing, false, true);
      siteAccessRef.current = next;
      setSiteAccess(next);
      setConn('idle', (tr) => tr('connection.needsAccess'));
      setRunMessage((tr) => tr('messages.siteAccessDenied', { host }));
      return false;
    },
    [setConn, setRunMessage]
  );

  useEffect(() => {
    if (activeTab) {
      document.title = t('app.titleWithTab', { title: activeTab.title || activeTab.url });
    } else {
      document.title = t('app.name');
    }
  }, [activeTab, i18n.language, t]);

  const sessionMatchesCurrent = useCallback((session: SessionState | null, preview: SelectionPreview | null) => {
    return sessionMatchesPreview(session, preview);
  }, []);

  const applyPreview = useCallback((preview: SelectionPreview) => {
    const prev = currentPreviewRef.current;
    if (prev && (prev.pageUrl !== preview.pageUrl || prev.itemSelector !== preview.itemSelector)) {
      detailPreviewByUrlRef.current = {};
      setDetailPreviewByUrl({});
    }
    currentPreviewRef.current = preview;
    setCurrentPreview(preview);
    const clonedOriginal = preview.fields.map((f) => ({ ...f }));
    const clonedDraft = preview.fields.map((f) => ({ ...f }));
    setOriginalFields(clonedOriginal);
    draftFieldsRef.current = clonedDraft;
    setDraftFields(clonedDraft);
    setColumnsRevision((r) => r + 1);
    setSettings((prev) => {
      const next = { ...prev };
      const shouldUpdateTemplate = !prev.urlTemplate.trim() || prev.urlTemplate === activeTabRef.current?.url;
      if (shouldUpdateTemplate) next.urlTemplate = preview.pageUrl;
      if (!next.detailUrlFieldId) {
        const linkField =
          preview.fields.find((f) => f.kind === 'link') || preview.fields.find((f) => /url|link/i.test(f.name));
        if (linkField) next.detailUrlFieldId = linkField.id;
      }
      settingsRef.current = next;
      return next;
    });
  }, []);

  const autoInspectTab = useCallback(
    async (tab: TargetTab): Promise<SelectionPreview | null> => {
      const session = activeSessionRef.current;
      if (session && session.status === 'paused') {
        setConn('connected', (tr) => tr('connection.ready'));
        return null;
      }
      const ext = extensionSettingsRef.current;
      setConn('connecting', (tr) => tr('connection.inspecting'));
      setRunMessage((tr) => tr('messages.inspectingTables'));
      const res = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_AUTO_INSPECT',
        tabId: tab.id,
        maxRows: ext.maxPreviewRows,
        highlight: ext.highlightOnInspect,
        detectNext: ext.autoDetectNext
      })) as DashboardAutoInspectResponse;

      if (!res.ok) {
        setDetectedCandidates([]);
        setCandidateIndex(0);
        setCurrentPreview(null);
        setDraftFields([]);
        if (handlePermissionRequiredError(res.error, tab.url)) {
          return null;
        }
        setConn('error', (tr) => tr('connection.disconnected'));
        setRunMessage(res.error);
        return null;
      }

      const tabOrigin = toOriginPattern(tab.url);
      setSiteAccess(buildSiteAccessState(tab.url, Boolean(tabOrigin && grantedOriginsRef.current.includes(tabOrigin)), false));

      const candidates = res.value.candidates;
      setDetectedCandidates(candidates);
      setCandidateIndex(0);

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
        applyPreview(first);
        setRunMessage((tr) =>
          tr('messages.foundItems', {
            items: tr('units.item', { count: first.itemCount }),
            columns: tr('units.column', { count: first.fields.length })
          })
        );
        return first;
      }

      setConn('connected', (tr) => tr('connection.connected'));
      setCurrentPreview(null);
      setDraftFields([]);
      setRunMessage((tr) => tr('messages.noTableDetected'));
      return null;
    },
    [applyPreview, handlePermissionRequiredError, setConn, setRunMessage]
  );

  const grantActiveSiteAccess = useCallback(async () => {
    const tab = activeTabRef.current;
    if (!tab) return;
    const ok = await ensureOriginsOnGesture([tab.url]);
    if (!ok) return;
    const host = toHostname(tab.url) || 'this site';
    setRunMessage((tr) => tr('messages.siteAccessGranted', { host }));
    await autoInspectTab(tab);
  }, [autoInspectTab, ensureOriginsOnGesture, setRunMessage]);

  const revokeSiteOrigin = useCallback(
    async (origin: string) => {
      const removed = await revokeOriginPermission(origin);
      if (!removed) return;
      await refreshGrantedOrigins();
      const host = toHostname(origin) || origin;
      setRunMessage((tr) => tr('messages.siteAccessRevoked', { host }));
    },
    [refreshGrantedOrigins, setRunMessage]
  );

  const revokeAllSiteOrigins = useCallback(async () => {
    const removed = await revokeAllOriginPermissions();
    if (!removed) return;
    await refreshGrantedOrigins();
    setRunMessage((tr) => tr('messages.siteAccessRevokedAll'));
  }, [refreshGrantedOrigins, setRunMessage]);

  const refreshActiveTab = useCallback(
    async (forceInspect = false): Promise<SelectionPreview | null> => {
      if (runLoopRef.current) return currentPreviewRef.current;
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

      updateTab(response.value.tab);
      if (!response.value.tab) {
        setConn('idle', (tr) => tr('connection.noTab'));
        setDetectedCandidates([]);
        setCurrentPreview(null);
        setDraftFields([]);
        setRunMessage((tr) => tr('messages.openHttpTab'));
        return null;
      }

      const existingPreview = currentPreviewRef.current;
      if (!forceInspect && existingPreview && existingPreview.pageUrl === response.value.tab.url) {
        setConn('connected', (tr) => tr('connection.ready'));
        return existingPreview;
      }

      if (!forceInspect && !extensionSettingsRef.current.autoInspectOnOpen) {
        setConn('connected', (tr) => tr('connection.ready'));
        setRunMessage((tr) => tr('messages.autoInspectOff'));
        return null;
      }

      return await autoInspectTab(response.value.tab);
    },
    [autoInspectTab, setConn, setRunMessage, updateTab]
  );

  const restorePausedSessionIfMatching = useCallback(
    async (preview: SelectionPreview | null) => {
      const sessions = await getAllSessions();
      if (sessions.length === 0) return;
      const session = sessions[0];
      if (session.status === 'running') {
        session.status = 'paused';
        session.lastError = session.lastError || i18nInstance.t('messages.interruptedResume');
        await putSession(session);
      }
      if (session.status !== 'paused') return;
      const matches = Boolean(preview && sessionMatchesCurrent(session, preview));
      const wasTabClosed = session.lastError === TAB_CLOSED_MARKER;
      const blockedReason = session.lastError?.startsWith(BLOCKED_MARKER_PREFIX)
        ? session.lastError.slice(BLOCKED_MARKER_PREFIX.length)
        : null;
      if (!matches && !wasTabClosed && !blockedReason) return;

      const cloned: SessionState = { ...session, totals: { ...session.totals } };
      activeSessionRef.current = cloned;
      setActiveSession(cloned);
      nextDnaRef.current = session.config.nextDna;
      setSettings((prev) => {
        const next: AdvancedSettings = {
          ...prev,
          mode: session.config.mode,
          sessionName: session.config.name,
          urlTemplate: session.config.urlTemplate ?? session.config.startUrl,
          nextSelector: session.config.nextSelector ?? '',
          delayMs: session.config.config.delayMs,
          jitterMs: session.config.config.jitterMs,
          timeoutMs: session.config.config.timeoutMs,
          maxRetries: session.config.config.maxRetries,
          maxPages: session.config.config.maxPages > 1 ? session.config.config.maxPages : prev.maxPages,
          dedupeKeyFieldId: session.config.dedupeKeyFieldId ?? ''
        };
        settingsRef.current = next;
        return next;
      });
      const rows = await getSessionRows(session.id, 500);
      setSessionRows(rows.map((r) => r.data));
      if (wasTabClosed) {
        const resumeUrl = session.currentUrl || session.config.startUrl;
        setRecovery({ reason: 'tab-closed', resumeUrl });
        setRunMessage((tr) => tr('messages.tabClosedReopenPrompt'));
      } else if (blockedReason) {
        const resumeUrl = session.currentUrl || session.config.startUrl;
        const friendly = formatBlockedReason(i18nInstance.t, blockedReason);
        setRecovery({
          reason: 'blocked',
          resumeUrl,
          message: i18nInstance.t('messages.blockedPaused', { reason: friendly })
        });
        setRunMessage((tr) => tr('messages.blockedPaused', { reason: formatBlockedReason(tr, blockedReason) }));
      } else {
        setRunMessage((tr) =>
          tr('messages.pausedRunFound', { rows: tr('units.row', { count: session.totals.rowsSaved }) })
        );
      }
    },
    [sessionMatchesCurrent, setRunMessage]
  );

  const ensurePreviewFromSession = useCallback((session: SessionState) => {
    if (currentPreviewRef.current) return;
    const restoredPreview: SelectionPreview = {
      itemSelector: session.config.itemSelector,
      itemDna: session.config.itemDna,
      itemCount: session.totals.rowsSaved,
      fields: session.config.fields.map((f) => ({ ...f })),
      rows: [],
      pageUrl: session.currentUrl || session.config.startUrl,
      pageTitle: session.config.name
    };
    currentPreviewRef.current = restoredPreview;
    setCurrentPreview(restoredPreview);
    if (draftFieldsRef.current.length === 0 && session.config.fields.length > 0) {
      const restoredFields = session.config.fields.map((f) => ({ ...f }));
      draftFieldsRef.current = restoredFields;
      setDraftFields(restoredFields);
      setOriginalFields(restoredFields.map((f) => ({ ...f })));
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const res = (await browser.runtime.sendMessage({
          type: 'DASHBOARD_GET_SETTINGS'
        })) as DashboardGetSettingsResponse;
        if (res.ok) {
          const loaded = res.value.settings;
          extensionSettingsRef.current = loaded;
          setExtensionSettings(loaded);
          setActiveLanguage(loaded.language);
          applyTheme(loaded.theme ?? 'light');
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
      await refreshGrantedOrigins();
      const preview = await refreshActiveTab();
      await restorePausedSessionIfMatching(preview);
      await refreshStorageSummary();
      await refreshIncognitoAccess();
    })();

    const onMessage = (msg: unknown) => {
      if (msg && typeof msg === 'object' && (msg as { type?: string }).type === 'DASHBOARD_REFRESH_REQUEST') {
        if (!runLoopRef.current) void refreshActiveTab();
      }
    };
    const onPermissionsChanged = () => {
      void refreshGrantedOrigins();
    };
    browser.runtime.onMessage.addListener(onMessage);
    browser.permissions?.onAdded?.addListener(onPermissionsChanged);
    browser.permissions?.onRemoved?.addListener(onPermissionsChanged);
    return () => {
      browser.runtime.onMessage.removeListener(onMessage);
      browser.permissions?.onAdded?.removeListener(onPermissionsChanged);
      browser.permissions?.onRemoved?.removeListener(onPermissionsChanged);
      if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
      if (sandboxTabIdRef.current !== null) {
        void browser.runtime.sendMessage({ type: 'DASHBOARD_CLOSE_TAB', tabId: sandboxTabIdRef.current });
        sandboxTabIdRef.current = null;
      }
    };
  }, [
    applyTheme,
    refreshActiveTab,
    refreshGrantedOrigins,
    refreshIncognitoAccess,
    refreshStorageSummary,
    restorePausedSessionIfMatching
  ]);

  useEffect(() => {
    const onRemoved = (tabId: number) => {
      if (sandboxTabIdRef.current === tabId) {
        sandboxTabIdRef.current = null;
      }
      if (runTabIdRef.current === tabId) {
        tabLostRef.current = true;
        pauseRequestedRef.current = true;
        const session = activeSessionRef.current;
        const resumeUrl = session?.currentUrl || session?.config.startUrl;
        if (session && (session.status === 'running' || session.status === 'paused')) {
          session.status = 'paused';
          session.lastError = TAB_CLOSED_MARKER;
          session.updatedAt = nowIso();
          const snapshot = { ...session, totals: { ...session.totals } };
          activeSessionRef.current = snapshot;
          setActiveSession(snapshot);
          void putSession(snapshot);
          ensurePreviewFromSession(snapshot);
        }
        if (resumeUrl) setRecovery({ reason: 'tab-closed', resumeUrl });
        setRunMessage((tr) =>
          tr('messages.targetTabClosedPaused', {
            rows: tr('units.row', { count: activeSessionRef.current?.totals.rowsSaved ?? 0 })
          })
        );
        setConn('error', (tr) => tr('connection.error'));
      }
    };
    browser.tabs.onRemoved.addListener(onRemoved);
    return () => browser.tabs.onRemoved.removeListener(onRemoved);
  }, [ensurePreviewFromSession, setConn, setRunMessage]);

  const tryAnotherTable = useCallback(async () => {
    if (runLoopRef.current || detectedCandidates.length <= 1 || !activeTabRef.current) return;
    const nextIdx = (candidateIndex + 1) % detectedCandidates.length;
    const candidate = detectedCandidates[nextIdx];
    setCandidateIndex(nextIdx);
    if (activeSessionRef.current && activeSessionRef.current.status !== 'running') {
      activeSessionRef.current = null;
      setActiveSession(null);
      setSessionRows([]);
    }
    applyPreview(candidate);
    setRunMessage((tr) =>
      tr('messages.switchedTable', {
        index: nextIdx + 1,
        total: detectedCandidates.length,
        items: tr('units.item', { count: candidate.itemCount })
      })
    );
    await browser.runtime.sendMessage({
      type: 'DASHBOARD_HIGHLIGHT_SELECTOR',
      tabId: activeTabRef.current.id,
      itemSelector: candidate.itemSelector
    });
  }, [applyPreview, candidateIndex, detectedCandidates, setRunMessage]);

  const startPicker = useCallback(async () => {
    if (runLoopRef.current) return;
    if (siteAccessRef.current.needsGrant && activeTabRef.current?.url) {
      const ok = await ensureOriginsOnGesture([activeTabRef.current.url]);
      if (!ok) return;
    }
    if (!activeTabRef.current) await refreshActiveTab();
    const tab = activeTabRef.current;
    if (!tab) return;
    setConn('connecting', (tr) => tr('connection.picking'));
    setRunMessage((tr) => tr('messages.clickRepeatingItem'));
    const response = (await browser.runtime.sendMessage({
      type: 'DASHBOARD_START_PICKER',
      tabId: tab.id
    })) as DashboardStartPickerResponse;
    if (!response.ok) {
      if (handlePermissionRequiredError(response.error, tab.url)) return;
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
    setDetectedCandidates([response.value.preview]);
    setCandidateIndex(0);
    applyPreview(response.value.preview);
    setRunMessage((tr) =>
      tr('messages.selectedMatchingItems', {
        items: tr('units.matchingItem', { count: response.value.preview.itemCount })
      })
    );
  }, [applyPreview, ensureOriginsOnGesture, handlePermissionRequiredError, refreshActiveTab, setConn, setRunMessage]);

  const pickNextButton = useCallback(async () => {
    if (runLoopRef.current) return;
    if (siteAccessRef.current.needsGrant && activeTabRef.current?.url) {
      const ok = await ensureOriginsOnGesture([activeTabRef.current.url]);
      if (!ok) return;
    }
    if (!activeTabRef.current) await refreshActiveTab();
    const tab = activeTabRef.current;
    if (!tab) return;
    setConn('connecting', (tr) => tr('connection.locateNext'));
    setRunMessage((tr) => tr('messages.clickNextButton'));
    const response = (await browser.runtime.sendMessage({
      type: 'DASHBOARD_PICK_NEXT',
      tabId: tab.id
    })) as DashboardPickNextResponse;
    if (!response.ok) {
      if (handlePermissionRequiredError(response.error, tab.url)) return;
      setConn('connected', (tr) => tr('connection.ready'));
      setRunMessage(response.error);
      return;
    }
    setConn('connected', (tr) => tr('connection.ready'));
    nextDnaRef.current = response.value.nextDna;
    setSettings((prev) => {
      const next: AdvancedSettings = {
        ...prev,
        mode: 'next-button',
        nextSelector: response.value.nextSelector
      };
      settingsRef.current = next;
      return next;
    });
    setRunMessage((tr) => tr('messages.nextButtonSelected'));
  }, [ensureOriginsOnGesture, handlePermissionRequiredError, refreshActiveTab, setConn, setRunMessage]);

  const syncFieldsToSession = useCallback(
    (fields: FieldDef[]) => {
      const sess = activeSessionRef.current;
      if (sess && sessionMatchesCurrent(sess, currentPreviewRef.current)) {
        sess.config.fields = fields.map((f) => ({ ...f }));
        setActiveSession({ ...sess, config: { ...sess.config, fields: sess.config.fields } });
      }
    },
    [sessionMatchesCurrent]
  );

  const renameField = useCallback(
    (fieldId: string, name: string) => {
      setDraftFields((prev) => {
        const next = prev.map((f) => (f.id === fieldId ? { ...f, name } : f));
        draftFieldsRef.current = next;
        syncFieldsToSession(next);
        return next;
      });
    },
    [syncFieldsToSession]
  );

  const updateField = useCallback(
    (fieldId: string, patch: Partial<FieldDef>) => {
      setDraftFields((prev) => {
        const next = prev.map((f) => (f.id === fieldId ? { ...f, ...patch } : f));
        draftFieldsRef.current = next;
        syncFieldsToSession(next);
        return next;
      });
      if ('name' in patch) setColumnsRevision((r) => r + 1);
    },
    [syncFieldsToSession]
  );

  const removeField = useCallback(
    (fieldId: string) => {
      setDraftFields((prev) => {
        if (prev.length <= 1) {
          setRunMessage((tr) => tr('messages.keepOneColumn'));
          return prev;
        }
        const next = prev.filter((f) => f.id !== fieldId);
        draftFieldsRef.current = next;
        syncFieldsToSession(next);
        return next;
      });
      setColumnsRevision((r) => r + 1);
    },
    [setRunMessage, syncFieldsToSession]
  );

  const addField = useCallback(() => {
    if (!currentPreviewRef.current) {
      setRunMessage((tr) => tr('messages.selectTableBeforeAdd'));
      return;
    }
    setDraftFields((prev) => {
      const next: FieldDef[] = [
        ...prev,
        {
          id: uid(),
          name: i18nInstance.t('grid.defaultColumnName', { index: prev.length + 1 }),
          kind: 'text',
          selector: ':scope'
        }
      ];
      draftFieldsRef.current = next;
      syncFieldsToSession(next);
      return next;
    });
    setColumnsRevision((r) => r + 1);
  }, [setRunMessage, syncFieldsToSession]);

  const resetColumns = useCallback(() => {
    if (originalFields.length === 0) return;
    const restored = originalFields.map((f) => ({ ...f }));
    draftFieldsRef.current = restored;
    setDraftFields(restored);
    syncFieldsToSession(restored);
    setColumnsRevision((r) => r + 1);
    setRunMessage((tr) => tr('messages.columnsReset'));
  }, [originalFields, setRunMessage, syncFieldsToSession]);

  const updateDetailField = useCallback((fieldId: string, patch: Partial<FieldDef>) => {
    setDetailFields((prev) => {
      const next = prev.map((f) => {
        if (f.id !== fieldId) return f;
        if ('selector' in patch && patch.selector !== f.selector) {
          const sel = (patch.selector || '').trim();
          const source: FieldDef['source'] = sel.startsWith('jsonld:')
            ? 'jsonld'
            : sel === '@article-body'
              ? 'article-body'
              : 'selector';
          return {
            ...f,
            ...patch,
            source,
            path: sel.startsWith('jsonld:') ? sel.slice('jsonld:'.length) : undefined,
            labelAnchor: undefined
          };
        }
        return { ...f, ...patch };
      });
      detailFieldsRef.current = next;
      return next;
    });
  }, []);

  const removeDetailField = useCallback((fieldId: string) => {
    setDetailFields((prev) => {
      const next = prev.filter((f) => f.id !== fieldId);
      detailFieldsRef.current = next;
      return next;
    });
    setDetailPreviewByUrl((prev) => {
      if (Object.keys(prev).length === 0) return prev;
      const next: Record<string, ScrapedRow> = {};
      for (const [url, row] of Object.entries(prev)) {
        if (!(fieldId in row)) {
          next[url] = row;
          continue;
        }
        const { [fieldId]: _removed, ...rest } = row;
        if (Object.keys(rest).length > 0) next[url] = rest;
      }
      detailPreviewByUrlRef.current = next;
      return next;
    });
  }, []);

  const addDetailField = useCallback(() => {
    setDetailFields((prev) => {
      const next: FieldDef[] = [
        ...prev,
        {
          id: `detail_${uid()}`,
          name: i18nInstance.t('grid.defaultDetailColumnName', { index: prev.length + 1 }),
          kind: 'text',
          selector: 'h1',
          source: 'selector'
        }
      ];
      detailFieldsRef.current = next;
      return next;
    });
  }, []);

  const resetDetailFields = useCallback(() => {
    detailFieldsRef.current = [];
    setDetailFields([]);
    detailPreviewByUrlRef.current = {};
    setDetailPreviewByUrl({});
  }, []);

  const refreshPreview = useCallback(async () => {
    const tab = activeTabRef.current;
    const preview = currentPreviewRef.current;
    if (!tab || !preview) {
      setRunMessage((tr) => tr('messages.inspectOrSelectFirst'));
      return;
    }
    if (siteAccessRef.current.needsGrant) {
      const ok = await ensureOriginsOnGesture([tab.url]);
      if (!ok) return;
    }
    const response = (await browser.runtime.sendMessage({
      type: 'DASHBOARD_PREVIEW_SELECTION',
      tabId: tab.id,
      itemSelector: preview.itemSelector,
      itemDna: preview.itemDna,
      fields: draftFieldsRef.current,
      maxRows: extensionSettingsRef.current.maxPreviewRows
    })) as DashboardPreviewSelectionResponse;
    if (!response.ok) {
      if (handlePermissionRequiredError(response.error, tab.url)) return;
      setRunMessage((tr) => tr('messages.previewRefreshFailed', { error: response.error }));
      return;
    }
    currentPreviewRef.current = response.value.preview;
    setCurrentPreview(response.value.preview);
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
  }, [ensureOriginsOnGesture, handlePermissionRequiredError, setRunMessage]);

  const saveDraft = useCallback(async () => {
    const preview = currentPreviewRef.current;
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
      fields: draftFieldsRef.current,
      dedupeKeyFieldId: settingsRef.current.dedupeKeyFieldId || null,
      previewRows: preview.rows
    };
    const response = (await browser.runtime.sendMessage({
      type: 'DASHBOARD_SAVE_DRAFT',
      draft
    })) as DashboardSaveDraftResponse;
    if (!response.ok) {
      setDraftStatus((tr) => tr('messages.draftSaveFailed', { error: response.error }));
      return;
    }
    const savedAt = new Date();
    setDraftStatus((tr) => tr('messages.draftSavedAt', { time: savedAt.toLocaleTimeString(i18nInstance.language) }));
  }, [setDraftStatus]);

  const persistSession = useCallback(async (session: SessionState) => {
    session.updatedAt = nowIso();
    const snapshot: SessionState = { ...session, totals: { ...session.totals } };
    activeSessionRef.current = snapshot;
    setActiveSession(snapshot);
    await putSession(snapshot);
  }, []);

  const playNotification = useCallback(() => {
    try {
      const now = Date.now();
      if (now - lastNotificationAtRef.current < 800) return;
      lastNotificationAtRef.current = now;
      if (!notificationAudioRef.current) {
        notificationAudioRef.current = new Audio(notificationSoundUrl);
        notificationAudioRef.current.preload = 'auto';
        notificationAudioRef.current.volume = 0.7;
      }
      const audio = notificationAudioRef.current;
      audio.currentTime = 0;
      void audio.play().catch(() => {
        // Autoplay can be blocked if the dashboard hasn't had user interaction yet.
      });
    } catch {
      // ignore audio errors
    }
  }, []);

  const markPausedForTabClosed = useCallback(
    async (session: SessionState, error?: unknown) => {
      const reason = error instanceof Error ? error.message : error ? String(error) : '';
      session.status = 'paused';
      session.lastError = TAB_CLOSED_MARKER;
      session.updatedAt = nowIso();
      const snapshot: SessionState = { ...session, totals: { ...session.totals } };
      activeSessionRef.current = snapshot;
      setActiveSession(snapshot);
      await putSession(snapshot);
      ensurePreviewFromSession(session);
      const resumeUrl = session.currentUrl || session.config.startUrl;
      setRecovery({ reason: 'tab-closed', resumeUrl });
      setRunMessage((tr) => tr('messages.tabClosedReopenPrompt'));
      setConn('error', (tr) => tr('connection.error'));
      playNotification();
      if (reason) console.warn('[openscrape] target tab closed:', reason);
    },
    [ensurePreviewFromSession, playNotification, setConn, setRunMessage]
  );

  const markPausedForBlock = useCallback(
    async (
      session: SessionState,
      blockedReason: string,
      pageUrl: string,
      runTabId: number,
      useSandbox: boolean
    ) => {
      session.status = 'paused';
      session.lastError = `${BLOCKED_MARKER_PREFIX}${blockedReason}`;
      session.currentUrl = pageUrl || session.currentUrl || session.config.startUrl;
      session.updatedAt = nowIso();
      const snapshot: SessionState = { ...session, totals: { ...session.totals } };
      activeSessionRef.current = snapshot;
      setActiveSession(snapshot);
      await putSession(snapshot);
      ensurePreviewFromSession(session);
      const friendly = formatBlockedReason(i18nInstance.t, blockedReason);
      const message = i18nInstance.t('messages.blockedPaused', { reason: friendly });
      setRecovery({ reason: 'blocked', resumeUrl: session.currentUrl || session.config.startUrl, message });
      setRunMessage((tr) => tr('messages.blockedPaused', { reason: formatBlockedReason(tr, blockedReason) }));
      setConn('error', (tr) => tr('connection.error'));
      playNotification();
      if (!useSandbox) {
        void browser.runtime.sendMessage({ type: 'DASHBOARD_PING_TAB', tabId: runTabId }).catch(() => {});
        try {
          await browser.tabs.update(runTabId, { active: true });
          const tab = await browser.tabs.get(runTabId);
          if (typeof tab.windowId === 'number') {
            await browser.windows.update(tab.windowId, { focused: true });
          }
        } catch {
          // ignore focus errors
        }
      }
    },
    [ensurePreviewFromSession, playNotification, setConn, setRunMessage]
  );

  const runnerContext = useMemo<CrawlRunnerContext>(
    () => ({
      logger,
      opfsTracker: opfsTrackerRef.current,
      getExtensionSettings: () => extensionSettingsRef.current,
      getActiveRunSessionId: () => activeRunSessionIdRef.current,
      isTabLost: () => tabLostRef.current,
      setTabLost: (lost) => {
        tabLostRef.current = lost;
      },
      isStopRequested: () => stopRequestedRef.current,
      isPauseRequested: () => pauseRequestedRef.current,
      seenFingerprints: seenFingerprintsRef.current,
      seenDedupeKeys: seenDedupeKeysRef.current,
      translate: () => i18nInstance.t.bind(i18nInstance),
      setRunMessage,
      updateTab,
      persistSession,
      setSessionRows,
      markPausedForTabClosed,
      markPausedForBlock,
      playNotification
    }),
    [logger, markPausedForBlock, markPausedForTabClosed, persistSession, playNotification, setRunMessage, updateTab]
  );

  const exportContext = useMemo<ExportContext>(
    () => ({
      getActiveSession: () => activeSessionRef.current,
      getCurrentPreview: () => currentPreviewRef.current,
      getDraftFields: () => draftFieldsRef.current,
      getDetailFields: () => detailFieldsRef.current,
      getDetailPreviewByUrl: () => detailPreviewByUrlRef.current,
      getActiveTab: () => activeTabRef.current,
      getSettings: () => settingsRef.current,
      getExtensionSettings: () => extensionSettingsRef.current,
      opfsTracker: opfsTrackerRef.current,
      sessionMatchesCurrent,
      isRecoveryPaused: isRecoveryPausedSession,
      extractPage: (tabId, itemSelector, fields, itemDna) =>
        extractCurrentPage(runnerContext, tabId, itemSelector, fields, itemDna),
      setRunMessage,
      translate: i18nInstance.t.bind(i18nInstance)
    }),
    [runnerContext, sessionMatchesCurrent, setRunMessage]
  );

  const getConfigFromUi = useCallback((): SessionConfig | null => {
    const preview = currentPreviewRef.current;
    const fields = draftFieldsRef.current.filter((f) => !(f as { __detail?: boolean }).__detail);
    if (!preview || fields.length === 0) {
      setRunMessage((tr) => tr('messages.noItemsSelected'));
      return null;
    }
    const cfg = settingsRef.current;
    const selectedMode = cfg.mode;
    const mode = (selectedMode === 'single-page' ? 'url-range' : selectedMode) as SessionConfig['mode'];
    const config: SessionConfig = {
      mode,
      name: cfg.sessionName.trim() || activeTabRef.current?.title?.slice(0, 40) || 'openscrape-run',
      startUrl: preview.pageUrl,
      urlTemplate:
        mode === 'url-range'
          ? selectedMode === 'single-page'
            ? preview.pageUrl
            : cfg.urlTemplate.trim()
          : undefined,
      nextSelector: mode === 'next-button' ? cfg.nextSelector.trim() : undefined,
      nextDna: mode === 'next-button' ? nextDnaRef.current : undefined,
      itemSelector: preview.itemSelector,
      itemDna: preview.itemDna,
      fields: fields.map((f) => ({ ...f })),
      dedupeKeyFieldId: cfg.dedupeKeyFieldId || null,
      config: {
        delayMs: Math.max(0, Number(cfg.delayMs || 0)),
        jitterMs: Math.max(0, Number(cfg.jitterMs || 0)),
        timeoutMs: Math.max(1000, Number(cfg.timeoutMs || 15000)),
        maxRetries: Math.max(0, Number(cfg.maxRetries || 0)),
        maxPages: selectedMode === 'single-page' ? 1 : Math.max(1, Number(cfg.maxPages || 1)),
        maxScrollsPerPage: Math.max(1, Number(cfg.maxPages || 1)),
        concurrency: Math.max(1, Math.min(5, Math.floor(Number(cfg.concurrency || 1))))
      }
    };
    if (mode === 'url-range' && !config.urlTemplate) {
      setRunMessage((tr) => tr('messages.urlTemplateRequired'));
      return null;
    }
    if (mode === 'next-button' && !config.nextSelector) {
      setRunMessage((tr) => tr('messages.nextSelectorRequired'));
      return null;
    }
    return config;
  }, [setRunMessage]);

  const sampleDetailFields = useCallback(async () => {
    if (isSamplingDetails || isRunning) return;
    const preview = currentPreviewRef.current;
    const tab = activeTabRef.current;
    if (!preview || !tab) {
      setRunMessage((tr) => tr('messages.inspectOrSelectFirst'));
      return;
    }

    const detailUrlFieldId =
      settingsRef.current.detailUrlFieldId || draftFieldsRef.current.find((f) => f.kind === 'link')?.id || '';
    const sampleUrls: Array<string | undefined | null> = [tab.url, preview.pageUrl];
    if (detailUrlFieldId) {
      for (const row of preview.rows) {
        sampleUrls.push(getRowDetailUrl(row, detailUrlFieldId, preview.pageUrl));
      }
    }
    const granted = await ensureOriginsOnGesture(sampleUrls, preview.pageUrl);
    if (!granted) return;

    await runDetailSampling({
      runner: runnerContext,
      preview,
      tab,
      draftFields: draftFieldsRef.current,
      settings: settingsRef.current,
      setIsSamplingDetails,
      setDetailSamplingProgress,
      onFieldsReady: (merged, detailUrlFieldId, previewByUrl) => {
        detailFieldsRef.current = merged;
        setDetailFields(merged);
        detailPreviewByUrlRef.current = previewByUrl;
        setDetailPreviewByUrl(previewByUrl);
        setSettings((prev) => {
          const next = { ...prev, detailUrlFieldId };
          settingsRef.current = next;
          return next;
        });
        setColumnsRevision((r) => r + 1);
      }
    });
  }, [ensureOriginsOnGesture, isRunning, isSamplingDetails, runnerContext, setRunMessage]);

  const pickDetailField = useCallback(
    async (targetFieldId?: string) => {
      if (runLoopRef.current || isSamplingDetails) return;
      const preview = currentPreviewRef.current;
      const detailUrlFieldId =
        settingsRef.current.detailUrlFieldId ||
        draftFieldsRef.current.find((f) => f.kind === 'link')?.id ||
        '';
      let sampleUrl: string | null = null;
      if (preview && detailUrlFieldId) {
        for (const row of preview.rows) {
          const url = getRowDetailUrl(row, detailUrlFieldId, preview.pageUrl);
          if (url) {
            sampleUrl = url;
            break;
          }
        }
      }
      const granted = await ensureOriginsOnGesture(
        [activeTabRef.current?.url, preview?.pageUrl, sampleUrl],
        preview?.pageUrl
      );
      if (!granted) return;

      if (!activeTabRef.current) await refreshActiveTab();
      let tab = activeTabRef.current;
      if (!tab) {
        setRunMessage((tr) => tr('messages.openHttpTabFirst'));
        return;
      }

      let openedSampleUrl: string | null = null;
      // If the active tab is still on the list page, automatically open the first
      // sample detail URL so the user can point-and-click directly on a detail page.
      if (preview && tab.url === preview.pageUrl && sampleUrl) {
        openedSampleUrl = sampleUrl;
        setConn('connecting', (tr) => tr('connection.picking'));
        setRunMessage((tr) => tr('messages.openingSampleDetailPage'));
        const nav = (await browser.runtime.sendMessage({
          type: 'DASHBOARD_NAVIGATE_TAB',
          tabId: tab.id,
          url: sampleUrl
        })) as DashboardNavigateTabResponse;
        if (!nav.ok) {
          setConn('connected', (tr) => tr('connection.ready'));
          setRunMessage(nav.error);
          return;
        }
        tab = nav.value.tab;
        pickedDetailTabUrlRef.current = tab.url;
        updateTab(tab);
        await waitForReady(runnerContext, tab.id, settingsRef.current.timeoutMs).catch(() => {});
      }

      setConn('connecting', (tr) => tr('connection.picking'));
      setRunMessage((tr) => tr('messages.pickingDetailField'));
      const response = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_PICK_DETAIL_FIELD',
        tabId: tab.id
      })) as DashboardPickDetailFieldResponse;

      if (!response.ok) {
        if (handlePermissionRequiredError(response.error, tab.url)) return;
        setConn('connected', (tr) => tr('connection.ready'));
        setRunMessage(response.error);
        return;
      }

      setConn('connected', (tr) => tr('connection.ready'));
      const picked = response.value.field;
      const sampleValue = response.value.sampleValue || picked.sampleValue || '';

      const recordPickedPreviewValue = (fieldId: string) => {
        if (!sampleValue.trim()) return;
        const keys = new Set<string>();
        if (openedSampleUrl) keys.add(openedSampleUrl);
        const normalizedTabUrl = normalizeDetailUrl(tab.url, preview?.pageUrl || tab.url);
        if (normalizedTabUrl) keys.add(normalizedTabUrl);
        if (keys.size === 0) return;
        setDetailPreviewByUrl((prev) => {
          const next = { ...prev };
          for (const urlKey of keys) {
            next[urlKey] = { ...(next[urlKey] || {}), [fieldId]: sampleValue };
          }
          detailPreviewByUrlRef.current = next;
          return next;
        });
      };

      if (targetFieldId) {
        let updatedName = picked.name;
        setDetailFields((prev) => {
          const next = prev.map((existing) => {
            if (existing.id !== targetFieldId) return existing;
            const isDefaultName = /^detail\s*\d*$/i.test(existing.name.trim());
            updatedName = isDefaultName ? picked.name : existing.name;
            return {
              ...picked,
              id: existing.id,
              name: updatedName,
              sampleValue: sampleValue.slice(0, 140)
            };
          });
          detailFieldsRef.current = next;
          return next;
        });
        recordPickedPreviewValue(targetFieldId);
        setColumnsRevision((r) => r + 1);
        setRunMessage((tr) =>
          tr('messages.detailFieldUpdated', {
            name: updatedName,
            value: sampleValue.slice(0, 60) || '-'
          })
        );
        return;
      }

      const prevFields = detailFieldsRef.current;
      const usedIds = new Set(prevFields.map((f) => f.id));
      const usedNames = new Set(prevFields.map((f) => f.name.toLowerCase()));
      let finalName = picked.name || i18nInstance.t('grid.defaultDetailColumnName', { index: prevFields.length + 1 });
      const baseName = finalName;
      let n = 2;
      while (usedNames.has(finalName.toLowerCase())) finalName = `${baseName} ${n++}`;

      let finalId = picked.id || `detail_${uid()}`;
      const baseId = finalId;
      let m = 2;
      while (usedIds.has(finalId)) finalId = `${baseId}_${m++}`;

      const nextDetailFields: FieldDef[] = [
        ...prevFields,
        {
          ...picked,
          id: finalId,
          name: finalName,
          sampleValue: sampleValue.slice(0, 140)
        }
      ];
      detailFieldsRef.current = nextDetailFields;
      setDetailFields(nextDetailFields);
      recordPickedPreviewValue(finalId);
      setColumnsRevision((r) => r + 1);
      setRunMessage((tr) =>
        tr('messages.detailFieldPicked', {
          name: finalName,
          value: sampleValue.slice(0, 60) || '-'
        })
      );
    },
    [isSamplingDetails, refreshActiveTab, runnerContext, setConn, setRunMessage, updateTab]
  );

  const startOrResumeRun = useCallback(
    async (override?: { tabId?: number; initialUrl?: string; forceResume?: boolean } | unknown) => {
      const opts =
        override && typeof override === 'object' && ('tabId' in override || 'initialUrl' in override || 'forceResume' in override)
          ? (override as { tabId?: number; initialUrl?: string; forceResume?: boolean })
          : undefined;
      if (runLoopRef.current) {
        setRunMessage((tr) => tr('messages.runInProgress'));
        return;
      }

      const stayingOnPickedDetail =
        Boolean(pickedDetailTabUrlRef.current) &&
        Boolean(currentPreviewRef.current) &&
        activeTabRef.current?.url === pickedDetailTabUrlRef.current;

      // Request persistent per-site permission synchronously on the click gesture
      // whenever the run navigates across pages, fetches detail pages, uses incognito,
      // or the current tab lacks activeTab access.
      const cfg = settingsRef.current;
      const preview = currentPreviewRef.current;
      const existingSession = activeSessionRef.current;
      const needsPersistentOrigin =
        cfg.mode !== 'single-page' ||
        cfg.scrapeMode === 'details' ||
        extensionSettingsRef.current.sandboxIncognito ||
        siteAccessRef.current.needsGrant ||
        stayingOnPickedDetail ||
        Boolean(opts?.forceResume);

      if (needsPersistentOrigin) {
        const urlsToAuthorize: Array<string | undefined | null> = [
          opts?.initialUrl,
          activeTabRef.current?.url,
          preview?.pageUrl,
          existingSession?.currentUrl,
          existingSession?.config.startUrl
        ];
        if (cfg.mode === 'url-range' && cfg.urlTemplate.trim()) {
          urlsToAuthorize.push(cfg.urlTemplate.trim().replace(/\{[^}]+\}/g, '1'));
        }
        if (cfg.scrapeMode === 'details' && preview) {
          const detailUrlFieldId =
            cfg.detailUrlFieldId || draftFieldsRef.current.find((f) => f.kind === 'link')?.id || '';
          if (detailUrlFieldId) {
            for (const row of preview.rows) {
              urlsToAuthorize.push(getRowDetailUrl(row, detailUrlFieldId, preview.pageUrl));
            }
          }
        }
        const ok = await ensureOriginsOnGesture(urlsToAuthorize, preview?.pageUrl);
        if (!ok) return;
      }

      if (!opts?.tabId && !stayingOnPickedDetail) {
        await refreshActiveTab();
      }
      const tab = activeTabRef.current;
      if (!tab && !opts?.tabId) {
        setRunMessage((tr) => tr('messages.openHttpTabFirst'));
        return;
      }

      pauseRequestedRef.current = false;
      stopRequestedRef.current = false;
      tabLostRef.current = false;
      setRecovery(null);

      let session = activeSessionRef.current;
      const canResume = canResumePausedSession(session, currentPreviewRef.current, Boolean(opts?.forceResume));
      const exportOpts = getExportFormatOptions(extensionSettingsRef.current);

      if (canResume && session) {
        if (session.config.fields.length > 0) {
          const restoredFields = session.config.fields.map((f) => ({ ...f }));
          draftFieldsRef.current = restoredFields;
          setDraftFields(restoredFields);
          setOriginalFields(restoredFields.map((f) => ({ ...f })));
        }
        if (!currentPreviewRef.current) {
          ensurePreviewFromSession(session);
        }
        if (session.config.detail?.enabled) {
          detailFieldsRef.current = (session.config.detail.fields || []).map((f) => ({ ...f }));
          setDetailFields(detailFieldsRef.current);
          setSettings((prev) => {
            const next: AdvancedSettings = {
              ...prev,
              scrapeMode: 'details',
              detailUrlFieldId: session?.config.detail?.urlFieldId || prev.detailUrlFieldId
            };
            settingsRef.current = next;
            return next;
          });
        }
        await ensureSessionOpfsExports(session, exportOpts, opfsTrackerRef.current);
        await rebuildSessionOpfsExports(session, exportOpts, opfsTrackerRef.current).catch(() => {});
        await loadSessionSeenKeys(session.id, seenFingerprintsRef.current, seenDedupeKeysRef.current);
      } else {
        const config = getConfigFromUi();
        if (!config) return;
        if (settingsRef.current.scrapeMode === 'details') {
          const detailUrlFieldId =
            settingsRef.current.detailUrlFieldId || draftFieldsRef.current.find((f) => f.kind === 'link')?.id || '';
          if (!detailUrlFieldId) {
            setRunMessage((tr) => tr('messages.selectDetailLinkFirst'));
            return;
          }
          if (detailFieldsRef.current.length === 0) {
            setRunMessage((tr) => tr('messages.generateDetailColumnsFirst'));
            return;
          }
          config.detail = {
            enabled: true,
            urlFieldId: detailUrlFieldId,
            fields: detailFieldsRef.current.map(({ sampleValue: _sv, ...f }) => ({
              ...f,
              name: f.name.replace(/^Detail:\s*/i, '')
            })),
            sampleCount: Math.max(1, Math.min(10, settingsRef.current.detailSampleCount || 5))
          };
        }
        setRecovery(null);
        session = buildSession(config);
        setSessionRows([]);
        await ensureSessionOpfsExports(session, exportOpts, opfsTrackerRef.current);
        await loadSessionSeenKeys(session.id, seenFingerprintsRef.current, seenDedupeKeysRef.current);
      }

      let runTabId = opts?.tabId ?? tab!.id;
      let initialRunUrl = opts?.initialUrl ?? tab?.url ?? session.config.startUrl;
      const useSandbox =
        (!opts?.tabId && extensionSettingsRef.current.sandboxIncognito && !tab?.incognito) ||
        (opts?.tabId != null && sandboxTabIdRef.current === opts.tabId);

      if (sandboxTabIdRef.current !== null && sandboxTabIdRef.current !== runTabId) {
        await browser.runtime.sendMessage({ type: 'DASHBOARD_CLOSE_TAB', tabId: sandboxTabIdRef.current }).catch(() => {});
        sandboxTabIdRef.current = null;
      }

      if (useSandbox && opts?.tabId == null) {
        if (sandboxTabIdRef.current !== null) {
          try {
            await browser.tabs.get(sandboxTabIdRef.current);
            runTabId = sandboxTabIdRef.current;
          } catch {
            sandboxTabIdRef.current = null;
          }
        }
        if (sandboxTabIdRef.current === null) {
          setConn('connecting', (tr) => tr('connection.startingIncognito'));
          setRunMessage((tr) => tr('messages.openingIncognito'));
          const sandboxUrl = session.currentUrl || session.config.startUrl;
          const sandboxRes = (await browser.runtime.sendMessage({
            type: 'DASHBOARD_OPEN_SANDBOX_TAB',
            url: sandboxUrl,
            waitUntil: 'domcontentloaded',
            blockAssets: extensionSettingsRef.current.blockHeavyAssets !== false
          })) as DashboardOpenTabResponse;
          if (!sandboxRes.ok) {
            setConn('error', (tr) => tr('connection.incognitoDisabled'));
            setRunMessage(sandboxRes.error);
            return;
          }
          runTabId = sandboxRes.value.tab.id;
          initialRunUrl = sandboxRes.value.tab.url;
          sandboxTabIdRef.current = runTabId;
        }
      }

      session.status = 'running';
      session.startedAt = session.startedAt ?? nowIso();
      session.lastError = undefined;
      setRecovery(null);
      await persistSession(session);
      setRunMessage((tr) => tr(useSandbox ? 'messages.scrapingIncognito' : 'messages.scrapingStarted'));
      setConn('connecting', (tr) => tr(useSandbox ? 'connection.incognito' : 'connection.scraping'));
      await logger.logScrapeEvent(session.id, 'info', 'run.start', 'Scrape job started/resumed', {
        sessionId: session.id,
        mode: session.config.mode,
        phase: session.phase ?? 'list',
        startUrl: session.config.startUrl,
        currentUrl: session.currentUrl,
        useSandbox,
        config: session.config
      });

      setIsRunning(true);
      setElapsedSeconds(0);
      runTabIdRef.current = runTabId;
      activeRunSessionIdRef.current = session.id;
      const startedAtMs = Date.now();
      if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
      elapsedTimerRef.current = setInterval(() => {
        setElapsedSeconds(Math.floor((Date.now() - startedAtMs) / 1000));
      }, 1000);

      const loop = (async () => {
        try {
          if (session.config.detail?.enabled && session.phase === 'details') {
            await runDetailPhase(runnerContext, session, runTabId, useSandbox);
          } else {
            if (stayingOnPickedDetail) {
              pickedDetailTabUrlRef.current = null;
              if (!useSandbox && session.config.mode !== 'url-range' && initialRunUrl !== session.config.startUrl) {
                await navigateTo(runnerContext, runTabId, session.config.startUrl, !useSandbox);
                await waitForReady(runnerContext, runTabId, session.config.config.timeoutMs);
                initialRunUrl = session.config.startUrl;
              }
            }
            if (session.config.mode === 'url-range') {
              await runUrlRange(runnerContext, session, runTabId, initialRunUrl, useSandbox);
            } else if (session.config.mode === 'next-button') {
              await runNextButton(runnerContext, session, runTabId, useSandbox);
            } else {
              await runInfiniteScroll(runnerContext, session, runTabId, useSandbox);
            }

            if (
              session.config.detail?.enabled &&
              session.status === 'done' &&
              !stopRequestedRef.current &&
              !pauseRequestedRef.current &&
              !tabLostRef.current
            ) {
              session.status = 'running';
              session.phase = 'details';
              await persistSession(session);
              await runDetailPhase(runnerContext, session, runTabId, useSandbox);
            }
          }
        } catch (error) {
          if (error instanceof RunInterruptedError) {
            if (error.kind === 'tab-lost') {
              tabLostRef.current = true;
              await logger.logScrapeEvent(session.id, 'warn', 'run.paused_tab_closed', 'Tab closed; run paused', {
                reason: error.message
              });
              await markPausedForTabClosed(session, error);
            } else {
              await handleInterrupt(runnerContext, session, error.kind);
            }
          } else if (tabLostRef.current || isTabGoneError(error)) {
            tabLostRef.current = true;
            await logger.logScrapeEvent(session.id, 'warn', 'run.paused_tab_closed', 'Tab closed; run paused', {
              error: error instanceof Error ? error.message : String(error)
            });
            await markPausedForTabClosed(session, error);
          } else {
            const msg = formatRuntimeError(i18nInstance.t, error instanceof Error ? error.message : String(error));
            session.status = 'error';
            session.lastError = msg;
            await persistSession(session);
            await logger.logScrapeEvent(session.id, 'error', 'run.error', 'Run failed', {
              error: msg,
              totals: session.totals
            });
            setRunMessage((tr) => tr('messages.runFailed', { error: msg }));
            setConn('error', (tr) => tr('connection.error'));
            playNotification();
          }
        } finally {
          await logger.logScrapeEvent(session.id, 'info', 'run.end', 'Run loop ended', {
            status: session.status,
            phase: session.phase ?? 'list',
            totals: session.totals,
            lastError: session.lastError ?? null
          });
          if (elapsedTimerRef.current) {
            clearInterval(elapsedTimerRef.current);
            elapsedTimerRef.current = undefined;
          }
          if (useSandbox && sandboxTabIdRef.current !== null && session.status !== 'paused') {
            await browser.runtime.sendMessage({ type: 'DASHBOARD_CLOSE_TAB', tabId: sandboxTabIdRef.current }).catch(() => {});
            sandboxTabIdRef.current = null;
          }
          await browser.runtime.sendMessage({ type: 'DASHBOARD_CLEAR_ASSET_BLOCKING' }).catch(() => {});
          runTabIdRef.current = null;
          activeRunSessionIdRef.current = null;
          runLoopRef.current = null;
          setIsRunning(false);
          if (
            session.status === 'paused' &&
            (tabLostRef.current ||
              session.lastError === TAB_CLOSED_MARKER ||
              session.lastError?.startsWith(BLOCKED_MARKER_PREFIX))
          ) {
            // recovery UI / notification already handled
          } else if (session.status === 'done') {
            playNotification();
            setConn('connected', (tr) => tr('connection.ready'));
          } else if (session.status !== 'error') {
            setConn('connected', (tr) => tr('connection.ready'));
          }
          const stored = await getSessionRows(session.id, 500);
          setSessionRows(stored.map((r) => r.data));
          await refreshStorageSummary();
        }
      })();

      runLoopRef.current = loop;
      await loop;
    },
    [
      ensureOriginsOnGesture,
      ensurePreviewFromSession,
      getConfigFromUi,
      logger,
      markPausedForTabClosed,
      persistSession,
      playNotification,
      refreshActiveTab,
      refreshStorageSummary,
      runnerContext,
      setConn,
      setRunMessage
    ]
  );

  const pauseRun = useCallback(() => {
    if (!activeSessionRef.current || activeSessionRef.current.status !== 'running') {
      setRunMessage((tr) => tr('messages.noRunningPause'));
      return;
    }
    pauseRequestedRef.current = true;
    setRunMessage((tr) => tr('messages.pausingAfterPage'));
  }, [setRunMessage]);

  const stopRun = useCallback(() => {
    if (!activeSessionRef.current || activeSessionRef.current.status !== 'running') {
      setRunMessage((tr) => tr('messages.noRunningStop'));
      return;
    }
    stopRequestedRef.current = true;
    setRunMessage((tr) => tr('messages.stoppingAfterPage'));
  }, [setRunMessage]);

  const reopenAndResume = useCallback(async () => {
    const session = activeSessionRef.current;
    if (!session || session.status !== 'paused' || isRunning) return;
    const resumeUrls = [
      recovery?.resumeUrl,
      activeTabRef.current?.url,
      session.currentUrl,
      session.config.startUrl
    ];
    const granted = await ensureOriginsOnGesture(resumeUrls, session.config.startUrl);
    if (!granted) return;

    if (recovery?.reason === 'blocked') {
      if (sandboxTabIdRef.current !== null) {
        try {
          const sandboxTab = await browser.tabs.get(sandboxTabIdRef.current);
          if (sandboxTab?.id) {
            setRecovery(null);
            setRunMessage((tr) => tr('messages.resumingAfterBlock'));
            await startOrResumeRun({
              tabId: sandboxTab.id,
              initialUrl: sandboxTab.url || session.currentUrl || session.config.startUrl,
              forceResume: true
            });
            return;
          }
        } catch {
          sandboxTabIdRef.current = null;
        }
      }
      await refreshActiveTab();
      const tab = activeTabRef.current;
      if (!tab) {
        setRunMessage((tr) => tr('messages.openHttpTabFirst'));
        return;
      }
      setRecovery(null);
      setRunMessage((tr) => tr('messages.resumingAfterBlock'));
      await startOrResumeRun({ tabId: tab.id, initialUrl: tab.url, forceResume: true });
      return;
    }

    const resumeUrl = recovery?.resumeUrl || session.currentUrl || session.config.startUrl;
    const useSandbox = extensionSettingsRef.current.sandboxIncognito || sandboxTabIdRef.current !== null;
    setRunMessage((tr) => tr('messages.reopeningTab'));
    if (useSandbox && sandboxTabIdRef.current !== null) {
      await browser.runtime.sendMessage({ type: 'DASHBOARD_CLOSE_TAB', tabId: sandboxTabIdRef.current }).catch(() => {});
      sandboxTabIdRef.current = null;
    }
    const res = (await browser.runtime.sendMessage(
      useSandbox ? { type: 'DASHBOARD_OPEN_SANDBOX_TAB', url: resumeUrl } : { type: 'DASHBOARD_OPEN_TAB', url: resumeUrl }
    )) as DashboardOpenTabResponse;
    if (!res.ok) {
      setRunMessage((tr) => tr('messages.couldNotReopen', { error: res.error }));
      return;
    }
    const reopened = res.value.tab;
    if (useSandbox) sandboxTabIdRef.current = reopened.id;
    updateTab(reopened);
    setConn('connected', (tr) => tr('connection.ready'));
    await startOrResumeRun({ tabId: reopened.id, initialUrl: reopened.url, forceResume: true });
  }, [ensureOriginsOnGesture, isRunning, recovery?.reason, recovery?.resumeUrl, refreshActiveTab, setConn, setRunMessage, startOrResumeRun, updateTab]);

  const resumeOnCurrentTab = useCallback(async () => {
    const session = activeSessionRef.current;
    if (!session || session.status !== 'paused' || isRunning) return;
    await refreshActiveTab();
    const tab = activeTabRef.current;
    if (!tab) {
      setRunMessage((tr) => tr('messages.openHttpTabFirst'));
      return;
    }
    if (tab.url) {
      session.currentUrl = tab.url;
      const snapshot: SessionState = { ...session, totals: { ...session.totals } };
      activeSessionRef.current = snapshot;
      setActiveSession(snapshot);
      await putSession(snapshot);
    }
    setRecovery(null);
    setRunMessage((tr) => tr('messages.resumedOnCurrentTab'));
    await startOrResumeRun({ tabId: tab.id, initialUrl: tab.url, forceResume: true });
  }, [isRunning, refreshActiveTab, setRunMessage, startOrResumeRun]);

  const exportCsv = useCallback(() => exportCsvData(exportContext), [exportContext]);
  const exportJsonl = useCallback(() => exportJsonlData(exportContext), [exportContext]);
  const exportXlsx = useCallback(() => exportXlsxData(exportContext), [exportContext]);
  const copyAll = useCallback(() => copyDataToClipboard(exportContext), [exportContext]);
  const downloadLogs = useCallback(
    () => downloadLogsForSession(activeSessionRef.current, setRunMessage, i18nInstance.t.bind(i18nInstance)),
    [setRunMessage]
  );

  const connectionLabel = useMemo(() => connectionSpec.render(t), [connectionSpec, i18n.language, t]);
  const runMessage = useMemo(() => runMessageSpec.render(t), [runMessageSpec, i18n.language, t]);
  const draftStatus = useMemo(() => draftStatusSpec.render(t), [draftStatusSpec, i18n.language, t]);

  const showingCollected = Boolean(
    activeSession &&
      (sessionMatchesCurrent(activeSession, currentPreview) || isRecoveryPausedSession(activeSession)) &&
      activeSession.totals.rowsSaved > 0
  );
  const displayFields = useMemo(() => {
    const detailFieldDefs = (
      settings.scrapeMode === 'details' ? detailFields : activeSession?.config.detail?.fields || []
    ).map((f) => ({ ...f }));
    if (detailFieldDefs.length === 0) return draftFields;
    const existingIds = new Set(draftFields.map((d) => d.id));
    return [...draftFields, ...detailFieldDefs.filter((f) => !existingIds.has(f.id))];
  }, [activeSession?.config.detail?.fields, detailFields, draftFields, settings.scrapeMode]);
  const baseDisplayRows = showingCollected ? sessionRows : currentPreview?.rows ?? [];
  const effectiveDetailUrlFieldId =
    settings.detailUrlFieldId || draftFields.find((f) => f.kind === 'link')?.id || '';
  const displayRows = useMemo(() => {
    if (settings.scrapeMode !== 'details') return baseDisplayRows;
    const baseUrl = currentPreview?.pageUrl || activeSession?.config.startUrl || '';
    return mergeDetailPreviewIntoRows(
      baseDisplayRows,
      detailPreviewByUrl,
      detailFields,
      effectiveDetailUrlFieldId,
      baseUrl
    );
  }, [
    activeSession?.config.startUrl,
    baseDisplayRows,
    currentPreview?.pageUrl,
    detailFields,
    detailPreviewByUrl,
    effectiveDetailUrlFieldId,
    settings.scrapeMode
  ]);
  const totalCount = showingCollected && activeSession ? activeSession.totals.rowsSaved : currentPreview?.itemCount ?? 0;
  const isPaused = !isRunning && canResumePausedSession(activeSession, currentPreview);

  const exportSelectedRows = useCallback(
    (selectedRows: ScrapedRow[]) => {
      const sourceUrl =
        currentPreviewRef.current?.pageUrl || activeSessionRef.current?.config.startUrl || '';
      const baseName =
        activeSessionRef.current?.config.name || activeTabRef.current?.title || 'openscrape';
      exportSelectedRowsCsv(
        selectedRows,
        displayFields,
        extensionSettingsRef.current,
        sourceUrl,
        baseName,
        setRunMessage
      );
    },
    [displayFields, setRunMessage]
  );

  const copySelectedRows = useCallback(
    async (selectedRows: ScrapedRow[]) => {
      await copySelectedRowsToClipboard(
        selectedRows,
        displayFields,
        extensionSettingsRef.current,
        setRunMessage
      );
    },
    [displayFields, setRunMessage]
  );

  const deleteSelectedRows = useCallback(
    async (selectedIndices: number[]) => {
      if (isRunning || selectedIndices.length === 0) return;
      const indexSet = new Set(selectedIndices);

      if (showingCollected && activeSessionRef.current) {
        const session = activeSessionRef.current;
        const stored = await getSessionRows(session.id, 500);
        const fingerprintsToDelete = stored
          .filter((_, idx) => indexSet.has(idx))
          .map((r) => r.fingerprint);

        if (fingerprintsToDelete.length > 0) {
          await deleteSessionRowsByFingerprints(session.id, fingerprintsToDelete);
          opfsTrackerRef.current.signature = null;
          const updatedSession: SessionState = {
            ...session,
            totals: {
              ...session.totals,
              rowsSaved: Math.max(0, session.totals.rowsSaved - fingerprintsToDelete.length)
            },
            updatedAt: nowIso()
          };
          activeSessionRef.current = updatedSession;
          setActiveSession(updatedSession);
          await putSession(updatedSession);
          const remaining = await getSessionRows(session.id, 500);
          setSessionRows(remaining.map((r) => r.data));
          await refreshStorageSummary();
          setRunMessage((tr) =>
            tr('messages.deletedRows', { rows: tr('units.row', { count: fingerprintsToDelete.length }) })
          );
        }
        return;
      }

      const preview = currentPreviewRef.current;
      if (!preview) return;
      const nextRows = preview.rows.filter((_, idx) => !indexSet.has(idx));
      const removedCount = preview.rows.length - nextRows.length;
      if (removedCount === 0) return;
      const updatedPreview: SelectionPreview = {
        ...preview,
        rows: nextRows,
        itemCount: Math.max(0, preview.itemCount - removedCount)
      };
      currentPreviewRef.current = updatedPreview;
      setCurrentPreview(updatedPreview);
      setRunMessage((tr) =>
        tr('messages.deletedRows', { rows: tr('units.row', { count: removedCount }) })
      );
    },
    [isRunning, refreshStorageSummary, setRunMessage, showingCollected]
  );

  const toggleTheme = useCallback(() => {
    updateExtensionSettings({ theme: extensionSettingsRef.current.theme === 'dark' ? 'light' : 'dark' });
  }, [updateExtensionSettings]);

  return {
    activeTab,
    connectionStatus,
    connectionLabel,
    detectedCandidates,
    candidateIndex,
    currentPreview,
    draftFields: displayFields,
    listDraftFields: draftFields,
    detailFields,
    columnsRevision,
    activeSession,
    sessionRows,
    isRunning,
    runMessage,
    elapsedSeconds,
    recovery,
    isPaused,
    settings,
    draftStatus,
    extensionSettings,
    incognitoAllowed,
    storageSummary,
    savedSessions,
    siteAccess,
    grantedOrigins,
    isSamplingDetails,
    detailSamplingProgress,

    displayRows,
    totalCount,
    showingCollected,

    refreshStorageSummary,
    refreshSavedSessions,
    refreshIncognitoAccess,
    refreshGrantedOrigins,
    grantActiveSiteAccess,
    revokeSiteOrigin,
    revokeAllSiteOrigins,
    updateSettings,
    updateExtensionSettings,
    resetExtensionSettings,
    clearHistory,
    downloadSavedSession,
    deleteSavedSession,
    openExtensionSettings,
    toggleTheme,
    tryAnotherTable,
    startPicker,
    pickNextButton,
    renameField,
    updateField,
    removeField,
    addField,
    resetColumns,
    refreshPreview,
    saveDraft,
    sampleDetailFields,
    pickDetailField,
    updateDetailField,
    removeDetailField,
    addDetailField,
    resetDetailFields,
    startOrResumeRun,
    pauseRun,
    stopRun,
    reopenAndResume,
    resumeOnCurrentTab,
    exportCsv,
    exportXlsx,
    exportJsonl,
    copyAll,
    exportSelectedRows,
    copySelectedRows,
    deleteSelectedRows,
    downloadLogs
  };
}
