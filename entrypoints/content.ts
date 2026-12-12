import {
  PROTOCOL_VERSION,
  type BackgroundToContentMessage,
  type ContentToBackgroundResponse,
  type DashboardAutoInspectResponse,
  type DashboardExtractPageResponse as ContentExtractPageResponse,
  type DashboardHighlightResponse,
  type DashboardNextResponse as ContentNextResponse
} from '../shared/protocol';
import {
  detectBlockedReason,
  detectDetailBlockedReason,
  hasSubstantialDetailFields,
  hasSubstantialDetailRow
} from '../core/blocked';
import { extractDetailRecord, suggestDetailFields } from '../core/detail';
import { detectNextButton, resolveNextButton } from '../core/dna';
import { autoInspectPage, extractRows, findItemsWithHealing } from '../core/extract';
import { normalizeText } from '../core/normalize';
import { compactPageTextForAi } from '../core/readability-helper';
import { isElementDisabled, selectorForNextButton } from '../core/selector';
import { waitForDomStability } from '../core/stability';
import { findScrollableListContainer } from '../core/virtual-scroll';
import type { ContainerDna, ElementDna } from '../shared/types';
import { clickLoadMore, executePreExtractActions } from './content/actions';
import { flashSelector, startPicker } from './content/shadow-picker';
import { runVirtualScrollStep } from './content/virtual-observer';

