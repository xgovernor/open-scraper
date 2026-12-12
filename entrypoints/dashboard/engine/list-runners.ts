import { rowFingerprint } from '../../../core/dedupe';
import {
  AdaptiveSpaTracker,
  evaluateFastListHtml,
  fetchHtmlPage,
  runBoundedPool
} from '../../../core/fast-fetch';
import type { DashboardNextResponse } from '../../../shared/protocol';
import type { ScrapedRow, SessionState } from '../../../shared/types';
import { getSessionRows } from '../../../storage/db';
import { resolveSessionUrlQueue } from './queue-runner';
import {
  WorkerTabPool,
  assertRunTabAlive,
  checkpoint,
  extractCurrentPage,
  extractWithRetry,
  finishListPhase,
  getInterruptReason,
  handleInterrupt,
  interruptibleSleep,
  navigateTo,
  processExtraction,
  setTabAssetBlockingSafe,
  waitForReady,
  type CrawlRunnerContext
} from './runner-base';
import { RunInterruptedError, formatRuntimeError, isTabGoneError, nowIso } from './types';

export async function runUrlRange(
  ctx: CrawlRunnerContext,
  session: SessionState,
  tabId: number,
  initialTabUrl?: string,
  isSandbox = false
): Promise<void> {
  const urls = resolveSessionUrlQueue(session.config);
  const frameId = session.config.frameId;
  const preExtractActions = session.config.preExtractActions;
  const startIndex = Math.max(0, session.currentPageIndex);
  const ext = ctx.getExtensionSettings();
  const blockHeavyAssets = ext.blockHeavyAssets !== false;
  const allowFastFetch =
    ext.enableFastFetch !== false &&
    !isSandbox &&
    (!frameId || frameId === 0) &&
    !(preExtractActions && preExtractActions.length > 0);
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
    const pageSize = ctx.getExtensionSettings().gridPageSize ?? 500;
    const stored = await getSessionRows(session.id, pageSize);
    ctx.setSessionRowEntries?.(stored);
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
            const isAlreadyLoadedOnTab =
              slot === 0 &&
              i === 0 &&
              (initialTabUrl === url || (Boolean(frameId && frameId > 0) && session.config.frameUrl === url));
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
              await waitForReady(ctx, workerTabId, session.config.config.timeoutMs, frameId);
              const extractionRes = await extractCurrentPage(
                ctx,
                workerTabId,
                session.config.itemSelector,
                session.config.fields,
                session.config.itemDna,
                undefined,
                {
                  waitForItems: true,
                  waitTimeoutMs: Math.min(3000, session.config.config.timeoutMs),
                  frameId,
                  preExtractActions
                }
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
        frameId: session.config.frameId,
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
        frameId: session.config.frameId,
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
