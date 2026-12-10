import type { TFunction } from 'i18next';
import { rowDedupeKey, rowFingerprint } from '../../../core/dedupe';
import { mergeDetailSamplesWithPreview, type DetailSamplePage } from '../../../core/detail';
import {
  AdaptiveSpaTracker,
  evaluateFastDetailHtml,
  evaluateFastListHtml,
  evaluateFastSuggestHtml,
  fetchHtmlPage,
  runBoundedPool
} from '../../../core/fast-fetch';
import { sleep } from '../../../core/scroll';
import { BLOCKED_MARKER_PREFIX } from '../../../core/session-state';
import { expandUrlTemplate } from '../../../core/url-range';
import type {
  DashboardExtractPageResponse,
  DashboardNavigateTabResponse,
  DashboardNextResponse,
  DashboardOpenTabResponse,
  DashboardPingTabResponse
} from '../../../shared/protocol';
import type {
  ContainerDna,
  ExtensionSettings,
  FieldDef,
  ScrapedRow,
  SelectionPreview,
  SessionState,
  StoredRow,
  TargetTab
} from '../../../shared/types';
import {
  addRows,
  getAllSessionRows,
  getSessionRows,
  iterateSessionRowsSync,
  putRows
} from '../../../storage/db';
import {
  appendRowsToSessionOpfs,
  rebuildSessionOpfsExports,
  type OpfsExportTracker
} from './exporters';
import type { EngineLogger } from './logging';
import {
  RunInterruptedError,
  ensureTotals,
  formatBlockedReason,
  formatRuntimeError,
  getExportFormatOptions,
  getRowDetailUrl,
  isTabGoneError,
  nowIso,
  type AdvancedSettings,
  type DetailSamplingProgress,
  type MessageSetter
} from './types';

export interface CrawlRunnerContext {
  logger: EngineLogger;
  opfsTracker: OpfsExportTracker;
  getExtensionSettings: () => ExtensionSettings;
  getActiveRunSessionId: () => string | null;
  isTabLost: () => boolean;
  setTabLost: (lost: boolean) => void;
  isStopRequested: () => boolean;
  isPauseRequested: () => boolean;
  seenFingerprints: Set<string>;
  seenDedupeKeys: Set<string>;
  translate: () => TFunction;
  setRunMessage: MessageSetter;
  updateTab: (tab: TargetTab | null) => void;
  persistSession: (session: SessionState) => Promise<void>;
  setSessionRows: (rows: ScrapedRow[]) => void;
  markPausedForTabClosed: (session: SessionState, error?: unknown) => Promise<void>;
  markPausedForBlock: (
    session: SessionState,
    blockedReason: string,
    pageUrl: string,
    runTabId: number,
    useSandbox: boolean
  ) => Promise<void>;
  playNotification: () => void;
}

export function getInterruptReason(ctx: CrawlRunnerContext): 'stop' | 'pause' | 'tab-lost' | null {
  if (ctx.isTabLost()) return 'tab-lost';
  if (ctx.isStopRequested()) return 'stop';
  if (ctx.isPauseRequested()) return 'pause';
  return null;
}

export async function interruptibleSleep(ctx: CrawlRunnerContext, ms: number): Promise<void> {
  const end = Date.now() + Math.max(0, ms);
  while (Date.now() < end) {
    if (getInterruptReason(ctx)) return;
    await sleep(Math.min(250, end - Date.now()));
  }
}

export async function handleInterrupt(
  ctx: CrawlRunnerContext,
  session: SessionState,
  interrupt: 'stop' | 'pause' | 'tab-lost'
): Promise<void> {
  if (interrupt === 'tab-lost') {
    await ctx.markPausedForTabClosed(session);
    return;
  }
  const paused = interrupt === 'pause';
  session.status = paused ? 'paused' : 'stopped';
  session.lastError = ctx.translate()(paused ? 'messages.pausedByUser' : 'messages.stoppedByUser');
  await ctx.persistSession(session);
  ctx.setRunMessage((tr) => tr(paused ? 'messages.runPaused' : 'messages.runStopped'));
  ctx.playNotification();
}

export async function loadSessionSeenKeys(
  sessionId: string,
  seenFingerprints: Set<string>,
  seenDedupeKeys: Set<string>
): Promise<void> {
  seenFingerprints.clear();
  seenDedupeKeys.clear();
  await iterateSessionRowsSync(sessionId, (batch) => {
    for (const row of batch) {
      seenFingerprints.add(row.fingerprint);
      if (row.dedupeKey) seenDedupeKeys.add(row.dedupeKey);
    }
  });
}

async function setTabAssetBlockingSafe(tabId: number, enabled: boolean): Promise<void> {
  try {
    await browser.runtime.sendMessage({
      type: 'DASHBOARD_SET_ASSET_BLOCKING',
      tabId,
      enabled
    });
  } catch {
    // ignore if unavailable
  }
}

/**
 * Manages the primary scraping tab plus lazily spawned background worker tabs
 * when concurrency > 1 requires full browser rendering (e.g. SPAs). Ensures
 * every tab gets per-tab DNR heavy-asset blocking and deterministic cleanup.
 */
class WorkerTabPool {
  private readonly extraTabs = new Map<number, number>();
  private readonly pendingCreates = new Map<number, Promise<number>>();
  private primaryBlockingEnabled = false;

  constructor(
    private readonly primaryTabId: number,
    private readonly blockAssets: boolean,
    private readonly isSandbox: boolean
  ) {}

  async acquire(slot: number, initialUrl: string): Promise<{ tabId: number; justNavigated: boolean }> {
    if (slot === 0) {
      if (this.blockAssets && !this.primaryBlockingEnabled) {
        await setTabAssetBlockingSafe(this.primaryTabId, true);
        this.primaryBlockingEnabled = true;
      }
      return { tabId: this.primaryTabId, justNavigated: false };
    }

    const existing = this.extraTabs.get(slot);
    if (typeof existing === 'number') {
      return { tabId: existing, justNavigated: false };
    }

    let pending = this.pendingCreates.get(slot);
    if (!pending) {
      pending = (async () => {
        const res = (await browser.runtime.sendMessage(
          this.isSandbox
            ? {
                type: 'DASHBOARD_OPEN_SANDBOX_TAB',
                url: initialUrl,
                waitUntil: 'domcontentloaded',
                blockAssets: this.blockAssets
              }
            : {
                type: 'DASHBOARD_OPEN_TAB',
                url: initialUrl,
                active: false,
                waitUntil: 'domcontentloaded',
                blockAssets: this.blockAssets
              }
        )) as DashboardOpenTabResponse;
        if (!res.ok) throw new Error(res.error);
        const createdId = res.value.tab.id;
        this.extraTabs.set(slot, createdId);
        return createdId;
      })();
      this.pendingCreates.set(slot, pending);
    }
    try {
      const tabId = await pending;
      return { tabId, justNavigated: true };
    } finally {
      this.pendingCreates.delete(slot);
    }
  }

