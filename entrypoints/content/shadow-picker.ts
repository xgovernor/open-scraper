import { buildDetailFieldFromElement } from '../../core/detail';
import { captureElementDna, findNearbyLabelText } from '../../core/dna';
import { buildSelectionPreview } from '../../core/extract';
import { buildListFieldFromElement } from '../../core/extract-fields';
import { findItemsWithHealing } from '../../core/extract-value';
import { normalizeText } from '../../core/normalize';
import { selectorForNextButton } from '../../core/selector';
import { getSameOriginIframeDocument, querySelectorShadowAll } from '../../core/shadow';
import type { ContentPickerResultMessage } from '../../shared/protocol';
import type { ContainerDna, FieldDef } from '../../shared/types';

export type PickerMode = 'item' | 'next' | 'detail' | 'action' | 'column';

export interface ColumnPickerContext {
  itemSelector: string;
  itemDna?: ContainerDna;
  existingFields?: FieldDef[];
}

const HOVER_OUTLINE = '2px solid #2f7df6';
const SELECTED_OUTLINE = '2px solid #1f7a4d';

let pickerActive = false;
let pickerMode: PickerMode = 'item';
let pickerBasePrompt = '';
let columnContext: ColumnPickerContext | null = null;
let hovered: Element[] = [];
let selected: Element[] = [];
let stepHistory: Element[] = [];
let stepIndex = 0;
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

function formatElementLabel(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const cls = Array.from(el.classList || [])
    .filter((c) => c && c.length <= 24)
    .slice(0, 2)
    .map((c) => `.${c}`)
    .join('');
  return `<${tag}${cls}>`;
}

function ensureOverlay(text: string) {
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = '__openscrape_picker_overlay';
    overlay.style.position = 'fixed';
    overlay.style.zIndex = '2147483647';
    overlay.style.top = '12px';
    overlay.style.right = '12px';
    overlay.style.maxWidth = '360px';
    overlay.style.padding = '10px 12px';
    overlay.style.background = '#17211a';
    overlay.style.color = '#fff';
    overlay.style.font = '12px/1.45 ui-sans-serif, system-ui, sans-serif';
    overlay.style.borderRadius = '8px';
    overlay.style.boxShadow = '0 6px 20px rgba(0,0,0,.25)';
    overlay.style.pointerEvents = 'none';
    overlay.style.whiteSpace = 'pre-line';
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
  columnContext = null;
  stepHistory = [];
  stepIndex = 0;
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

function previewHoverTarget(target: Element) {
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
    }
  } else if (pickerMode === 'column' && columnContext) {
    const docRoot = target.ownerDocument || document;
    const items = findItemsWithHealing(docRoot, columnContext.itemSelector, columnContext.itemDna);
    const built = buildListFieldFromElement(target, items, columnContext.existingFields);
    if (built) {
      const matchedCells: Element[] = [];
      for (const item of items.slice(0, 60)) {
        try {
          const cell = built.field.selector === ':scope' ? item : item.querySelector(built.field.selector);
          if (cell) matchedCells.push(cell);
        } catch {
          // ignore
        }
      }
      hovered = matchedCells.length > 0 ? matchedCells : [target];
      if (overlay) {
        const val = built.sampleValue.slice(0, 64) || '—';
        overlay.textContent = `${pickerBasePrompt}\n${built.field.name} (${built.field.kind}, ${matchedCells.length}/${items.length}): ${val}`;
      }
    } else {
      hovered = [target];
      if (overlay) {
        overlay.textContent = `${pickerBasePrompt}\n${formatElementLabel(target)}`;
      }
    }
  } else {
    try {
      const preview = buildSelectionPreview(target, 1);
      hovered = querySelectorShadowAll(document, preview.itemSelector, true).slice(0, 60);
      if (hovered.length === 0) hovered = [target];
      if (overlay) {
        const countBadge = `${preview.itemCount} ${preview.itemCount === 1 ? 'item' : 'items'}`;
        overlay.textContent = `${pickerBasePrompt}\n${countBadge} · ${formatElementLabel(target)} · ↑/↓ parent/child · Enter confirm`;
      }
    } catch {
      hovered = [target];
    }
  }
  highlight(hovered, HOVER_OUTLINE);
}