async function waitForChange(
  itemSelector: string,
  itemDna: ContainerDna | undefined,
  beforeCount: number,
  beforeFirst: string,
  beforeUrl: string,
  timeoutMs: number
): Promise<{ changed: boolean; navigating: boolean }> {
  const started = Date.now();
  let navigating = false;
  const onLeave = () => {
    navigating = true;
  };
  window.addEventListener('pagehide', onLeave, { once: true });
  window.addEventListener('beforeunload', onLeave, { once: true });

  try {
    while (Date.now() - started < timeoutMs) {
      if (navigating || location.href !== beforeUrl) {
        return { changed: true, navigating };
      }
      const items = findItemsWithHealing(document, itemSelector, itemDna);
      const count = items.length;
      const first = normalizeText(items[0]?.textContent).slice(0, 200);
      if (count !== beforeCount || (first && first !== beforeFirst)) {
        return { changed: true, navigating: false };
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    return { changed: false, navigating };
  } finally {
    window.removeEventListener('pagehide', onLeave);
    window.removeEventListener('beforeunload', onLeave);
  }
}

function getPageSnapshot(itemSelector: string, itemDna?: ContainerDna): { count: number; first: string; url: string; blocked?: string } {
  const items = findItemsWithHealing(document, itemSelector, itemDna);
  const count = items.length;
  const first = normalizeText(items[0]?.textContent).slice(0, 200);
  return { count, first, url: location.href, blocked: detectBlockedReason(document, count) };
}

async function clickNext(
  nextSelector: string,
  nextDna: ElementDna | undefined,
  itemSelector: string,
  itemDna: ContainerDna | undefined
): Promise<ContentNextResponse> {
  try {
    const beforeItems = findItemsWithHealing(document, itemSelector, itemDna);
    const blockedBefore = detectBlockedReason(document, beforeItems.length);
    if (blockedBefore) return { ok: true, value: { changed: false, blocked: blockedBefore, url: location.href } };
    const el = resolveNextButton(nextSelector, nextDna, document, location.href);
    if (!el || isElementDisabled(el)) {
      return { ok: true, value: { changed: false, url: location.href } };
    }
    el.click();
    return { ok: true, value: { changed: true, url: location.href } };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function scrollNext(
  itemSelector: string,
  itemDna: ContainerDna | undefined,
  timeoutMs: number
): Promise<ContentNextResponse> {
  try {
    const beforeItems = findItemsWithHealing(document, itemSelector, itemDna);
    const beforeCount = beforeItems.length;
    const blockedBefore = detectBlockedReason(document, beforeCount);
    if (blockedBefore) return { ok: true, value: { changed: false, blocked: blockedBefore, url: location.href } };
    const beforeFirst = normalizeText(beforeItems[0]?.textContent).slice(0, 200);

    const container = findScrollableListContainer(document, itemSelector, itemDna);
    if (container) {
      container.scrollTo({ top: container.scrollHeight, behavior: 'instant' as ScrollBehavior });
    }
    const maxHeight = Math.max(document.body?.scrollHeight ?? 0, document.documentElement?.scrollHeight ?? 0);
    window.scrollTo({ top: maxHeight, behavior: 'instant' as ScrollBehavior });

    const { changed } = await waitForChange(itemSelector, itemDna, beforeCount, beforeFirst, location.href, timeoutMs);
    const afterCount = findItemsWithHealing(document, itemSelector, itemDna).length;
    return { ok: true, value: { changed, blocked: detectBlockedReason(document, afterCount), url: location.href } };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export default defineContentScript({
  registration: 'runtime',
  main() {
    const win = window as unknown as { __openscrapeInitialized?: boolean };
    if (win.__openscrapeInitialized) return;
    win.__openscrapeInitialized = true;

    window.addEventListener('message', (event: MessageEvent) => {
      if (event.source !== window) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || data.__openscrapeApiCapture !== true) return;
      if (typeof data.url !== 'string' || typeof data.text !== 'string') return;
      void browser.runtime
        .sendMessage({
          type: 'CONTENT_API_CAPTURED',
          url: data.url,
          method: typeof data.method === 'string' ? data.method : 'GET',
          status: typeof data.status === 'number' ? data.status : 200,
          contentType: typeof data.contentType === 'string' ? data.contentType : 'application/json',
          text: data.text,
          pageUrl: window.location.href,
          pageTitle: document.title || window.location.href
        })
        .catch(() => {});
    });

    browser.runtime.onMessage.addListener((message: BackgroundToContentMessage) => {
      if (message?.type === 'CONTENT_PING') {
        const response: ContentToBackgroundResponse = {
          type: 'CONTENT_PONG',
          version: PROTOCOL_VERSION,
          pageUrl: window.location.href,
          pageTitle: document.title || window.location.href
        };
        return Promise.resolve(response);
      }
      if (message?.type === 'CONTENT_AUTO_INSPECT') {
        try {
          const candidates = autoInspectPage(document, message.maxRows ?? 50, 8);
          if (candidates[0] && message.highlight !== false) {
            flashSelector(candidates[0].itemSelector, false);
          }
          let suggestedNext: { selector: string; dna: ElementDna } | undefined;
          if (message.detectNext) {
            const next = detectNextButton(document);
            if (next) {
              suggestedNext = {
                selector: selectorForNextButton(next.element, document),
                dna: next.dna
              };
            }
          }
          return Promise.resolve({
            ok: true,
            value: { candidates, suggestedNext }
          } satisfies DashboardAutoInspectResponse);
        } catch (error) {
          return Promise.resolve({
            ok: false,
            error: error instanceof Error ? error.message : String(error)
          } satisfies DashboardAutoInspectResponse);
        }
      }
      if (message?.type === 'CONTENT_HIGHLIGHT_SELECTOR') {
        const count = flashSelector(message.itemSelector, true);
        return Promise.resolve({ ok: true, value: { count } } satisfies DashboardHighlightResponse);
      }
      if (message?.type === 'CONTENT_START_PICKER') {
        startPicker('item', message.promptText);
        return Promise.resolve({ ok: true });
      }
      if (message?.type === 'CONTENT_PICK_LIST_COLUMN') {
        startPicker('column', message.promptText, {
          itemSelector: message.itemSelector,
          itemDna: message.itemDna,
          existingFields: message.existingFields
        });
        return Promise.resolve({ ok: true });
      }
      if (message?.type === 'CONTENT_PICK_NEXT') {
        startPicker('next', message.promptText);
        return Promise.resolve({ ok: true });
      }
      if (message?.type === 'CONTENT_PICK_DETAIL_FIELD') {
        startPicker('detail', message.promptText);
        return Promise.resolve({ ok: true });
      }
      if (message?.type === 'CONTENT_PICK_ACTION') {
        startPicker('action', message.promptText);
        return Promise.resolve({ ok: true });
      }
      if (message?.type === 'CONTENT_RUN_PRE_ACTIONS') {
        return executePreExtractActions(document, message.actions)
          .then((executed) => ({ ok: true as const, value: { executed } }))
          .catch((error) => ({ ok: false as const, error: error instanceof Error ? error.message : String(error) }));
      }
      if (message?.type === 'CONTENT_PREVIEW_SELECTION') {
        try {
          const { rows, itemCount } = extractRows(document, message.itemSelector, message.fields, message.itemDna);
          return Promise.resolve({
            ok: true,
            value: {
              preview: {
                itemSelector: message.itemSelector,
                itemDna: message.itemDna,
                itemCount,
                fields: message.fields,
                rows: rows.slice(0, message.maxRows ?? 50),
                pageUrl: window.location.href,
                pageTitle: document.title || window.location.href
              }
            }
          });
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          return Promise.resolve({ ok: false, error: msg });
        }
      }
      if (message?.type === 'CONTENT_EXTRACT_PAGE') {
        return (async (): Promise<ContentExtractPageResponse> => {
          try {
            if (message.waitForItems) {
              await waitForDomStability(document, {
                maxWaitMs: Math.min(3000, message.waitTimeoutMs ?? 2500),
                quietMs: 250,
                initialStaticQuietMs: 120,
                readySettleMs: 80,
                isReady: () => {
                  const snap = extractRows(document, message.itemSelector, message.fields, message.itemDna);
                  if (snap.rows.length > 0) return true;
                  return Boolean(detectBlockedReason(document, 0));
                }
              });
            }
            if (message.preExtractActions && message.preExtractActions.length > 0) {
              await executePreExtractActions(document, message.preExtractActions);
            }
            const { rows } = extractRows(document, message.itemSelector, message.fields, message.itemDna);
            const blocked = detectBlockedReason(document, rows.length);
            return {
              ok: true,
              value: {
                blocked,
                extraction: { url: location.href, title: document.title || location.href, rows }
              }
            };
          } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
          }
        })();
      }
      if (message?.type === 'CONTENT_SUGGEST_DETAIL_FIELDS') {
        return (async () => {
          try {
            if (message.waitForStability !== false) {
              await waitForDomStability(document, {
                maxWaitMs: Math.min(4000, message.stabilityTimeoutMs ?? 3000),
                readySettleMs: 140,
                isReady: () => {
                  const previewFields = suggestDetailFields(document, 8);
                  if (hasSubstantialDetailFields(previewFields)) return true;
                  return Boolean(detectDetailBlockedReason(document, false));
                }
              });
            }
            if (message.preExtractActions && message.preExtractActions.length > 0) {
              await executePreExtractActions(document, message.preExtractActions);
            }
            const fields = suggestDetailFields(document, message.maxFields ?? 24);
            const blocked = detectDetailBlockedReason(document, hasSubstantialDetailFields(fields));
            return {
              ok: true,
              value: { fields, pageUrl: location.href, pageTitle: document.title || location.href, blocked }
            };
          } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
          }
        })();
      }
      if (message?.type === 'CONTENT_EXTRACT_DETAIL_PAGE') {
        return (async () => {
          try {
            if (message.waitForStability !== false) {
              const targetCount = Math.min(2, Math.max(1, Math.ceil(message.fields.length * 0.5)));
              await waitForDomStability(document, {
                maxWaitMs: Math.min(4000, message.stabilityTimeoutMs ?? 3000),
                readySettleMs: 100,
                isReady: () => {
                  const probe = extractDetailRecord(document, message.fields);
                  let populated = 0;
                  for (const field of message.fields) {
                    if (String(probe[field.id] ?? '').trim().length > 0) populated++;
                  }
                  if (populated >= targetCount) return true;
                  return Boolean(detectDetailBlockedReason(document, populated > 0));
                }
              });
            }
            if (message.preExtractActions && message.preExtractActions.length > 0) {
              await executePreExtractActions(document, message.preExtractActions);
            }
            const row = extractDetailRecord(document, message.fields);
            const blocked = detectDetailBlockedReason(document, hasSubstantialDetailRow(message.fields, row));
            const compactText = message.includePageText ? compactPageTextForAi(document, 6000) : undefined;
            return {
              ok: true,
              value: {
                blocked,
                extraction: {
                  url: location.href,
                  title: document.title || location.href,
                  row,
                  ...(compactText ? { compactText } : {})
                }
              }
            };
          } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
          }
        })();
      }
      if (message?.type === 'CONTENT_PAGE_SNAPSHOT') {
        return Promise.resolve({ ok: true, value: getPageSnapshot(message.itemSelector, message.itemDna) });
      }
      if (message?.type === 'CONTENT_CLICK_NEXT') {
        return clickNext(message.nextSelector, message.nextDna, message.itemSelector, message.itemDna);
      }
      if (message?.type === 'CONTENT_CLICK_LOAD_MORE') {
        return clickLoadMore(message.nextSelector, message.nextDna, message.itemSelector, message.itemDna, message.timeoutMs);
      }
      if (message?.type === 'CONTENT_SCROLL_NEXT') {
        return scrollNext(message.itemSelector, message.itemDna, message.timeoutMs);
      }
      if (message?.type === 'CONTENT_VIRTUAL_SCROLL_STEP') {
        return runVirtualScrollStep(message.itemSelector, message.itemDna, message.fields, message.stepPx, message.timeoutMs);
      }
      if (message?.type === 'CONTENT_GET_NETWORK_LOG') {
        try {
          const nav = (performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]).map((e) => ({
            name: e.name,
            url: e.name,
            initiatorType: e.initiatorType || 'navigation',
            startTime: e.startTime,
            duration: e.duration,
            transferSize: e.transferSize,
            encodedBodySize: e.encodedBodySize,
            decodedBodySize: e.decodedBodySize,
            responseStatus: (e as { responseStatus?: number }).responseStatus,
            nextHopProtocol: e.nextHopProtocol,
            type: e.type
          }));
          const resources = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
            .slice(-500)
            .map((e) => ({
              name: e.name,
              url: e.name,
              initiatorType: e.initiatorType,
              startTime: e.startTime,
              duration: e.duration,
              transferSize: e.transferSize,
              encodedBodySize: e.encodedBodySize,
              decodedBodySize: e.decodedBodySize,
              responseStatus: (e as { responseStatus?: number }).responseStatus,
              nextHopProtocol: e.nextHopProtocol
            }));
          return Promise.resolve({
            ok: true,
            value: { url: location.href, title: document.title || location.href, entries: [...nav, ...resources] }
          });
        } catch (error) {
          return Promise.resolve({ ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
      return;
    });
  }
});