  async cleanup(): Promise<void> {
    if (this.primaryBlockingEnabled) {
      await setTabAssetBlockingSafe(this.primaryTabId, false);
      this.primaryBlockingEnabled = false;
    }
    const closes = Array.from(this.extraTabs.values()).map((id) =>
      browser.runtime.sendMessage({ type: 'DASHBOARD_CLOSE_TAB', tabId: id }).catch(() => {})
    );
    this.extraTabs.clear();
    await Promise.all(closes);
  }
}

export async function extractCurrentPage(
  ctx: CrawlRunnerContext,
  tabId: number,
  itemSelector: string,
  fields: FieldDef[],
  itemDna?: ContainerDna,
  logCtx?: { sessionId: string; label: string },
  opts?: { waitForItems?: boolean; waitTimeoutMs?: number }
): Promise<DashboardExtractPageResponse> {
  const activeRunId = ctx.getActiveRunSessionId();
  const effectiveLogCtx = logCtx ?? (activeRunId ? { sessionId: activeRunId, label: 'extract page' } : undefined);
  const started = Date.now();
  if (effectiveLogCtx) {
    await ctx.logger.logScrapeEvent(effectiveLogCtx.sessionId, 'info', 'extract.request', effectiveLogCtx.label, {
      tabId,
      itemSelector,
      itemDna: itemDna?.primarySelector ?? null,
      fieldCount: fields.length,
      fields: fields.map((f) => ({
        id: f.id,
        name: f.name,
        kind: f.kind,
        selector: f.selector,
        source: f.source ?? 'selector'
      }))
    });
  }
  const res = (await browser.runtime.sendMessage({
    type: 'DASHBOARD_EXTRACT_PAGE',
    tabId,
    itemSelector,
    itemDna,
    fields,
    waitForItems: opts?.waitForItems,
    waitTimeoutMs: opts?.waitTimeoutMs
  })) as DashboardExtractPageResponse;
  if (effectiveLogCtx) {
    await ctx.logger.logScrapeEvent(
      effectiveLogCtx.sessionId,
      res.ok ? 'info' : 'error',
      'extract.response',
      effectiveLogCtx.label,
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
    if (res.ok) await ctx.logger.captureNetworkLog(effectiveLogCtx.sessionId, tabId, `${effectiveLogCtx.label} network`);
  }
  return res;
}

const READY_POLL_BACKOFF_MS = [75, 120, 180, 250];

export async function waitForReady(ctx: CrawlRunnerContext, tabId: number, timeoutMs: number): Promise<void> {
  const start = Date.now();
  let attempt = 0;
  while (Date.now() - start < timeoutMs) {
    const interrupt = getInterruptReason(ctx);
    if (interrupt) throw new RunInterruptedError(interrupt);
    if (ctx.isTabLost()) throw new RunInterruptedError('tab-lost');
    try {
      const res = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_PING_TAB',
        tabId
      })) as DashboardPingTabResponse;
      if (res.ok) return;
      if (res.error && isTabGoneError(res.error)) {
        ctx.setTabLost(true);
        throw new RunInterruptedError('tab-lost');
      }
    } catch (err) {
      if (err instanceof RunInterruptedError) throw err;
      if (isTabGoneError(err) || ctx.isTabLost()) {
        ctx.setTabLost(true);
        throw new RunInterruptedError('tab-lost');
      }
    }
    const waitMs = READY_POLL_BACKOFF_MS[Math.min(attempt++, READY_POLL_BACKOFF_MS.length - 1)];
    await sleep(waitMs);
  }
  throw new Error(ctx.translate()('messages.pageTimeout'));
}

export async function navigateTo(
  ctx: CrawlRunnerContext,
  tabId: number,
  url: string,
  updateActive = true,
  logCtx?: { sessionId: string; label: string },
  opts?: { active?: boolean; waitUntil?: 'domcontentloaded' | 'complete' }
): Promise<void> {
  const activeRunId = ctx.getActiveRunSessionId();
  const effectiveLogCtx = logCtx ?? (activeRunId ? { sessionId: activeRunId, label: 'navigate' } : undefined);
  const started = Date.now();
  if (effectiveLogCtx) {
    await ctx.logger.logScrapeEvent(effectiveLogCtx.sessionId, 'info', 'navigate.request', effectiveLogCtx.label, {
      tabId,
      url
    });
  }
  const res = (await browser.runtime.sendMessage({
    type: 'DASHBOARD_NAVIGATE_TAB',
    tabId,
    url,
    active: opts?.active,
    waitUntil: opts?.waitUntil ?? 'domcontentloaded'
  })) as DashboardNavigateTabResponse;
  if (effectiveLogCtx) {
    await ctx.logger.logScrapeEvent(
      effectiveLogCtx.sessionId,
      res.ok ? 'info' : 'error',
      'navigate.response',
      effectiveLogCtx.label,
      {
        durationMs: Date.now() - started,
        ok: res.ok,
        ...(res.ok ? { tab: res.value.tab } : { error: res.error })
      }
    );
    if (res.ok) await ctx.logger.captureNetworkLog(effectiveLogCtx.sessionId, tabId, `${effectiveLogCtx.label} network`);
  }
  if (!res.ok) throw new Error(res.error);
  if (updateActive) ctx.updateTab(res.value.tab);
}

async function assertRunTabAlive(ctx: CrawlRunnerContext, tabId: number): Promise<void> {
  if (ctx.isTabLost()) throw new Error(`No tab with id: ${tabId}`);
  try {
    await browser.tabs.get(tabId);
  } catch (err) {
    ctx.setTabLost(true);
    throw err;
  }
}

