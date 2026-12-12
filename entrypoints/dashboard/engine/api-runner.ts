import { buildNextApiUrl, extractRowsFromApiPayload } from '../../../core/json-api';
import type { DashboardReplayApiFetchResponse } from '../../../shared/protocol';
import type { SessionState } from '../../../shared/types';
import {
  assertRunTabAlive,
  checkpoint,
  finishListPhase,
  getInterruptReason,
  handleInterrupt,
  interruptibleSleep,
  processExtraction,
  type CrawlRunnerContext
} from './runner-base';
import { RunInterruptedError, formatRuntimeError } from './types';

/**
 * Replays a captured JSON API endpoint across one or more pages using the
 * target tab's MAIN world (`credentials: 'include'`) and streams extracted
 * rows into IndexedDB + OPFS through the standard scraping pipeline.
 */
export async function runApiReplay(
  ctx: CrawlRunnerContext,
  session: SessionState,
  tabId: number
): Promise<void> {
  const apiReplay = session.config.apiReplay;
  if (!apiReplay) {
    throw new Error('Missing API replay configuration');
  }

  const maxPages = Math.max(1, session.config.config.maxPages || 1);
  const startPage = Math.max(1, session.currentPageIndex + 1);
  let currentUrl: string | null =
    session.nextUrl ||
    (startPage === 1
      ? buildNextApiUrl(apiReplay.endpointUrl, 1, { urlTemplate: session.config.urlTemplate }) || apiReplay.endpointUrl
      : buildNextApiUrl(session.currentUrl || apiReplay.endpointUrl, startPage, {
          urlTemplate: session.config.urlTemplate,
          cursorPath: apiReplay.cursorPath,
          cursorParam: apiReplay.cursorParam
        }));

  let lastPayload: unknown = undefined;

  for (let pageNum = startPage; pageNum <= maxPages; pageNum++) {
    const interrupt = getInterruptReason(ctx);
    if (interrupt) {
      await handleInterrupt(ctx, session, interrupt);
      return;
    }

    if (!currentUrl) break;

    ctx.setRunMessage((tr) =>
      maxPages === 1
        ? tr('messages.extractingUrl', { url: currentUrl! })
        : tr('messages.extractingUrlPage', { page: pageNum, total: maxPages, url: currentUrl! })
    );

    let attempt = 0;
    let payload: unknown = undefined;
    let finalUrl = currentUrl;
    while (true) {
      const innerInterrupt = getInterruptReason(ctx);
      if (innerInterrupt) throw new RunInterruptedError(innerInterrupt);
      try {
        await assertRunTabAlive(ctx, tabId);
        const res = (await browser.runtime.sendMessage({
          type: 'DASHBOARD_REPLAY_API_FETCH',
          tabId,
          url: currentUrl,
          method: apiReplay.method || 'GET'
        })) as DashboardReplayApiFetchResponse;
        if (!res.ok) throw new Error(res.error);
        payload = res.value.payload;
        finalUrl = res.value.url;
        break;
      } catch (error) {
        if (error instanceof RunInterruptedError) throw error;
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
      }
    }

    lastPayload = payload;
    const rows = extractRowsFromApiPayload(payload, apiReplay.arrayPath, session.config.fields);
    const savedBefore = session.totals.rowsSaved;
    session.totals.pagesVisited++;
    await processExtraction(ctx, session, pageNum, finalUrl, rows);

    const nextUrl =
      pageNum < maxPages
        ? buildNextApiUrl(finalUrl, pageNum + 1, {
            urlTemplate: session.config.urlTemplate,
            cursorPath: apiReplay.cursorPath,
            cursorParam: apiReplay.cursorParam,
            lastPayload
          })
        : null;
    session.nextUrl = nextUrl ?? undefined;
    await checkpoint(ctx, session, pageNum, finalUrl);

    if (!nextUrl || (rows.length === 0 && pageNum > 1) || (session.totals.rowsSaved === savedBefore && rows.length > 0 && pageNum > 1 && !apiReplay.cursorPath)) {
      break;
    }

    currentUrl = nextUrl;
    const jitter = session.config.config.jitterMs
      ? Math.floor(Math.random() * session.config.config.jitterMs)
      : 0;
    const delay = Math.max(0, (session.config.config.delayMs || 0) + jitter);
    if (delay > 0) {
      await interruptibleSleep(ctx, delay);
    }
  }

  await finishListPhase(ctx, session, (tr) =>
    tr('messages.completedList', {
      rows: tr('units.row', { count: session.totals.rowsSaved }),
      pages: tr('units.page', { count: session.totals.pagesVisited })
    })
  );
}
