import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import notificationSoundUrl from '../../../assets/notification.mp3';
import { generateSmartSessionName } from '../../../core/session-name';
import {
  BLOCKED_MARKER_PREFIX,
  TAB_CLOSED_MARKER,
  canResumePausedSession,
  sessionMatchesPreview
} from '../../../core/session-state';
import type { DashboardOpenTabResponse } from '../../../shared/protocol';
import type { SiteAccessState } from '../../../shared/permissions';
import type {
  ConnectionStatus,
  ElementDna,
  ExtensionSettings,
  FieldDef,
  ScrapedRow,
  SelectionPreview,
  SessionConfig,
  SessionState,
  StoredRow,
  TargetTab
} from '../../../shared/types';
import { getAllSessions, getSessionRowsPage, putSession } from '../../../storage/db';
import {
  ensureSessionOpfsExports,
  rebuildSessionOpfsExports,
  type OpfsExportTracker
} from '../engine/exporters';
import { runLoadMore, runVirtualizedScroll } from '../engine/load-more-runner';
import type { EngineLogger } from '../engine/logging';
import {
  handleInterrupt,
  loadSessionSeenKeys,
  navigateTo,
  runApiReplay,
  runDetailPhase,
  runInfiniteScroll,
  runNextButton,
  runUrlRange,
  waitForReady,
  type CrawlRunnerContext
} from '../engine/runner';
import {
  RunInterruptedError,
  buildSession,
  formatBlockedReason,
  formatRuntimeError,
  getExportFormatOptions,
  getRowDetailUrl,
  isTabGoneError,
  nowIso,
  type AdvancedSettings,
  type RecoveryState
} from '../engine/types';
import i18nInstance from '../i18n';

interface UseSessionRunnerArgs {
  logger: EngineLogger;
  opfsTrackerRef: React.MutableRefObject<OpfsExportTracker>;
  activeTabRef: React.MutableRefObject<TargetTab | null>;
  activeSessionRef: React.MutableRefObject<SessionState | null>;
  currentPreviewRef: React.MutableRefObject<SelectionPreview | null>;
  draftFieldsRef: React.MutableRefObject<FieldDef[]>;
  detailFieldsRef: React.MutableRefObject<FieldDef[]>;
  settingsRef: React.MutableRefObject<AdvancedSettings>;
  extensionSettingsRef: React.MutableRefObject<ExtensionSettings>;
  siteAccessRef: React.MutableRefObject<SiteAccessState>;
  nextDnaRef: React.MutableRefObject<ElementDna | undefined>;
  selectedFrameIdRef: React.MutableRefObject<number>;
  pickedDetailTabUrlRef: React.MutableRefObject<string | null>;
  setActiveSession: React.Dispatch<React.SetStateAction<SessionState | null>>;
  setSessionRows: React.Dispatch<React.SetStateAction<ScrapedRow[]>>;
  setSessionRowEntries: React.Dispatch<React.SetStateAction<StoredRow[]>>;
  setCurrentPage: React.Dispatch<React.SetStateAction<number>>;
  setDraftFields: React.Dispatch<React.SetStateAction<FieldDef[]>>;
  setOriginalFields: React.Dispatch<React.SetStateAction<FieldDef[]>>;
  setDetailFields: React.Dispatch<React.SetStateAction<FieldDef[]>>;
  setSettings: React.Dispatch<React.SetStateAction<AdvancedSettings>>;
  setConn: (status: ConnectionStatus, labelRender?: (tr: TFunction) => string) => void;
  setRunMessage: (value: string | ((tr: TFunction) => string)) => void;
  updateTab: (tab: TargetTab | null) => void;
  ensurePreviewFromSession: (session: SessionState) => void;
  ensureOriginsOnGesture: (urls: Array<string | undefined | null>, baseUrl?: string) => Promise<boolean>;
  refreshActiveTab: (forceInspect?: boolean) => Promise<SelectionPreview | null>;
  refreshStorageSummary: () => Promise<void>;
}

