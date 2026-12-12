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

function pickLargestSrcsetCandidate(srcset: string | null | undefined): string {
  if (!srcset) return '';
  let bestUrl = '';
  let bestScore = -1;
  for (const part of srcset.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const tokens = trimmed.split(/\s+/);
    const url = tokens[0];
    if (!url || url.startsWith('data:image/svg') || url.startsWith('data:image/gif')) continue;
    const descriptor = tokens[1] || '';
    let score = 0;
    if (descriptor.endsWith('w')) {
      score = parseFloat(descriptor) || 0;
    } else if (descriptor.endsWith('x')) {
      score = (parseFloat(descriptor) || 1) * 1000;
    } else {
      score = 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestUrl = url;
    }
  }
  return bestUrl;
}

function isPlaceholderImageSrc(src: string | null | undefined): boolean {
  if (!src) return true;
  const s = src.trim().toLowerCase();
  return !s || s === 'about:blank' || s.startsWith('data:image/svg+xml') || s.startsWith('data:image/gif');
}

export function extractImageUrl(el: Element): string {
  const lazyAttrs = ['data-src', 'data-lazy-src', 'data-original', 'data-lazyload', 'data-url'];
  for (const attr of lazyAttrs) {
    const val = el.getAttribute(attr)?.trim();
    if (val && !isPlaceholderImageSrc(val)) return val;
  }

  const dataSrcset = pickLargestSrcsetCandidate(el.getAttribute('data-srcset'));
  if (dataSrcset) return dataSrcset;

  const directSrcAttr = el.getAttribute('src')?.trim() || '';
  if (directSrcAttr && !isPlaceholderImageSrc(directSrcAttr)) {
    return directSrcAttr;
  }

  const srcsetUrl = pickLargestSrcsetCandidate(el.getAttribute('srcset'));
  if (srcsetUrl) return srcsetUrl;

  const parent = el.parentElement;
  if (parent && parent.tagName.toLowerCase() === 'picture') {
    const sources = Array.from(parent.querySelectorAll('source'));
    for (const source of sources) {
      const candidate =
        pickLargestSrcsetCandidate(source.getAttribute('data-srcset')) ||
        pickLargestSrcsetCandidate(source.getAttribute('srcset'));
      if (candidate) return candidate;
    }
  }

  const imgEl = el as HTMLImageElement;
  if (imgEl.currentSrc && !isPlaceholderImageSrc(imgEl.currentSrc)) {
    return imgEl.currentSrc;
  }
  return directSrcAttr || imgEl.src || '';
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
      return extractImageUrl(el);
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
