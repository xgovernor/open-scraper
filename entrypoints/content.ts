import {
  PROTOCOL_VERSION,
  type BackgroundToContentMessage,
  type ContentPickerResultMessage,
  type ContentToBackgroundResponse,
  type DashboardAutoInspectResponse,
  type DashboardExtractPageResponse as ContentExtractPageResponse,
  type DashboardHighlightResponse,
  type DashboardNextResponse as ContentNextResponse
} from '../shared/protocol';
import { autoInspectPage, buildSelectionPreview, extractRows, findItemsWithHealing } from '../core/extract';
import { extractDetailRecord, suggestDetailFields } from '../core/detail';
import { captureElementDna, detectNextButton, resolveNextButton } from '../core/dna';
import { normalizeText } from '../core/normalize';
import { isElementDisabled, selectorForNextButton } from '../core/selector';
import type { ContainerDna, ElementDna } from '../shared/types';

const HOVER_OUTLINE = '2px solid #2f7df6';
const SELECTED_OUTLINE = '2px solid #1f7a4d';

let pickerActive = false;
let pickerMode: 'item' | 'next' = 'item';
let hovered: Element[] = [];
let selected: Element[] = [];
let highlightTimer: ReturnType<typeof setTimeout> | undefined;
let overlay: HTMLDivElement | null = null;

function clearOutlined(items: Element[]) {
  for (const el of items) (el as HTMLElement).style.outline = '';
}

function clearHighlights() {
  if (highlightTimer) {
    clearTimeout(highlightTimer);
    highlightTimer = undefined;
  }
  clearOutlined(hovered);
  clearOutlined(selected);
  hovered = [];
  selected = [];
}

function ensureOverlay(text: string) {
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.style.position = 'fixed';
    overlay.style.zIndex = '2147483647';
    overlay.style.top = '12px';
    overlay.style.right = '12px';
    overlay.style.maxWidth = '340px';
    overlay.style.padding = '10px 12px';
    overlay.style.background = '#17211a';
    overlay.style.color = '#fff';
    overlay.style.font = '12px/1.4 ui-sans-serif, system-ui, sans-serif';
    overlay.style.borderRadius = '8px';
    overlay.style.boxShadow = '0 6px 20px rgba(0,0,0,.25)';
    overlay.style.pointerEvents = 'none';
    document.documentElement.appendChild(overlay);
  }
  overlay.textContent = text;
  return overlay;
}

function removeOverlay() {
  overlay?.remove();
  overlay = null;
}

function stopPicker() {
  pickerActive = false;
  document.removeEventListener('mousemove', onMove, true);
  document.removeEventListener('click', onClick, true);
  document.removeEventListener('keydown', onKey, true);
  removeOverlay();
}

function highlight(items: Element[], outline: string) {
  for (const el of items) (el as HTMLElement).style.outline = outline;
}