export function useSessionRunner({
  logger,
  opfsTrackerRef,
  activeTabRef,
  activeSessionRef,
  currentPreviewRef,
  draftFieldsRef,
  detailFieldsRef,
  settingsRef,
  extensionSettingsRef,
  siteAccessRef,
  nextDnaRef,
  selectedFrameIdRef,
  pickedDetailTabUrlRef,
  setActiveSession,
  setSessionRows,
  setSessionRowEntries,
  setCurrentPage,
  setDraftFields,
  setOriginalFields,
  setDetailFields,
  setSettings,
  setConn,
  setRunMessage,
  updateTab,
  ensurePreviewFromSession,
  ensureOriginsOnGesture,
  refreshActiveTab,
  refreshStorageSummary
}: UseSessionRunnerArgs) {
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
  const [recovery, setRecovery] = useState<RecoveryState | null>(null);

  const sandboxTabIdRef = useRef<number | null>(null);
  const runTabIdRef = useRef<number | null>(null);
  const tabLostRef = useRef(false);
  const activeRunSessionIdRef = useRef<string | null>(null);
  const runLoopRef = useRef<Promise<void> | null>(null);
  const stopRequestedRef = useRef<boolean>(false);
  const pauseRequestedRef = useRef<boolean>(false);
  const seenFingerprintsRef = useRef<Set<string>>(new Set());
  const seenDedupeKeysRef = useRef<Set<string>>(new Set());
  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const notificationAudioRef = useRef<HTMLAudioElement | null>(null);
  const lastNotificationAtRef = useRef(0);

  const persistSession = useCallback(
    async (session: SessionState) => {
      session.updatedAt = nowIso();
      const snapshot: SessionState = { ...session, totals: { ...session.totals } };
      activeSessionRef.current = snapshot;
      setActiveSession(snapshot);
      await putSession(snapshot);
    },
    [activeSessionRef, setActiveSession]
  );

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
      void audio.play().catch(() => {});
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
    [activeSessionRef, ensurePreviewFromSession, playNotification, setActiveSession, setConn, setRunMessage]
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
    [activeSessionRef, ensurePreviewFromSession, playNotification, setActiveSession, setConn, setRunMessage]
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
      setSessionRowEntries,
      markPausedForTabClosed,
      markPausedForBlock,
      playNotification
    }),
    [
      extensionSettingsRef,
      logger,
      markPausedForBlock,
      markPausedForTabClosed,
      opfsTrackerRef,
      persistSession,
      playNotification,
      setRunMessage,
      setSessionRowEntries,
      setSessionRows,
      updateTab
    ]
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
      const matches = Boolean(preview && sessionMatchesPreview(session, preview));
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
          urlQueue: session.config.urlQueue,
          nextSelector: session.config.nextSelector ?? '',
          virtualScroll: Boolean(session.config.virtualScroll),
          preExtractActions: session.config.preExtractActions ?? [],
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
      const pageSize = extensionSettingsRef.current.gridPageSize ?? 500;
      const rows = await getSessionRowsPage(session.id, 1, pageSize);
      setCurrentPage(1);
      setSessionRowEntries(rows);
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
    [activeSessionRef, extensionSettingsRef, nextDnaRef, setActiveSession, setCurrentPage, setRunMessage, setSessionRowEntries, setSessionRows, setSettings, settingsRef]
  );

  useEffect(() => {
    const onRemoved = (tabId: number) => {
      if (sandboxTabIdRef.current === tabId) sandboxTabIdRef.current = null;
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
    return () => {
      browser.tabs.onRemoved.removeListener(onRemoved);
      if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
      if (sandboxTabIdRef.current !== null) {
        void browser.runtime.sendMessage({ type: 'DASHBOARD_CLOSE_TAB', tabId: sandboxTabIdRef.current });
        sandboxTabIdRef.current = null;
      }
    };
  }, [activeSessionRef, ensurePreviewFromSession, setActiveSession, setConn, setRunMessage]);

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
    const hasCustomQueue =
      mode === 'url-range' &&
      selectedMode !== 'single-page' &&
      cfg.urlQueue &&
      cfg.urlQueue.source !== 'range' &&
      cfg.urlQueue.urls.length > 0;
    const effectiveFrameId = preview.frameId ?? (selectedFrameIdRef.current > 0 ? selectedFrameIdRef.current : undefined);
    const effectivePageUrl =
      effectiveFrameId && effectiveFrameId > 0 && activeTabRef.current?.url
        ? activeTabRef.current.url
        : preview.pageUrl;
    const config: SessionConfig = {
      mode,
      name:
        cfg.sessionName.trim() ||
        generateSmartSessionName({
          url: effectivePageUrl,
          pageTitle: preview.pageTitle || activeTabRef.current?.title,
          scrapeMode: cfg.scrapeMode
        }),
      startUrl: effectivePageUrl,
      urlTemplate:
        mode === 'url-range'
          ? selectedMode === 'single-page'
            ? effectivePageUrl
            : cfg.urlTemplate.trim()
          : undefined,
      urlQueue: hasCustomQueue ? cfg.urlQueue : undefined,
      nextSelector: mode === 'next-button' || mode === 'load-more' ? cfg.nextSelector.trim() : undefined,
      nextDna: mode === 'next-button' || mode === 'load-more' ? nextDnaRef.current : undefined,
      frameId: effectiveFrameId,
      frameUrl: preview.frameUrl,
      virtualScroll: mode === 'infinite-scroll' ? Boolean(cfg.virtualScroll) : undefined,
      preExtractActions: cfg.preExtractActions && cfg.preExtractActions.length > 0 ? cfg.preExtractActions : undefined,
      itemSelector: preview.itemSelector,
      itemDna: preview.itemDna,
      fields: fields.map((f) => ({ ...f })),
      dedupeKeyFieldId: cfg.dedupeKeyFieldId || null,
      apiReplay: preview.apiReplay,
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
    if (mode === 'url-range' && !config.urlTemplate && !config.urlQueue?.urls.length) {
      setRunMessage((tr) => tr('messages.urlTemplateRequired'));
      return null;
    }
    if ((mode === 'next-button' || mode === 'load-more') && !config.nextSelector) {
      setRunMessage((tr) => tr('messages.nextSelectorRequired'));
      return null;
    }
    return config;
  }, [activeTabRef, currentPreviewRef, draftFieldsRef, nextDnaRef, selectedFrameIdRef, setRunMessage, settingsRef]);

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
          preview?.frameUrl,
          existingSession?.currentUrl,
          existingSession?.config.startUrl
        ];
        if (cfg.mode === 'url-range') {
          if (cfg.urlQueue?.source && cfg.urlQueue.source !== 'range') {
            for (const qUrl of cfg.urlQueue.urls.slice(0, 10)) urlsToAuthorize.push(qUrl);
          } else if (cfg.urlTemplate.trim()) {
            urlsToAuthorize.push(cfg.urlTemplate.trim().replace(/\{[^}]+\}/g, '1'));
          }
        }
        if (cfg.scrapeMode === 'details' && preview) {
          const detailUrlFieldId =
            cfg.detailUrlFieldId || draftFieldsRef.current.find((f) => f.kind === 'link')?.id || '';
          if (detailUrlFieldId) {
            for (const row of preview.rows) {
              urlsToAuthorize.push(
                getRowDetailUrl(row, detailUrlFieldId, preview.pageUrl, draftFieldsRef.current)
              );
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
        setCurrentPage(1);
        setSessionRowEntries([]);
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
            if (session.config.apiReplay) {
              await runApiReplay(runnerContext, session, runTabId);
            } else if (session.config.mode === 'url-range') {
              await runUrlRange(runnerContext, session, runTabId, initialRunUrl, useSandbox);
            } else if (session.config.mode === 'next-button') {
              await runNextButton(runnerContext, session, runTabId, useSandbox);
            } else if (session.config.mode === 'load-more') {
              await runLoadMore(runnerContext, session, runTabId, useSandbox);
            } else if (session.config.virtualScroll) {
              await runVirtualizedScroll(runnerContext, session, runTabId, useSandbox);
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
          const pageSize = extensionSettingsRef.current.gridPageSize ?? 500;
          const stored = await getSessionRowsPage(session.id, 1, pageSize);
          setCurrentPage(1);
          setSessionRowEntries(stored);
          setSessionRows(stored.map((r) => r.data));
          await refreshStorageSummary();
        }
      })();

      runLoopRef.current = loop;
      await loop;
    },
    [
      activeSessionRef,
      activeTabRef,
      currentPreviewRef,
      detailFieldsRef,
      draftFieldsRef,
      ensureOriginsOnGesture,
      ensurePreviewFromSession,
      extensionSettingsRef,
      getConfigFromUi,
      logger,
      markPausedForTabClosed,
      opfsTrackerRef,
      persistSession,
      pickedDetailTabUrlRef,
      playNotification,
      refreshActiveTab,
      refreshStorageSummary,
      runnerContext,
      setConn,
      setDetailFields,
      setDraftFields,
      setOriginalFields,
      setRunMessage,
      setCurrentPage,
      setSessionRowEntries,
      setSessionRows,
      setSettings,
      settingsRef,
      siteAccessRef
    ]
  );

  const pauseRun = useCallback(() => {
    if (!activeSessionRef.current || activeSessionRef.current.status !== 'running') {
      setRunMessage((tr) => tr('messages.noRunningPause'));
      return;
    }
    pauseRequestedRef.current = true;
    setRunMessage((tr) => tr('messages.pausingAfterPage'));
  }, [activeSessionRef, setRunMessage]);

  const stopRun = useCallback(() => {
    if (!activeSessionRef.current || activeSessionRef.current.status !== 'running') {
      setRunMessage((tr) => tr('messages.noRunningStop'));
      return;
    }
    stopRequestedRef.current = true;
    setRunMessage((tr) => tr('messages.stoppingAfterPage'));
  }, [activeSessionRef, setRunMessage]);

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
  }, [
    activeSessionRef,
    activeTabRef,
    ensureOriginsOnGesture,
    extensionSettingsRef,
    isRunning,
    recovery?.reason,
    recovery?.resumeUrl,
    refreshActiveTab,
    setConn,
    setRunMessage,
    startOrResumeRun,
    updateTab
  ]);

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
  }, [activeSessionRef, activeTabRef, isRunning, refreshActiveTab, setActiveSession, setRunMessage, startOrResumeRun]);

  return {
    isRunning,
    elapsedSeconds,
    recovery,
    setRecovery,
    runLoopRef,
    activeRunSessionIdRef,
    runnerContext,
    restorePausedSessionIfMatching,
    startOrResumeRun,
    pauseRun,
    stopRun,
    reopenAndResume,
    resumeOnCurrentTab
  };
}
