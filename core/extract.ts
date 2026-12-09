import { findRepeatingItems, selectorForElement } from './selector';
import type { FieldDef, ScrapedRow, SelectionPreview } from '../shared/types';

function normalizeText(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

function isElement(node: unknown): node is Element {
  return !!node && typeof node === 'object' && (node as Element).nodeType === 1;
}

function relativeSelector(item: Element, target: Element): string {
  if (item === target) return ':scope';
  const parts: string[] = [];
  let cur: Element | null = target;
  while (cur && cur !== item && item.contains(cur)) {
    const tag = cur.tagName.toLowerCase();
    const parentEl: Element | null = cur.parentElement;
    if (!parentEl) break;
    const sameTag = Array.from(parentEl.children).filter((c) => c.tagName === cur!.tagName);
    const part = sameTag.length > 1 ? `${tag}:nth-of-type(${sameTag.indexOf(cur) + 1})` : tag;
    parts.unshift(part);
    if (parentEl === item) break;
    cur = parentEl;
  }
  return parts.length ? parts.join(' > ') : selectorForElement(target);
}

function pickTextElement(item: Element): Element | null {
  const candidates = Array.from(item.querySelectorAll('h1,h2,h3,h4,h5,h6,a,p,span,td,li,div'));
  const scored = candidates
    .map((el) => {
      const text = normalizeText(el.textContent);
      const linkDensity = (el.querySelectorAll('a').length > 0 ? 0.8 : 1);
      const score = text.length * linkDensity;
      return { el, text, score };
    })
    .filter((x) => x.text.length >= 2)
    .sort((a, b) => b.score - a.score);
  return scored[0]?.el ?? null;
}

function uniqueId(base: string, used: Set<string>): string {
  let id = base;
  let i = 2;
  while (used.has(id)) id = `${base}_${i++}`;
  used.add(id);
  return id;
}

export function suggestFields(item: Element): FieldDef[] {
  const fields: FieldDef[] = [];
  const used = new Set<string>();

  const textEl = pickTextElement(item);
  if (textEl) {
    fields.push({
      id: uniqueId('text', used),
      name: 'Text',
      kind: 'text',
      selector: relativeSelector(item, textEl)
    });
  }

  const link = item.matches('a[href]') ? item : item.querySelector('a[href]');
  if (link) {
    fields.push({
      id: uniqueId('link', used),
      name: 'Link',
      kind: 'link',
      selector: relativeSelector(item, link),
      attribute: 'href'
    });
  }

  const img = item.matches('img[src]') ? item : item.querySelector('img[src]');
  if (img) {
    fields.push({
      id: uniqueId('image', used),
      name: 'Image',
      kind: 'image',
      selector: relativeSelector(item, img),
      attribute: 'src'
    });
    const alt = img.getAttribute('alt');
    if (alt !== null) {
      fields.push({
        id: uniqueId('alt', used),
        name: 'Image alt',
        kind: 'attribute',
        selector: relativeSelector(item, img),
        attribute: 'alt'
      });
    }
  }

  const titleEl = item.querySelector('[title]');
  if (titleEl) {
    fields.push({
      id: uniqueId('title', used),
      name: 'Title',
      kind: 'attribute',
      selector: relativeSelector(item, titleEl),
      attribute: 'title'
    });
  }

  if (fields.length === 0) {
    fields.push({ id: uniqueId('text', used), name: 'Text', kind: 'text', selector: ':scope' });
  }

  return fields;
}

function getElementByRelativeSelector(item: Element, selector: string): Element | null {
  if (!selector || selector === ':scope') return item;
  try {
    return item.querySelector(selector);
  } catch {
    return null;
  }
}

export function extractFieldValue(item: Element, field: FieldDef): string {
  const el = getElementByRelativeSelector(item, field.selector);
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

export function extractRows(root: ParentNode, itemSelector: string, fields: FieldDef[]): { rows: ScrapedRow[]; itemCount: number } {
  let items: Element[] = [];
  try {
    items = Array.from(root.querySelectorAll(itemSelector));
  } catch {
    items = [];
  }
  const rows = items.map((item) => {
    const row: ScrapedRow = {};
    for (const field of fields) row[field.id] = extractFieldValue(item, field);
    return row;
  });
  return { rows, itemCount: items.length };
}

export function buildSelectionPreview(clicked: Element, maxRows = 10): SelectionPreview {
  const { selector, items } = findRepeatingItems(clicked);
  const sample = items[0] ?? clicked;
  const fields = suggestFields(sample);
  const rows = items.slice(0, maxRows).map((item) => {
    const row: ScrapedRow = {};
    for (const field of fields) row[field.id] = extractFieldValue(item, field);
    return row;
  });
  return {
    itemSelector: selector,
    itemCount: items.length,
    fields,
    rows,
    pageUrl: location.href,
    pageTitle: document.title || location.href
  };
}
