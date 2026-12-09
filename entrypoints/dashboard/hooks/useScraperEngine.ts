import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import i18nInstance, { setActiveLanguage } from '../i18n';
import type {
  DashboardAutoInspectResponse,
  DashboardCheckIncognitoResponse,
  DashboardExtractPageResponse,
  DashboardGetActiveTabResponse,
  DashboardGetSettingsResponse,
  DashboardNavigateTabResponse,
  DashboardNextResponse,
  DashboardOpenTabResponse,
  DashboardPickNextResponse,
  DashboardPingTabResponse,
  DashboardPreviewSelectionResponse,
  DashboardSaveDraftResponse,
  DashboardStartPickerResponse
} from '../../../shared/protocol';
import {
  DEFAULT_EXTENSION_SETTINGS,
  type ConnectionStatus,
  type ContainerDna,
  type CrawlMode,
  type ElementDna,
  type ExtensionSettings,
  type FieldDef,
  type ScrapedRow,
  type SelectionPreview,
  type SessionConfig,
  type SessionDraft,
  type SessionState,
  type StoredRow,
  type TargetTab
} from '../../../shared/types';
import { rowDedupeKey, rowFingerprint } from '../../../core/dedupe';
import { sleep } from '../../../core/scroll';
import { expandUrlTemplate } from '../../../core/url-range';
import {
  addRows,
  clearAllData,
  getAllSessionRows,
  getAllSessions,
  getSessionRows,
  getStorageSummary,
  putSession
} from '../../../storage/db';
import {
  csvHeaderLine,
  downloadBlob,
  makeExportName,
  rowsToCsv,
  rowsToJsonl,
  type ExportFormatOptions
} from '../../../storage/export';
import { appendTextFile, clearFile, readTextFile } from '../../../storage/opfs-export';
import notificationSoundUrl from '../../../assets/universfield-new-notification-050-494248.mp3';

export type UiCrawlMode = CrawlMode | 'single-page';

export interface AdvancedSettings {
  mode: UiCrawlMode;
  sessionName: string;
  urlTemplate: string;
  nextSelector: string;
  delayMs: number;
  jitterMs: number;
  timeoutMs: number;
  maxRetries: number;
  maxPages: number;
  dedupeKeyFieldId: string;
}

const DEFAULT_SETTINGS: AdvancedSettings = {
  mode: 'single-page',
  sessionName: 'openscrape-run',
  urlTemplate: '',
  nextSelector: '',
  delayMs: 1000,
  jitterMs: 400,
  timeoutMs: 15000,
  maxRetries: 3,
  maxPages: 5000,
  dedupeKeyFieldId: ''
};