async function processExtraction(
  ctx: CrawlRunnerContext,
  session: SessionState,
  pageIndex: number,
  sourceUrl: string,
  rows: Record<string, string>[]
): Promise<void> {
  session.totals = ensureTotals(session.totals);
  session.totals.rowsExtracted += rows.length;
  const toSave: StoredRow[] = [];

  for (const data of rows) {
    const fingerprint = rowFingerprint(data, session.config.fields);
    const dedupeKey = rowDedupeKey(data, session.config.dedupeKeyFieldId);
    if (ctx.seenFingerprints.has(fingerprint) || (dedupeKey && ctx.seenDedupeKeys.has(dedupeKey))) {
      session.totals.duplicates++;
      continue;
    }
    ctx.seenFingerprints.add(fingerprint);
    if (dedupeKey) ctx.seenDedupeKeys.add(dedupeKey);
    const detailUrl = session.config.detail?.enabled
      ? getRowDetailUrl(data, session.config.detail.urlFieldId, sourceUrl)
      : null;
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

  // For detail-enabled sessions, export after detail merge (phase 2). For list-only, append incrementally.
  if (!session.config.detail?.enabled) {
    await appendRowsToSessionOpfs(session, added.savedRows, getExportFormatOptions(ctx.getExtensionSettings()));
  }
}

async function checkpoint(
  ctx: CrawlRunnerContext,
  session: SessionState,
  pageIndex: number,
  url: string
): Promise<void> {
  session.currentPageIndex = pageIndex;
  session.currentUrl = url;
  session.lastCheckpointAt = nowIso();
  await ctx.persistSession(session);
  const stored = await getSessionRows(session.id, 500);
  ctx.setSessionRows(stored.map((r) => r.data));
}

async function finishListPhase(
  ctx: CrawlRunnerContext,
  session: SessionState,
  listDoneMessage: (tr: TFunction) => string
): Promise<void> {
  session.status = 'done';
  session.lastError = undefined;
  if (session.config.detail?.enabled) {
    session.phase = 'details';
    session.finishedAt = undefined;
    await ctx.persistSession(session);
    ctx.setRunMessage((tr) =>
      tr('messages.listPhaseDoneStartingDetails', {
        rows: tr('units.row', { count: session.totals.rowsSaved })
      })
    );
    return;
  }
  session.finishedAt = nowIso();
  await ctx.persistSession(session);
  ctx.setRunMessage(listDoneMessage);
}

async function extractWithRetry(
  ctx: CrawlRunnerContext,
  session: SessionState,
  tabId: number,
  waitForItems = false
): Promise<Extract<DashboardExtractPageResponse, { ok: true }>['value']> {
  let attempt = 0;
  while (true) {
    try {
      await assertRunTabAlive(ctx, tabId);
      await waitForReady(ctx, tabId, session.config.config.timeoutMs);
      const res = await extractCurrentPage(
        ctx,
        tabId,
        session.config.itemSelector,
        session.config.fields,
        session.config.itemDna,
        undefined,
        waitForItems ? { waitForItems: true, waitTimeoutMs: Math.min(3000, session.config.config.timeoutMs) } : undefined
      );
      if (!res.ok) throw new Error(res.error);
      return res.value;
    } catch (error) {
      if (error instanceof RunInterruptedError) throw error;
      if (ctx.isTabLost() || isTabGoneError(error)) {
        ctx.setTabLost(true);
        throw error;
      }
      attempt++;
      const t = ctx.translate();
      const msg = formatRuntimeError(t, error instanceof Error ? error.message : String(error));
      session.lastError = t('messages.attemptFailed', {
        attempt,
        total: session.config.config.maxRetries + 1,
        error: msg
      });
      await ctx.persistSession(session);
      if (attempt > session.config.config.maxRetries) throw error;
      await interruptibleSleep(ctx, session.config.config.delayMs + attempt * 500);
      const interrupt = getInterruptReason(ctx);
      if (interrupt) throw new RunInterruptedError(interrupt);
      if (ctx.isTabLost()) throw new Error(`No tab with id: ${tabId}`);
    }
  }
}

export async function runUrlRange(
  ctx: CrawlRunnerContext,
  session: SessionState,
  tabId: number,
  initialTabUrl?: string,
  isSandbox = false
): Promise<void> {
  const urls = expandUrlTemplate(session.config.urlTemplate || session.config.startUrl);
  const startIndex = Math.max(0, session.currentPageIndex);
  const ext = ctx.getExtensionSettings();
  const blockHeavyAssets = ext.blockHeavyAssets !== false;
  const allowFastFetch = ext.enableFastFetch !== false && !isSandbox;
  const concurrency = Math.max(1, Math.min(5, Math.floor(session.config.config.concurrency || 1)));
  const spaTracker = new AdaptiveSpaTracker(2);
  const tabPool = new WorkerTabPool(tabId, blockHeavyAssets, isSandbox);

  const maxAllowed = Math.max(0, session.config.config.maxPages - session.totals.pagesVisited);
  const remaining = urls.slice(startIndex, startIndex + maxAllowed).map((url, offset) => ({
    url,
    index: startIndex + offset
  }));

  let blockedHandled = false;
  let interruptedHandled = false;
  let fatalPageError: string | null = null;
  let lastUiRefreshAt = 0;

  const maybeRefreshSessionRows = async (force = false) => {
    const now = Date.now();
    if (!force && concurrency > 1 && now - lastUiRefreshAt < 180) return;
    lastUiRefreshAt = now;
    const stored = await getSessionRows(session.id, 500);
    ctx.setSessionRows(stored.map((r) => r.data));
  };

  try {
    await runBoundedPool(
      remaining,
      concurrency,
      async (item, _poolIdx, slot) => {
        const interrupt = getInterruptReason(ctx);
        if (interrupt) {
          interruptedHandled = true;
          return;
        }
        if (blockedHandled || fatalPageError) return;

        const { url, index: i } = item;
        ctx.setRunMessage((tr) =>
          urls.length === 1
            ? tr('messages.extractingUrl', { url })
            : tr('messages.extractingUrlPage', { page: i + 1, total: urls.length, url })
        );

        let attempt = 0;
        let success = false;
        while (attempt <= session.config.config.maxRetries && !success) {
          if (blockedHandled || getInterruptReason(ctx)) return;
          try {
            const isAlreadyLoadedOnTab = slot === 0 && i === 0 && initialTabUrl === url;
            let extractedUrl = url;
            let extractedRows: ScrapedRow[] = [];
            let blockedReason: string | undefined;
            let usedFastFetch = false;
            let fastFetchAttempted = false;

            if (allowFastFetch && !isAlreadyLoadedOnTab && spaTracker.shouldTryFastFetch()) {
              fastFetchAttempted = true;
              const fetched = await fetchHtmlPage(url, session.config.config.timeoutMs);
              if (fetched.ok) {
                const fastEval = evaluateFastListHtml(
                  fetched.html,
                  fetched.finalUrl,
                  session.config.itemSelector,
                  session.config.fields,
                  session.config.itemDna
                );
                if (fastEval.usable) {
                  extractedUrl = fastEval.url;
                  extractedRows = fastEval.rows;
                  usedFastFetch = true;
                  spaTracker.recordFastFetchSuccess();
                } else if (fastEval.blocked && ext.stopOnBlock) {
                  blockedReason = fastEval.blocked;
                  extractedUrl = fastEval.url;
                  usedFastFetch = true;
                }
              }
            }

            if (!usedFastFetch) {
              const acquired = await tabPool.acquire(slot, url);
              const workerTabId = acquired.tabId;
              if (!isAlreadyLoadedOnTab && !acquired.justNavigated) {
                await navigateTo(ctx, workerTabId, url, slot === 0 && !isSandbox, undefined, {
                  active: slot === 0 ? undefined : false,
                  waitUntil: 'domcontentloaded'
                });
              }
              if (slot === 0) await assertRunTabAlive(ctx, workerTabId);
              await waitForReady(ctx, workerTabId, session.config.config.timeoutMs);
              const extractionRes = await extractCurrentPage(
                ctx,
                workerTabId,
                session.config.itemSelector,
                session.config.fields,
                session.config.itemDna,
                undefined,
                { waitForItems: true, waitTimeoutMs: Math.min(3000, session.config.config.timeoutMs) }
              );
              if (!extractionRes.ok) throw new Error(extractionRes.error);
              extractedUrl = extractionRes.value.extraction.url || url;
              extractedRows = extractionRes.value.extraction.rows;
              blockedReason = extractionRes.value.blocked;
              if (fastFetchAttempted && !blockedReason && extractedRows.length > 0) {
                spaTracker.recordFastFetchFallback(true);
              }
            }

            if (ext.stopOnBlock && blockedReason) {
              if (!blockedHandled) {
                blockedHandled = true;
                await checkpoint(ctx, session, i, extractedUrl);
                await ctx.markPausedForBlock(session, blockedReason, extractedUrl, tabId, isSandbox);
              }
              return;
            }

            await processExtraction(ctx, session, i + 1, extractedUrl, extractedRows);
            session.totals.pagesVisited++;
            session.currentPageIndex = Math.max(session.currentPageIndex, i + 1);
            session.currentUrl = extractedUrl;
            session.lastCheckpointAt = nowIso();
            await ctx.persistSession(session);
            await maybeRefreshSessionRows(false);
            success = true;
          } catch (error) {
            if (error instanceof RunInterruptedError) throw error;
            if (slot === 0 && (ctx.isTabLost() || isTabGoneError(error))) {
              ctx.setTabLost(true);
              throw error;
            }
            attempt++;
            const t = ctx.translate();
            const msg = formatRuntimeError(t, error instanceof Error ? error.message : String(error));
            session.lastError = t('messages.attemptFailed', {
              attempt,
              total: session.config.config.maxRetries + 1,
              error: msg
            });
            await ctx.persistSession(session);
            if (attempt > session.config.config.maxRetries) {
              fatalPageError = session.lastError;
              return;
            }
            await interruptibleSleep(ctx, session.config.config.delayMs + attempt * 500);
            if (ctx.isTabLost()) throw new Error(`No tab with id: ${tabId}`);
          }
        }

        if (!blockedHandled && !fatalPageError && session.totals.pagesVisited < session.config.config.maxPages && i + 1 < urls.length) {
          const jitter = session.config.config.jitterMs ? Math.floor(Math.random() * session.config.config.jitterMs) : 0;
          await interruptibleSleep(ctx, session.config.config.delayMs + jitter);
        }
      },
      () => blockedHandled || interruptedHandled || fatalPageError !== null || Boolean(getInterruptReason(ctx))
    );

    await maybeRefreshSessionRows(true);

    if (blockedHandled) return;
    const interrupt = getInterruptReason(ctx);
    if (interrupt || interruptedHandled) {
      await handleInterrupt(ctx, session, interrupt || 'stop');
      return;
    }
    if (fatalPageError) {
      session.status = 'error';
      session.lastError = fatalPageError;
      await ctx.persistSession(session);
      ctx.setRunMessage(fatalPageError);
      return;
    }
    if (session.totals.pagesVisited >= session.config.config.maxPages && startIndex + maxAllowed < urls.length) {
      await finishListPhase(ctx, session, (tr) => tr('messages.finished'));
      return;
    }

    await finishListPhase(ctx, session, (tr) =>
      tr('messages.finishedSaved', { rows: tr('units.row', { count: session.totals.rowsSaved }) })
    );
  } finally {
    await tabPool.cleanup();
  }
}

export async function runNextButton(
  ctx: CrawlRunnerContext,
  session: SessionState,
  tabId: number,
  isSandbox = false
): Promise<void> {
  const nextSelector = session.config.nextSelector;
  if (!nextSelector) throw new Error(ctx.translate()('messages.missingNextSelector'));
  let pageIndex = session.currentPageIndex || 0;
  let lastPageSig: string | null = null;
  let repeatCount = 0;
  const blockHeavyAssets = ctx.getExtensionSettings().blockHeavyAssets !== false;
  if (blockHeavyAssets) {
    await setTabAssetBlockingSafe(tabId, true);
  }

  try {
    while (session.totals.pagesVisited < session.config.config.maxPages) {
      const interrupt = getInterruptReason(ctx);
      if (interrupt) {
        await handleInterrupt(ctx, session, interrupt);
        return;
      }
      const curPage = pageIndex + 1;
      ctx.setRunMessage((tr) => tr('messages.scrapingPage', { page: curPage }));
      const extracted = await extractWithRetry(ctx, session, tabId, pageIndex > 0);
      if (ctx.getExtensionSettings().stopOnBlock && extracted.blocked) {
        await checkpoint(ctx, session, pageIndex, extracted.extraction.url);
        await ctx.markPausedForBlock(session, extracted.blocked, extracted.extraction.url, tabId, isSandbox);
        return;
      }
      if (!isSandbox) {
        ctx.updateTab({ id: tabId, url: extracted.extraction.url, title: extracted.extraction.title });
      }
      const firstRowSig = extracted.extraction.rows[0]
        ? rowFingerprint(extracted.extraction.rows[0], session.config.fields)
        : 'empty';
      const pageSig = `${extracted.extraction.url}::${extracted.extraction.rows.length}::${firstRowSig}`;
      if (pageSig === lastPageSig) {
        repeatCount++;
        if (repeatCount >= 2) {
          await finishListPhase(ctx, session, (tr) =>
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

      await processExtraction(ctx, session, pageIndex + 1, extracted.extraction.url, extracted.extraction.rows);
      session.totals.pagesVisited++;
      await checkpoint(ctx, session, pageIndex + 1, extracted.extraction.url);

      const interruptBeforeNext = getInterruptReason(ctx);
      if (interruptBeforeNext) {
        await handleInterrupt(ctx, session, interruptBeforeNext);
        return;
      }

      await ctx.logger.logScrapeEvent(session.id, 'info', 'next.request', 'Click next', {
        tabId,
        nextSelector,
        timeoutMs: session.config.config.timeoutMs,
        pageIndex
      });
      const nextRes = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_CLICK_NEXT',
        tabId,
        nextSelector,
        nextDna: session.config.nextDna,
        itemSelector: session.config.itemSelector,
        itemDna: session.config.itemDna,
        timeoutMs: session.config.config.timeoutMs
      })) as DashboardNextResponse;
      await ctx.logger.logScrapeEvent(
        session.id,
        nextRes.ok ? 'info' : 'error',
        'next.response',
        'Click next result',
        nextRes.ok ? nextRes.value : { error: nextRes.error }
      );
      if (!nextRes.ok) {
        throw new Error(nextRes.error);
      }
      if (ctx.getExtensionSettings().stopOnBlock && nextRes.value.blocked) {
        await ctx.markPausedForBlock(
          session,
          nextRes.value.blocked,
          nextRes.value.url || session.currentUrl || session.config.startUrl,
          tabId,
          isSandbox
        );
        return;
      }
      if (!nextRes.value.changed) {
        await finishListPhase(ctx, session, (tr) =>
          tr('messages.finishedAcrossPages', {
            rows: tr('units.row', { count: session.totals.rowsSaved }),
            pages: tr('units.page', { count: session.totals.pagesVisited })
          })
        );
        return;
      }
      pageIndex++;
      const jitter = session.config.config.jitterMs ? Math.floor(Math.random() * session.config.config.jitterMs) : 0;
      await interruptibleSleep(ctx, session.config.config.delayMs + jitter);
    }

    await finishListPhase(ctx, session, (tr) => tr('messages.reachedMaxPages'));
  } finally {
    if (blockHeavyAssets) {
      await setTabAssetBlockingSafe(tabId, false);
    }
  }
}

export async function runInfiniteScroll(
  ctx: CrawlRunnerContext,
  session: SessionState,
  tabId: number,
  isSandbox = false
): Promise<void> {
  let pageIndex = session.currentPageIndex || 0;
  let stagnantRounds = 0;
  const blockHeavyAssets = ctx.getExtensionSettings().blockHeavyAssets !== false;
  if (blockHeavyAssets) {
    await setTabAssetBlockingSafe(tabId, true);
  }

  try {
    while (session.totals.pagesVisited < session.config.config.maxPages) {
      const interrupt = getInterruptReason(ctx);
      if (interrupt) {
        await handleInterrupt(ctx, session, interrupt);
        return;
      }
      const batch = pageIndex + 1;
      ctx.setRunMessage((tr) => tr('messages.scrollingBatch', { batch }));
      const extracted = await extractWithRetry(ctx, session, tabId);
      if (ctx.getExtensionSettings().stopOnBlock && extracted.blocked) {
        await checkpoint(ctx, session, pageIndex, extracted.extraction.url);
        await ctx.markPausedForBlock(session, extracted.blocked, extracted.extraction.url, tabId, isSandbox);
        return;
      }
      const before = session.totals.rowsSaved;
      await processExtraction(ctx, session, pageIndex + 1, extracted.extraction.url, extracted.extraction.rows);
      const gained = session.totals.rowsSaved - before;
      session.totals.pagesVisited++;
      await checkpoint(ctx, session, pageIndex + 1, extracted.extraction.url);

      if (gained === 0) stagnantRounds++;
      else stagnantRounds = 0;
      if (stagnantRounds >= 3) {
        await finishListPhase(ctx, session, (tr) =>
          tr('messages.finishedSaved', { rows: tr('units.row', { count: session.totals.rowsSaved }) })
        );
        return;
      }

      await ctx.logger.logScrapeEvent(session.id, 'info', 'scroll.request', 'Scroll next batch', { tabId, pageIndex });
      const nextRes = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_SCROLL_NEXT',
        tabId,
        itemSelector: session.config.itemSelector,
        itemDna: session.config.itemDna,
        timeoutMs: session.config.config.timeoutMs
      })) as DashboardNextResponse;
      await ctx.logger.logScrapeEvent(
        session.id,
        nextRes.ok ? 'info' : 'error',
        'scroll.response',
        'Scroll next result',
        nextRes.ok ? nextRes.value : { error: nextRes.error }
      );
      if (!nextRes.ok) {
        throw new Error(nextRes.error);
      }
      if (ctx.getExtensionSettings().stopOnBlock && nextRes.value.blocked) {
        await ctx.markPausedForBlock(
          session,
          nextRes.value.blocked,
          nextRes.value.url || session.currentUrl || session.config.startUrl,
          tabId,
          isSandbox
        );
        return;
      }
      if (!nextRes.value.changed) stagnantRounds++;
      pageIndex++;
      const jitter = session.config.config.jitterMs ? Math.floor(Math.random() * session.config.config.jitterMs) : 0;
      await interruptibleSleep(ctx, session.config.config.delayMs + jitter);
    }

    await finishListPhase(ctx, session, (tr) => tr('messages.reachedMaxScrolls'));
  } finally {
    if (blockHeavyAssets) {
      await setTabAssetBlockingSafe(tabId, false);
    }
  }
}

