import { captureContainerDna, captureElementDna, resolveContainerByDna, resolveElementByDna } from './dna';
import { normalizeText } from './normalize';
import { findRepeatingItems, findTableCandidates, selectorForElement } from './selector';
import type { ContainerDna, FieldDef, ScrapedRow, SelectionPreview } from '../shared/types';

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

function uniqueId(base: string, used: Set<string>): string {
  let id = base;
  let i = 2;
  while (used.has(id)) id = `${base}_${i++}`;
  used.add(id);
  return id;
}

function uniqueName(base: string, usedNames: Set<string>): string {
  let name = base;
  let i = 2;
  while (usedNames.has(name.toLowerCase())) name = `${base} ${i++}`;
  usedNames.add(name.toLowerCase());
  return name;
}

const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'template']);
const BLOCK_TAGS = new Set([
  'div', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'table', 'tr', 'td', 'th',
  'section', 'article', 'header', 'footer', 'blockquote', 'pre', 'dl', 'dt', 'dd'
]);

function inferColumnLabel(el: Element, fallback: string): string {
  const tag = el.tagName.toLowerCase();
  if (/^h[1-6]$/.test(tag)) return 'Title';
  const cls = Array.from(el.classList).find((c) => !c.startsWith('openscrape-') && c.length >= 2 && c.length <= 24);
  if (cls) {
    const clean = cls.replace(/[-_]+/g, ' ').trim();
    if (/^[a-zA-Z0-9 ]+$/.test(clean)) {
      return clean.charAt(0).toUpperCase() + clean.slice(1);
    }
  }
  return fallback;
}

function collectAtomicTextElements(rootItem: Element): Element[] {
  const result: Element[] = [];

  function walk(el: Element): void {
    const tag = el.tagName.toLowerCase();
    if (SKIP_TAGS.has(tag)) return;
    const text = normalizeText(el.textContent);
    if (!text) return;

    const childEls = Array.from(el.children).filter((c) => !SKIP_TAGS.has(c.tagName.toLowerCase()));
    const textChildren = childEls.filter((c) => normalizeText(c.textContent).length > 0);

    if (textChildren.length === 0) {
      result.push(el);
      return;
    }

    // Single wrapper child with identical text (e.g. <h2><a href="...">Title</a></h2>)
    if (textChildren.length === 1 && normalizeText(textChildren[0].textContent) === text) {
      result.push(el);
      return;
    }

    // Inline formatted block (e.g. <p>Price: <strong>$10</strong></p>) with no nested block containers
    const hasBlockChild = textChildren.some((c) => BLOCK_TAGS.has(c.tagName.toLowerCase()));
    if (!hasBlockChild && textChildren.length <= 3 && text.length <= 240) {
      result.push(el);
      return;
    }

    for (const child of childEls) walk(child);
  }

  walk(rootItem);
  return result;
}

function suggestTableRowFields(sampleItems: Element[]): FieldDef[] {
  const fields: FieldDef[] = [];
  const usedIds = new Set<string>();
  const usedNames = new Set<string>();

  const first = sampleItems[0];
  const table = first.closest('table');
  const headerCells = table
    ? Array.from(table.querySelectorAll('thead tr:last-child th, thead tr:last-child td, tr:first-child th'))
    : [];
  const headerTexts = headerCells.map((cell) => normalizeText(cell.textContent));

  const maxCols = Math.min(
    20,
    Math.max(...sampleItems.map((row) => row.querySelectorAll(':scope > td, :scope > th').length))
  );

  for (let c = 0; c < maxCols; c++) {
    const cellSelector = `:scope > :nth-child(${c + 1})`;
    const colLabel = headerTexts[c] || `Column ${c + 1}`;
    const hasText = sampleItems.some((row) => {
      const cell = row.querySelector(cellSelector);
      return cell && normalizeText(cell.textContent).length > 0;
    });
    if (hasText) {
      fields.push({
        id: uniqueId(`col_${c + 1}`, usedIds),
        name: uniqueName(colLabel, usedNames),
        kind: 'text',
        selector: cellSelector
      });
    }
    const hasLink = sampleItems.some((row) => row.querySelector(`${cellSelector} a[href]`));
    if (hasLink) {
      fields.push({
        id: uniqueId(`link_${c + 1}`, usedIds),
        name: uniqueName(`${colLabel} Link`, usedNames),
        kind: 'link',
        selector: `${cellSelector} a[href]`,
        attribute: 'href'
      });
    }
    const hasImg = sampleItems.some((row) => row.querySelector(`${cellSelector} img[src]`));
    if (hasImg) {
      fields.push({
        id: uniqueId(`img_${c + 1}`, usedIds),
        name: uniqueName(`${colLabel} Image`, usedNames),
        kind: 'image',
        selector: `${cellSelector} img[src]`,
        attribute: 'src'
      });
    }
  }

  if (fields.length === 0) {
    fields.push({ id: 'text', name: 'Text', kind: 'text', selector: ':scope' });
  }
  return fields;
}

