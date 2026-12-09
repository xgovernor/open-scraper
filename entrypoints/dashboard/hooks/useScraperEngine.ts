import { useCallback, useEffect, useRef, useState } from 'react';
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

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, seconds);
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  return `${mins}m ${s % 60}s`;
}

export function useScraperEngine() {
  const [activeTab, setActiveTab] = useState<TargetTab | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('idle');
  const [connectionLabel, setConnectionLabel] = useState<string>('Idle');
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
  const [runMessage, setRunMessage] = useState<string>('Inspecting active page...');
  const [draftStatus, setDraftStatus] = useState<string>('');
  const [settings, setSettings] = useState<AdvancedSettings>(DEFAULT_SETTINGS);
  const [extensionSettings, setExtensionSettings] = useState<ExtensionSettings>(DEFAULT_EXTENSION_SETTINGS);
  const [incognitoAllowed, setIncognitoAllowed] = useState<boolean>(false);
  const [storageSummary, setStorageSummary] = useState<{ sessions: number; rows: number }>({ sessions: 0, rows: 0 });

  const activeTabRef = useRef<TargetTab | null>(null);
  const sandboxTabIdRef = useRef<number | null>(null);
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

  const openExtensionSettings = useCallback(async () => {
    await browser.runtime.sendMessage({ type: 'DASHBOARD_OPEN_EXTENSION_SETTINGS' });
  }, []);

  const updateExtensionSettings = useCallback((patch: Partial<ExtensionSettings>) => {
    setExtensionSettings((prev) => {
      const next: ExtensionSettings = { ...prev, ...patch };
      extensionSettingsRef.current = next;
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
  }, []);

  const resetExtensionSettings = useCallback(() => {
    const next = { ...DEFAULT_EXTENSION_SETTINGS };
    extensionSettingsRef.current = next;
    setExtensionSettings(next);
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
  }, []);

  const clearHistory = useCallback(async () => {
    if (runLoopRef.current) return;
    await clearAllData();
    activeSessionRef.current = null;
    setActiveSession(null);
    setSessionRows([]);
    await refreshStorageSummary();
    setRunMessage('Scrape history cleared.');
  }, [refreshStorageSummary]);

  const setConn = useCallback((status: ConnectionStatus, label?: string) => {
    setConnectionStatus(status);
    setConnectionLabel(label ?? status.charAt(0).toUpperCase() + status.slice(1));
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
      document.title = `OpenScrape — ${tab.title || tab.url}`;
      setSettings((prev) => {
        if (prev.urlTemplate.trim()) return prev;
        const next = { ...prev, urlTemplate: tab.url };
        settingsRef.current = next;
        return next;
      });
    } else {
      document.title = 'OpenScrape';
    }
  }, []);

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
    setConn('connecting', 'Inspecting');
    setRunMessage('Inspecting page for tables and lists...');
    const res = (await browser.runtime.sendMessage({
      type: 'DASHBOARD_AUTO_INSPECT',
      tabId: tab.id,
      maxRows: ext.maxPreviewRows,
      highlight: ext.highlightOnInspect,
      detectNext: ext.autoDetectNext
    })) as DashboardAutoInspectResponse;

    if (!res.ok) {
      setConn('error', 'Disconnected');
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
      setConn('connected', 'Ready');
      const first = candidates[0];
      applyPreview(first);
      setRunMessage(
        `Found ${plural(first.itemCount, 'item')} (${plural(first.fields.length, 'column')}). Ready to scrape or export.`
      );
      return first;
    }

    setConn('connected', 'Connected');
    setCurrentPreview(null);
    setDraftFields([]);
    setRunMessage('No table detected. Click Pick element to select items manually.');
    return null;
  }, [applyPreview, setConn]);

  const refreshActiveTab = useCallback(async (forceInspect = false): Promise<SelectionPreview | null> => {
    if (runLoopRef.current) return currentPreviewRef.current;
    setConn('connecting', 'Checking tab');
    const response = (await browser.runtime.sendMessage({
      type: 'DASHBOARD_GET_ACTIVE_TAB'
    })) as DashboardGetActiveTabResponse;

    if (!response.ok) {
      setConn('error', 'Error');
      updateTab(null);
      setRunMessage(`Failed to detect active tab: ${response.error}`);
      return null;
    }

    updateTab(response.value.tab);
    if (!response.value.tab) {
      setConn('idle', 'No tab');
      setDetectedCandidates([]);
      setCurrentPreview(null);
      setDraftFields([]);
      setRunMessage('Open an HTTP or HTTPS tab to begin.');
      return null;
    }

    if (!forceInspect && !extensionSettingsRef.current.autoInspectOnOpen) {
      setConn('connected', 'Ready');
      setRunMessage('Auto-inspect is off in Settings. Click Pick element to select items.');
      return null;
    }

    return await autoInspectTab(response.value.tab);
  }, [autoInspectTab, setConn, updateTab]);

  const restorePausedSessionIfMatching = useCallback(async (preview: SelectionPreview | null) => {
    const sessions = await getAllSessions();
    if (sessions.length === 0) return;
    const session = sessions[0];
    if (session.status === 'running') {
      session.status = 'paused';
      session.lastError = session.lastError || 'Run interrupted. Ready to resume.';
      await putSession(session);
    }
    if (session.status !== 'paused') return;
    if (preview && sessionMatchesCurrent(session, preview)) {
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
      setRunMessage(`Paused run found (${plural(session.totals.rowsSaved, 'row')}). Click Resume to continue.`);
    }
  }, [sessionMatchesCurrent]);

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
    setRunMessage(
      `Switched to table ${nextIdx + 1} of ${detectedCandidates.length} (${plural(candidate.itemCount, 'item')}).`
    );
    await browser.runtime.sendMessage({
      type: 'DASHBOARD_HIGHLIGHT_SELECTOR',
      tabId: activeTabRef.current.id,
      itemSelector: candidate.itemSelector
    });
  }, [applyPreview, candidateIndex, detectedCandidates]);

  const startPicker = useCallback(async () => {
    if (runLoopRef.current) return;
    if (!activeTabRef.current) await refreshActiveTab();
    const tab = activeTabRef.current;
    if (!tab) return;
    setConn('connecting', 'Picking');
    setRunMessage('Click any repeating item on the page (Esc to cancel).');
    const response = (await browser.runtime.sendMessage({
      type: 'DASHBOARD_START_PICKER',
      tabId: tab.id
    })) as DashboardStartPickerResponse;
    if (!response.ok) {
      setConn('connected', 'Ready');
      setRunMessage(response.error);
      return;
    }
    setConn('connected', 'Selected');
    if (activeSessionRef.current && activeSessionRef.current.status !== 'running') {
      activeSessionRef.current = null;
      setActiveSession(null);
      setSessionRows([]);
    }
    setDetectedCandidates([response.value.preview]);
    setCandidateIndex(0);
    applyPreview(response.value.preview);
    setRunMessage(`Selected ${plural(response.value.preview.itemCount, 'matching item')}.`);
  }, [applyPreview, refreshActiveTab, setConn]);

  const pickNextButton = useCallback(async () => {
    if (runLoopRef.current) return;
    if (!activeTabRef.current) await refreshActiveTab();
    const tab = activeTabRef.current;
    if (!tab) return;
    setConn('connecting', 'Locate Next');
    setRunMessage('Click the "Next" button or link on the page (Esc to cancel).');
    const response = (await browser.runtime.sendMessage({
      type: 'DASHBOARD_PICK_NEXT',
      tabId: tab.id
    })) as DashboardPickNextResponse;
    if (!response.ok) {
      setConn('connected', 'Ready');
      setRunMessage(response.error);
      return;
    }
    setConn('connected', 'Ready');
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
    setRunMessage('Next button selected. Click Start scraping to paginate.');
  }, [refreshActiveTab, setConn]);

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
        setRunMessage('Keep at least one column.');
        return prev;
      }
      const next = prev.filter((f) => f.id !== fieldId);
      draftFieldsRef.current = next;
      syncFieldsToSession(next);
      return next;
    });
    setColumnsRevision((r) => r + 1);
  }, [syncFieldsToSession]);

  const addField = useCallback(() => {
    if (!currentPreviewRef.current) {
      setRunMessage('Select or inspect a table before adding columns.');
      return;
    }
    setDraftFields((prev) => {
      const next: FieldDef[] = [
        ...prev,
        { id: uid(), name: `Column ${prev.length + 1}`, kind: 'text', selector: ':scope' }
      ];
      draftFieldsRef.current = next;
      syncFieldsToSession(next);
      return next;
    });
    setColumnsRevision((r) => r + 1);
  }, [syncFieldsToSession]);

  const resetColumns = useCallback(() => {
    if (originalFields.length === 0) return;
    const restored = originalFields.map((f) => ({ ...f }));
    draftFieldsRef.current = restored;
    setDraftFields(restored);
    syncFieldsToSession(restored);
    setColumnsRevision((r) => r + 1);
    setRunMessage('Columns reset to detected defaults.');
  }, [originalFields, syncFieldsToSession]);

  const refreshPreview = useCallback(async () => {
    const tab = activeTabRef.current;
    const preview = currentPreviewRef.current;
    if (!tab || !preview) {
      setRunMessage('Inspect or select a table first.');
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
      setRunMessage(`Preview refresh failed: ${response.error}`);
      return;
    }
    currentPreviewRef.current = response.value.preview;
    setCurrentPreview(response.value.preview);
    setRunMessage(`Preview refreshed (${plural(response.value.preview.itemCount, 'item')} on page).`);
  }, []);

  const saveDraft = useCallback(async () => {
    const preview = currentPreviewRef.current;
    if (!preview) {
      setDraftStatus('Select a table first.');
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
      setDraftStatus(`Save failed: ${response.error}`);
      return;
    }
    setDraftStatus(`Saved at ${new Date().toLocaleTimeString()}`);
  }, []);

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
      const res = (await browser.runtime.sendMessage({ type: 'DASHBOARD_PING_TAB', tabId })) as DashboardPingTabResponse;
      if (res.ok) return;
      await sleep(400);
    }
    throw new Error('Timed out waiting for page to load');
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

  const shouldStop = (): string | null => {
    if (stopRequestedRef.current) return 'stopped by user';
    if (pauseRequestedRef.current) return 'paused by user';
    return null;
  };

  const extractWithRetry = async (
    session: SessionState,
    tabId: number
  ): Promise<Extract<DashboardExtractPageResponse, { ok: true }>['value']> => {
    let attempt = 0;
    while (true) {
      try {
        await waitForReady(tabId, session.config.config.timeoutMs);
        const res = await extractCurrentPage(tabId, session.config.itemSelector, session.config.fields, session.config.itemDna);
        if (!res.ok) throw new Error(res.error);
        return res.value;
      } catch (error) {
        attempt++;
        const msg = error instanceof Error ? error.message : String(error);
        session.lastError = `Attempt ${attempt}/${session.config.config.maxRetries + 1} failed: ${msg}`;
        await persistSession(session);
        if (attempt > session.config.config.maxRetries) throw error;
        await sleep(session.config.config.delayMs + attempt * 500);
      }
    }
  };

  const runUrlRange = async (session: SessionState, tabId: number, initialTabUrl?: string, isSandbox = false) => {
    const urls = expandUrlTemplate(session.config.urlTemplate || session.config.startUrl);
    const startIndex = Math.max(0, session.currentPageIndex);
    for (let i = startIndex; i < urls.length; i++) {
      const interrupt = shouldStop();
      if (interrupt) {
        session.status = pauseRequestedRef.current ? 'paused' : 'stopped';
        session.lastError = interrupt;
        await persistSession(session);
        setRunMessage(pauseRequestedRef.current ? 'Run paused.' : 'Run stopped.');
        return;
      }
      if (session.totals.pagesVisited >= session.config.config.maxPages) {
        session.status = 'done';
        session.finishedAt = nowIso();
        await persistSession(session);
        setRunMessage('Finished.');
        return;
      }
      const url = urls[i];
      setRunMessage(urls.length === 1 ? `Extracting ${url}` : `Page ${i + 1}/${urls.length}: ${url}`);
      let attempt = 0;
      let success = false;
      while (attempt <= session.config.config.maxRetries && !success) {
        try {
          if (!(i === 0 && initialTabUrl === url)) {
            await navigateTo(tabId, url, !isSandbox);
          }
          await waitForReady(tabId, session.config.config.timeoutMs);
          const extractionRes = await extractCurrentPage(
            tabId,
            session.config.itemSelector,
            session.config.fields,
            session.config.itemDna
          );
          if (!extractionRes.ok) throw new Error(extractionRes.error);
          if (extensionSettingsRef.current.stopOnBlock && extractionRes.value.blocked) {
            session.status = 'error';
            session.lastError = `Blocked: ${extractionRes.value.blocked} (${url})`;
            await checkpoint(session, i, url);
            setRunMessage(session.lastError);
            return;
          }
          await processExtraction(session, i + 1, extractionRes.value.extraction.url, extractionRes.value.extraction.rows);
          session.totals.pagesVisited++;
          await checkpoint(session, i + 1, extractionRes.value.extraction.url);
          success = true;
        } catch (error) {
          attempt++;
          const msg = error instanceof Error ? error.message : String(error);
          session.lastError = `Attempt ${attempt}/${session.config.config.maxRetries + 1} failed: ${msg}`;
          await persistSession(session);
          if (attempt > session.config.config.maxRetries) {
            session.status = 'error';
            await persistSession(session);
            setRunMessage(session.lastError);
            return;
          }
          await sleep(session.config.config.delayMs + attempt * 500);
        }
      }
      if (i + 1 < urls.length && session.totals.pagesVisited < session.config.config.maxPages) {
        const jitter = session.config.config.jitterMs ? Math.floor(Math.random() * session.config.config.jitterMs) : 0;
        await sleep(session.config.config.delayMs + jitter);
      }
    }
    session.status = 'done';
    session.finishedAt = nowIso();
    session.lastError = undefined;
    await persistSession(session);
    setRunMessage(`Finished: ${plural(session.totals.rowsSaved, 'row')} saved.`);
  };

  const runNextButton = async (session: SessionState, tabId: number, isSandbox = false) => {
    const nextSelector = session.config.nextSelector;
    if (!nextSelector) throw new Error('Missing "Next" button selector');
    let pageIndex = session.currentPageIndex || 0;
    let lastPageSig: string | null = null;
    let repeatCount = 0;

    while (session.totals.pagesVisited < session.config.config.maxPages) {
      const interrupt = shouldStop();
      if (interrupt) {
        session.status = pauseRequestedRef.current ? 'paused' : 'stopped';
        session.lastError = interrupt;
        await persistSession(session);
        setRunMessage(pauseRequestedRef.current ? 'Run paused.' : 'Run stopped.');
        return;
      }
      setRunMessage(`Scraping page ${pageIndex + 1}...`);
      const extracted = await extractWithRetry(session, tabId);
      if (extensionSettingsRef.current.stopOnBlock && extracted.blocked) {
        session.status = 'error';
        session.lastError = `Blocked: ${extracted.blocked}`;
        await checkpoint(session, pageIndex, extracted.extraction.url);
        setRunMessage(session.lastError);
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
          setRunMessage(
            `Finished: ${plural(session.totals.rowsSaved, 'row')} across ${plural(session.totals.pagesVisited, 'page')}.`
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
        session.status = pauseRequestedRef.current ? 'paused' : 'stopped';
        session.lastError = interruptBeforeNext;
        await persistSession(session);
        setRunMessage(pauseRequestedRef.current ? 'Run paused.' : 'Run stopped.');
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
      if (!nextRes.ok) throw new Error(nextRes.error);
      if (extensionSettingsRef.current.stopOnBlock && nextRes.value.blocked) {
        session.status = 'error';
        session.lastError = `Blocked: ${nextRes.value.blocked}`;
        await persistSession(session);
        setRunMessage(session.lastError);
        return;
      }
      if (!nextRes.value.changed) {
        session.status = 'done';
        session.finishedAt = nowIso();
        await persistSession(session);
        setRunMessage(
          `Finished: ${plural(session.totals.rowsSaved, 'row')} across ${plural(session.totals.pagesVisited, 'page')}.`
        );
        return;
      }
      pageIndex++;
      const jitter = session.config.config.jitterMs ? Math.floor(Math.random() * session.config.config.jitterMs) : 0;
      await sleep(session.config.config.delayMs + jitter);
    }
    session.status = 'done';
    session.finishedAt = nowIso();
    await persistSession(session);
    setRunMessage('Reached maximum page limit.');
  };

  const runInfiniteScroll = async (session: SessionState, tabId: number) => {
    let pageIndex = session.currentPageIndex || 0;
    let stagnantRounds = 0;
    while (session.totals.pagesVisited < session.config.config.maxPages) {
      const interrupt = shouldStop();
      if (interrupt) {
        session.status = pauseRequestedRef.current ? 'paused' : 'stopped';
        session.lastError = interrupt;
        await persistSession(session);
        setRunMessage(pauseRequestedRef.current ? 'Run paused.' : 'Run stopped.');
        return;
      }
      setRunMessage(`Scrolling to load batch ${pageIndex + 1}...`);
      const extracted = await extractWithRetry(session, tabId);
      if (extensionSettingsRef.current.stopOnBlock && extracted.blocked) {
        session.status = 'error';
        session.lastError = `Blocked: ${extracted.blocked}`;
        await checkpoint(session, pageIndex, extracted.extraction.url);
        setRunMessage(session.lastError);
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
        setRunMessage(`Finished: ${plural(session.totals.rowsSaved, 'row')} saved.`);
        return;
      }

      const nextRes = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_SCROLL_NEXT',
        tabId,
        itemSelector: session.config.itemSelector,
        itemDna: session.config.itemDna,
        timeoutMs: session.config.config.timeoutMs
      })) as DashboardNextResponse;
      if (!nextRes.ok) throw new Error(nextRes.error);
      if (extensionSettingsRef.current.stopOnBlock && nextRes.value.blocked) {
        session.status = 'error';
        session.lastError = `Blocked: ${nextRes.value.blocked}`;
        await persistSession(session);
        setRunMessage(session.lastError);
        return;
      }
      if (!nextRes.value.changed) stagnantRounds++;
      pageIndex++;
      const jitter = session.config.config.jitterMs ? Math.floor(Math.random() * session.config.config.jitterMs) : 0;
      await sleep(session.config.config.delayMs + jitter);
    }
    session.status = 'done';
    session.finishedAt = nowIso();
    await persistSession(session);
    setRunMessage('Reached maximum scroll limit.');
  };

  const getConfigFromUi = (): SessionConfig | null => {
    const preview = currentPreviewRef.current;
    const fields = draftFieldsRef.current;
    if (!preview || fields.length === 0) {
      setRunMessage('No items selected. Click Pick element first.');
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
      setRunMessage('Enter a URL template for URL range mode.');
      return null;
    }
    if (mode === 'next-button' && !config.nextSelector) {
      setRunMessage('Click Locate "Next" or enter a selector in Advanced options.');
      return null;
    }
    return config;
  };

  const startOrResumeRun = useCallback(async () => {
    if (runLoopRef.current) {
      setRunMessage('A run is already in progress.');
      return;
    }
    if (!activeTabRef.current) await refreshActiveTab();
    const tab = activeTabRef.current;
    if (!tab) {
      setRunMessage('Open an HTTP or HTTPS tab first.');
      return;
    }

    pauseRequestedRef.current = false;
    stopRequestedRef.current = false;

    let session = activeSessionRef.current;
    if (session && session.status === 'paused' && sessionMatchesCurrent(session, currentPreviewRef.current)) {
      session.config.fields = draftFieldsRef.current.map((f) => ({ ...f }));
      await ensureExportFiles(session);
      await loadSeenKeys(session.id);
    } else {
      const config = getConfigFromUi();
      if (!config) return;
      session = buildSession(config);
      setSessionRows([]);
      await ensureExportFiles(session);
      await loadSeenKeys(session.id);
    }

    let runTabId = tab.id;
    let initialRunUrl = tab.url;
    const useSandbox = extensionSettingsRef.current.sandboxIncognito && !tab.incognito;

    if (useSandbox) {
      if (sandboxTabIdRef.current !== null) {
        runTabId = sandboxTabIdRef.current;
      } else {
        setConn('connecting', 'Starting incognito');
        setRunMessage('Opening incognito scraping window...');
        const sandboxUrl = session.currentUrl || session.config.startUrl;
        const sandboxRes = (await browser.runtime.sendMessage({
          type: 'DASHBOARD_OPEN_SANDBOX_TAB',
          url: sandboxUrl
        })) as DashboardOpenTabResponse;
        if (!sandboxRes.ok) {
          setConn('error', 'Incognito disabled');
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
    await persistSession(session);
    setRunMessage(useSandbox ? 'Scraping in incognito window...' : 'Scraping started...');
    setConn('connecting', useSandbox ? 'Incognito' : 'Scraping');

    setIsRunning(true);
    setElapsedSeconds(0);
    const startedAtMs = Date.now();
    if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
    elapsedTimerRef.current = setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAtMs) / 1000));
    }, 1000);

    const loop = (async () => {
      try {
        if (session.config.mode === 'url-range') await runUrlRange(session, runTabId, initialRunUrl, useSandbox);
        else if (session.config.mode === 'next-button') await runNextButton(session, runTabId, useSandbox);
        else await runInfiniteScroll(session, runTabId);
      } catch (error) {
        session.status = 'error';
        session.lastError = error instanceof Error ? error.message : String(error);
        await persistSession(session);
        setRunMessage(`Run failed: ${session.lastError}`);
        setConn('error', 'Error');
      } finally {
        if (elapsedTimerRef.current) {
          clearInterval(elapsedTimerRef.current);
          elapsedTimerRef.current = undefined;
        }
        if (useSandbox && sandboxTabIdRef.current !== null && session.status !== 'paused') {
          await browser.runtime.sendMessage({ type: 'DASHBOARD_CLOSE_TAB', tabId: sandboxTabIdRef.current });
          sandboxTabIdRef.current = null;
        }
        runLoopRef.current = null;
        setIsRunning(false);
        if (session.status !== 'error') setConn('connected', 'Ready');
        const stored = await getSessionRows(session.id, 500);
        setSessionRows(stored.map((r) => r.data));
        await refreshStorageSummary();
      }
    })();

    runLoopRef.current = loop;
    await loop;
  }, [persistSession, refreshActiveTab, sessionMatchesCurrent, setConn]);

  const pauseRun = useCallback(() => {
    if (!activeSessionRef.current || activeSessionRef.current.status !== 'running') {
      setRunMessage('No running session to pause.');
      return;
    }
    pauseRequestedRef.current = true;
    setRunMessage('Pausing after current page...');
  }, []);

  const stopRun = useCallback(() => {
    if (!activeSessionRef.current || activeSessionRef.current.status !== 'running') {
      setRunMessage('No running session to stop.');
      return;
    }
    stopRequestedRef.current = true;
    setRunMessage('Stopping after current page...');
  }, []);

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
      setRunMessage('No data to export. Inspect or select a table first.');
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
  }, [sessionMatchesCurrent]);

  const exportCsv = useCallback(async () => {
    const payload = await getExportPayload();
    if (!payload) return;
    const opts = getExportOptions();
    downloadBlob(
      `${payload.filenameBase}.csv`,
      new Blob([rowsToCsv(payload.rows, payload.fields, true, opts)], { type: 'text/csv;charset=utf-8' })
    );
    setRunMessage(`Exported CSV (${plural(payload.rows.length, 'row')}).`);
  }, [getExportPayload]);

  const exportJsonl = useCallback(async () => {
    const payload = await getExportPayload();
    if (!payload) return;
    const opts = getExportOptions();
    downloadBlob(
      `${payload.filenameBase}.jsonl`,
      new Blob([rowsToJsonl(payload.rows, payload.fields, opts)], { type: 'application/x-ndjson;charset=utf-8' })
    );
    setRunMessage(`Exported JSONL (${plural(payload.rows.length, 'row')}).`);
  }, [getExportPayload]);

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
    setRunMessage(`Exported Excel (.xls) (${plural(rows.length, 'row')}).`);
  }, [getExportPayload]);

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
    setRunMessage(`Copied ${plural(rows.length, 'row')} to clipboard.`);
  }, [getExportPayload]);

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
    connectionLabel,
    detectedCandidates,
    candidateIndex,
    currentPreview,
    draftFields,
    columnsRevision,
    activeSession,
    displayRows,
    totalCount,
    showingCollected,
    isRunning,
    isPaused,
    elapsedSeconds,
    runMessage,
    draftStatus,
    settings,
    updateSettings,
    extensionSettings,
    incognitoAllowed,
    refreshIncognitoAccess,
    openExtensionSettings,
    updateExtensionSettings,
    resetExtensionSettings,
    storageSummary,
    refreshStorageSummary,
    clearHistory,
    tryAnotherTable,
    startPicker,
    pickNextButton,
    startOrResumeRun,
    pauseRun,
    stopRun,
    renameField,
    updateField,
    removeField,
    addField,
    resetColumns,
    refreshPreview,
    saveDraft,
    exportCsv,
    exportXlsx,
    exportJsonl,
    copyAll
  };
}
