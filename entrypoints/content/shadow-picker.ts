import { buildDetailFieldFromElement } from '../../core/detail';
import { captureElementDna, findNearbyLabelText } from '../../core/dna';
import { buildSelectionPreview } from '../../core/extract';
import { normalizeText } from '../../core/normalize';
import { selectorForNextButton } from '../../core/selector';
import { getSameOriginIframeDocument, querySelectorShadowAll } from '../../core/shadow';
import type { ContentPickerResultMessage } from '../../shared/protocol';

export type PickerMode = 'item' | 'next' | 'detail' | 'action';

const HOVER_OUTLINE = '2px solid #2f7df6';
const SELECTED_OUTLINE = '2px solid #1f7a4d';

let pickerActive = false;
let pickerMode: PickerMode = 'item';
let pickerBasePrompt = '';
let hovered: Element[] = [];
let selected: Element[] = [];
let highlightTimer: ReturnType<typeof setTimeout> | undefined;
let overlay: HTMLDivElement | null = null;
let listenedDocs: Document[] = [];

function clearOutlined(items: Element[]) {
  for (const el of items) {
    try {
      (el as HTMLElement).style.outline = '';
    } catch {
      // ignore detached elements
    }
  }
}

export function clearHighlights() {
  if (highlightTimer) {
    clearTimeout(highlightTimer);
    highlightTimer = undefined;
  }
  clearOutlined(hovered);
  clearOutlined(selected);
  hovered = [];
  selected = [];
}

function highlight(items: Element[], outline: string) {
  for (const el of items) {
    try {
      (el as HTMLElement).style.outline = outline;
    } catch {
      // ignore read-only elements
    }
  }
}

function ensureOverlay(text: string) {
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = '__openscrape_picker_overlay';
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

export function stopPicker() {
  pickerActive = false;
  for (const doc of listenedDocs) {
    doc.removeEventListener('mousemove', onMove, true);
    doc.removeEventListener('click', onClick, true);
    doc.removeEventListener('keydown', onKey, true);
  }
  listenedDocs = [];
  removeOverlay();
}

export function flashSelector(itemSelector: string, scrollIntoView = false): number {
  clearHighlights();
  let items: Element[] = [];
  try {
    items = querySelectorShadowAll(document, itemSelector, true);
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

function resolveDeepestTarget(event: MouseEvent): Element | null {
  if (typeof event.composedPath === 'function') {
    for (const node of event.composedPath()) {
      if (node instanceof Element) {
        if (overlay && (node === overlay || overlay.contains(node))) return null;
        return node;
      }
    }
  }
  const t = event.target;
  if (t instanceof Element) {
    if (overlay && (t === overlay || overlay.contains(t))) return null;
    return t;
  }
  return null;
}

function sendResult(message: ContentPickerResultMessage) {
  void browser.runtime.sendMessage(message);
}

function onMove(event: MouseEvent) {
  if (!pickerActive) return;
  const target = resolveDeepestTarget(event);
  if (!target) return;

  clearOutlined(hovered);
  if (pickerMode === 'next' || pickerMode === 'action') {
    const clickable = target.closest('a, button, [role="button"], input[type="button"], input[type="submit"]') ?? target;
    hovered = [clickable];
  } else if (pickerMode === 'detail') {
    hovered = [target];
    const label = findNearbyLabelText(target);
    const previewText = normalizeText(
      target.textContent || target.getAttribute('alt') || target.getAttribute('src') || ''
    ).slice(0, 60);
    if (overlay) {
      const hint = label ? `${label}: ${previewText || '...'}` : previewText;
      overlay.textContent = hint ? `${pickerBasePrompt}\n${hint}` : pickerBasePrompt;
      overlay.style.whiteSpace = 'pre-line';
    }
  } else {
    try {
      const preview = buildSelectionPreview(target, 1);
      hovered = querySelectorShadowAll(document, preview.itemSelector, true).slice(0, 60);
      if (hovered.length === 0) hovered = [target];
    } catch {
      hovered = [target];
    }
  }
  highlight(hovered, HOVER_OUTLINE);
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
  const target = resolveDeepestTarget(event);
  if (!target) return;
  event.preventDefault();
  event.stopPropagation();
  const mode = pickerMode;
  const docRoot = target.ownerDocument || document;

  try {
    if (mode === 'next') {
      const clickable = target.closest('a, button, [role="button"], input[type="button"], input[type="submit"]') ?? target;
      const nextDna = captureElementDna(clickable, docRoot);
      const nextSelector = selectorForNextButton(clickable, docRoot);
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

    if (mode === 'action') {
      const clickable = target.closest('a, button, [role="button"], input[type="button"], input[type="submit"], summary') ?? target;
      const actionDna = captureElementDna(clickable, docRoot);
      const actionSelector = selectorForNextButton(clickable, docRoot);
      const actionLabel = normalizeText(
        clickable.textContent || clickable.getAttribute('aria-label') || clickable.getAttribute('title') || 'Click'
      ).slice(0, 48) || 'Click';
      clearHighlights();
      selected = [clickable];
      highlight(selected, SELECTED_OUTLINE);
      stopPicker();
      highlightTimer = setTimeout(() => {
        clearOutlined(selected);
        selected = [];
      }, 1500);
      sendResult({
        type: 'CONTENT_PICKER_RESULT',
        ok: true,
        mode: 'action',
        actionSelector,
        actionDna,
        actionLabel
      });
      return;
    }

    if (mode === 'detail') {
      const { field, sampleValue } = buildDetailFieldFromElement(target, docRoot);
      clearHighlights();
      selected = [target];
      highlight(selected, SELECTED_OUTLINE);
      stopPicker();
      highlightTimer = setTimeout(() => {
        clearOutlined(selected);
        selected = [];
      }, 1500);
      sendResult({
        type: 'CONTENT_PICKER_RESULT',
        ok: true,
        mode: 'detail',
        detailField: field,
        sampleValue
      });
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

export function startPicker(mode: PickerMode = 'item', promptText?: string) {
  if (pickerActive) {
    const oldMode = pickerMode;
    stopPicker();
    sendResult({
      type: 'CONTENT_PICKER_RESULT',
      ok: false,
      mode: oldMode,
      error: 'Picker replaced by a new picker request.'
    });
  }
  pickerActive = true;
  pickerMode = mode;
  pickerBasePrompt =
    promptText ||
    (mode === 'next'
      ? 'OpenScrape: Click the "Next" or "Load More" button on the page (Esc to cancel).'
      : mode === 'action'
        ? 'OpenScrape: Click the button/trigger to run before scraping (Esc to cancel).'
        : mode === 'detail'
          ? 'OpenScrape: Click any value on this detail page to capture it as a column (Esc to cancel).'
          : 'OpenScrape: Hover over an item and click to select (Esc to cancel).');
  ensureOverlay(pickerBasePrompt);

  const docs: Document[] = [document];
  for (const frame of Array.from(document.querySelectorAll('iframe'))) {
    const fDoc = getSameOriginIframeDocument(frame);
    if (fDoc && !docs.includes(fDoc)) docs.push(fDoc);
  }
  listenedDocs = docs;
  for (const doc of docs) {
    doc.addEventListener('mousemove', onMove, true);
    doc.addEventListener('click', onClick, true);
    doc.addEventListener('keydown', onKey, true);
  }
}