function flashSelector(itemSelector: string, scrollIntoView = false): number {
  clearHighlights();
  let items: Element[] = [];
  try {
    items = Array.from(document.querySelectorAll(itemSelector));
  } catch {
    items = [];
  }
  selected = items.slice(0, 50);
  highlight(selected, SELECTED_OUTLINE);
  if (scrollIntoView && selected[0]) {
    try {
      selected[0].scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch {
      // ignore
    }
  }
  highlightTimer = setTimeout(() => {
    clearOutlined(selected);
    selected = [];
    highlightTimer = undefined;
  }, 1800);
  return items.length;
}

function onMove(event: MouseEvent) {
  if (!pickerActive) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (overlay && target === overlay) return;
  clearOutlined(hovered);
  if (pickerMode === 'next') {
    const clickable = target.closest('a, button, [role="button"], input[type="button"], input[type="submit"]') ?? target;
    hovered = [clickable];
  } else {
    try {
      const preview = buildSelectionPreview(target, 1);
      hovered = Array.from(document.querySelectorAll(preview.itemSelector)).slice(0, 60);
    } catch {
      hovered = [target];
    }
  }
  highlight(hovered, HOVER_OUTLINE);
}

function sendResult(message: ContentPickerResultMessage) {
  void browser.runtime.sendMessage(message);
}

function onKey(event: KeyboardEvent) {
  if (!pickerActive) return;
  if (event.key === 'Escape') {
    clearHighlights();
    stopPicker();
    sendResult({ type: 'CONTENT_PICKER_RESULT', ok: false, mode: pickerMode, error: 'PICKER_CANCELLED' });
  }
}

function onClick(event: MouseEvent) {
  if (!pickerActive) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  event.preventDefault();
  event.stopPropagation();
  const mode = pickerMode;
  try {
    if (mode === 'next') {
      const clickable = target.closest('a, button, [role="button"], input[type="button"], input[type="submit"]') ?? target;
      const nextDna = captureElementDna(clickable, document);
      const nextSelector = selectorForNextButton(clickable, document);
      clearHighlights();
      selected = [clickable];
      highlight(selected, SELECTED_OUTLINE);
      stopPicker();
      highlightTimer = setTimeout(() => {
        clearOutlined(selected);
        selected = [];
      }, 1500);
      sendResult({ type: 'CONTENT_PICKER_RESULT', ok: true, mode: 'next', nextSelector, nextDna });
      return;
    }

    const preview = buildSelectionPreview(target, 50);
    stopPicker();
    flashSelector(preview.itemSelector, false);
    sendResult({ type: 'CONTENT_PICKER_RESULT', ok: true, mode: 'item', preview });
  } catch (error) {
    clearHighlights();
    stopPicker();
    const message = error instanceof Error ? error.message : String(error);
    sendResult({ type: 'CONTENT_PICKER_RESULT', ok: false, mode, error: message });
  }
}

function startPicker(mode: 'item' | 'next' = 'item', promptText?: string) {
  if (pickerActive) {
    const oldMode = pickerMode;
    stopPicker();
    sendResult({ type: 'CONTENT_PICKER_RESULT', ok: false, mode: oldMode, error: 'Picker replaced by a new picker request.' });
  }
  pickerActive = true;
  pickerMode = mode;
  ensureOverlay(
    promptText ||
      (mode === 'next'
        ? 'OpenScrape: Click the "Next" button or link on the page (Esc to cancel).'
        : 'OpenScrape: Hover over an item and click to select (Esc to cancel).')
  );
  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKey, true);
}

function detectBlockedReason(extractedCount = 0): string | undefined {
  if (extractedCount > 0) return undefined;

  const title = (document.title || '').trim().toLowerCase();
  const body = (document.body?.innerText || '').trim().slice(0, 3000).toLowerCase();

  if (document.querySelector('#cf-challenge-running, .cf-browser-verification, #challenge-form')) {
    return 'captcha';
  }
  if (/^(just a moment|attention required)/i.test(title) || /\b(cloudflare|captcha)\b/i.test(title)) {
    return 'captcha';
  }
  if (/^(access denied|403 forbidden|forbidden)\b/i.test(title)) {
    return 'access_denied';
  }
  if (/^(429|too many requests)\b/i.test(title)) {
    return 'rate_limit';
  }
  if (body.length < 1500) {
    if (/unusual traffic|verify you are human|are you a robot/.test(body)) {
      return 'bot_verification';
    }
    if (/access denied|403 forbidden/.test(body)) {
      return 'access_denied';
    }
    if (/too many requests|rate limit exceeded/.test(body)) {
      return 'rate_limit';
    }
  }
  const hasPasswordInput = document.querySelector('input[type="password"]') !== null;
  if (hasPasswordInput && (/\b(sign in|log in|login)\b/i.test(title) || body.length < 1500)) {
    return 'login_wall';
  }
  return undefined;
}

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
  return { count, first, url: location.href, blocked: detectBlockedReason(count) };
}

