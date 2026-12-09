import { PROTOCOL_VERSION, type BackgroundToContentMessage, type DashboardExtractPageResponse as ContentExtractPageResponse, type DashboardNextResponse as ContentNextResponse, type ContentToBackgroundResponse, type ContentPickerResultMessage } from '../shared/protocol';
import { buildSelectionPreview, extractRows } from '../core/extract';

const HOVER_OUTLINE = '2px solid #2f7df6';
const SELECTED_OUTLINE = '2px solid #1f7a4d';

let pickerActive = false;
let hovered: Element[] = [];
let selected: Element[] = [];
let overlay: HTMLDivElement | null = null;

function clearOutlined(items: Element[]) {
  for (const el of items) (el as HTMLElement).style.outline = '';
}

function clearHighlights() {
  clearOutlined(hovered);
  clearOutlined(selected);
  hovered = [];
  selected = [];
}

function ensureOverlay() {
  if (overlay) return overlay;
  overlay = document.createElement('div');
  overlay.style.position = 'fixed';
  overlay.style.zIndex = '2147483647';
  overlay.style.top = '12px';
  overlay.style.right = '12px';
  overlay.style.maxWidth = '320px';
  overlay.style.padding = '10px 12px';
  overlay.style.background = '#17211a';
  overlay.style.color = '#fff';
  overlay.style.font = '12px/1.4 ui-sans-serif, system-ui, sans-serif';
  overlay.style.borderRadius = '8px';
  overlay.style.boxShadow = '0 6px 20px rgba(0,0,0,.25)';
  overlay.style.pointerEvents = 'none';
  overlay.textContent = 'OpenScrape picker: hover an item, click to select. Esc to cancel.';
  document.documentElement.appendChild(overlay);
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

function onMove(event: MouseEvent) {
  if (!pickerActive) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (overlay && target === overlay) return;
  clearOutlined(hovered);
  try {
    const preview = buildSelectionPreview(target, 1);
    hovered = Array.from(document.querySelectorAll(preview.itemSelector)).slice(0, 60);
  } catch {
    hovered = [target];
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
    sendResult({ type: 'CONTENT_PICKER_RESULT', ok: false, error: 'Picker cancelled' });
  }
}

function onClick(event: MouseEvent) {
  if (!pickerActive) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  event.preventDefault();
  event.stopPropagation();
  try {
    const preview = buildSelectionPreview(target, 10);
    clearHighlights();
    selected = Array.from(document.querySelectorAll(preview.itemSelector)).slice(0, 50);
    highlight(selected, SELECTED_OUTLINE);
    stopPicker();
    setTimeout(() => {
      clearOutlined(selected);
      selected = [];
    }, 1500);
    sendResult({ type: 'CONTENT_PICKER_RESULT', ok: true, preview });
  } catch (error) {
    clearHighlights();
    stopPicker();
    const message = error instanceof Error ? error.message : String(error);
    sendResult({ type: 'CONTENT_PICKER_RESULT', ok: false, error: message });
  }
}

function startPicker() {
  if (pickerActive) return;
  pickerActive = true;
  ensureOverlay();
  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKey, true);
}

function detectBlockedReason(): string | undefined {
  const title = (document.title || '').toLowerCase();
  const body = (document.body?.innerText || '').slice(0, 5000).toLowerCase();
  const text = `${title}\n${body}`;
  const patterns: Array<[RegExp, string]> = [
    [/captcha|recaptcha|hcaptcha|cloudflare/, 'captcha/block challenge detected'],
    [/unusual traffic|verify you are human|are you a robot/, 'bot verification detected'],
    [/access denied|forbidden|403/, 'access denied page detected'],
    [/too many requests|rate limit|429/, 'rate limit detected'],
    [/sign in|log in|login required/, 'login wall detected']
  ];
  for (const [re, reason] of patterns) {
    if (re.test(text)) return reason;
  }
  return undefined;
}

async function waitForChange(itemSelector: string, beforeCount: number, beforeFirst: string, timeoutMs: number): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const items = Array.from(document.querySelectorAll(itemSelector));
    const count = items.length;
    const first = (items[0]?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (count !== beforeCount || (first && first !== beforeFirst)) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function clickNext(nextSelector: string, itemSelector: string, timeoutMs: number): Promise<ContentNextResponse> {
  try {
    const blocked = detectBlockedReason();
    if (blocked) return { ok: true, value: { changed: false, blocked, url: location.href } };
    const beforeItems = Array.from(document.querySelectorAll(itemSelector));
    const beforeCount = beforeItems.length;
    const beforeFirst = (beforeItems[0]?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    const el = document.querySelector(nextSelector) as HTMLElement | null;
    if (!el) return { ok: true, value: { changed: false, url: location.href } };
    el.click();
    const changed = await waitForChange(itemSelector, beforeCount, beforeFirst, timeoutMs);
    return { ok: true, value: { changed, blocked: detectBlockedReason(), url: location.href } };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function scrollNext(itemSelector: string, timeoutMs: number): Promise<ContentNextResponse> {
  try {
    const blocked = detectBlockedReason();
    if (blocked) return { ok: true, value: { changed: false, blocked, url: location.href } };
    const beforeItems = Array.from(document.querySelectorAll(itemSelector));
    const beforeCount = beforeItems.length;
    const beforeFirst = (beforeItems[0]?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' as ScrollBehavior });
    const changed = await waitForChange(itemSelector, beforeCount, beforeFirst, timeoutMs);
    return { ok: true, value: { changed, blocked: detectBlockedReason(), url: location.href } };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  runAt: 'document_idle',
  main() {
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
      if (message?.type === 'CONTENT_START_PICKER') {
        startPicker();
        return Promise.resolve({ ok: true });
      }
      if (message?.type === 'CONTENT_PREVIEW_SELECTION') {
        try {
          const { rows, itemCount } = extractRows(document, message.itemSelector, message.fields);
          return Promise.resolve({
            ok: true,
            value: {
              preview: {
                itemSelector: message.itemSelector,
                itemCount,
                fields: message.fields,
                rows: rows.slice(0, 10),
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
          const blocked = detectBlockedReason();
          const { rows } = extractRows(document, message.itemSelector, message.fields);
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
      if (message?.type === 'CONTENT_CLICK_NEXT') {
        return clickNext(message.nextSelector, message.itemSelector, message.timeoutMs);
      }
      if (message?.type === 'CONTENT_SCROLL_NEXT') {
        return scrollNext(message.itemSelector, message.timeoutMs);
      }
      return;
    });
  }
});
