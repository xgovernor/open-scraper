import { rowFingerprint } from '../../../core/dedupe';
import type { DashboardNextResponse, DashboardVirtualScrollStepResponse } from '../../../shared/protocol';
import type { SessionState } from '../../../shared/types';
import {
  assertRunTabAlive,
  checkpoint,
  extractWithRetry,
  finishListPhase,
  getInterruptReason,
  handleInterrupt,
  interruptibleSleep,
  processExtraction,
  setTabAssetBlockingSafe,
  type CrawlRunnerContext
} from './runner';

/**
 * Repeats extract -> click "Load More" -> wait for appended rows until the button
 * disappears, stops producing changes, or hits `maxPages`.
 */
export async function runLoadMore(
  ctx: CrawlRunnerContext,
  session: SessionState,
  tabId: number,
  isSandbox = false
): Promise<void> {
  const nextSelector = session.config.nextSelector;
  if (!nextSelector) throw new Error(ctx.translate()('messages.missingLoadMoreSelector'));
  const frameId = session.config.frameId;

  let pageIndex = session.currentPageIndex || 0;
  let stagnantClicks = 0;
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
      ctx.setRunMessage((tr) => tr('messages.loadingMoreBatch', { batch }));
      const extracted = await extractWithRetry(ctx, session, tabId, pageIndex > 0);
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

      if (gained === 0 && pageIndex > 0) stagnantClicks++;
      else stagnantClicks = 0;
      if (stagnantClicks >= 2) {
        await finishListPhase(ctx, session, (tr) =>
          tr('messages.finishedAcrossPages', {
            rows: tr('units.row', { count: session.totals.rowsSaved }),
            pages: tr('units.page', { count: session.totals.pagesVisited })
          })
        );
        return;
      }

      const interruptBeforeClick = getInterruptReason(ctx);
      if (interruptBeforeClick) {
        await handleInterrupt(ctx, session, interruptBeforeClick);
        return;
      }

      const res = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_CLICK_LOAD_MORE',
        tabId,
        frameId,
        nextSelector,
        nextDna: session.config.nextDna,
        itemSelector: session.config.itemSelector,
        itemDna: session.config.itemDna,
        timeoutMs: session.config.config.timeoutMs
      })) as DashboardNextResponse;

      if (!res.ok) throw new Error(res.error);
      if (ctx.getExtensionSettings().stopOnBlock && res.value.blocked) {
        await ctx.markPausedForBlock(
          session,
          res.value.blocked,
          res.value.url || session.currentUrl || session.config.startUrl,
          tabId,
          isSandbox
        );
        return;
      }

      if (!res.value.changed) {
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

/**
 * Incremental step-scrolling with continuous in-page MutationObserver capture so
 * recycled/virtualized list rows are extracted before DOM nodes leave the viewport.
 */
export async function runVirtualizedScroll(
  ctx: CrawlRunnerContext,
  session: SessionState,
  tabId: number,
  isSandbox = false
): Promise<void> {
  const frameId = session.config.frameId;
  let pageIndex = session.currentPageIndex || 0;
  let bottomStagnant = 0;
  let lastFirstSig: string | null = null;
  let stagnantTotal = 0;

  const blockHeavyAssets = ctx.getExtensionSettings().blockHeavyAssets !== false;
  if (blockHeavyAssets) {
    await setTabAssetBlockingSafe(tabId, true);
  }

  try {
    // Capture initial viewport items (with any configured pre-extract actions) first.
    const initial = await extractWithRetry(ctx, session, tabId, false);
    if (ctx.getExtensionSettings().stopOnBlock && initial.blocked) {
      await checkpoint(ctx, session, pageIndex, initial.extraction.url);
      await ctx.markPausedForBlock(session, initial.blocked, initial.extraction.url, tabId, isSandbox);
      return;
    }
    await processExtraction(ctx, session, pageIndex + 1, initial.extraction.url, initial.extraction.rows);
    session.totals.pagesVisited++;
    await checkpoint(ctx, session, pageIndex + 1, initial.extraction.url);
    pageIndex++;

    while (session.totals.pagesVisited < session.config.config.maxPages) {
      const interrupt = getInterruptReason(ctx);
      if (interrupt) {
        await handleInterrupt(ctx, session, interrupt);
        return;
      }

      await assertRunTabAlive(ctx, tabId);
      const batch = pageIndex + 1;
      ctx.setRunMessage((tr) => tr('messages.scrollingBatch', { batch }));

      const stepRes = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_VIRTUAL_SCROLL_STEP',
        tabId,
        frameId,
        itemSelector: session.config.itemSelector,
        itemDna: session.config.itemDna,
        fields: session.config.fields,
        timeoutMs: session.config.config.timeoutMs
      })) as DashboardVirtualScrollStepResponse;

      if (!stepRes.ok) throw new Error(stepRes.error);
      if (ctx.getExtensionSettings().stopOnBlock && stepRes.value.blocked) {
        await checkpoint(ctx, session, pageIndex, stepRes.value.url);
        await ctx.markPausedForBlock(session, stepRes.value.blocked, stepRes.value.url, tabId, isSandbox);
        return;
      }

      const before = session.totals.rowsSaved;
      await processExtraction(ctx, session, pageIndex + 1, stepRes.value.url, stepRes.value.rows);
      const gained = session.totals.rowsSaved - before;
      session.totals.pagesVisited++;
      await checkpoint(ctx, session, pageIndex + 1, stepRes.value.url);

      const firstSig = stepRes.value.rows[0]
        ? rowFingerprint(stepRes.value.rows[0], session.config.fields)
        : '';
      if (gained === 0 && !stepRes.value.changed && firstSig === lastFirstSig) {
        stagnantTotal++;
      } else {
        stagnantTotal = 0;
      }
      lastFirstSig = firstSig;

      if (stepRes.value.atBottom && gained === 0) bottomStagnant++;
      else if (gained > 0) bottomStagnant = 0;

      if (bottomStagnant >= 2 || stagnantTotal >= 5) {
        await finishListPhase(ctx, session, (tr) =>
          tr('messages.finishedSaved', { rows: tr('units.row', { count: session.totals.rowsSaved }) })
        );
        return;
      }

      pageIndex++;
      const jitter = session.config.config.jitterMs ? Math.floor(Math.random() * session.config.config.jitterMs) : 0;
      await interruptibleSleep(ctx, Math.min(800, session.config.config.delayMs) + jitter);
    }

    await finishListPhase(ctx, session, (tr) => tr('messages.reachedMaxScrolls'));
  } finally {
    if (blockHeavyAssets) {
      await setTabAssetBlockingSafe(tabId, false);
    }
  }
}