function onMove(event: MouseEvent) {
  if (!pickerActive) return;
  const target = resolveDeepestTarget(event);
  if (!target) return;
  stepHistory = [target];
  stepIndex = 0;
  previewHoverTarget(target);
}

function confirmTarget(target: Element) {
  const mode = pickerMode;
  const docRoot = target.ownerDocument || document;
  const colCtx = columnContext;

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

    if (mode === 'column' && colCtx) {
      const items = findItemsWithHealing(docRoot, colCtx.itemSelector, colCtx.itemDna);
      const built = buildListFieldFromElement(target, items, colCtx.existingFields);
      if (!built) {
        clearHighlights();
        stopPicker();
        sendResult({
          type: 'CONTENT_PICKER_RESULT',
          ok: false,
          mode: 'column',
          error: 'Click an element inside one of the matched repeating items.'
        });
        return;
      }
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
        mode: 'column',
        detailField: built.field,
        sampleValue: built.sampleValue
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

function onKey(event: KeyboardEvent) {
  if (!pickerActive) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    clearHighlights();
    stopPicker();
    sendResult({ type: 'CONTENT_PICKER_RESULT', ok: false, mode: pickerMode, error: 'PICKER_CANCELLED' });
    return;
  }

  if (event.metaKey || event.ctrlKey || event.altKey) return;

  if (event.key === 'ArrowUp') {
    const current = stepHistory[stepIndex];
    const parent = current?.parentElement;
    if (parent && parent.tagName !== 'HTML' && parent.tagName !== 'BODY') {
      event.preventDefault();
      event.stopPropagation();
      if (stepIndex + 1 < stepHistory.length && stepHistory[stepIndex + 1] === parent) {
        stepIndex++;
      } else {
        stepHistory = [...stepHistory.slice(0, stepIndex + 1), parent];
        stepIndex = stepHistory.length - 1;
      }
      previewHoverTarget(parent);
    }
    return;
  }

  if (event.key === 'ArrowDown') {
    if (stepIndex > 0) {
      event.preventDefault();
      event.stopPropagation();
      stepIndex--;
      const child = stepHistory[stepIndex];
      if (child) previewHoverTarget(child);
    }
    return;
  }

  if (event.key === 'Enter') {
    const current = stepHistory[stepIndex];
    if (current) {
      event.preventDefault();
      event.stopPropagation();
      confirmTarget(current);
    }
  }
}

function onClick(event: MouseEvent) {
  if (!pickerActive) return;
  const target = stepHistory[stepIndex] ?? resolveDeepestTarget(event);
  if (!target) return;
  event.preventDefault();
  event.stopPropagation();
  confirmTarget(target);
}

export function startPicker(
  mode: PickerMode = 'item',
  promptText?: string,
  colCtx?: ColumnPickerContext
) {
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
  columnContext = mode === 'column' ? (colCtx ?? null) : null;
  stepHistory = [];
  stepIndex = 0;
  pickerBasePrompt =
    promptText ||
    (mode === 'next'
      ? 'OpenScrape: Click the "Next" or "Load More" button on the page (Esc to cancel).'
      : mode === 'action'
        ? 'OpenScrape: Click the button/trigger to run before scraping (Esc to cancel).'
        : mode === 'detail'
          ? 'OpenScrape: Click any value on this detail page to capture it as a column (Esc to cancel).'
          : mode === 'column'
            ? 'OpenScrape: Click an element inside any matched item to add a column (Esc to cancel).'
            : 'OpenScrape: Hover over an item and click to select (↑/↓ adjust, Esc to cancel).');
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
