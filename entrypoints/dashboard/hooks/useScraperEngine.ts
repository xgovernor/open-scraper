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
  type ScrapeLogEntry,
  type ScrapedRow,
  type SelectionPreview,
  type SessionConfig,
  type SessionDraft,
  type SessionState,
  type StoredRow,
  type TargetTab
} from '../../../shared/types';
import { rowDedupeKey, rowFingerprint } from '../../../core/dedupe';
import { mergeDetailFieldSamples } from '../../../core/detail';
import { sleep } from '../../../core/scroll';
import { expandUrlTemplate } from '../../../core/url-range';

class RunInterruptedError extends Error {
  kind: 'stop' | 'pause' | 'tab-lost';
  constructor(kind: 'stop' | 'pause' | 'tab-lost') {
    super(`Run interrupted: ${kind}`);
    this.name = 'RunInterruptedError';
    this.kind = kind;
  }
}
import {
  addLogEntries,
  addRows,
  clearAllData,
  getAllSessionRows,
  getAllSessions,
  getSessionLogs,
  getSessionRows,
  getStorageSummary,
  putRows,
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
import notificationSoundUrl from "../../../assets/notification.mp3";

export type UiCrawlMode = CrawlMode | 'single-page';

export type ScrapeMode = 'list' | 'details';

export interface AdvancedSettings {
  mode: UiCrawlMode;
  scrapeMode: ScrapeMode;
  sessionName: string;
  urlTemplate: string;
  nextSelector: string;
  delayMs: number;
  jitterMs: number;
  timeoutMs: number;
  maxRetries: number;
  maxPages: number;
  dedupeKeyFieldId: string;
  detailUrlFieldId: string;
  detailSampleCount: number;
}

const DEFAULT_SETTINGS: AdvancedSettings = {
  mode: 'single-page',
  scrapeMode: 'list',
  sessionName: 'openscrape-run',
  urlTemplate: '',
  nextSelector: '',
  delayMs: 1000,
  jitterMs: 400,
  timeoutMs: 15000,
  maxRetries: 3,
  maxPages: 5000,
  dedupeKeyFieldId: '',
  detailUrlFieldId: '',
  detailSampleCount: 5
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

function ensureTotals(totals?: Partial<SessionState['totals']> | null): SessionState['totals'] {
  return {
    pagesVisited: totals?.pagesVisited ?? 0,
    rowsExtracted: totals?.rowsExtracted ?? 0,
    rowsSaved: totals?.rowsSaved ?? 0,
    duplicates: totals?.duplicates ?? 0,
    detailsVisited: totals?.detailsVisited ?? 0,
    detailsSaved: totals?.detailsSaved ?? 0,
    detailsFailed: totals?.detailsFailed ?? 0
  };
}

function buildSession(config: SessionConfig): SessionState {
  const ts = nowIso();
  return {
    id: crypto.randomUUID(),
    config,
    status: 'idle',
    phase: 'list',
    createdAt: ts,
    updatedAt: ts,
    currentPageIndex: 0,
    detailCursor: 0,
    totals: ensureTotals()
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

function normalizeDetailUrl(value: string, baseUrl: string): string | null {
  const raw = String(value || '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw, baseUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.hash = '';
    return u.toString();
  } catch {
    return null;
  }
}

function getRowDetailUrl(row: ScrapedRow, fieldId: string, baseUrl: string): string | null {
  if (!fieldId) return null;
  return normalizeDetailUrl(row[fieldId] ?? '', baseUrl);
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
  const [storageSummary, setStorageSummary] = useState<{ sessions: number; rows: number; logs: number }>({ sessions: 0, rows: 0, logs: 0 });
  const [detailFields, setDetailFields] = useState<FieldDef[]>([]);
  const [isSamplingDetails, setIsSamplingDetails] = useState(false);
  const [detailSamplingProgress, setDetailSamplingProgress] = useState<{ current: number; total: number } | null>(null);

  const activeTabRef = useRef<TargetTab | null>(null);
  const sandboxTabIdRef = useRef<number | null>(null);
  const runTabIdRef = useRef<number | null>(null);
  const tabLostRef = useRef(false);
  const currentPreviewRef = useRef<SelectionPreview | null>(null);
  const draftFieldsRef = useRef<FieldDef[]>([]);
  const detailFieldsRef = useRef<FieldDef[]>([]);
  detailFieldsRef.current = detailFields;
  const activeSessionRef = useRef<SessionState | null>(null);
  const activeRunSessionIdRef = useRef<string | null>(null);
  const settingsRef = useRef<AdvancedSettings>(DEFAULT_SETTINGS);
  const extensionSettingsRef = useRef<ExtensionSettings>(DEFAULT_EXTENSION_SETTINGS);
  const nextDnaRef = useRef<ElementDna | undefined>(undefined);
  const runLoopRef = useRef<Promise<void> | null>(null);
  const refreshRequestRef = useRef(0);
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

  const logScrapeEvent = useCallback(
    async (
      sessionId: string,
      level: ScrapeLogEntry['level'],
      event: string,
      message: string,
      data?: unknown
    ) => {
      if (!extensionSettingsRef.current.detailedLogging) return;
      const entry: ScrapeLogEntry = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        sessionId,
        ts: new Date().toISOString(),
        level,
        event,
        message,
        data
      };
      try {
        await addLogEntries([entry]);
      } catch {
        // Logging must never break scraping.
      }
    },
    []
  );

  const captureNetworkLog = useCallback(
    async (sessionId: string, tabId: number, label: string) => {
      if (!extensionSettingsRef.current.detailedLogging) return;
      try {
        const res = (await browser.runtime.sendMessage({
          type: 'DASHBOARD_GET_NETWORK_LOG',
          tabId
        })) as any;
        if (res?.ok) {
          await logScrapeEvent(sessionId, 'info', 'network.snapshot', label, {
            url: res.value?.url,
            title: res.value?.title,
            count: Array.isArray(res.value?.entries) ? res.value.entries.length : 0,
            entries: res.value?.entries ?? []
          });
        } else {
          await logScrapeEvent(sessionId, 'warn', 'network.snapshot_failed', label, {
            error: res?.error || 'unknown'
          });
        }
      } catch (err) {
        await logScrapeEvent(sessionId, 'warn', 'network.snapshot_failed', label, {
          error: err instanceof Error ? err.message : String(err)
        });
      }
    },
    [logScrapeEvent]
  );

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
      // Auto-pick detail URL only when entering details mode (or when no explicit detailUrlFieldId patch)
      const patchTouchesDetailUrl = Object.prototype.hasOwnProperty.call(patch, 'detailUrlFieldId');
      const switchedToDetails = Object.prototype.hasOwnProperty.call(patch, 'scrapeMode') && patch.scrapeMode === 'details';
      if (next.scrapeMode === 'details' && !next.detailUrlFieldId && (!patchTouchesDetailUrl || switchedToDetails)) {
        const preview = currentPreviewRef.current;
        const linkField = preview?.fields.find((f) => f.kind === 'link') || preview?.fields.find((f) => /url|link/i.test(f.name));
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
      const next = { ...prev };
      const shouldUpdateTemplate = !prev.urlTemplate.trim() || prev.urlTemplate === activeTabRef.current?.url;
      if (shouldUpdateTemplate) next.urlTemplate = preview.pageUrl;
      if (!next.detailUrlFieldId) {
        const linkField = preview.fields.find((f) => f.kind === 'link') || preview.fields.find((f) => /url|link/i.test(f.name));
        if (linkField) next.detailUrlFieldId = linkField.id;
      }
      settingsRef.current = next;
      return next;
    });
  }, []);

  const autoInspectTab = useCallback(async (tab: TargetTab): Promise<SelectionPreview | null> => {
    const session = activeSessionRef.current;
    if (session && session.status === 'paused') {
      // Don't auto-inspect over a paused session; resume should restore session schema.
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
    const requestId = ++refreshRequestRef.current;
    const isStale = () => requestId !== refreshRequestRef.current || !!runLoopRef.current;
    setConn('connecting', (tr) => tr('connection.checkingTab'));
    const response = (await browser.runtime.sendMessage({
      type: 'DASHBOARD_GET_ACTIVE_TAB'
    })) as DashboardGetActiveTabResponse;

    if (isStale()) return currentPreviewRef.current;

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

    // Preserve an existing user/auto selection for the same tab (e.g. after "Try another table").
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

    const preview = await autoInspectTab(response.value.tab);
    if (isStale()) return currentPreviewRef.current;
    return preview;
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

  const updateDetailField = useCallback((fieldId: string, patch: Partial<FieldDef>) => {
    setDetailFields((prev) => {
      const next = prev.map((f) => (f.id === fieldId ? { ...f, ...patch } : f));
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
  }, []);

  const addDetailField = useCallback(() => {
    setDetailFields((prev) => {
      const next = [...prev, { id: `detail_${uid()}`, name: `Detail ${prev.length + 1}`, kind: 'text' as const, selector: 'h1' }];
      detailFieldsRef.current = next;
      return next;
    });
  }, []);

  const resetDetailFields = useCallback(() => {
    detailFieldsRef.current = [];
    setDetailFields([]);
  }, []);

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
    // keep detail URL default in sync
    setSettings((prev) => {
      if (prev.detailUrlFieldId && response.value.preview.fields.some((f) => f.id === prev.detailUrlFieldId)) return prev;
      const linkField = response.value.preview.fields.find((f) => f.kind === 'link') || response.value.preview.fields.find((f) => /url|link/i.test(f.name));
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
    const exportFields = session.config.detail?.enabled
      ? [...session.config.fields, ...(session.config.detail.fields || []).filter((f)=>!session.config.fields.some((x)=>x.id===f.id))]
      : session.config.fields;
    const csv = await readTextFile(csvName(session));
    if (csv == null) {
      await clearFile(csvName(session));
      await appendTextFile(csvName(session), csvHeaderLine(exportFields, opts));
    }
    const jsonl = await readTextFile(jsonlName(session));
    if (jsonl == null) await clearFile(jsonlName(session));
  };

  const rebuildExportFiles = async (session: SessionState) => {
    const opts = getExportOptions();
    const exportFields = session.config.detail?.enabled
      ? [...session.config.fields, ...(session.config.detail.fields || []).filter((f) => !session.config.fields.some((x) => x.id === f.id))]
      : session.config.fields;
    const rows = await getAllSessionRows(session.id);
    await clearFile(csvName(session));
    await appendTextFile(csvName(session), csvHeaderLine(exportFields, opts));
    await appendTextFile(csvName(session), rowsToCsv(rows, exportFields, false, opts));
    await clearFile(jsonlName(session));
    await appendTextFile(jsonlName(session), rowsToJsonl(rows, exportFields, opts));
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
    itemDna?: ContainerDna,
    logCtx?: { sessionId: string; label: string }
  ): Promise<DashboardExtractPageResponse> => {
    const ctx = logCtx ?? (activeRunSessionIdRef.current ? { sessionId: activeRunSessionIdRef.current, label: 'extract page' } : undefined);
    const started = Date.now();
    if (ctx) {
      await logScrapeEvent(ctx.sessionId, 'info', 'extract.request', ctx.label, {
        tabId,
        itemSelector,
        itemDna: itemDna?.primarySelector ?? null,
        fieldCount: fields.length,
        fields: fields.map((f) => ({ id: f.id, name: f.name, kind: f.kind, selector: f.selector, source: f.source ?? 'selector' }))
      });
    }
    const res = (await browser.runtime.sendMessage({
      type: 'DASHBOARD_EXTRACT_PAGE',
      tabId,
      itemSelector,
      itemDna,
      fields
    })) as DashboardExtractPageResponse;
    if (ctx) {
      await logScrapeEvent(
        ctx.sessionId,
        res.ok ? 'info' : 'error',
        'extract.response',
        ctx.label,
        {
          durationMs: Date.now() - started,
          ok: res.ok,
          ...(res.ok
            ? {
                url: res.value.extraction.url,
                title: res.value.extraction.title,
                blocked: res.value.blocked ?? null,
                rowCount: res.value.extraction.rows.length,
                rows: res.value.extraction.rows
              }
            : { error: res.error })
        }
      );
      if (res.ok) await captureNetworkLog(ctx.sessionId, tabId, `${ctx.label} network`);
    }
    return res;
  };

  const waitForReady = async (tabId: number, timeoutMs: number) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const interrupt = shouldStop();
      if (interrupt) throw new RunInterruptedError(interrupt);
      if (tabLostRef.current) throw new RunInterruptedError('tab-lost');
      try {
        const res = (await browser.runtime.sendMessage({ type: 'DASHBOARD_PING_TAB', tabId })) as DashboardPingTabResponse;
        if (res.ok) return;
        if (res.error && isTabGoneError(res.error)) {
          tabLostRef.current = true;
          throw new RunInterruptedError('tab-lost');
        }
      } catch (err) {
        if (err instanceof RunInterruptedError) throw err;
        if (isTabGoneError(err) || tabLostRef.current) {
          tabLostRef.current = true;
          throw new RunInterruptedError('tab-lost');
        }
      }
      await sleep(400);
    }
    throw new Error(i18nInstance.t('messages.pageTimeout'));
  };

  const navigateTo = async (tabId: number, url: string, updateActive = true, logCtx?: { sessionId: string; label: string }) => {
    const ctx = logCtx ?? (activeRunSessionIdRef.current ? { sessionId: activeRunSessionIdRef.current, label: 'navigate' } : undefined);
    const started = Date.now();
    if (ctx) {
      await logScrapeEvent(ctx.sessionId, 'info', 'navigate.request', ctx.label, { tabId, url });
    }
    const res = (await browser.runtime.sendMessage({
      type: 'DASHBOARD_NAVIGATE_TAB',
      tabId,
      url
    })) as DashboardNavigateTabResponse;
    if (ctx) {
      await logScrapeEvent(
        ctx.sessionId,
        res.ok ? 'info' : 'error',
        'navigate.response',
        ctx.label,
        {
          durationMs: Date.now() - started,
          ok: res.ok,
          ...(res.ok ? { tab: res.value.tab } : { error: res.error })
        }
      );
      if (res.ok) await captureNetworkLog(ctx.sessionId, tabId, `${ctx.label} network`);
    }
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
    session.totals = ensureTotals(session.totals);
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
      const detailUrl = session.config.detail?.enabled ? getRowDetailUrl(data, session.config.detail.urlFieldId, sourceUrl) : null;
      toSave.push({
        sessionId: session.id,
        pageIndex,
        sourceUrl,
        fingerprint,
        dedupeKey,
        data,
        detailUrl: detailUrl || undefined,
        detailStatus: session.config.detail?.enabled ? (detailUrl ? 'pending' : 'skipped') : undefined,
        createdAt: nowIso()
      });
    }
    const added = await addRows(toSave);
    session.totals.rowsSaved += added.saved;
    session.totals.duplicates += added.duplicates;
    // For detail-enabled sessions, export after detail merge (phase 2). For list-only, export now.
    if (!session.config.detail?.enabled) {
      await appendRowsToExports(session, added.savedRows);
    }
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

  const runDetailPhase = async (session: SessionState, tabId: number, isSandbox = false) => {
    if (!session.config.detail?.enabled) return;
    session.phase = 'details';
    session.totals = ensureTotals(session.totals);
    await persistSession(session);
    const allRows = await getAllSessionRows(session.id);
    allRows.sort((a, b) => (a.pageIndex - b.pageIndex) || a.createdAt.localeCompare(b.createdAt) || a.fingerprint.localeCompare(b.fingerprint));
    const pending = allRows.filter((r) => r.detailStatus === 'pending' && r.detailUrl);
    await logScrapeEvent(session.id, 'info', 'detail.phase_start', 'Detail phase started', {
      pending: pending.length,
      detailUrlFieldId: session.config.detail.urlFieldId,
      fields: session.config.detail.fields.map((f) => ({ id: f.id, name: f.name, selector: f.selector, source: f.source ?? 'selector' }))
    });
    if (pending.length === 0) {
      session.status = 'done';
      session.finishedAt = nowIso();
      session.lastError = undefined;
      await persistSession(session);
      setRunMessage((tr) => tr('messages.finishedSaved', { rows: tr('units.row', { count: session.totals.rowsSaved }) }));
      return;
    }

    for (let i = 0; i < pending.length; i++) {
      const interrupt = shouldStop();
      if (interrupt) {
        await handleInterrupt(session, interrupt);
        return;
      }
      const row = pending[i];
      const url = row.detailUrl!;
      setRunMessage(`Scraping detail ${i + 1}/${pending.length}: ${url}`);
      let success = false;
      let attempt = 0;
      while (attempt <= session.config.config.maxRetries && !success) {
        try {
          await navigateTo(tabId, url, !isSandbox);
          await assertRunTabAlive(tabId);
          await waitForReady(tabId, session.config.config.timeoutMs);
          await logScrapeEvent(session.id, 'info', 'detail.extract.request', `Detail extract ${i + 1}/${pending.length}`, {
            url,
            attempt: attempt + 1,
            fieldCount: session.config.detail.fields.length,
            fields: session.config.detail.fields.map((f) => ({ id: f.id, name: f.name, selector: f.selector, source: f.source ?? 'selector' }))
          });
          const res = await browser.runtime.sendMessage({
            type: 'DASHBOARD_EXTRACT_DETAIL_PAGE',
            tabId,
            fields: session.config.detail.fields
          }) as any;
          await logScrapeEvent(session.id, res?.ok ? 'info' : 'error', 'detail.extract.response', `Detail extract ${i + 1}/${pending.length}`, res?.ok ? {
            url: res.value?.extraction?.url || url,
            blocked: res.value?.blocked ?? null,
            row: res.value?.extraction?.row || {}
          } : { error: res?.error || 'Detail extraction failed' });
          if (res?.ok) await captureNetworkLog(session.id, tabId, `detail ${i + 1}/${pending.length} network`);
          if (!res?.ok) throw new Error(res?.error || 'Detail extraction failed');
          if (extensionSettingsRef.current.stopOnBlock && res.value?.blocked) {
            await checkpoint(session, session.currentPageIndex, res.value?.extraction?.url || url);
            session.phase = 'details';
            await markPausedForBlock(session, res.value.blocked, res.value?.extraction?.url || url, tabId, isSandbox);
            return;
          }
          const detailData = (res.value?.extraction?.row || {}) as Record<string, string>;
          const configuredFields = session.config.detail.fields || [];
          const nonEmptyCount = configuredFields.filter(
            (field) => String(detailData[field.id] ?? '').trim().length > 0
          ).length;
          if (configuredFields.length > 0 && nonEmptyCount === 0) {
            throw new Error('No detail fields extracted from this page');
          }
          row.data = { ...row.data, ...detailData };
          row.detailStatus = 'done';
          row.detailUrl = res.value?.extraction?.url || url;
          session.totals.detailsVisited++;
          session.totals.detailsSaved++;
          await putRows([row]);
          session.detailCursor = i + 1;
          session.currentUrl = row.detailUrl;
          session.lastCheckpointAt = nowIso();
          await persistSession(session);
          const stored = await getSessionRows(session.id, 500);
          setSessionRows(stored.map((r) => r.data));
          success = true;
        } catch (error) {
          if (error instanceof RunInterruptedError) throw error;
          if (tabLostRef.current || isTabGoneError(error)) {
            tabLostRef.current = true;
            throw error;
          }
          attempt++;
          const msg = formatRuntimeError(i18nInstance.t, error instanceof Error ? error.message : String(error));
          session.lastError = i18nInstance.t('messages.attemptFailed', { attempt, total: session.config.config.maxRetries + 1, error: msg });
          await persistSession(session);
          if (attempt > session.config.config.maxRetries) {
            row.detailStatus = 'failed';
            session.totals.detailsVisited++;
            session.totals.detailsFailed++;
            await putRows([row]);
            session.detailCursor = i + 1;
            await logScrapeEvent(session.id, 'error', 'detail.extract.failed', `Detail extract failed ${i + 1}/${pending.length}`, { url, error: msg });
            await persistSession(session);
            success = true; // move on
          } else {
            await interruptibleSleep(session.config.config.delayMs + attempt * 500);
            if (tabLostRef.current) throw new Error(`No tab with id: ${tabId}`);
          }
        }
      }
      const interruptAfter = shouldStop();
      if (interruptAfter) { await handleInterrupt(session, interruptAfter); return; }
      const jitter = session.config.config.jitterMs ? Math.floor(Math.random() * session.config.config.jitterMs) : 0;
      await interruptibleSleep(session.config.config.delayMs + jitter);
    }

    // rewrite export files with merged detail data
    try {
      const all = await getAllSessionRows(session.id);
      const exportFields = [...session.config.fields, ...(session.config.detail.fields || []).filter((f)=>!session.config.fields.some((x)=>x.id===f.id))];
      await clearFile(csvName(session));
      await appendTextFile(csvName(session), csvHeaderLine(exportFields, getExportOptions()));
      await appendTextFile(csvName(session), rowsToCsv(all, exportFields, false, getExportOptions()));
      await clearFile(jsonlName(session));
      await appendTextFile(jsonlName(session), rowsToJsonl(all, exportFields, getExportOptions()));
    } catch {
      // ignore export rewrite errors
    }
    session.status = 'done';
    session.phase = 'details';
    session.finishedAt = nowIso();
    session.lastError = undefined;
    await persistSession(session);
    setRunMessage(`Finished. Saved ${session.totals.rowsSaved} rows, scraped ${session.totals.detailsSaved} detail pages.`);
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
        if (error instanceof RunInterruptedError) throw error;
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
        const interrupt = shouldStop();
        if (interrupt) throw new RunInterruptedError(interrupt);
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
        session.lastError = undefined;
        await persistSession(session);
        if (session.config.detail?.enabled) {
          session.phase = 'details';
          setRunMessage(`List phase done. ${session.totals.rowsSaved} rows saved. Starting detail pages...`);
        } else {
          setRunMessage((tr) => tr('messages.finished'));
        }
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
          if (error instanceof RunInterruptedError) throw error;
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
    if (session.config.detail?.enabled) {
      session.status = 'done';
      session.phase = 'details';
      session.lastError = undefined;
      session.finishedAt = undefined;
      await persistSession(session);
      setRunMessage(`List phase done. ${session.totals.rowsSaved} rows saved. Starting detail pages...`);
      return;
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
          session.lastError = undefined;
          if (session.config.detail?.enabled) {
            session.phase = 'details';
            session.finishedAt = undefined;
            await persistSession(session);
            setRunMessage(`List phase done. ${session.totals.rowsSaved} rows saved. Starting detail pages...`);
          } else {
            session.finishedAt = nowIso();
            await persistSession(session);
            setRunMessage((tr) =>
              tr('messages.finishedAcrossPages', {
                rows: tr('units.row', { count: session.totals.rowsSaved }),
                pages: tr('units.page', { count: session.totals.pagesVisited })
              })
            );
          }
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

      await logScrapeEvent(session.id, 'info', 'next.request', 'Click next', { tabId, nextSelector, timeoutMs: session.config.config.timeoutMs, pageIndex });
      const nextRes = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_CLICK_NEXT',
        tabId,
        nextSelector,
        nextDna: session.config.nextDna,
        itemSelector: session.config.itemSelector,
        itemDna: session.config.itemDna,
        timeoutMs: session.config.config.timeoutMs
      })) as DashboardNextResponse;
      await logScrapeEvent(session.id, nextRes.ok ? 'info' : 'error', 'next.response', 'Click next result', nextRes.ok ? nextRes.value : { error: nextRes.error });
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
        if (session.config.detail?.enabled) {
          session.status = 'done';
          session.phase = 'details';
          session.lastError = undefined;
          session.finishedAt = undefined;
          await persistSession(session);
          setRunMessage(`List phase done. ${session.totals.rowsSaved} rows saved. Starting detail pages...`);
        } else {
          session.status = 'done';
          session.finishedAt = nowIso();
          await persistSession(session);
          setRunMessage((tr) =>
            tr('messages.finishedAcrossPages', {
              rows: tr('units.row', { count: session.totals.rowsSaved }),
              pages: tr('units.page', { count: session.totals.pagesVisited })
            })
          );
        }
        return;
      }
      pageIndex++;
      const jitter = session.config.config.jitterMs ? Math.floor(Math.random() * session.config.config.jitterMs) : 0;
      await interruptibleSleep(session.config.config.delayMs + jitter);
    }
    if (session.config.detail?.enabled) {
      session.status = 'done';
      session.phase = 'details';
      session.lastError = undefined;
      session.finishedAt = undefined;
      await persistSession(session);
      setRunMessage(`List phase done. ${session.totals.rowsSaved} rows saved. Starting detail pages...`);
      return;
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
        if (session.config.detail?.enabled) {
          session.status = 'done';
          session.phase = 'details';
          session.lastError = undefined;
          session.finishedAt = undefined;
          await persistSession(session);
          setRunMessage(`List phase done. ${session.totals.rowsSaved} rows saved. Starting detail pages...`);
        } else {
          session.status = 'done';
          session.finishedAt = nowIso();
          await persistSession(session);
          setRunMessage((tr) => tr('messages.finishedSaved', { rows: tr('units.row', { count: session.totals.rowsSaved }) }));
        }
        return;
      }

      await logScrapeEvent(session.id, 'info', 'scroll.request', 'Scroll next batch', { tabId, pageIndex });
      const nextRes = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_SCROLL_NEXT',
        tabId,
        itemSelector: session.config.itemSelector,
        itemDna: session.config.itemDna,
        timeoutMs: session.config.config.timeoutMs
      })) as DashboardNextResponse;
      await logScrapeEvent(session.id, nextRes.ok ? 'info' : 'error', 'scroll.response', 'Scroll next result', nextRes.ok ? nextRes.value : { error: nextRes.error });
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
    if (session.config.detail?.enabled) {
      session.status = 'done';
      session.phase = 'details';
      session.lastError = undefined;
      session.finishedAt = undefined;
      await persistSession(session);
      setRunMessage(`List phase done. ${session.totals.rowsSaved} rows saved. Starting detail pages...`);
      return;
    }
    session.status = 'done';
    session.finishedAt = nowIso();
    await persistSession(session);
    setRunMessage((tr) => tr('messages.reachedMaxScrolls'));
  };

  const getConfigFromUi = (): SessionConfig | null => {
    const preview = currentPreviewRef.current;
    const allFields = draftFieldsRef.current;
    const fields = allFields.filter((f) => !(f as any).__detail);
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


  const sampleDetailFields = useCallback(async () => {
    if (isSamplingDetails || isRunning) return;
    const preview = currentPreviewRef.current;
    const tab = activeTabRef.current;
    if (!preview || !tab) {
      setRunMessage((tr) => tr('messages.inspectOrSelectFirst'));
      return;
    }
    const detailUrlFieldId = settingsRef.current.detailUrlFieldId || draftFieldsRef.current.find((f) => f.kind === 'link')?.id || '';
    if (!detailUrlFieldId) {
      setRunMessage('Select a detail link column first.');
      return;
    }
    const sampleCount = Math.max(1, Math.min(10, settingsRef.current.detailSampleCount || 5));
    const candidates: string[] = [];
    const seen = new Set<string>();
    for (const row of preview.rows) {
      const url = getRowDetailUrl(row, detailUrlFieldId, preview.pageUrl);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      candidates.push(url);
      if (candidates.length >= sampleCount) break;
    }
    if (candidates.length === 0) {
      setRunMessage('No valid detail URLs found in preview rows.');
      return;
    }

    setIsSamplingDetails(true);
    setDetailSamplingProgress({ current: 0, total: candidates.length });
    setRunMessage(`Sampling detail page 1/${candidates.length}...`);
    const originalUrl = preview.pageUrl || tab.url;
    const samples: FieldDef[][] = [];
    try {
      for (let i = 0; i < candidates.length; i++) {
        const url = candidates[i];
        setDetailSamplingProgress({ current: i + 1, total: candidates.length });
        setRunMessage(`Sampling detail page ${i + 1}/${candidates.length}...`);
        const nav = await browser.runtime.sendMessage({ type: 'DASHBOARD_NAVIGATE_TAB', tabId: tab.id, url }) as DashboardNavigateTabResponse;
        if (!nav.ok) throw new Error(nav.error);
        await waitForReady(tab.id, settingsRef.current.timeoutMs);
        const suggested = await browser.runtime.sendMessage({ type: 'DASHBOARD_SUGGEST_DETAIL_FIELDS', tabId: tab.id, maxFields: 24 }) as any;
        if (!suggested?.ok) throw new Error(suggested?.error || 'Failed to suggest detail fields');
        if (extensionSettingsRef.current.stopOnBlock && suggested.value?.blocked) {
          throw new Error(`${BLOCKED_MARKER_PREFIX}${suggested.value.blocked}`);
        }
        const suggestedFields = Array.isArray(suggested.value?.fields) ? (suggested.value.fields as FieldDef[]) : [];
        if (suggestedFields.length > 0) {
          // Keep only fields that actually extract a non-empty value on this sampled page.
          const extractedRes = await browser.runtime.sendMessage({ type: 'DASHBOARD_EXTRACT_DETAIL_PAGE', tabId: tab.id, fields: suggestedFields }) as any;
          const row = extractedRes?.ok ? ((extractedRes.value?.extraction?.row || {}) as Record<string, string>) : {};
          const nonEmpty = suggestedFields.filter((f) => String(row[f.id] ?? '').trim().length > 0);
          if (nonEmpty.length > 0) samples.push(nonEmpty);
        }
        const jitter = settingsRef.current.jitterMs ? Math.floor(Math.random() * settingsRef.current.jitterMs) : 0;
        await sleep(settingsRef.current.delayMs + jitter);
      }
      const merged = mergeDetailFieldSamples(samples, 24).map((f, idx) => ({ ...f, id: f.id || `detail_${idx + 1}` }));
      if (merged.length === 0) throw new Error('No detail fields detected from sampled pages.');
      detailFieldsRef.current = merged;
      setDetailFields(merged);
      setSettings((prev) => {
        const next = { ...prev, detailUrlFieldId };
        settingsRef.current = next;
        return next;
      });
      setRunMessage(`Detail columns ready (${merged.length}). Review in Advanced options, then press Start.`);
      setColumnsRevision((r) => r + 1);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.startsWith(BLOCKED_MARKER_PREFIX)) {
        const reason = msg.slice(BLOCKED_MARKER_PREFIX.length);
        setRunMessage((tr) => tr('messages.blockedPaused', { reason: formatBlockedReason(tr, reason) }));
      } else if (isTabGoneError(error)) {
        setRunMessage('Target tab closed while sampling detail pages.');
      } else {
        setRunMessage(`Detail sampling failed: ${msg}`);
      }
    } finally {
      try {
        if (originalUrl && tab?.id) {
          await browser.runtime.sendMessage({ type: 'DASHBOARD_NAVIGATE_TAB', tabId: tab.id, url: originalUrl });
          await waitForReady(tab.id, settingsRef.current.timeoutMs).catch(() => {});
        }
      } catch {
        // ignore return navigation errors
      }
      setIsSamplingDetails(false);
      setDetailSamplingProgress(null);
    }
  }, [isRunning, isSamplingDetails, setRunMessage]);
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
      // Preserve the paused session's schema. Auto-inspect/preview changes must
      // not rewrite a session that already has saved rows/checkpoints.
      if (session.config.fields.length > 0) {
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
      if (session.config.detail?.enabled) {
        detailFieldsRef.current = (session.config.detail.fields || []).map((f)=>({...f}));
        setDetailFields(detailFieldsRef.current);
        setSettings((prev) => {
          const next: AdvancedSettings = { ...prev, scrapeMode: 'details', detailUrlFieldId: session?.config.detail?.urlFieldId || prev.detailUrlFieldId };
          settingsRef.current = next;
          return next;
        });
      }
      await ensureExportFiles(session);
      // Rebuild exports from DB on resume so OPFS files match current rows (important for detail runs).
      await rebuildExportFiles(session).catch(() => {});
      await loadSeenKeys(session.id);
    } else {
      const config = getConfigFromUi();
      if (!config) return;
      if (settingsRef.current.scrapeMode === 'details') {
        const detailUrlFieldId = settingsRef.current.detailUrlFieldId || draftFieldsRef.current.find((f) => f.kind === 'link')?.id || '';
        if (!detailUrlFieldId) {
          setRunMessage('Select a detail link column first.');
          return;
        }
        if (detailFieldsRef.current.length === 0) {
          setRunMessage('Generate detail columns before starting Details mode.');
          return;
        }
        config.detail = {
          enabled: true,
          urlFieldId: detailUrlFieldId,
          fields: detailFieldsRef.current.map((f) => ({ ...f, name: f.name.replace(/^Detail:\s*/i, '') })),
          sampleCount: Math.max(1, Math.min(10, settingsRef.current.detailSampleCount || 5))
        };
      }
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
    // Close stale sandbox tab when resuming on a different tab.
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
    await logScrapeEvent(session.id, 'info', 'run.start', 'Scrape job started/resumed', {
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
          await runDetailPhase(session, runTabId, useSandbox);
        } else {
          if (session.config.mode === 'url-range') await runUrlRange(session, runTabId, initialRunUrl, useSandbox);
          else if (session.config.mode === 'next-button') await runNextButton(session, runTabId, useSandbox);
          else await runInfiniteScroll(session, runTabId, useSandbox);

          if (session.config.detail?.enabled && session.status === 'done' && !stopRequestedRef.current && !pauseRequestedRef.current && !tabLostRef.current) {
            session.status = 'running';
            session.phase = 'details';
            await persistSession(session);
            await runDetailPhase(session, runTabId, useSandbox);
          }
        }
      } catch (error) {
        if (error instanceof RunInterruptedError) {
          if (error.kind === 'tab-lost') {
            tabLostRef.current = true;
            await logScrapeEvent(session.id, 'warn', 'run.paused_tab_closed', 'Tab closed; run paused', { reason: error.message });
            await markPausedForTabClosed(session, error);
          } else {
            await handleInterrupt(session, error.kind);
          }
        } else if (tabLostRef.current || isTabGoneError(error)) {
          tabLostRef.current = true;
          await logScrapeEvent(session.id, 'warn', 'run.paused_tab_closed', 'Tab closed; run paused', {
            error: error instanceof Error ? error.message : String(error)
          });
          await markPausedForTabClosed(session, error);
        } else {
          const msg = formatRuntimeError(i18nInstance.t, error instanceof Error ? error.message : String(error));
          session.status = 'error';
          session.lastError = msg;
          await persistSession(session);
          await logScrapeEvent(session.id, 'error', 'run.error', 'Run failed', { error: msg, totals: session.totals });
          setRunMessage((tr) => tr('messages.runFailed', { error: msg }));
          setConn('error', (tr) => tr('connection.error'));
          playNotification();
        }
      } finally {
        await logScrapeEvent(session.id, 'info', 'run.end', 'Run loop ended', {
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
        runTabIdRef.current = null;
        activeRunSessionIdRef.current = null;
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
      // If the run was using a sandbox/incognito tab, resume on that same tab.
      if (sandboxTabIdRef.current !== null) {
        try {
          const sandboxTab = await browser.tabs.get(sandboxTabIdRef.current);
          if (sandboxTab?.id) {
            setRecovery(null);
            setRunMessage((tr) => tr('messages.resumingAfterBlock'));
            await startOrResumeRun({ tabId: sandboxTab.id, initialUrl: sandboxTab.url || session.currentUrl || session.config.startUrl, forceResume: true });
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
    // Close stale sandbox tab before opening a replacement.
    if (useSandbox && sandboxTabIdRef.current !== null) {
      await browser.runtime.sendMessage({ type: 'DASHBOARD_CLOSE_TAB', tabId: sandboxTabIdRef.current }).catch(() => {});
      sandboxTabIdRef.current = null;
    }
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
      const exportFields = (fields.length > 0 ? fields : sess.config.fields);
      const effective = sess.config.detail?.enabled ? [...exportFields, ...(sess.config.detail.fields || []).filter((f)=>!exportFields.some((x)=>x.id===f.id))] : exportFields;
      return { rows, fields: effective, filenameBase: makeExportName(sess, 'tmp').replace(/\.tmp$/, '') };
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
    const effective = (settingsRef.current.scrapeMode === 'details' && detailFieldsRef.current.length > 0)
      ? [...fields.filter((f)=>!(f as any).__detail), ...detailFieldsRef.current.filter((f)=>!fields.some((x)=>x.id===f.id))]
      : fields;
    return { rows, fields: effective, filenameBase: slug };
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

  const downloadLogs = useCallback(async (): Promise<string> => {
    try {
      let session = activeSessionRef.current;
      if (!session) {
        const sessions = await getAllSessions();
        session = sessions[0] ?? null;
      }
      if (!session) {
        const msg = i18nInstance.t('messages.noSessionLogs');
        setRunMessage((tr) => tr('messages.noSessionLogs'));
        return msg;
      }
      const logs = await getSessionLogs(session.id);
      const payload = {
        exportedAt: new Date().toISOString(),
        session: {
          id: session.id,
          name: session.config.name,
          status: session.status,
          phase: session.phase ?? 'list',
          startUrl: session.config.startUrl,
          currentUrl: session.currentUrl,
          totals: session.totals,
          config: session.config,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          startedAt: session.startedAt,
          finishedAt: session.finishedAt,
          lastError: session.lastError ?? null
        },
        logs
      };
      downloadBlob(
        `openscrape-${session.id}-logs.json`,
        new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' })
      );
      const msg = logs.length > 0
        ? i18nInstance.t('messages.downloadedLogs', { count: logs.length })
        : i18nInstance.t('messages.downloadedLogsEmpty');
      setRunMessage(logs.length > 0
        ? (tr) => tr('messages.downloadedLogs', { count: logs.length })
        : (tr) => tr('messages.downloadedLogsEmpty'));
      return msg;
    } catch (error) {
      const err = error instanceof Error ? error.message : String(error);
      console.error('[OpenScrape] downloadLogs failed', error);
      const msg = i18nInstance.t('messages.downloadLogsFailed', { error: err });
      setRunMessage((tr) => tr('messages.downloadLogsFailed', { error: err }));
      throw error instanceof Error ? error : new Error(err);
    }
  }, [setRunMessage]);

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
  const detailFieldDefs = (settings.scrapeMode === 'details' ? detailFields : (activeSession?.config.detail?.fields || [])).map((f)=>({...f}));
  const displayFields = detailFieldDefs.length > 0
    ? [...draftFields, ...detailFieldDefs.filter((f) => !draftFields.some((d) => d.id === f.id))]
    : draftFields;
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
    draftFields: displayFields,
    listDraftFields: draftFields,
    detailFields,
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
    isSamplingDetails,
    detailSamplingProgress,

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
    sampleDetailFields,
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
    downloadLogs
  };
}