function uid(): string {
  return `field_${Math.random().toString(36).slice(2, 8)}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function csvName(session: SessionState): string {
  return `openscrape-${session.id}.csv`;
}

function jsonlName(session: SessionState): string {
  return `openscrape-${session.id}.jsonl`;
}

function buildSession(config: SessionConfig): SessionState {
  const ts = nowIso();
  return {
    id: crypto.randomUUID(),
    config,
    status: 'idle',
    createdAt: ts,
    updatedAt: ts,
    currentPageIndex: 0,
    totals: { pagesVisited: 0, rowsExtracted: 0, rowsSaved: 0, duplicates: 0 }
  };
}

const TAB_CLOSED_MARKER = '__TAB_CLOSED__';
const BLOCKED_MARKER_PREFIX = '__BLOCKED__:';

const BLOCK_REASON_CODES = new Set(['captcha', 'access_denied', 'rate_limit', 'bot_verification', 'login_wall']);

function formatBlockedReason(t: TFunction, reason: string): string {
  if (BLOCK_REASON_CODES.has(reason)) {
    return t(`blocked.${reason as 'captcha' | 'access_denied' | 'rate_limit' | 'bot_verification' | 'login_wall'}`);
  }
  return reason;
}

function isTabGoneError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
  return (
    msg.includes('no tab with id') ||
    (msg.includes('tab') && (msg.includes('not found') || msg.includes('closed') || msg.includes('was removed'))) ||
    msg.includes('receiving end does not exist') ||
    msg.includes('could not establish connection') ||
    msg.includes('message channel closed') ||
    msg.includes('message port closed') ||
    msg.includes('extension context invalidated') ||
    msg.includes('frame with id') && msg.includes('removed')
  );
}

function formatRuntimeError(t: TFunction, raw: string): string {
  if (raw === 'PICKER_CANCELLED') return t('picker.cancelled');
  if (raw === 'Invalid URL range') return t('messages.invalidUrlRange');
  return raw;
}

type LabelSpec = { render: (t: TFunction) => string };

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
  const [recovery, setRecovery] = useState<{ reason: 'tab-closed' | 'blocked'; resumeUrl: string; message?: string } | null>(null);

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
  const [settings, setSettings] = useState<AdvancedSettings>(DEFAULT_SETTINGS);
  const [extensionSettings, setExtensionSettings] = useState<ExtensionSettings>(DEFAULT_EXTENSION_SETTINGS);
  const [incognitoAllowed, setIncognitoAllowed] = useState<boolean>(false);
  const [storageSummary, setStorageSummary] = useState<{ sessions: number; rows: number }>({ sessions: 0, rows: 0 });

  const activeTabRef = useRef<TargetTab | null>(null);
  const sandboxTabIdRef = useRef<number | null>(null);
  const runTabIdRef = useRef<number | null>(null);
  const tabLostRef = useRef(false);
  const currentPreviewRef = useRef<SelectionPreview | null>(null);
  const draftFieldsRef = useRef<FieldDef[]>([]);
  const activeSessionRef = useRef<SessionState | null>(null);
  const settingsRef = useRef<AdvancedSettings>(DEFAULT_SETTINGS);
  const extensionSettingsRef = useRef<ExtensionSettings>(DEFAULT_EXTENSION_SETTINGS);
  const nextDnaRef = useRef<ElementDna | undefined>(undefined);
  const runLoopRef = useRef<Promise<void> | null>(null);
  const stopRequestedRef = useRef<boolean>(false);
  const pauseRequestedRef = useRef<boolean>(false);
  const seenFingerprintsRef = useRef<Set<string>>(new Set());
  const seenDedupeKeysRef = useRef<Set<string>>(new Set());
  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined);

  activeTabRef.current = activeTab;
  currentPreviewRef.current = currentPreview;
  draftFieldsRef.current = draftFields;
  activeSessionRef.current = activeSession;
  settingsRef.current = settings;
  extensionSettingsRef.current = extensionSettings;

  const refreshStorageSummary = useCallback(async () => {
    try {
      const summary = await getStorageSummary();
      setStorageSummary(summary);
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

  const applyTheme = useCallback((theme: ExtensionSettings['theme']) => {
    document.documentElement.dataset.theme = theme;
  }, []);

  const updateExtensionSettings = useCallback((patch: Partial<ExtensionSettings>) => {
    setExtensionSettings((prev) => {
      const next: ExtensionSettings = { ...prev, ...patch };
      extensionSettingsRef.current = next;
      if ('language' in patch) setActiveLanguage(next.language);
      if ('theme' in patch) applyTheme(next.theme);
      void browser.runtime.sendMessage({ type: 'DASHBOARD_SAVE_SETTINGS', settings: next });
      // Sync crawl defaults into current session config if not currently running
      if (!runLoopRef.current) {
        setSettings((cur) => {
          const updated: AdvancedSettings = {
            ...cur,
            delayMs: 'defaultDelayMs' in patch ? next.defaultDelayMs : cur.delayMs,
            jitterMs: 'defaultJitterMs' in patch ? next.defaultJitterMs : cur.jitterMs,
            timeoutMs: 'defaultTimeoutMs' in patch ? next.defaultTimeoutMs : cur.timeoutMs,
            maxRetries: 'defaultMaxRetries' in patch ? next.defaultMaxRetries : cur.maxRetries
          };
          settingsRef.current = updated;
          return updated;
        });
      }
      return next;
    });
  }, [applyTheme]);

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
          maxRetries: next.defaultMaxRetries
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
    activeSessionRef.current = null;
    setActiveSession(null);
    setSessionRows([]);
    await refreshStorageSummary();
    setRunMessage((tr) => tr('messages.historyCleared'));
  }, [refreshStorageSummary, setRunMessage]);

  const setConn = useCallback((status: ConnectionStatus, labelRender?: (tr: TFunction) => string) => {
    setConnectionStatus(status);
    setConnectionSpec({
      render: labelRender ?? ((tr) => tr(`connection.${status === 'idle' ? 'idle' : status === 'connecting' ? 'inspecting' : status === 'connected' ? 'connected' : 'error'}`))
    });
  }, []);

  const updateSettings = useCallback((patch: Partial<AdvancedSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      if ('nextSelector' in patch && patch.nextSelector !== prev.nextSelector) {
        nextDnaRef.current = undefined;
      }
      settingsRef.current = next;
      return next;
    });
  }, []);

  const updateTab = useCallback((tab: TargetTab | null) => {
    activeTabRef.current = tab;
    setActiveTab(tab);
    if (tab) {
      document.title = i18nInstance.t('app.titleWithTab', { title: tab.title || tab.url });
      setSettings((prev) => {
        if (prev.urlTemplate.trim()) return prev;
        const next = { ...prev, urlTemplate: tab.url };
        settingsRef.current = next;
        return next;
      });
    } else {
      document.title = i18nInstance.t('app.name');
    }
  }, []);

  useEffect(() => {
    if (activeTab) {
      document.title = t('app.titleWithTab', { title: activeTab.title || activeTab.url });
    } else {
      document.title = t('app.name');
    }
  }, [activeTab, i18n.language, t]);

  const sessionMatchesCurrent = useCallback((session: SessionState | null, preview: SelectionPreview | null) => {
    if (!session || !preview) return false;
    return session.config.itemSelector === preview.itemSelector && session.config.startUrl === preview.pageUrl;
  }, []);

  const applyPreview = useCallback((preview: SelectionPreview) => {
    currentPreviewRef.current = preview;
    setCurrentPreview(preview);
    const clonedOriginal = preview.fields.map((f) => ({ ...f }));
    const clonedDraft = preview.fields.map((f) => ({ ...f }));
    setOriginalFields(clonedOriginal);
    draftFieldsRef.current = clonedDraft;
    setDraftFields(clonedDraft);
    setColumnsRevision((r) => r + 1);
    setSettings((prev) => {
      const shouldUpdateTemplate = !prev.urlTemplate.trim() || prev.urlTemplate === activeTabRef.current?.url;
      if (!shouldUpdateTemplate) return prev;
      const next = { ...prev, urlTemplate: preview.pageUrl };
      settingsRef.current = next;
      return next;
    });
  }, []);

  const autoInspectTab = useCallback(async (tab: TargetTab): Promise<SelectionPreview | null> => {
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
      setConn('error', (tr) => tr('connection.disconnected'));
      setDetectedCandidates([]);
      setCandidateIndex(0);
      setCurrentPreview(null);
      setDraftFields([]);
      setRunMessage(res.error);
      return null;
    }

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
  }, [applyPreview, setConn, setRunMessage]);

  const refreshActiveTab = useCallback(async (forceInspect = false): Promise<SelectionPreview | null> => {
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

    if (!forceInspect && !extensionSettingsRef.current.autoInspectOnOpen) {
      setConn('connected', (tr) => tr('connection.ready'));
      setRunMessage((tr) => tr('messages.autoInspectOff'));
      return null;
    }

    return await autoInspectTab(response.value.tab);
  }, [autoInspectTab, setConn, setRunMessage, updateTab]);

  const restorePausedSessionIfMatching = useCallback(async (preview: SelectionPreview | null) => {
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
      setRecovery({ reason: 'blocked', resumeUrl, message: i18nInstance.t('messages.blockedPaused', { reason: friendly }) });
      setRunMessage((tr) => tr('messages.blockedPaused', { reason: formatBlockedReason(tr, blockedReason) }));
    } else {
      setRunMessage((tr) =>
        tr('messages.pausedRunFound', { rows: tr('units.row', { count: session.totals.rowsSaved }) })
      );
    }
  }, [sessionMatchesCurrent, setRunMessage]);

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
              maxRetries: loaded.defaultMaxRetries
            };
            settingsRef.current = next;
            return next;
          });
        }
      } catch {
        // use defaults
      }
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
    browser.runtime.onMessage.addListener(onMessage);
    return () => {
      browser.runtime.onMessage.removeListener(onMessage);
      if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
      if (sandboxTabIdRef.current !== null) {
        void browser.runtime.sendMessage({ type: 'DASHBOARD_CLOSE_TAB', tabId: sandboxTabIdRef.current });
        sandboxTabIdRef.current = null;
      }
    };
  }, [refreshActiveTab, refreshIncognitoAccess, refreshStorageSummary, restorePausedSessionIfMatching]);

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
  }, [applyPreview, refreshActiveTab, setConn, setRunMessage]);

  const pickNextButton = useCallback(async () => {
    if (runLoopRef.current) return;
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
  }, [refreshActiveTab, setConn, setRunMessage]);

  const syncFieldsToSession = useCallback((fields: FieldDef[]) => {
    const sess = activeSessionRef.current;
    if (sess && sessionMatchesCurrent(sess, currentPreviewRef.current)) {
      sess.config.fields = fields.map((f) => ({ ...f }));
      setActiveSession({ ...sess, config: { ...sess.config, fields: sess.config.fields } });
    }
  }, [sessionMatchesCurrent]);

  const renameField = useCallback((fieldId: string, name: string) => {
    setDraftFields((prev) => {
      const next = prev.map((f) => (f.id === fieldId ? { ...f, name } : f));
      draftFieldsRef.current = next;
      syncFieldsToSession(next);
      return next;
    });
  }, [syncFieldsToSession]);

  const updateField = useCallback((fieldId: string, patch: Partial<FieldDef>) => {
    setDraftFields((prev) => {
      const next = prev.map((f) => (f.id === fieldId ? { ...f, ...patch } : f));
      draftFieldsRef.current = next;
      syncFieldsToSession(next);
      return next;
    });
    if ('name' in patch) setColumnsRevision((r) => r + 1);
  }, [syncFieldsToSession]);

  const removeField = useCallback((fieldId: string) => {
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
  }, [setRunMessage, syncFieldsToSession]);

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

  const refreshPreview = useCallback(async () => {
    const tab = activeTabRef.current;
    const preview = currentPreviewRef.current;
    if (!tab || !preview) {
      setRunMessage((tr) => tr('messages.inspectOrSelectFirst'));
      return;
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
      setRunMessage((tr) => tr('messages.previewRefreshFailed', { error: response.error }));
      return;
    }
    currentPreviewRef.current = response.value.preview;
    setCurrentPreview(response.value.preview);
    setRunMessage((tr) =>
      tr('messages.previewRefreshed', { items: tr('units.item', { count: response.value.preview.itemCount }) })
    );
  }, [setRunMessage]);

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
    await putSession(snapshot);
    setActiveSession(snapshot);
  }, []);

  const getExportOptions = (): ExportFormatOptions => {
    const ext = extensionSettingsRef.current;
    return {
      delimiter: ext.csvDelimiter,
      includeBom: ext.csvIncludeBom,
      includeSourceUrl: ext.includeSourceUrl,
      emptyValue: ext.emptyCellValue
    };
  };

  const ensureExportFiles = async (session: SessionState) => {
    const opts = getExportOptions();
    const csv = await readTextFile(csvName(session));
    if (csv == null) {
      await clearFile(csvName(session));
      await appendTextFile(csvName(session), csvHeaderLine(session.config.fields, opts));
    }
    const jsonl = await readTextFile(jsonlName(session));
    if (jsonl == null) await clearFile(jsonlName(session));
  };

  const notificationAudioRef = useRef<HTMLAudioElement | null>(null);
  const lastNotificationAtRef = useRef(0);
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



  const markPausedForTabClosed = useCallback(async (session: SessionState, error?: unknown) => {
    const reason = error instanceof Error ? error.message : error ? String(error) : '';
    session.status = 'paused';
    session.lastError = TAB_CLOSED_MARKER;
    session.updatedAt = nowIso();
    activeSessionRef.current = { ...session, totals: { ...session.totals } };
    await putSession(activeSessionRef.current);
    setActiveSession(activeSessionRef.current);
    ensurePreviewFromSession(session);
    const resumeUrl = session.currentUrl || session.config.startUrl;
    setRecovery({ reason: 'tab-closed', resumeUrl });
    setRunMessage((tr) => tr('messages.tabClosedReopenPrompt'));
    setConn('error', (tr) => tr('connection.error'));
    playNotification();
    if (reason) console.warn('[openscrape] target tab closed:', reason);
  }, [ensurePreviewFromSession, playNotification, setConn, setRunMessage]);

  const markPausedForBlock = useCallback(async (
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
    activeSessionRef.current = { ...session, totals: { ...session.totals } };
    await putSession(activeSessionRef.current);
    setActiveSession(activeSessionRef.current);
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
  }, [ensurePreviewFromSession, playNotification, setConn, setRunMessage]);

  const appendRowsToExports = async (session: SessionState, rows: StoredRow[]) => {
    if (rows.length === 0) return;
    const opts = getExportOptions();
    await appendTextFile(csvName(session), rowsToCsv(rows, session.config.fields, false, opts));
    await appendTextFile(jsonlName(session), rowsToJsonl(rows, session.config.fields, opts));
  };

  const loadSeenKeys = async (sessionId: string) => {
    seenFingerprintsRef.current.clear();
    seenDedupeKeysRef.current.clear();
    const rows = await getAllSessionRows(sessionId);
    for (const row of rows) {
      seenFingerprintsRef.current.add(row.fingerprint);
      if (row.dedupeKey) seenDedupeKeysRef.current.add(row.dedupeKey);
    }
  };

  const extractCurrentPage = async (
    tabId: number,
    itemSelector: string,
    fields: FieldDef[],
    itemDna?: ContainerDna
  ): Promise<DashboardExtractPageResponse> => {
    return (await browser.runtime.sendMessage({
      type: 'DASHBOARD_EXTRACT_PAGE',
      tabId,
      itemSelector,
      itemDna,
      fields
    })) as DashboardExtractPageResponse;
  };

  const waitForReady = async (tabId: number, timeoutMs: number) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (tabLostRef.current) throw new Error(`No tab with id: ${tabId}`);
      try {
        const res = (await browser.runtime.sendMessage({ type: 'DASHBOARD_PING_TAB', tabId })) as DashboardPingTabResponse;
        if (res.ok) return;
        if (res.error && isTabGoneError(res.error)) {
          tabLostRef.current = true;
          throw new Error(res.error);
        }
      } catch (err) {
        if (isTabGoneError(err) || tabLostRef.current) {
          tabLostRef.current = true;
          throw err;
        }
      }
      await sleep(400);
    }
    throw new Error(i18nInstance.t('messages.pageTimeout'));
  };

  const navigateTo = async (tabId: number, url: string, updateActive = true) => {
    const res = (await browser.runtime.sendMessage({
      type: 'DASHBOARD_NAVIGATE_TAB',
      tabId,
      url
    })) as DashboardNavigateTabResponse;
    if (!res.ok) throw new Error(res.error);
    if (updateActive) updateTab(res.value.tab);
  };

  const assertRunTabAlive = async (tabId: number) => {
    if (tabLostRef.current) throw new Error(`No tab with id: ${tabId}`);
    try {
      await browser.tabs.get(tabId);
    } catch (err) {
      tabLostRef.current = true;
      throw err;
    }
  };

  const processExtraction = async (
    session: SessionState,
    pageIndex: number,
    sourceUrl: string,
    rows: Record<string, string>[]
  ) => {
    session.totals.rowsExtracted += rows.length;
    const toSave: StoredRow[] = [];
    for (const data of rows) {
      const fingerprint = rowFingerprint(data, session.config.fields);
      const dedupeKey = rowDedupeKey(data, session.config.dedupeKeyFieldId);
      if (seenFingerprintsRef.current.has(fingerprint) || (dedupeKey && seenDedupeKeysRef.current.has(dedupeKey))) {
        session.totals.duplicates++;
        continue;
      }
      seenFingerprintsRef.current.add(fingerprint);
      if (dedupeKey) seenDedupeKeysRef.current.add(dedupeKey);
      toSave.push({
        sessionId: session.id,
        pageIndex,
        sourceUrl,
        fingerprint,
        dedupeKey,
        data,
        createdAt: nowIso()
      });
    }
    const added = await addRows(toSave);
    session.totals.rowsSaved += added.saved;
    await appendRowsToExports(session, toSave.slice(0, added.saved));
  };

  const checkpoint = async (session: SessionState, pageIndex: number, url: string) => {
    session.currentPageIndex = pageIndex;
    session.currentUrl = url;
    session.lastCheckpointAt = nowIso();
    await persistSession(session);
    const stored = await getSessionRows(session.id, 500);
    setSessionRows(stored.map((r) => r.data));
  };

  const shouldStop = (): 'stop' | 'pause' | 'tab-lost' | null => {
    if (tabLostRef.current) return 'tab-lost';
    if (stopRequestedRef.current) return 'stop';
    if (pauseRequestedRef.current) return 'pause';
    return null;
  };

  const interruptibleSleep = async (ms: number) => {
    const end = Date.now() + Math.max(0, ms);
    while (Date.now() < end) {
      if (shouldStop()) return;
      await sleep(Math.min(250, end - Date.now()));
    }
  };

  const handleInterrupt = async (session: SessionState, interrupt: 'stop' | 'pause' | 'tab-lost') => {
    if (interrupt === 'tab-lost') {
      await markPausedForTabClosed(session);
      return;
    }
    const paused = interrupt === 'pause';
    session.status = paused ? 'paused' : 'stopped';
    session.lastError = i18nInstance.t(paused ? 'messages.pausedByUser' : 'messages.stoppedByUser');
    await persistSession(session);
    setRunMessage((tr) => tr(paused ? 'messages.runPaused' : 'messages.runStopped'));
    playNotification();
  };

  const extractWithRetry = async (
    session: SessionState,
    tabId: number
  ): Promise<Extract<DashboardExtractPageResponse, { ok: true }>['value']> => {
    let attempt = 0;
    while (true) {
      try {
        await assertRunTabAlive(tabId);
        await waitForReady(tabId, session.config.config.timeoutMs);
        const res = await extractCurrentPage(tabId, session.config.itemSelector, session.config.fields, session.config.itemDna);
        if (!res.ok) throw new Error(res.error);
        return res.value;
      } catch (error) {
        if (tabLostRef.current || isTabGoneError(error)) {
          tabLostRef.current = true;
          throw error;
        }
        attempt++;
        const msg = formatRuntimeError(i18nInstance.t, error instanceof Error ? error.message : String(error));
        session.lastError = i18nInstance.t('messages.attemptFailed', {
          attempt,
          total: session.config.config.maxRetries + 1,
          error: msg
        });
        await persistSession(session);
        if (attempt > session.config.config.maxRetries) throw error;
        await interruptibleSleep(session.config.config.delayMs + attempt * 500);
        if (tabLostRef.current) throw new Error(`No tab with id: ${tabId}`);
      }
    }
  };

  const runUrlRange = async (session: SessionState, tabId: number, initialTabUrl?: string, isSandbox = false) => {
    const urls = expandUrlTemplate(session.config.urlTemplate || session.config.startUrl);
    const startIndex = Math.max(0, session.currentPageIndex);
    for (let i = startIndex; i < urls.length; i++) {
      const interrupt = shouldStop();
      if (interrupt) {
        await handleInterrupt(session, interrupt);
        return;
      }
      if (session.totals.pagesVisited >= session.config.config.maxPages) {
        session.status = 'done';
        session.finishedAt = nowIso();
        await persistSession(session);
        setRunMessage((tr) => tr('messages.finished'));
        return;
      }
      const url = urls[i];
      setRunMessage((tr) =>
        urls.length === 1
          ? tr('messages.extractingUrl', { url })
          : tr('messages.extractingUrlPage', { page: i + 1, total: urls.length, url })
      );
      let attempt = 0;
      let success = false;
      while (attempt <= session.config.config.maxRetries && !success) {
        try {
          if (!(i === 0 && initialTabUrl === url)) {
            await navigateTo(tabId, url, !isSandbox);
          }
          await assertRunTabAlive(tabId);
          await waitForReady(tabId, session.config.config.timeoutMs);
          const extractionRes = await extractCurrentPage(
            tabId,
            session.config.itemSelector,
            session.config.fields,
            session.config.itemDna
          );
          if (!extractionRes.ok) throw new Error(extractionRes.error);
          if (extensionSettingsRef.current.stopOnBlock && extractionRes.value.blocked) {
            const rawBlocked = extractionRes.value.blocked;
            await checkpoint(session, i, extractionRes.value.extraction.url || url);
            await markPausedForBlock(session, rawBlocked, extractionRes.value.extraction.url || url, tabId, isSandbox);
            return;
          }
          await processExtraction(session, i + 1, extractionRes.value.extraction.url, extractionRes.value.extraction.rows);
          session.totals.pagesVisited++;
          await checkpoint(session, i + 1, extractionRes.value.extraction.url);
          success = true;
        } catch (error) {
          if (tabLostRef.current || isTabGoneError(error)) {
            tabLostRef.current = true;
            throw error;
          }
          attempt++;
          const msg = formatRuntimeError(i18nInstance.t, error instanceof Error ? error.message : String(error));
          session.lastError = i18nInstance.t('messages.attemptFailed', {
            attempt,
            total: session.config.config.maxRetries + 1,
            error: msg
          });
          await persistSession(session);
          if (attempt > session.config.config.maxRetries) {
            session.status = 'error';
            await persistSession(session);
            setRunMessage(session.lastError);
            return;
          }
          await interruptibleSleep(session.config.config.delayMs + attempt * 500);
          if (tabLostRef.current) throw new Error(`No tab with id: ${tabId}`);
        }
      }
      if (i + 1 < urls.length && session.totals.pagesVisited < session.config.config.maxPages) {
        const jitter = session.config.config.jitterMs ? Math.floor(Math.random() * session.config.config.jitterMs) : 0;
        await interruptibleSleep(session.config.config.delayMs + jitter);
      }
    }
    session.status = 'done';
    session.finishedAt = nowIso();
    session.lastError = undefined;
    await persistSession(session);
    setRunMessage((tr) => tr('messages.finishedSaved', { rows: tr('units.row', { count: session.totals.rowsSaved }) }));
  };

  const runNextButton = async (session: SessionState, tabId: number, isSandbox = false) => {
    const nextSelector = session.config.nextSelector;
    if (!nextSelector) throw new Error(i18nInstance.t('messages.missingNextSelector'));
    let pageIndex = session.currentPageIndex || 0;
    let lastPageSig: string | null = null;
    let repeatCount = 0;

    while (session.totals.pagesVisited < session.config.config.maxPages) {
      const interrupt = shouldStop();
      if (interrupt) {
        await handleInterrupt(session, interrupt);
        return;
      }
      const curPage = pageIndex + 1;
      setRunMessage((tr) => tr('messages.scrapingPage', { page: curPage }));
      const extracted = await extractWithRetry(session, tabId);
      if (extensionSettingsRef.current.stopOnBlock && extracted.blocked) {
        const rawBlocked = extracted.blocked;
        await checkpoint(session, pageIndex, extracted.extraction.url);
        await markPausedForBlock(session, rawBlocked, extracted.extraction.url, tabId, isSandbox);
        return;
      }
      if (!isSandbox) {
        updateTab({ id: tabId, url: extracted.extraction.url, title: extracted.extraction.title });
      }
      const firstRowSig = extracted.extraction.rows[0]
        ? rowFingerprint(extracted.extraction.rows[0], session.config.fields)
        : 'empty';
      const pageSig = `${extracted.extraction.url}::${extracted.extraction.rows.length}::${firstRowSig}`;
      if (pageSig === lastPageSig) {
        repeatCount++;
        if (repeatCount >= 2) {
          session.status = 'done';
          session.finishedAt = nowIso();
          await persistSession(session);
          setRunMessage((tr) =>
            tr('messages.finishedAcrossPages', {
              rows: tr('units.row', { count: session.totals.rowsSaved }),
              pages: tr('units.page', { count: session.totals.pagesVisited })
            })
          );
          return;
        }
      } else {
        repeatCount = 0;
        lastPageSig = pageSig;
      }

      await processExtraction(session, pageIndex + 1, extracted.extraction.url, extracted.extraction.rows);
      session.totals.pagesVisited++;
      await checkpoint(session, pageIndex + 1, extracted.extraction.url);

      const interruptBeforeNext = shouldStop();
      if (interruptBeforeNext) {
        await handleInterrupt(session, interruptBeforeNext);
        return;
      }

      const nextRes = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_CLICK_NEXT',
        tabId,
        nextSelector,
        nextDna: session.config.nextDna,
        itemSelector: session.config.itemSelector,
        itemDna: session.config.itemDna,
        timeoutMs: session.config.config.timeoutMs
      })) as DashboardNextResponse;
      if (!nextRes.ok) {
        if (isTabGoneError(nextRes.error) || tabLostRef.current) throw new Error(nextRes.error);
        throw new Error(nextRes.error);
      }
      if (extensionSettingsRef.current.stopOnBlock && nextRes.value.blocked) {
        const rawBlocked = nextRes.value.blocked;
        await markPausedForBlock(session, rawBlocked, nextRes.value.url || session.currentUrl || session.config.startUrl, tabId, isSandbox);
        return;
      }
      if (!nextRes.value.changed) {
        session.status = 'done';
        session.finishedAt = nowIso();
        await persistSession(session);
        setRunMessage((tr) =>
          tr('messages.finishedAcrossPages', {
            rows: tr('units.row', { count: session.totals.rowsSaved }),
            pages: tr('units.page', { count: session.totals.pagesVisited })
          })
        );
        return;
      }
      pageIndex++;
      const jitter = session.config.config.jitterMs ? Math.floor(Math.random() * session.config.config.jitterMs) : 0;
      await interruptibleSleep(session.config.config.delayMs + jitter);
    }
    session.status = 'done';
    session.finishedAt = nowIso();
    await persistSession(session);
    setRunMessage((tr) => tr('messages.reachedMaxPages'));
  };

  const runInfiniteScroll = async (session: SessionState, tabId: number, isSandbox = false) => {
    let pageIndex = session.currentPageIndex || 0;
    let stagnantRounds = 0;
    while (session.totals.pagesVisited < session.config.config.maxPages) {
      const interrupt = shouldStop();
      if (interrupt) {
        await handleInterrupt(session, interrupt);
        return;
      }
      const batch = pageIndex + 1;
      setRunMessage((tr) => tr('messages.scrollingBatch', { batch }));
      const extracted = await extractWithRetry(session, tabId);
      if (extensionSettingsRef.current.stopOnBlock && extracted.blocked) {
        const rawBlocked = extracted.blocked;
        await checkpoint(session, pageIndex, extracted.extraction.url);
        await markPausedForBlock(session, rawBlocked, extracted.extraction.url, tabId, isSandbox);
        return;
      }
      const before = session.totals.rowsSaved;
      await processExtraction(session, pageIndex + 1, extracted.extraction.url, extracted.extraction.rows);
      const gained = session.totals.rowsSaved - before;
      session.totals.pagesVisited++;
      await checkpoint(session, pageIndex + 1, extracted.extraction.url);
      if (gained === 0) stagnantRounds++;
      else stagnantRounds = 0;
      if (stagnantRounds >= 3) {
        session.status = 'done';
        session.finishedAt = nowIso();
        await persistSession(session);
        setRunMessage((tr) => tr('messages.finishedSaved', { rows: tr('units.row', { count: session.totals.rowsSaved }) }));
        return;
      }

      const nextRes = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_SCROLL_NEXT',
        tabId,
        itemSelector: session.config.itemSelector,
        itemDna: session.config.itemDna,
        timeoutMs: session.config.config.timeoutMs
      })) as DashboardNextResponse;
      if (!nextRes.ok) {
        if (isTabGoneError(nextRes.error) || tabLostRef.current) throw new Error(nextRes.error);
        throw new Error(nextRes.error);
      }
      if (extensionSettingsRef.current.stopOnBlock && nextRes.value.blocked) {
        const rawBlocked = nextRes.value.blocked;
        await markPausedForBlock(session, rawBlocked, nextRes.value.url || session.currentUrl || session.config.startUrl, tabId, isSandbox);
        return;
      }
      if (!nextRes.value.changed) stagnantRounds++;
      pageIndex++;
      const jitter = session.config.config.jitterMs ? Math.floor(Math.random() * session.config.config.jitterMs) : 0;
      await interruptibleSleep(session.config.config.delayMs + jitter);
    }
    session.status = 'done';
    session.finishedAt = nowIso();
    await persistSession(session);
    setRunMessage((tr) => tr('messages.reachedMaxScrolls'));
  };

  const getConfigFromUi = (): SessionConfig | null => {
    const preview = currentPreviewRef.current;
    const fields = draftFieldsRef.current;
    if (!preview || fields.length === 0) {
      setRunMessage((tr) => tr('messages.noItemsSelected'));
      return null;
    }
    const cfg = settingsRef.current;
    const selectedMode = cfg.mode;
    const mode = (selectedMode === 'single-page' ? 'url-range' : selectedMode) as SessionConfig['mode'];
    const config: SessionConfig = {
      mode,
      name: cfg.sessionName.trim() || (activeTabRef.current?.title?.slice(0, 40) || 'openscrape-run'),
      startUrl: preview.pageUrl,
      urlTemplate: mode === 'url-range' ? (selectedMode === 'single-page' ? preview.pageUrl : cfg.urlTemplate.trim()) : undefined,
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
        maxScrollsPerPage: Math.max(1, Number(cfg.maxPages || 1))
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
  };

  const startOrResumeRun = useCallback(async (override?: { tabId?: number; initialUrl?: string; forceResume?: boolean } | unknown) => {
    const opts = override && typeof override === 'object' && ('tabId' in override || 'initialUrl' in override || 'forceResume' in override)
      ? (override as { tabId?: number; initialUrl?: string; forceResume?: boolean })
      : undefined;
    if (runLoopRef.current) {
      setRunMessage((tr) => tr('messages.runInProgress'));
      return;
    }

    const existingSession = activeSessionRef.current;
    const wantsResumeExisting =
      !!existingSession &&
      existingSession.status === 'paused' &&
      (opts?.forceResume || existingSession.lastError === TAB_CLOSED_MARKER);
    const savedSessionFields = wantsResumeExisting ? existingSession!.config.fields.map((f) => ({ ...f })) : null;
    const savedPreview = wantsResumeExisting ? currentPreviewRef.current : null;

    if (!opts?.tabId) {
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
    const tabClosedPaused = session?.lastError === TAB_CLOSED_MARKER;
    const blockedPaused = Boolean(session?.lastError?.startsWith(BLOCKED_MARKER_PREFIX));
    const canResume =
      !!session &&
      session.status === 'paused' &&
      (opts?.forceResume || tabClosedPaused || blockedPaused || sessionMatchesCurrent(session, currentPreviewRef.current));
    if (canResume && session) {
      if (draftFieldsRef.current.length > 0) {
        session.config.fields = draftFieldsRef.current.map((f) => ({ ...f }));
      } else if (session.config.fields.length > 0) {
        const restoredFields = session.config.fields.map((f) => ({ ...f }));
        draftFieldsRef.current = restoredFields;
        setDraftFields(restoredFields);
        setOriginalFields(restoredFields.map((f) => ({ ...f })));
      }
      if (!currentPreviewRef.current) {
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
      }
      await ensureExportFiles(session);
      await loadSeenKeys(session.id);
    } else {
      const config = getConfigFromUi();
      if (!config) return;
      setRecovery(null);
      session = buildSession(config);
      setSessionRows([]);
      await ensureExportFiles(session);
      await loadSeenKeys(session.id);
    }

    let runTabId = opts?.tabId ?? tab!.id;
    let initialRunUrl = opts?.initialUrl ?? tab?.url ?? session.config.startUrl;
    const isIncognitoTab = Boolean(tab?.incognito) || (opts?.tabId != null && sandboxTabIdRef.current === opts.tabId);
    const useSandbox = (!opts?.tabId && extensionSettingsRef.current.sandboxIncognito && !(tab?.incognito))
      || (opts?.tabId != null && sandboxTabIdRef.current === opts.tabId);

    if (useSandbox && opts?.tabId == null) {
      if (sandboxTabIdRef.current !== null) {
        runTabId = sandboxTabIdRef.current;
      } else {
        setConn('connecting', (tr) => tr('connection.startingIncognito'));
        setRunMessage((tr) => tr('messages.openingIncognito'));
        const sandboxUrl = session.currentUrl || session.config.startUrl;
        const sandboxRes = (await browser.runtime.sendMessage({
          type: 'DASHBOARD_OPEN_SANDBOX_TAB',
          url: sandboxUrl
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

    setIsRunning(true);
    setElapsedSeconds(0);
    runTabIdRef.current = runTabId;
    const startedAtMs = Date.now();
    if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
    elapsedTimerRef.current = setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAtMs) / 1000));
    }, 1000);

    const loop = (async () => {
      try {
        if (session.config.mode === 'url-range') await runUrlRange(session, runTabId, initialRunUrl, useSandbox);
        else if (session.config.mode === 'next-button') await runNextButton(session, runTabId, useSandbox);
        else await runInfiniteScroll(session, runTabId, useSandbox);
      } catch (error) {
        if (tabLostRef.current || isTabGoneError(error)) {
          tabLostRef.current = true;
          await markPausedForTabClosed(session, error);
        } else {
          const msg = formatRuntimeError(i18nInstance.t, error instanceof Error ? error.message : String(error));
          session.status = 'error';
          session.lastError = msg;
          await persistSession(session);
          setRunMessage((tr) => tr('messages.runFailed', { error: msg }));
          setConn('error', (tr) => tr('connection.error'));
          playNotification();
        }
      } finally {
        if (elapsedTimerRef.current) {
          clearInterval(elapsedTimerRef.current);
          elapsedTimerRef.current = undefined;
        }
        if (useSandbox && sandboxTabIdRef.current !== null && session.status !== 'paused') {
          await browser.runtime.sendMessage({ type: 'DASHBOARD_CLOSE_TAB', tabId: sandboxTabIdRef.current }).catch(() => {});
          sandboxTabIdRef.current = null;
        }
        runTabIdRef.current = null;
        runLoopRef.current = null;
        setIsRunning(false);
        if (session.status === 'paused' && (tabLostRef.current || session.lastError === TAB_CLOSED_MARKER || session.lastError?.startsWith(BLOCKED_MARKER_PREFIX))) {
          // recovery UI / notification already handled
        } else if (session.status === 'done') {
          playNotification();
          setConn('connected', (tr) => tr('connection.ready'));
        } else if (session.status === 'stopped') {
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
  }, [markPausedForTabClosed, persistSession, refreshActiveTab, sessionMatchesCurrent, setConn, setRunMessage]);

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
    if (recovery?.reason === 'blocked') {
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
    const useSandbox = extensionSettingsRef.current.sandboxIncognito;
    setRunMessage((tr) => tr('messages.reopeningTab'));
    const res = (await browser.runtime.sendMessage(
      useSandbox
        ? { type: 'DASHBOARD_OPEN_SANDBOX_TAB', url: resumeUrl }
        : { type: 'DASHBOARD_OPEN_TAB', url: resumeUrl }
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
  }, [isRunning, recovery?.reason, recovery?.resumeUrl, refreshActiveTab, startOrResumeRun, updateTab, setConn, setRunMessage]);

  const resumeOnCurrentTab = useCallback(async () => {
    const session = activeSessionRef.current;
    if (!session || session.status !== 'paused' || isRunning) return;
    await refreshActiveTab();
    const tab = activeTabRef.current;
    if (!tab) {
      setRunMessage((tr) => tr('messages.openHttpTabFirst'));
      return;
    }
    // Keep extracted rows/dedupe; resume loop will use this tab and update session URL.
    if (tab.url) {
      session.currentUrl = tab.url;
      activeSessionRef.current = { ...session, totals: { ...session.totals } };
      setActiveSession(activeSessionRef.current);
      await putSession(activeSessionRef.current);
    }
    setRecovery(null);
    setRunMessage((tr) => tr('messages.resumedOnCurrentTab'));
    await startOrResumeRun({ tabId: tab.id, initialUrl: tab.url, forceResume: true });
  }, [isRunning, refreshActiveTab, startOrResumeRun, setRunMessage]);

  const getExportPayload = useCallback(async (): Promise<{
    rows: StoredRow[];
    fields: FieldDef[];
    filenameBase: string;
  } | null> => {
    const sess = activeSessionRef.current;
    const preview = currentPreviewRef.current;
    const fields = draftFieldsRef.current;

    if (sess && sessionMatchesCurrent(sess, preview) && sess.totals.rowsSaved > 0) {
      const rows = await getAllSessionRows(sess.id);
      const exportFields = fields.length > 0 ? fields : sess.config.fields;
      return { rows, fields: exportFields, filenameBase: makeExportName(sess, 'tmp').replace(/\.tmp$/, '') };
    }

    if (!preview || fields.length === 0) {
      setRunMessage((tr) => tr('messages.noDataExport'));
      return null;
    }

    let rawRows = preview.rows;
    let sourceUrl = preview.pageUrl;
    if (activeTabRef.current) {
      const res = await extractCurrentPage(activeTabRef.current.id, preview.itemSelector, fields, preview.itemDna);
      if (res.ok) {
        rawRows = res.value.extraction.rows;
        sourceUrl = res.value.extraction.url;
      }
    }

    const ts = nowIso();
    const rows: StoredRow[] = rawRows.map((data, idx) => ({
      sessionId: 'preview',
      pageIndex: 1,
      sourceUrl,
      fingerprint: String(idx),
      dedupeKey: null,
      data,
      createdAt: ts
    }));
    const slug = (activeTabRef.current?.title || 'openscrape').replace(/[^a-z0-9-_]+/gi, '_').slice(0, 40) || 'openscrape';
    return { rows, fields, filenameBase: slug };
  }, [sessionMatchesCurrent, setRunMessage]);

  const exportCsv = useCallback(async () => {
    const payload = await getExportPayload();
    if (!payload) return;
    const opts = getExportOptions();
    downloadBlob(
      `${payload.filenameBase}.csv`,
      new Blob([rowsToCsv(payload.rows, payload.fields, true, opts)], { type: 'text/csv;charset=utf-8' })
    );
    setRunMessage((tr) => tr('messages.exportedCsv', { rows: tr('units.row', { count: payload.rows.length }) }));
  }, [getExportPayload, setRunMessage]);

  const exportJsonl = useCallback(async () => {
    const payload = await getExportPayload();
    if (!payload) return;
    const opts = getExportOptions();
    downloadBlob(
      `${payload.filenameBase}.jsonl`,
      new Blob([rowsToJsonl(payload.rows, payload.fields, opts)], { type: 'application/x-ndjson;charset=utf-8' })
    );
    setRunMessage((tr) => tr('messages.exportedJsonl', { rows: tr('units.row', { count: payload.rows.length }) }));
  }, [getExportPayload, setRunMessage]);

  const exportXlsx = useCallback(async () => {
    const payload = await getExportPayload();
    if (!payload) return;
    const { rows, fields, filenameBase } = payload;
    const { includeSourceUrl, emptyValue = '' } = getExportOptions();
    const esc = (v: string) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const header = includeSourceUrl ? ['sourceUrl', ...fields.map((f) => f.name)] : fields.map((f) => f.name);
    const table =
      '<table><thead><tr>' +
      header.map((h) => `<th>${esc(h)}</th>`).join('') +
      '</tr></thead><tbody>' +
      rows
        .map((r) => {
          const vals = fields.map((f) => {
            const v = r.data[f.id];
            return v === undefined || v === '' ? emptyValue : v;
          });
          const rowCells = includeSourceUrl ? [r.sourceUrl, ...vals] : vals;
          return '<tr>' + rowCells.map((v) => `<td>${esc(v)}</td>`).join('') + '</tr>';
        })
        .join('') +
      '</tbody></table>';
    const html = `<!doctype html><html><head><meta charset="UTF-8"></head><body>${table}</body></html>`;
    downloadBlob(`${filenameBase}.xls`, new Blob([html], { type: 'application/vnd.ms-excel;charset=utf-8' }));
    setRunMessage((tr) => tr('messages.exportedExcel', { rows: tr('units.row', { count: rows.length }) }));
  }, [getExportPayload, setRunMessage]);

  const copyAll = useCallback(async () => {
    const payload = await getExportPayload();
    if (!payload) return;
    const { rows, fields } = payload;
    const { emptyValue = '' } = getExportOptions();
    const cleanCell = (v: string) => String(v ?? '').replace(/[\t\r\n]+/g, ' ');
    const lines = [
      fields.map((f) => cleanCell(f.name)).join('\t'),
      ...rows.map((r) =>
        fields
          .map((f) => {
            const v = r.data[f.id];
            return cleanCell(v === undefined || v === '' ? emptyValue : v);
          })
          .join('\t')
      )
    ];
    await navigator.clipboard.writeText(lines.join('\n'));
    setRunMessage((tr) => tr('messages.copiedRows', { rows: tr('units.row', { count: rows.length }) }));
  }, [getExportPayload, setRunMessage]);

  const connectionLabel = useMemo(() => connectionSpec.render(t), [connectionSpec, i18n.language, t]);
  const runMessage = useMemo(() => runMessageSpec.render(t), [runMessageSpec, i18n.language, t]);
  const draftStatus = useMemo(() => draftStatusSpec.render(t), [draftStatusSpec, i18n.language, t]);

  const showingCollected =
    Boolean(activeSession && sessionMatchesCurrent(activeSession, currentPreview) && activeSession.totals.rowsSaved > 0);
  const displayRows = showingCollected ? sessionRows : currentPreview?.rows ?? [];
  const totalCount = showingCollected && activeSession ? activeSession.totals.rowsSaved : currentPreview?.itemCount ?? 0;
  const isPaused = Boolean(
    !isRunning && activeSession?.status === 'paused' && sessionMatchesCurrent(activeSession, currentPreview)
  );

  return {
    activeTab,
    connectionStatus,
    connectionLabel: connectionSpec.render(t),
    detectedCandidates,
    candidateIndex,
    currentPreview,
    draftFields,
    columnsRevision,
    activeSession,
    sessionRows,
    isRunning,
    runMessage: runMessageSpec.render(t),
    elapsedSeconds,
    recovery,
    isPaused: !isRunning && activeSession?.status === 'paused',
    settings,
    draftStatus: draftStatusSpec.render(t),
    extensionSettings,
    incognitoAllowed,
    storageSummary,

    displayRows,
    totalCount,
    showingCollected,

    refreshStorageSummary,
    refreshIncognitoAccess,
    updateSettings,
    updateExtensionSettings,
    resetExtensionSettings,
    clearHistory,
    openExtensionSettings,
    toggleTheme: () => updateExtensionSettings({ theme: extensionSettingsRef.current.theme === 'dark' ? 'light' : 'dark' }),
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
    startOrResumeRun,
    pauseRun,
    stopRun,
    reopenAndResume,
    resumeOnCurrentTab,
    exportCsv,
    exportXlsx,
    exportJsonl,
    copyAll
  };
}