export async function runDetailPhase(
  ctx: CrawlRunnerContext,
  session: SessionState,
  tabId: number,
  isSandbox = false
): Promise<void> {
  if (!session.config.detail?.enabled) return;
  session.phase = 'details';
  session.totals = ensureTotals(session.totals);
  await ctx.persistSession(session);

  const allRows = await getAllSessionRows(session.id);
  allRows.sort(
    (a, b) =>
      a.pageIndex - b.pageIndex ||
      a.createdAt.localeCompare(b.createdAt) ||
      a.fingerprint.localeCompare(b.fingerprint)
  );
  const pending = allRows.filter((r) => r.detailStatus === 'pending' && r.detailUrl);
  await ctx.logger.logScrapeEvent(session.id, 'info', 'detail.phase_start', 'Detail phase started', {
    pending: pending.length,
    detailUrlFieldId: session.config.detail.urlFieldId,
    concurrency: session.config.config.concurrency ?? 1,
    fields: session.config.detail.fields.map((f) => ({
      id: f.id,
      name: f.name,
      selector: f.selector,
      source: f.source ?? 'selector'
    }))
  });

  if (pending.length === 0) {
    session.status = 'done';
    session.finishedAt = nowIso();
    session.lastError = undefined;
    await ctx.persistSession(session);
    ctx.setRunMessage((tr) =>
      tr('messages.finishedSaved', { rows: tr('units.row', { count: session.totals.rowsSaved }) })
    );
    return;
  }

  // Keep an in-memory view of the first 500 session rows so we update the grid
  // directly without re-querying IndexedDB for 500 rows on every single detail page.
  const previewWindow = allRows.slice(0, 500).map((r) => r.data);
  const fingerprintToPreviewIdx = new Map<string, number>();
  for (let idx = 0; idx < Math.min(allRows.length, 500); idx++) {
    fingerprintToPreviewIdx.set(allRows[idx].fingerprint, idx);
  }
  ctx.setSessionRows([...previewWindow]);

  const ext = ctx.getExtensionSettings();
  const blockHeavyAssets = ext.blockHeavyAssets !== false;
  const allowFastFetch = ext.enableFastFetch !== false && !isSandbox;
  const concurrency = Math.max(1, Math.min(5, Math.floor(session.config.config.concurrency || 1)));
  const configuredFields = session.config.detail.fields || [];
  const spaTracker = new AdaptiveSpaTracker(2);
  const tabPool = new WorkerTabPool(tabId, blockHeavyAssets, isSandbox);

  let blockedHandled = false;
  let interruptedHandled = false;
  let completedCount = 0;
  let lastGridFlushAt = 0;

  const flushGridPreview = (force = false) => {
    const now = Date.now();
    if (!force && concurrency > 1 && now - lastGridFlushAt < 150) return;
    lastGridFlushAt = now;
    ctx.setSessionRows([...previewWindow]);
  };

  try {
    await runBoundedPool(
      pending,
      concurrency,
      async (row, idx, slot) => {
        const interrupt = getInterruptReason(ctx);
        if (interrupt) {
          interruptedHandled = true;
          return;
        }
        if (blockedHandled) return;

        const url = row.detailUrl!;
        const total = pending.length;
        ctx.setRunMessage((tr) =>
          tr('messages.scrapingDetailPage', {
            current: Math.min(total, completedCount + 1),
            total,
            url
          })
        );

        let success = false;
        let attempt = 0;
        while (attempt <= session.config.config.maxRetries && !success) {
          if (blockedHandled || getInterruptReason(ctx)) return;
          try {
            let detailData: Record<string, string> | null = null;
            let resolvedUrl = url;
            let blockedReason: string | undefined;
            let fastFetchAttempted = false;

            if (allowFastFetch && spaTracker.shouldTryFastFetch()) {
              fastFetchAttempted = true;
              const fetched = await fetchHtmlPage(url, session.config.config.timeoutMs);
              if (fetched.ok) {
                const fastEval = evaluateFastDetailHtml(fetched.html, fetched.finalUrl, configuredFields);
                if (fastEval.usable) {
                  detailData = fastEval.row;
                  resolvedUrl = fastEval.url;
                  spaTracker.recordFastFetchSuccess();
                } else if (fastEval.blocked && ext.stopOnBlock) {
                  blockedReason = fastEval.blocked;
                  resolvedUrl = fastEval.url;
                }
              }
            }

            if (detailData === null && !blockedReason) {
              const acquired = await tabPool.acquire(slot, url);
              const workerTabId = acquired.tabId;
              if (!acquired.justNavigated) {
                await navigateTo(ctx, workerTabId, url, slot === 0 && !isSandbox, undefined, {
                  active: slot === 0 ? undefined : false,
                  waitUntil: 'domcontentloaded'
                });
              }
              if (slot === 0) await assertRunTabAlive(ctx, workerTabId);
              await waitForReady(ctx, workerTabId, session.config.config.timeoutMs);
              await ctx.logger.logScrapeEvent(session.id, 'info', 'detail.extract.request', `Detail extract ${idx + 1}/${total}`, {
                url,
                attempt: attempt + 1,
                slot,
                fieldCount: configuredFields.length,
                fields: configuredFields.map((f) => ({
                  id: f.id,
                  name: f.name,
                  selector: f.selector,
                  source: f.source ?? 'selector'
                }))
              });
              const res = (await browser.runtime.sendMessage({
                type: 'DASHBOARD_EXTRACT_DETAIL_PAGE',
                tabId: workerTabId,
                fields: configuredFields,
                waitForStability: true,
                stabilityTimeoutMs: Math.min(4000, session.config.config.timeoutMs)
              })) as any;
              await ctx.logger.logScrapeEvent(
                session.id,
                res?.ok ? 'info' : 'error',
                'detail.extract.response',
                `Detail extract ${idx + 1}/${total}`,
                res?.ok
                  ? {
                      url: res.value?.extraction?.url || url,
                      blocked: res.value?.blocked ?? null,
                      row: res.value?.extraction?.row || {}
                    }
                  : { error: res?.error || ctx.translate()('messages.detailExtractionFailed') }
              );
              if (res?.ok) await ctx.logger.captureNetworkLog(session.id, workerTabId, `detail ${idx + 1}/${total} network`);
              if (!res?.ok) throw new Error(res?.error || ctx.translate()('messages.detailExtractionFailed'));
              resolvedUrl = res.value?.extraction?.url || url;
              blockedReason = res.value?.blocked;
              detailData = (res.value?.extraction?.row || {}) as Record<string, string>;
              if (fastFetchAttempted && !blockedReason) {
                const tabPopulated = configuredFields.some((f) => String(detailData?.[f.id] ?? '').trim().length > 0);
                spaTracker.recordFastFetchFallback(tabPopulated);
              }
            }

            if (ext.stopOnBlock && blockedReason) {
              if (!blockedHandled) {
                blockedHandled = true;
                await checkpoint(ctx, session, session.currentPageIndex, resolvedUrl);
                session.phase = 'details';
                await ctx.markPausedForBlock(session, blockedReason, resolvedUrl, tabId, isSandbox);
              }
              return;
            }

            const finalData = detailData || {};
            const nonEmptyCount = configuredFields.filter(
              (field) => String(finalData[field.id] ?? '').trim().length > 0
            ).length;
            if (configuredFields.length > 0 && nonEmptyCount === 0) {
              throw new Error(ctx.translate()('messages.noDetailFieldsExtracted'));
            }

            row.data = { ...row.data, ...finalData };
            row.detailStatus = 'done';
            row.detailUrl = resolvedUrl;
            session.totals.detailsVisited++;
            session.totals.detailsSaved++;
            completedCount++;
            await putRows([row]);

            const previewIdx = fingerprintToPreviewIdx.get(row.fingerprint);
            if (previewIdx !== undefined) {
              previewWindow[previewIdx] = row.data;
            }

            session.detailCursor = Math.max(session.detailCursor || 0, completedCount);
            session.currentUrl = row.detailUrl;
            session.lastCheckpointAt = nowIso();
            await ctx.persistSession(session);
            flushGridPreview(false);
            success = true;
          } catch (error) {
            if (error instanceof RunInterruptedError) throw error;
            if (slot === 0 && (ctx.isTabLost() || isTabGoneError(error))) {
              ctx.setTabLost(true);
              throw error;
            }
            attempt++;
            const t = ctx.translate();
            const msg = formatRuntimeError(t, error instanceof Error ? error.message : String(error));
            session.lastError = t('messages.attemptFailed', {
              attempt,
              total: session.config.config.maxRetries + 1,
              error: msg
            });
            await ctx.persistSession(session);
            if (attempt > session.config.config.maxRetries) {
              row.detailStatus = 'failed';
              session.totals.detailsVisited++;
              session.totals.detailsFailed++;
              completedCount++;
              await putRows([row]);
              session.detailCursor = Math.max(session.detailCursor || 0, completedCount);
              await ctx.logger.logScrapeEvent(session.id, 'error', 'detail.extract.failed', `Detail extract failed ${idx + 1}/${total}`, {
                url,
                error: msg
              });
              await ctx.persistSession(session);
              success = true; // move on
            } else {
              await interruptibleSleep(ctx, session.config.config.delayMs + attempt * 500);
              if (ctx.isTabLost()) throw new Error(`No tab with id: ${tabId}`);
            }
          }
        }

        if (!blockedHandled && !getInterruptReason(ctx)) {
          const jitter = session.config.config.jitterMs ? Math.floor(Math.random() * session.config.config.jitterMs) : 0;
          await interruptibleSleep(ctx, session.config.config.delayMs + jitter);
        }
      },
      () => blockedHandled || interruptedHandled || Boolean(getInterruptReason(ctx))
    );

    flushGridPreview(true);

    if (blockedHandled) return;
    const interrupt = getInterruptReason(ctx);
    if (interrupt || interruptedHandled) {
      await handleInterrupt(ctx, session, interrupt || 'stop');
      return;
    }

    // Rewrite OPFS export files with merged detail data using chunked iteration.
    try {
      await rebuildSessionOpfsExports(session, getExportFormatOptions(ctx.getExtensionSettings()), ctx.opfsTracker);
    } catch {
      // ignore export rewrite errors
    }

    session.status = 'done';
    session.phase = 'details';
    session.finishedAt = nowIso();
    session.lastError = undefined;
    await ctx.persistSession(session);
    ctx.setRunMessage((tr) =>
      tr('messages.finishedWithDetails', {
        rows: tr('units.row', { count: session.totals.rowsSaved }),
        details: tr('units.detailPage', { count: session.totals.detailsSaved })
      })
    );
  } finally {
    await tabPool.cleanup();
  }
}

