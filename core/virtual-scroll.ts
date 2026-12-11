import { querySelectorShadowAll } from './shadow';
import type { ContainerDna, FieldDef, ScrapedRow } from '../shared/types';
import { resolveContainerByDna } from './dna';

function resolveItems(
  doc: Document,
  itemSelector: string,
  itemDna?: ContainerDna
): Element[] {
  let items: Element[] = [];
  try {
    items = querySelectorShadowAll(doc, itemSelector, true);
  } catch {
    items = [];
  }
  if (items.length === 0 && itemDna) {
    items = resolveContainerByDna(itemDna, doc);
  }
  return items;
}

/**
 * Finds the nearest overflowing scrollable ancestor of the extracted list items,
 * or falls back to `null` (meaning `window` / `document.scrollingElement` should scroll).
 */
export function findScrollableListContainer(
  doc: Document,
  itemSelector: string,
  itemDna?: ContainerDna
): HTMLElement | null {
  const items = resolveItems(doc, itemSelector, itemDna);
  let cur: Element | null = items[0]?.parentElement ?? null;
  const win = doc.defaultView;

  while (cur && cur !== doc.body && cur !== doc.documentElement) {
    const htmlEl = cur as HTMLElement;
    const inlineOverflowY = htmlEl.style?.overflowY ?? '';
    const computedOverflowY = win?.getComputedStyle?.(htmlEl)?.overflowY ?? '';
    const overflowY = computedOverflowY || inlineOverflowY;
    const isOverflowScroll =
      overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';
    if (isOverflowScroll && htmlEl.scrollHeight > htmlEl.clientHeight + 20) {
      return htmlEl;
    }
    cur = cur.parentElement;
  }

  return null;
}

/**
 * Detects recycled/virtualized scroll lists (e.g. TanStack Virtual, react-window)
 * where items sit inside an overflowing container using absolute positioning,
 * translate transforms, or explicit spacer wrappers.
 */
export function detectVirtualizedContainer(
  doc: Document,
  itemSelector: string,
  itemDna?: ContainerDna
): boolean {
  const items = resolveItems(doc, itemSelector, itemDna);
  if (items.length < 2) return false;
  const win = doc.defaultView;
  const container = findScrollableListContainer(doc, itemSelector, itemDna);

  const sample = items.slice(0, 6);
  for (const item of sample) {
    const htmlItem = item as HTMLElement;
    const inlinePos = htmlItem.style?.position ?? '';
    const inlineTransform = htmlItem.style?.transform ?? '';
    const computed = win?.getComputedStyle?.(htmlItem);
    const pos = computed?.position || inlinePos;
    const transform = computed?.transform || inlineTransform;
    if (pos === 'absolute' || /translate(?:3d|Y)?\(/i.test(inlineTransform) || (transform && transform !== 'none' && /matrix|translate/i.test(transform))) {
      return true;
    }
    const parent = item.parentElement as HTMLElement | null;
    if (parent && parent !== doc.body && container) {
      const pStyle = win?.getComputedStyle?.(parent);
      const pPos = pStyle?.position || parent.style?.position || '';
      const pHeight = parseFloat(parent.style?.height || '0') || parent.scrollHeight;
      if (pPos === 'relative' && container.clientHeight > 0 && pHeight > container.clientHeight * 1.6) {
        return true;
      }
    }
  }

  return false;
}

export function buildVirtualRowKey(row: ScrapedRow, fields: FieldDef[]): string {
  return fields.map((f) => `${f.id}:${row[f.id] ?? ''}`).join('|');
}
