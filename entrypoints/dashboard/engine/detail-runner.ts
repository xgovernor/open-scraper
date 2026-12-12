import { mergeDetailSamplesWithPreview, type DetailSamplePage } from '../../../core/detail';
import {
  AdaptiveSpaTracker,
  evaluateFastDetailHtml,
  evaluateFastSuggestHtml,
  fetchHtmlPage,
  runBoundedPool
} from '../../../core/fast-fetch';
import { sleep } from '../../../core/scroll';
import { BLOCKED_MARKER_PREFIX } from '../../../core/session-state';
import type { DashboardNavigateTabResponse } from '../../../shared/protocol';
import type { FieldDef, ScrapedRow, SelectionPreview, SessionState, TargetTab } from '../../../shared/types';
import { getAllSessionRows, putRows } from '../../../storage/db';
import { enrichDetailRowWithAiIfNeeded } from './ai-enrichment';
import { rebuildSessionOpfsExports } from './exporters';
import {
  WorkerTabPool,
  assertRunTabAlive,
  checkpoint,
  getInterruptReason,
  handleInterrupt,
  interruptibleSleep,
  navigateTo,
  setTabAssetBlockingSafe,
  waitForReady,
  type CrawlRunnerContext
} from './runner-base';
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
  type DetailSamplingProgress
} from './types';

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

  const previewWindow = allRows.slice(0, 500).map((r) => r.data);
  const fingerprintToPreviewIdx = new Map<string, number>();
  for (let idx = 0; idx < Math.min(allRows.length, 500); idx++) {
    fingerprintToPreviewIdx.set(allRows[idx].fingerprint, idx);
  }
  ctx.setSessionRows([...previewWindow]);

  const ext = ctx.getExtensionSettings();
  const blockHeavyAssets = ext.blockHeavyAssets !== false;
  const allowFastFetch = ext.enableFastFetch !== false && !isSandbox;
  const includeAiFallback = Boolean(ext.enableBuiltInAiFallback);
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
            let compactText: string | undefined;

            if (allowFastFetch && spaTracker.shouldTryFastFetch() && !(session.config.preExtractActions?.length)) {
              fastFetchAttempted = true;
              const fetched = await fetchHtmlPage(url, session.config.config.timeoutMs);
              if (fetched.ok) {
                const fastEval = evaluateFastDetailHtml(
                  fetched.html,
                  fetched.finalUrl,
                  configuredFields,
                  includeAiFallback
                );
                if (fastEval.usable) {
                  detailData = fastEval.row;
                  compactText = fastEval.compactText;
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
                stabilityTimeoutMs: Math.min(4000, session.config.config.timeoutMs),
                preExtractActions: session.config.preExtractActions,
                includePageText: includeAiFallback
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
              compactText = typeof res.value?.extraction?.compactText === 'string'
                ? res.value.extraction.compactText
                : undefined;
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

            const finalData = await enrichDetailRowWithAiIfNeeded(
              ext,
              configuredFields,
              detailData || {},
              compactText,
              resolvedUrl,
              session.config.config.timeoutMs
            );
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
              success = true;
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
    const url = getRowDetailUrl(row, detailUrlFieldId, preview.pageUrl, draftFields);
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
  const hasPreActions = Boolean(settings.preExtractActions && settings.preExtractActions.length > 0);
  const allowFastFetch = ext.enableFastFetch !== false && !tab.incognito && !ext.sandboxIncognito && !hasPreActions;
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
          stabilityTimeoutMs: Math.min(4000, settings.timeoutMs),
          preExtractActions: settings.preExtractActions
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
            waitForStability: false,
            preExtractActions: settings.preExtractActions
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
