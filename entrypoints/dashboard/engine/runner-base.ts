import type { TFunction } from 'i18next';
import { rowDedupeKey, rowFingerprint } from '../../../core/dedupe';
import { sleep } from '../../../core/scroll';
import type {
  DashboardExtractPageResponse,
  DashboardNavigateTabResponse,
  DashboardOpenTabResponse,
  DashboardPingTabResponse
} from '../../../shared/protocol';
import type {
  ContainerDna,
  ExtensionSettings,
  FieldDef,
  PreExtractAction,
  ScrapedRow,
  SessionState,
  StoredRow,
  TargetTab
} from '../../../shared/types';
import { addRows, getSessionRows, iterateSessionRowsSync } from '../../../storage/db';
import { estimateRowsBytes } from '../../../storage/session-size';
import { appendRowsToSessionOpfs, type OpfsExportTracker } from './exporters';
import type { EngineLogger } from './logging';
import {
  RunInterruptedError,
  ensureTotals,
  formatRuntimeError,
  getExportFormatOptions,
  getRowDetailUrl,
  isTabGoneError,
  nowIso,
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
  setSessionRowEntries?: (rows: StoredRow[]) => void;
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

export async function setTabAssetBlockingSafe(tabId: number, enabled: boolean): Promise<void> {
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
export class WorkerTabPool {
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
  opts?: {
    waitForItems?: boolean;
    waitTimeoutMs?: number;
    frameId?: number;
    preExtractActions?: PreExtractAction[];
  }
): Promise<DashboardExtractPageResponse> {
  const activeRunId = ctx.getActiveRunSessionId();
  const effectiveLogCtx = logCtx ?? (activeRunId ? { sessionId: activeRunId, label: 'extract page' } : undefined);
  const started = Date.now();
  if (effectiveLogCtx) {
    await ctx.logger.logScrapeEvent(effectiveLogCtx.sessionId, 'info', 'extract.request', effectiveLogCtx.label, {
      tabId,
      frameId: opts?.frameId,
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
    frameId: opts?.frameId,
    itemSelector,
    itemDna,
    fields,
    waitForItems: opts?.waitForItems,
    waitTimeoutMs: opts?.waitTimeoutMs,
    preExtractActions: opts?.preExtractActions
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

export async function waitForReady(
  ctx: CrawlRunnerContext,
  tabId: number,
  timeoutMs: number,
  frameId?: number
): Promise<void> {
  const start = Date.now();
  let attempt = 0;
  while (Date.now() - start < timeoutMs) {
    const interrupt = getInterruptReason(ctx);
    if (interrupt) throw new RunInterruptedError(interrupt);
    if (ctx.isTabLost()) throw new RunInterruptedError('tab-lost');
    try {
      const res = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_PING_TAB',
        tabId,
        frameId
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

export async function assertRunTabAlive(ctx: CrawlRunnerContext, tabId: number): Promise<void> {
  if (ctx.isTabLost()) throw new Error(`No tab with id: ${tabId}`);
  try {
    await browser.tabs.get(tabId);
  } catch (err) {
    ctx.setTabLost(true);
    throw err;
  }
}

export async function processExtraction(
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
      ? getRowDetailUrl(data, session.config.detail.urlFieldId, sourceUrl, session.config.fields)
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
  if (added.savedRows.length > 0) {
    session.estimatedBytes = (session.estimatedBytes ?? 0) + estimateRowsBytes(added.savedRows);
  }

  // For detail-enabled sessions, export after detail merge (phase 2). For list-only, append incrementally.
  if (!session.config.detail?.enabled) {
    await appendRowsToSessionOpfs(session, added.savedRows, getExportFormatOptions(ctx.getExtensionSettings()));
  }
}

export async function checkpoint(
  ctx: CrawlRunnerContext,
  session: SessionState,
  pageIndex: number,
  url: string
): Promise<void> {
  session.currentPageIndex = pageIndex;
  session.currentUrl = url;
  session.lastCheckpointAt = nowIso();
  await ctx.persistSession(session);
  const pageSize = ctx.getExtensionSettings().gridPageSize ?? 500;
  const stored = await getSessionRows(session.id, pageSize);
  ctx.setSessionRowEntries?.(stored);
  ctx.setSessionRows(stored.map((r) => r.data));
}

export async function finishListPhase(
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

export async function extractWithRetry(
  ctx: CrawlRunnerContext,
  session: SessionState,
  tabId: number,
  waitForItems = false
): Promise<Extract<DashboardExtractPageResponse, { ok: true }>['value']> {
  let attempt = 0;
  while (true) {
    try {
      await assertRunTabAlive(ctx, tabId);
      await waitForReady(ctx, tabId, session.config.config.timeoutMs, session.config.frameId);
      const res = await extractCurrentPage(
        ctx,
        tabId,
        session.config.itemSelector,
        session.config.fields,
        session.config.itemDna,
        undefined,
        {
          waitForItems,
          waitTimeoutMs: waitForItems ? Math.min(3000, session.config.config.timeoutMs) : undefined,
          frameId: session.config.frameId,
          preExtractActions: session.config.preExtractActions
        }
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
