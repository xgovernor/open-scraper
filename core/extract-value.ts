import { resolveContainerByDna, resolveElementByDna } from './dna';
import { extractHydrationRows, isEmbeddedJsonSelector } from './hydration';
import { normalizeText } from './normalize';
import { getShadowRootSafe, querySelectorShadow, querySelectorShadowAll } from './shadow';
import type { ContainerDna, FieldDef, ScrapedRow } from '../shared/types';

function getElementByRelativeSelector(item: Element, field: FieldDef): Element | null {
  if (!field.selector || field.selector === ':scope') return item;
  try {
    if (field.selector.includes('>>>')) {
      const shadowMatch = querySelectorShadow(item, field.selector, false);
      if (shadowMatch) return shadowMatch;
    } else {
      const direct = item.querySelector(field.selector);
      if (direct) return direct;
      const sr = getShadowRootSafe(item);
      if (sr) {
        const srMatch = sr.querySelector(field.selector);
        if (srMatch) return srMatch;
      }
      const deepMatch = querySelectorShadow(item, field.selector, false);
      if (deepMatch) return deepMatch;
    }
  } catch {
    // fallback to DNA
  }
  if (field.dna) {
    const healed = resolveElementByDna(field.dna, item, { kind: 'field', minConfidence: 0.5 });
    if (healed) return healed.element;
  }
  return null;
}

export function extractFieldValue(item: Element, field: FieldDef): string {
  const el = getElementByRelativeSelector(item, field);
  if (!el) return '';
  switch (field.kind) {
    case 'text':
      return normalizeText(el.textContent);
    case 'link':
      return (el as HTMLAnchorElement).getAttribute('href') || (el as HTMLAnchorElement).href || '';
    case 'image':
      return (el as HTMLImageElement).getAttribute('src') || (el as HTMLImageElement).src || '';
    case 'attribute':
      return normalizeText(field.attribute ? el.getAttribute(field.attribute) : null);
    default:
      return '';
  }
}

export function findItemsWithHealing(
  root: ParentNode,
  itemSelector: string,
  itemDna?: ContainerDna
): Element[] {
  let items: Element[] = [];
  try {
    items = querySelectorShadowAll(root, itemSelector, true);
  } catch {
    items = [];
  }
  if (items.length === 0 && itemDna) {
    items = resolveContainerByDna(itemDna, root);
  }
  return items;
}

export function extractRows(
  root: ParentNode,
  itemSelector: string,
  fields: FieldDef[],
  itemDna?: ContainerDna
): { rows: ScrapedRow[]; itemCount: number } {
  if (isEmbeddedJsonSelector(itemSelector) && root.nodeType === 9) {
    const hydrated = extractHydrationRows(root as Document, itemSelector, fields);
    if (hydrated) return hydrated;
  }
  const items = findItemsWithHealing(root, itemSelector, itemDna);
  const rows = items.map((item) => {
    const row: ScrapedRow = {};
    for (const field of fields) row[field.id] = extractFieldValue(item, field);
    return row;
  });
  return { rows, itemCount: items.length };
}