export function suggestFields(item: Element, allItems?: Element[]): FieldDef[] {
  const sampleItems = (allItems && allItems.length > 0 ? allItems : [item]).slice(0, 6);
  if (item.tagName.toLowerCase() === 'tr') {
    return suggestTableRowFields(sampleItems);
  }

  const fields: FieldDef[] = [];
  const usedIds = new Set<string>();
  const usedNames = new Set<string>();
  const seenKeys = new Set<string>();

  function addField(key: string, candidate: Omit<FieldDef, 'id'>, sourceEl?: Element, sourceRoot?: Element): void {
    if (seenKeys.has(key) || fields.length >= 16) return;
    seenKeys.add(key);
    const idBase = candidate.kind === 'text' ? 'text' : candidate.kind;
    const dna =
      sourceEl && sourceRoot && sourceEl !== sourceRoot
        ? captureElementDna(sourceEl, sourceRoot)
        : undefined;
    fields.push({
      id: uniqueId(idBase, usedIds),
      name: uniqueName(candidate.name, usedNames),
      kind: candidate.kind,
      selector: candidate.selector,
      attribute: candidate.attribute,
      dna
    });
  }

  for (const sample of sampleItems) {
    // 1. Atomic text blocks in DOM order
    const textEls = collectAtomicTextElements(sample);
    for (const el of textEls) {
      const sel = relativeSelector(sample, el);
      const label = inferColumnLabel(el, fields.filter((f) => f.kind === 'text').length === 0 ? 'Text' : `Column ${fields.length + 1}`);
      addField(`text:${sel}`, { name: label, kind: 'text', selector: sel }, el, sample);
    }

    // 2. Links
    const links = sample.matches('a[href]')
      ? [sample]
      : Array.from(sample.querySelectorAll('a[href]')).slice(0, 3);
    for (const link of links) {
      const sel = relativeSelector(sample, link);
      addField(`link:${sel}`, { name: 'Link', kind: 'link', selector: sel, attribute: 'href' }, link, sample);
    }

    // 3. Images & alt text
    const imgs = sample.matches('img[src]')
      ? [sample]
      : Array.from(sample.querySelectorAll('img[src]')).slice(0, 2);
    for (const img of imgs) {
      const sel = relativeSelector(sample, img);
      addField(`image:${sel}`, { name: 'Image', kind: 'image', selector: sel, attribute: 'src' }, img, sample);
      if (img.getAttribute('alt') !== null) {
        addField(`attr:${sel}:alt`, { name: 'Image alt', kind: 'attribute', selector: sel, attribute: 'alt' }, img, sample);
      }
    }

    // 4. Title attributes
    const titleEl = sample.querySelector('[title]');
    if (titleEl) {
      const sel = relativeSelector(sample, titleEl);
      addField(`attr:${sel}:title`, { name: 'Title', kind: 'attribute', selector: sel, attribute: 'title' }, titleEl, sample);
    }
  }

  if (fields.length === 0) {
    fields.push({ id: uniqueId('text', usedIds), name: 'Text', kind: 'text', selector: ':scope' });
  }

  return fields;
}

function getElementByRelativeSelector(item: Element, field: FieldDef): Element | null {
  if (!field.selector || field.selector === ':scope') return item;
  try {
    const direct = item.querySelector(field.selector);
    if (direct) return direct;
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
    items = Array.from(root.querySelectorAll(itemSelector));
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
  const items = findItemsWithHealing(root, itemSelector, itemDna);
  const rows = items.map((item) => {
    const row: ScrapedRow = {};
    for (const field of fields) row[field.id] = extractFieldValue(item, field);
    return row;
  });
  return { rows, itemCount: items.length };
}

function buildPreviewFromItems(
  selector: string,
  items: Element[],
  maxRows: number,
  parent?: Element | null
): SelectionPreview {
  const sample = items[0];
  const fields = sample ? suggestFields(sample, items) : [];
  const rows = items.slice(0, maxRows).map((item) => {
    const row: ScrapedRow = {};
    for (const field of fields) row[field.id] = extractFieldValue(item, field);
    return row;
  });
  const containerParent = parent ?? sample?.parentElement ?? null;
  const itemDna = containerParent ? captureContainerDna(containerParent, items, selector) : undefined;
  return {
    itemSelector: selector,
    itemDna,
    itemCount: items.length,
    fields,
    rows,
    pageUrl: typeof location !== 'undefined' ? location.href : '',
    pageTitle: typeof document !== 'undefined' ? (document.title || location.href) : ''
  };
}

export function buildSelectionPreview(clicked: Element, maxRows = 50): SelectionPreview {
  const { selector, items, parent } = findRepeatingItems(clicked);
  return buildPreviewFromItems(selector, items, maxRows, parent);
}

export function autoInspectPage(root: ParentNode = document, maxRows = 50, maxCandidates = 8): SelectionPreview[] {
  const candidates = findTableCandidates(root, maxCandidates);
  return candidates.map((c) => buildPreviewFromItems(c.selector, c.items, maxRows, c.parent));
}