async function clickNext(
  nextSelector: string,
  nextDna: ElementDna | undefined,
  itemSelector: string,
  itemDna: ContainerDna | undefined
): Promise<ContentNextResponse> {
  try {
    const beforeItems = findItemsWithHealing(document, itemSelector, itemDna);
    const blockedBefore = detectBlockedReason(beforeItems.length);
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

function findScrollableContainer(item: Element | undefined): HTMLElement | null {
  let cur = item?.parentElement ?? null;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const style = getComputedStyle(cur);
    if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && cur.scrollHeight > cur.clientHeight + 20) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

async function scrollNext(
  itemSelector: string,
  itemDna: ContainerDna | undefined,
  timeoutMs: number
): Promise<ContentNextResponse> {
  try {
    const beforeItems = findItemsWithHealing(document, itemSelector, itemDna);
    const beforeCount = beforeItems.length;
    const blockedBefore = detectBlockedReason(beforeCount);
    if (blockedBefore) return { ok: true, value: { changed: false, blocked: blockedBefore, url: location.href } };
    const beforeFirst = normalizeText(beforeItems[0]?.textContent).slice(0, 200);

    const container = findScrollableContainer(beforeItems[0]);
    if (container) {
      container.scrollTo({ top: container.scrollHeight, behavior: 'instant' as ScrollBehavior });
    }
    const maxHeight = Math.max(document.body?.scrollHeight ?? 0, document.documentElement?.scrollHeight ?? 0);
    window.scrollTo({ top: maxHeight, behavior: 'instant' as ScrollBehavior });

    const { changed } = await waitForChange(itemSelector, itemDna, beforeCount, beforeFirst, location.href, timeoutMs);
    const afterCount = findItemsWithHealing(document, itemSelector, itemDna).length;
    return { ok: true, value: { changed, blocked: detectBlockedReason(afterCount), url: location.href } };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  runAt: 'document_idle',
  main() {
    const win = window as unknown as { __openscrapeInitialized?: boolean };
    if (win.__openscrapeInitialized) return;
    win.__openscrapeInitialized = true;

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
      if (message?.type === 'CONTENT_PICK_NEXT') {
        startPicker('next', message.promptText);
        return Promise.resolve({ ok: true });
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
        try {
          const { rows } = extractRows(document, message.itemSelector, message.fields, message.itemDna);
          const blocked = detectBlockedReason(rows.length);
          const response: ContentExtractPageResponse = {
            ok: true,
            value: {
              blocked,
              extraction: { url: location.href, title: document.title || location.href, rows }
            }
          };
          return Promise.resolve(response);
        } catch (error) {
          return Promise.resolve({ ok: false, error: error instanceof Error ? error.message : String(error) } satisfies ContentExtractPageResponse);
        }
      }
      if (message?.type === 'CONTENT_SUGGEST_DETAIL_FIELDS') {
        try {
          const blocked = detectBlockedReason(1);
          const fields = suggestDetailFields(document, message.maxFields ?? 24);
          return Promise.resolve({ ok: true, value: { fields, pageUrl: location.href, pageTitle: document.title || location.href, blocked } });
        } catch (error) {
          return Promise.resolve({ ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (message?.type === 'CONTENT_EXTRACT_DETAIL_PAGE') {
        try {
          const row = extractDetailRecord(document, message.fields);
          const nonEmpty = Object.values(row).some((v) => String(v || '').trim().length > 0);
          const blocked = detectBlockedReason(nonEmpty ? 1 : 0);
          return Promise.resolve({
            ok: true,
            value: {
              blocked,
              extraction: { url: location.href, title: document.title || location.href, row }
            }
          });
        } catch (error) {
          return Promise.resolve({ ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (message?.type === 'CONTENT_PAGE_SNAPSHOT') {
        return Promise.resolve({ ok: true, value: getPageSnapshot(message.itemSelector, message.itemDna) });
      }
      if (message?.type === 'CONTENT_CLICK_NEXT') {
        return clickNext(message.nextSelector, message.nextDna, message.itemSelector, message.itemDna);
      }
      if (message?.type === 'CONTENT_SCROLL_NEXT') {
        return scrollNext(message.itemSelector, message.itemDna, message.timeoutMs);
      }
      if (message?.type === 'CONTENT_GET_NETWORK_LOG') {
        try {
          const cap = (s: string, max = 2048) => (s.length > max ? s.slice(0, max) + '…' : s);
          const nav = (performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]).map((e) => ({
            name: cap(e.name),
            url: cap(e.name),
            initiatorType: e.initiatorType || 'navigation',
            startTime: Math.round(e.startTime),
            duration: Math.round(e.duration),
            transferSize: e.transferSize,
            encodedBodySize: e.encodedBodySize,
            decodedBodySize: e.decodedBodySize,
            responseStatus: (e as any).responseStatus,
            nextHopProtocol: e.nextHopProtocol,
            type: e.type
          }));
          const resources = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
            .slice(-300)
            .map((e) => ({
              name: cap(e.name),
              url: cap(e.name),
              initiatorType: e.initiatorType,
              startTime: Math.round(e.startTime),
              duration: Math.round(e.duration),
              transferSize: e.transferSize,
              encodedBodySize: e.encodedBodySize,
              decodedBodySize: e.decodedBodySize,
              responseStatus: (e as any).responseStatus,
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
