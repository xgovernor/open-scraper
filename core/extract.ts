import { captureContainerDna, captureElementDna, cssEscapeValue, filterStableClasses, resolveContainerByDna, resolveElementByDna } from './dna';
import { normalizeText } from './normalize';
import { findRepeatingItems, findTableCandidates, selectorForElement } from './selector';
import type { ContainerDna, FieldDef, ScrapedRow, SelectionPreview } from '../shared/types';

const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'template']);
const BLOCK_TAGS = new Set([
  'div', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'table', 'tr', 'td', 'th',
  'section', 'article', 'header', 'footer', 'aside', 'main', 'nav', 'blockquote', 'pre', 'dl', 'dt', 'dd'
]);
const INLINE_WRAPPER_TAGS = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'a', 'b', 'strong', 'em', 'i',
  'small', 'td', 'th', 'dt', 'dd', 'label', 'li', 'figcaption', 'blockquote', 'code', 'time'
]);

const UTILITY_CLASS_RE =
  /^(?:[a-z0-9-]+:|!|-?(?:m|p)[trblxy]?-\d|space-[xy]-|gap-|w-|h-|min-w-|max-w-|min-h-|max-h-|grid$|grid-cols-|col-span-|row-span-|flex$|flex-|inline-flex$|inline-block$|block$|inline$|hidden$|relative$|absolute$|fixed$|sticky$|inset-|top-|right-|bottom-|left-|z-|overflow-|rounded|border|bg-|text-(?:xs|sm|base|lg|xl|\d+xl|left|center|right|justify|ink|paper|stone|moss|saffron|slate|gray|zinc|neutral|white|black)|font-(?:mono|sans|serif|display|thin|light|normal|medium|semibold|bold|extrabold)|leading-|tracking-|line-clamp-|items-|justify-|content-|self-|shrink|grow|object-|transition|duration-|ease-|shadow|ring|opacity-|cursor-|pointer-events-|select-|truncate$|sr-only$|visually-hidden$|group$|reveal$)/i;

function isUtilityClass(cls: string): boolean {
  if (!cls || cls.includes('[') || cls.includes(':')) return true;
  return UTILITY_CLASS_RE.test(cls);
}

function getSemanticClasses(el: Element): string[] {
  return filterStableClasses(el).filter((c) => !isUtilityClass(c) && !/\d{3,}/.test(c));
}

function isHiddenElement(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (SKIP_TAGS.has(tag)) return true;
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
  if (el.classList.contains('sr-only') || el.classList.contains('visually-hidden')) return true;
  const style = (el as HTMLElement).style;
  if (style && (style.display === 'none' || style.visibility === 'hidden')) return true;
  return false;
}

function escapeAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function matchesSingleWithinSample(item: Element, target: Element, selector: string, sampleItems?: Element[]): boolean {
  try {
    if (item.querySelectorAll(selector).length !== 1 || item.querySelector(selector) !== target) {
      return false;
    }
    if (!sampleItems || sampleItems.length <= 1) return true;
    for (const sample of sampleItems) {
      if (sample.querySelectorAll(selector).length > 1) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function relativeSelector(item: Element, target: Element, sampleItems?: Element[]): string {
  if (item === target) return ':scope';
  const tag = target.tagName.toLowerCase();

  for (const attr of ['itemprop', 'data-testid', 'data-test', 'data-cy']) {
    const val = target.getAttribute(attr);
    if (!val || val.length > 48) continue;
    const sel = `${tag}[${attr}="${escapeAttrValue(val)}"]`;
    if (matchesSingleWithinSample(item, target, sel, sampleItems)) return sel;
  }

  const semanticCls = getSemanticClasses(target);
  for (const cls of semanticCls.slice(0, 4)) {
    const sel = `${tag}.${cssEscapeValue(cls)}`;
    if (matchesSingleWithinSample(item, target, sel, sampleItems)) return sel;
  }
  if (semanticCls.length >= 2) {
    const sel = `${tag}.${semanticCls.slice(0, 2).map(cssEscapeValue).join('.')}`;
    if (matchesSingleWithinSample(item, target, sel, sampleItems)) return sel;
  }

  const parentEl = target.parentElement;
  if (parentEl && parentEl !== item) {
    const parentSemantic = getSemanticClasses(parentEl);
    for (const pCls of parentSemantic.slice(0, 2)) {
      const sel = `${parentEl.tagName.toLowerCase()}.${cssEscapeValue(pCls)} > ${tag}`;
      if (matchesSingleWithinSample(item, target, sel, sampleItems)) return sel;
    }
  }

  if (tag !== 'div' && tag !== 'span' && matchesSingleWithinSample(item, target, tag, sampleItems)) {
    return tag;
  }

  const stableCls = filterStableClasses(target).filter(
    (c) => !/\d{3,}/.test(c) && !c.includes('[') && !c.includes(':')
  );
  for (const cls of stableCls.slice(0, 3)) {
    const sel = `${tag}.${cssEscapeValue(cls)}`;
    if (matchesSingleWithinSample(item, target, sel, sampleItems)) return sel;
  }

  const parts: string[] = [];
  let cur: Element | null = target;
  while (cur && cur !== item && item.contains(cur)) {
    const curTag = cur.tagName.toLowerCase();
    const parentEl: Element | null = cur.parentElement;
    if (!parentEl) break;
    const curSemantic = getSemanticClasses(cur).slice(0, 1);
    const basePart = curSemantic.length ? `${curTag}.${cssEscapeValue(curSemantic[0])}` : curTag;
    const sameBaseSiblings = Array.from(parentEl.children).filter((c) => {
      if (c.tagName !== cur!.tagName) return false;
      if (!curSemantic.length) return true;
      return getSemanticClasses(c).includes(curSemantic[0]);
    });
    const sameTag = Array.from(parentEl.children).filter((c) => c.tagName === cur!.tagName);
    const part =
      sameBaseSiblings.length > 1
        ? `${basePart}:nth-of-type(${sameTag.indexOf(cur) + 1})`
        : basePart;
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

function formatTokenLabel(raw: string): string | null {
  const stripped = raw.replace(/^[a-z]-/i, '').replace(/[-_]+/g, ' ').trim();
  if (!stripped || stripped.length < 2 || stripped.length > 28) return null;
  if (!/^[a-zA-Z0-9 ]+$/.test(stripped)) return null;
  return stripped.charAt(0).toUpperCase() + stripped.slice(1);
}

function inferColumnLabel(el: Element, fallback: string): string {
  const tag = el.tagName.toLowerCase();
  if (/^h[1-6]$/.test(tag)) return 'Title';

  const itemprop = el.getAttribute('itemprop');
  if (itemprop) {
    const label = formatTokenLabel(itemprop.replace(/([a-z])([A-Z])/g, '$1 $2'));
    if (label) return label;
  }

  const aria = el.getAttribute('aria-label');
  if (aria && aria.length <= 24 && !/\d{2,}/.test(aria)) {
    const clean = aria.trim();
    if (clean) return clean.charAt(0).toUpperCase() + clean.slice(1);
  }

  const semanticCls = getSemanticClasses(el);
  for (const cls of semanticCls) {
    const label = formatTokenLabel(cls);
    if (label) return label;
  }

  return fallback;
}

function hasDirectNonWhitespaceText(el: Element): boolean {
  return Array.from(el.childNodes).some(
    (n) => n.nodeType === 3 && normalizeText(n.textContent).length > 0
  );
}

function hasBlockDescendant(el: Element): boolean {
  return Array.from(el.querySelectorAll('*')).some(
    (desc) => !isHiddenElement(desc) && BLOCK_TAGS.has(desc.tagName.toLowerCase())
  );
}

function collectAtomicTextElements(rootItem: Element): Element[] {
  const result: Element[] = [];

  function walk(el: Element): void {
    if (el !== rootItem && isHiddenElement(el)) return;
    if (SKIP_TAGS.has(el.tagName.toLowerCase())) return;
    const text = normalizeText(el.textContent);
    if (!text) return;

    const childEls = Array.from(el.children).filter((c) => !isHiddenElement(c));
    const textChildren = childEls.filter((c) => normalizeText(c.textContent).length > 0);

    if (textChildren.length === 0) {
      result.push(el);
      return;
    }

    const tag = el.tagName.toLowerCase();
    const isProseWrapper = el !== rootItem && INLINE_WRAPPER_TAGS.has(tag);

    // Flatten single inline formatting wrapper (e.g. <h2><a href="...">Title</a></h2>),
    // but keep descending through layout containers (e.g. <article><div class="grid">...</div></article>).
    if (
      isProseWrapper &&
      textChildren.length === 1 &&
      normalizeText(textChildren[0].textContent) === text &&
      !BLOCK_TAGS.has(textChildren[0].tagName.toLowerCase()) &&
      !hasBlockDescendant(textChildren[0])
    ) {
      result.push(el);
      return;
    }

    // Inline formatted prose (e.g. <p>Price: <strong>$10</strong></p>) with direct text & no block children
    const hasBlockChild = textChildren.some((c) => BLOCK_TAGS.has(c.tagName.toLowerCase()));
    if (
      isProseWrapper &&
      !hasBlockChild &&
      hasDirectNonWhitespaceText(el) &&
      textChildren.length <= 3 &&
      text.length <= 240
    ) {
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

interface FieldCandidate {
  key: string;
  baseName: string | null;
  kind: FieldDef['kind'];
  selector: string;
  attribute?: string;
  dna?: FieldDef['dna'];
  orderSum: number;
  seenCount: number;
}

function isUsefulLink(el: Element): boolean {
  const href = (el.getAttribute('href') || '').trim().toLowerCase();
  return Boolean(href && href !== '#' && !href.startsWith('javascript:'));
}

export function suggestFields(item: Element, allItems?: Element[]): FieldDef[] {
  const sampleItems = (allItems && allItems.length > 0 ? allItems : [item]).slice(0, 12);
  if (item.tagName.toLowerCase() === 'tr') {
    return suggestTableRowFields(sampleItems);
  }

  const candidates = new Map<string, FieldCandidate>();

  function register(
    key: string,
    baseName: string | null,
    kind: FieldDef['kind'],
    selector: string,
    domOrder: number,
    attribute?: string,
    sourceEl?: Element,
    sourceRoot?: Element
  ): void {
    const existing = candidates.get(key);
    if (existing) {
      existing.orderSum += domOrder;
      existing.seenCount++;
      return;
    }
    if (candidates.size >= 36) return;
    const dna =
      sourceEl && sourceRoot && sourceEl !== sourceRoot
        ? captureElementDna(sourceEl, sourceRoot)
        : undefined;
    candidates.set(key, {
      key,
      baseName,
      kind,
      selector,
      attribute,
      dna,
      orderSum: domOrder,
      seenCount: 1
    });
  }

  for (const sample of sampleItems) {
    // 1. Atomic text blocks in DOM order
    const textEls = collectAtomicTextElements(sample);
    textEls.forEach((el, idx) => {
      const sel = relativeSelector(sample, el, sampleItems);
      const label = inferColumnLabel(el, '');
      register(`text:${sel}`, label || null, 'text', sel, idx, undefined, el, sample);
    });

    // 2. Links (prefer visible non-hidden links first, ignore anchor/js placeholders)
    const rawLinks = sample.matches('a[href]')
      ? [sample]
      : Array.from(sample.querySelectorAll('a[href]'));
    const usefulLinks = rawLinks.filter(isUsefulLink);
    const orderedLinks = [
      ...usefulLinks.filter((l) => !isHiddenElement(l)),
      ...usefulLinks.filter((l) => isHiddenElement(l))
    ].slice(0, 6);
    orderedLinks.forEach((link, idx) => {
      const sel = relativeSelector(sample, link, sampleItems);
      register(`link:${sel}`, 'Link', 'link', sel, 1000 + idx, 'href', link, sample);
    });

    // 3. Images & non-empty alt text
    const imgs = (sample.matches('img[src]')
      ? [sample]
      : Array.from(sample.querySelectorAll('img[src]'))
    ).slice(0, 4);
    imgs.forEach((img, idx) => {
      const sel = relativeSelector(sample, img, sampleItems);
      register(`image:${sel}`, 'Image', 'image', sel, 2000 + idx, 'src', img, sample);
      if ((img.getAttribute('alt') || '').trim().length > 0) {
        register(`attr:${sel}:alt`, 'Image alt', 'attribute', sel, 2000 + idx + 0.5, 'alt', img, sample);
      }
    });

    // 4. Title attributes
    const titleEl = sample.querySelector('[title]');
    if (titleEl && (titleEl.getAttribute('title') || '').trim().length > 0) {
      const sel = relativeSelector(sample, titleEl, sampleItems);
      register(`attr:${sel}:title`, 'Title', 'attribute', sel, 3000, 'title', titleEl, sample);
    }
  }

  // Align text columns by average DOM order across sampled rows, keeping links/images after text
  const kindRank: Record<FieldDef['kind'], number> = { text: 0, link: 1, image: 2, attribute: 3 };
  const sorted = Array.from(candidates.values()).sort((a, b) => {
    const kr = kindRank[a.kind] - kindRank[b.kind];
    if (kr !== 0) return kr;
    return a.orderSum / a.seenCount - b.orderSum / b.seenCount;
  });

  // Prune all-empty columns and duplicate link URLs across the sampled items
  const fields: FieldDef[] = [];
  const usedIds = new Set<string>();
  const usedNames = new Set<string>();
  const seenLinkValueVectors: string[][] = [];

  for (const cand of sorted) {
    if (fields.length >= 20) break;
    const probeField: FieldDef = {
      id: 'probe',
      name: 'probe',
      kind: cand.kind,
      selector: cand.selector,
      attribute: cand.attribute,
      dna: cand.dna
    };
    const vals = sampleItems.map((s) => extractFieldValue(s, probeField));
    const nonEmptyCount = vals.filter((v) => v.length > 0).length;
    if (nonEmptyCount === 0) continue;

    if (cand.kind === 'link') {
      const isDuplicateLink = seenLinkValueVectors.some((prevVals) =>
        vals.every((v, i) => !v || v === prevVals[i])
      );
      if (isDuplicateLink) continue;
      seenLinkValueVectors.push(vals);
    }

    const fallbackName =
      cand.kind === 'text' && !fields.some((f) => f.kind === 'text')
        ? 'Text'
        : `Column ${fields.length + 1}`;
    const idBase = cand.kind === 'text' ? 'text' : cand.kind;
    fields.push({
      id: uniqueId(idBase, usedIds),
      name: uniqueName(cand.baseName || fallbackName, usedNames),
      kind: cand.kind,
      selector: cand.selector,
      attribute: cand.attribute,
      dna: cand.dna
    });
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
