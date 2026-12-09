import { PROTOCOL_VERSION, type BackgroundToContentMessage, type ContentToBackgroundResponse, type ContentPickerResultMessage } from '../shared/protocol';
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
    // keep selected outline briefly visible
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
      return;
    });
  }
});