export interface DetailSamplingContext {
  runner: CrawlRunnerContext;
  preview: SelectionPreview;
  tab: TargetTab;
  draftFields: FieldDef[];
  settings: AdvancedSettings;
  setIsSamplingDetails: (val: boolean) => void;
  setDetailSamplingProgress: (val: DetailSamplingProgress | null) => void;
  onFieldsReady: (
    fields: FieldDef[],
    detailUrlFieldId: string,
    previewByUrl: Record<string, ScrapedRow>
  ) => void;
}

export async function runDetailSampling(ctx: DetailSamplingContext): Promise<void> {
  const { runner, preview, tab, draftFields, settings } = ctx;
  const detailUrlFieldId = settings.detailUrlFieldId || draftFields.find((f) => f.kind === 'link')?.id || '';
  if (!detailUrlFieldId) {
    runner.setRunMessage((tr) => tr('messages.selectDetailLinkFirst'));
    return;
  }

  const sampleCount = Math.max(1, Math.min(10, settings.detailSampleCount || 5));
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
    runner.setRunMessage((tr) => tr('messages.noValidDetailUrls'));
    return;
  }

  ctx.setIsSamplingDetails(true);
  ctx.setDetailSamplingProgress({ current: 0, total: candidates.length });
  runner.setRunMessage((tr) => tr('messages.samplingDetailPage', { current: 1, total: candidates.length }));
  const originalUrl = preview.pageUrl || tab.url;
  const samplePages: DetailSamplePage[] = [];

  const ext = runner.getExtensionSettings();
  const blockHeavyAssets = ext.blockHeavyAssets !== false;
  const allowFastFetch = ext.enableFastFetch !== false && !tab.incognito && !ext.sandboxIncognito;
  const spaTracker = new AdaptiveSpaTracker(2);
  let tabAssetBlockingEnabled = false;
  let tabWasNavigated = false;

  try {
    for (let i = 0; i < candidates.length; i++) {
      const url = candidates[i];
      const current = i + 1;
      const total = candidates.length;
      ctx.setDetailSamplingProgress({ current, total });
      runner.setRunMessage((tr) => tr('messages.samplingDetailPage', { current, total }));

      let handledByFastFetch = false;
      let fastFetchAttempted = false;

      if (allowFastFetch && spaTracker.shouldTryFastFetch()) {
        fastFetchAttempted = true;
        const fetched = await fetchHtmlPage(url, settings.timeoutMs);
        if (fetched.ok) {
          const fastEval = evaluateFastSuggestHtml(fetched.html, fetched.finalUrl, 24);
          if (fastEval.blocked && ext.stopOnBlock) {
            throw new Error(`${BLOCKED_MARKER_PREFIX}${fastEval.blocked}`);
          }
          if (fastEval.usable && fastEval.fields.length > 0) {
            samplePages.push({ url, fields: fastEval.fields, row: fastEval.row });
            spaTracker.recordFastFetchSuccess();
            handledByFastFetch = true;
          }
        }
      }

      if (!handledByFastFetch) {
        if (blockHeavyAssets && !tabAssetBlockingEnabled) {
          await setTabAssetBlockingSafe(tab.id, true);
          tabAssetBlockingEnabled = true;
        }
        tabWasNavigated = true;
        const nav = (await browser.runtime.sendMessage({
          type: 'DASHBOARD_NAVIGATE_TAB',
          tabId: tab.id,
          url,
          waitUntil: 'domcontentloaded'
        })) as DashboardNavigateTabResponse;
        if (!nav.ok) throw new Error(nav.error);
        await waitForReady(runner, tab.id, settings.timeoutMs);

        const suggested = (await browser.runtime.sendMessage({
          type: 'DASHBOARD_SUGGEST_DETAIL_FIELDS',
          tabId: tab.id,
          maxFields: 24,
          waitForStability: true,
          stabilityTimeoutMs: Math.min(4000, settings.timeoutMs)
        })) as any;
        if (!suggested?.ok) throw new Error(suggested?.error || runner.translate()('messages.suggestDetailFieldsFailed'));
        if (ext.stopOnBlock && suggested.value?.blocked) {
          throw new Error(`${BLOCKED_MARKER_PREFIX}${suggested.value.blocked}`);
        }

        const suggestedFields = Array.isArray(suggested.value?.fields) ? (suggested.value.fields as FieldDef[]) : [];
        if (suggestedFields.length > 0) {
          const extractedRes = (await browser.runtime.sendMessage({
            type: 'DASHBOARD_EXTRACT_DETAIL_PAGE',
            tabId: tab.id,
            fields: suggestedFields,
            waitForStability: false
          })) as any;
          const row = extractedRes?.ok ? ((extractedRes.value?.extraction?.row || {}) as Record<string, string>) : {};
          const nonEmpty: FieldDef[] = suggestedFields
            .map((f): FieldDef | null => {
              const val = String(row[f.id] ?? '').trim();
              return val ? { ...f, sampleValue: f.sampleValue || val.slice(0, 140) } : null;
            })
            .filter((f): f is FieldDef => f !== null);
          if (nonEmpty.length > 0) {
            samplePages.push({ url, fields: nonEmpty, row });
            if (fastFetchAttempted) spaTracker.recordFastFetchFallback(true);
          }
        }
      }

      if (i + 1 < candidates.length) {
        const delayBase = handledByFastFetch ? Math.min(settings.delayMs, 250) : settings.delayMs;
        const jitterMax = handledByFastFetch ? Math.min(settings.jitterMs || 0, 150) : settings.jitterMs || 0;
        const jitter = jitterMax ? Math.floor(Math.random() * jitterMax) : 0;
        await sleep(delayBase + jitter);
      }
    }

    const { fields: merged, previewByUrl } = mergeDetailSamplesWithPreview(samplePages, 24);
    if (merged.length === 0) throw new Error(runner.translate()('messages.noDetailFieldsDetected'));

    ctx.onFieldsReady(merged, detailUrlFieldId, previewByUrl);
    runner.setRunMessage((tr) => tr('messages.detailColumnsReady', { count: merged.length }));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.startsWith(BLOCKED_MARKER_PREFIX)) {
      const reason = msg.slice(BLOCKED_MARKER_PREFIX.length);
      runner.setRunMessage((tr) => tr('messages.blockedPaused', { reason: formatBlockedReason(tr, reason) }));
    } else if (isTabGoneError(error)) {
      runner.setRunMessage((tr) => tr('messages.targetTabClosedSampling'));
    } else {
      runner.setRunMessage((tr) => tr('messages.detailSamplingFailed', { error: msg }));
    }
  } finally {
    if (tabAssetBlockingEnabled) {
      await setTabAssetBlockingSafe(tab.id, false);
    }
    try {
      if (tabWasNavigated && originalUrl && tab?.id) {
        await browser.runtime.sendMessage({
          type: 'DASHBOARD_NAVIGATE_TAB',
          tabId: tab.id,
          url: originalUrl,
          waitUntil: 'domcontentloaded'
        });
        await waitForReady(runner, tab.id, settings.timeoutMs).catch(() => {});
      }
    } catch {
      // ignore return navigation errors
    }
    ctx.setIsSamplingDetails(false);
    ctx.setDetailSamplingProgress(null);
  }
}
