import { captureElementDna, cssEscapeValue, filterStableClasses } from './dna';
import { extractFieldValue, extractImageUrl } from './extract-value';
import { normalizeText } from './normalize';
import { selectorForElement } from './selector';
import { getBoundaryHost, getShadowRootSafe, querySelectorShadow, querySelectorShadowAll } from './shadow';
import type { FieldDef } from '../shared/types';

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
    if (item.querySelectorAll(selector).length !== 1 || item.querySelector(selector) !== target) return false;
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

  const targetRoot = target.getRootNode();
  const itemRoot = item.getRootNode();
  if (targetRoot !== itemRoot && getBoundaryHost(targetRoot)) {
    const parts: string[] = [];
    let curEl: Element | null = target;
    let curRoot: Node = targetRoot;
    let guard = 0;
    while (curEl && curRoot !== itemRoot && guard++ < 6) {
      const segTag = curEl.tagName.toLowerCase();
      const semantic = getSemanticClasses(curEl)[0];
      const seg = semantic ? `${segTag}.${cssEscapeValue(semantic)}` : segTag;
      const rootScope = curRoot as ParentNode;
      let uniqueSeg = seg;
      try {
        if (rootScope.querySelectorAll(seg).length > 1) {
          const idx = Array.from(rootScope.querySelectorAll(segTag)).indexOf(curEl);
          if (idx >= 0 && curEl.parentElement) {
            const pTag = curEl.parentElement.tagName.toLowerCase();
            const pCls = getSemanticClasses(curEl.parentElement)[0];
            uniqueSeg = `${pCls ? `${pTag}.${cssEscapeValue(pCls)}` : pTag} > ${seg}`;
          }
        }
      } catch {
        // keep seg
      }
      parts.unshift(uniqueSeg);
      const host = getBoundaryHost(curRoot);
      if (!host || host === item) break;
      curEl = host;
      curRoot = host.getRootNode();
    }
    if (curEl && curRoot === itemRoot && curEl !== item) {
      parts.unshift(relativeSelector(item, curEl, sampleItems));
    }
    if (parts.length > 0) return parts.join(' >>> ');
  }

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
    for (const pCls of getSemanticClasses(parentEl).slice(0, 2)) {
      const sel = `${parentEl.tagName.toLowerCase()}.${cssEscapeValue(pCls)} > ${tag}`;
      if (matchesSingleWithinSample(item, target, sel, sampleItems)) return sel;
    }
  }

  if (tag !== 'div' && tag !== 'span' && matchesSingleWithinSample(item, target, tag, sampleItems)) return tag;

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
    const curParent: Element | null = cur.parentElement;
    if (!curParent) break;
    const curSemantic = getSemanticClasses(cur).slice(0, 1);
    const basePart = curSemantic.length ? `${curTag}.${cssEscapeValue(curSemantic[0])}` : curTag;
    const sameBaseSiblings = Array.from(curParent.children).filter((c) => {
      if (c.tagName !== cur!.tagName) return false;
      return curSemantic.length === 0 || getSemanticClasses(c).includes(curSemantic[0]);
    });
    const sameTag = Array.from(curParent.children).filter((c) => c.tagName === cur!.tagName);
    parts.unshift(
      sameBaseSiblings.length > 1
        ? `${basePart}:nth-of-type(${sameTag.indexOf(cur) + 1})`
        : basePart
    );
    if (curParent === item) break;
    cur = curParent;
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
  if (/^h[1-6]$/.test(el.tagName.toLowerCase())) return 'Title';
  const itemprop = el.getAttribute('itemprop');
  if (itemprop) {
    const label = formatTokenLabel(itemprop.replace(/([a-z])([A-Z])/g, '$1 $2'));
    if (label) return label;
  }
  const aria = el.getAttribute('aria-label');
  if (aria && aria.length <= 24 && !/\d{2,}/.test(aria) && aria.trim()) {
    return aria.trim().charAt(0).toUpperCase() + aria.trim().slice(1);
  }
  for (const cls of getSemanticClasses(el)) {
    const label = formatTokenLabel(cls);
    if (label) return label;
  }
  return fallback;
}

function hasDirectNonWhitespaceText(el: Element): boolean {
  return Array.from(el.childNodes).some((n) => n.nodeType === 3 && normalizeText(n.textContent).length > 0);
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
    const sr = getShadowRootSafe(el);
    const lightText = normalizeText(el.textContent);
    if (!lightText && !sr) return;

    const directChildren = Array.from(el.children).filter((c) => !isHiddenElement(c));
    const srChildren = sr ? Array.from(sr.children).filter((c) => !isHiddenElement(c)) : [];
    const childEls = [...directChildren, ...srChildren];
    const textChildren = childEls.filter((c) => normalizeText(c.textContent).length > 0 || Boolean(getShadowRootSafe(c)));

    if (textChildren.length === 0) {
      if (lightText) result.push(el);
      return;
    }

    const tag = el.tagName.toLowerCase();
    const isProseWrapper = el !== rootItem && INLINE_WRAPPER_TAGS.has(tag);

    if (
      !sr &&
      isProseWrapper &&
      textChildren.length === 1 &&
      normalizeText(textChildren[0].textContent) === lightText &&
      !BLOCK_TAGS.has(textChildren[0].tagName.toLowerCase()) &&
      !hasBlockDescendant(textChildren[0])
    ) {
      result.push(el);
      return;
    }

    const hasBlockChild = textChildren.some((c) => BLOCK_TAGS.has(c.tagName.toLowerCase()));
    if (
      !sr &&
      isProseWrapper &&
      !hasBlockChild &&
      hasDirectNonWhitespaceText(el) &&
      textChildren.length <= 3 &&
      lightText.length <= 240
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

  const table = sampleItems[0].closest('table');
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
    if (sampleItems.some((row) => {
      const cell = row.querySelector(cellSelector);
      return cell && normalizeText(cell.textContent).length > 0;
    })) {
      fields.push({ id: uniqueId(`col_${c + 1}`, usedIds), name: uniqueName(colLabel, usedNames), kind: 'text', selector: cellSelector });
    }
    if (sampleItems.some((row) => row.querySelector(`${cellSelector} a[href]`))) {
      fields.push({ id: uniqueId(`link_${c + 1}`, usedIds), name: uniqueName(`${colLabel} Link`, usedNames), kind: 'link', selector: `${cellSelector} a[href]`, attribute: 'href' });
    }
    if (sampleItems.some((row) => {
      const imgs = row.querySelectorAll(`${cellSelector} img`);
      return Array.from(imgs).some((img) => extractImageUrl(img).length > 0);
    })) {
      fields.push({ id: uniqueId(`img_${c + 1}`, usedIds), name: uniqueName(`${colLabel} Image`, usedNames), kind: 'image', selector: `${cellSelector} img`, attribute: 'src' });
    }
  }

  if (fields.length === 0) fields.push({ id: 'text', name: 'Text', kind: 'text', selector: ':scope' });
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
  if (item.tagName.toLowerCase() === 'tr') return suggestTableRowFields(sampleItems);

  const candidates = new Map<string, FieldCandidate>();
  const register = (
    key: string,
    baseName: string | null,
    kind: FieldDef['kind'],
    selector: string,
    domOrder: number,
    attribute?: string,
    sourceEl?: Element,
    sourceRoot?: Element
  ) => {
    const existing = candidates.get(key);
    if (existing) {
      existing.orderSum += domOrder;
      existing.seenCount++;
      return;
    }
    if (candidates.size >= 36) return;
    const dna = sourceEl && sourceRoot && sourceEl !== sourceRoot ? captureElementDna(sourceEl, sourceRoot) : undefined;
    candidates.set(key, { key, baseName, kind, selector, attribute, dna, orderSum: domOrder, seenCount: 1 });
  };

  for (const sample of sampleItems) {
    collectAtomicTextElements(sample).forEach((el, idx) => {
      const sel = relativeSelector(sample, el, sampleItems);
      register(`text:${sel}`, inferColumnLabel(el, '') || null, 'text', sel, idx, undefined, el, sample);
    });

    const rawLinks = sample.matches('a[href]') ? [sample] : querySelectorShadowAll(sample, 'a[href]', false);
    const usefulLinks = rawLinks.filter(isUsefulLink);
    [...usefulLinks.filter((l) => !isHiddenElement(l)), ...usefulLinks.filter((l) => isHiddenElement(l))]
      .slice(0, 6)
      .forEach((link, idx) => {
        const sel = relativeSelector(sample, link, sampleItems);
        register(`link:${sel}`, 'Link', 'link', sel, 1000 + idx, 'href', link, sample);
      });

    (sample.matches('img') ? [sample] : querySelectorShadowAll(sample, 'img', false))
      .filter((img) => extractImageUrl(img).length > 0)
      .slice(0, 4)
      .forEach((img, idx) => {
        const sel = relativeSelector(sample, img, sampleItems);
        register(`image:${sel}`, 'Image', 'image', sel, 2000 + idx, 'src', img, sample);
        if ((img.getAttribute('alt') || '').trim().length > 0) {
          register(`attr:${sel}:alt`, 'Image alt', 'attribute', sel, 2000 + idx + 0.5, 'alt', img, sample);
        }
      });

    const titleEl = querySelectorShadow(sample, '[title]', false);
    if (titleEl && (titleEl.getAttribute('title') || '').trim().length > 0) {
      const sel = relativeSelector(sample, titleEl, sampleItems);
      register(`attr:${sel}:title`, 'Title', 'attribute', sel, 3000, 'title', titleEl, sample);
    }
  }

  const kindRank: Record<FieldDef['kind'], number> = { text: 0, link: 1, image: 2, attribute: 3 };
  const sorted = Array.from(candidates.values()).sort((a, b) => {
    const kr = kindRank[a.kind] - kindRank[b.kind];
    return kr !== 0 ? kr : a.orderSum / a.seenCount - b.orderSum / b.seenCount;
  });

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
    if (vals.filter((v) => v.length > 0).length === 0) continue;

    if (cand.kind === 'link') {
      if (seenLinkValueVectors.some((prevVals) => vals.every((v, i) => !v || v === prevVals[i]))) continue;
      seenLinkValueVectors.push(vals);
    }

    const fallbackName = cand.kind === 'text' && !fields.some((f) => f.kind === 'text') ? 'Text' : `Column ${fields.length + 1}`;
    fields.push({
      id: uniqueId(cand.kind === 'text' ? 'text' : cand.kind, usedIds),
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

function findOwningItem(target: Element, items: Element[]): Element | null {
  for (const item of items) {
    if (item === target || item.contains(target)) return item;
  }
  // Handle targets nested inside shadow roots hosted inside a repeating item
  let curRoot: Node = target.getRootNode();
  let guard = 0;
  while (guard++ < 8) {
    const host = getBoundaryHost(curRoot);
    if (!host) break;
    for (const item of items) {
      if (item === host || item.contains(host)) return item;
    }
    curRoot = host.getRootNode();
  }
  return null;
}

export function buildListFieldFromElement(
  target: Element,
  items: Element[],
  existingFields?: FieldDef[]
): { field: FieldDef; sampleValue: string } | null {
  if (items.length === 0) return null;
  const ownerItem = findOwningItem(target, items);
  if (!ownerItem) return null;

  const sampleItems = items.slice(0, 12);
  let resolvedTarget = target;
  let kind: FieldDef['kind'] = 'text';
  let attribute: string | undefined;

  const tag = target.tagName.toLowerCase();
  if (tag === 'img' || (tag === 'picture' && target.querySelector('img'))) {
    resolvedTarget = tag === 'picture' ? target.querySelector('img')! : target;
    kind = 'image';
    attribute = 'src';
  } else {
    const imgDesc = extractImageUrl(target);
    if (imgDesc && tag !== 'a') {
      kind = 'image';
      attribute = 'src';
    } else {
      const anchor = target.matches('a[href]') ? target : target.closest('a[href]');
      const text = normalizeText(target.textContent);
      const selCandidate = relativeSelector(ownerItem, target, sampleItems);
      const alreadyHasTextForSelector = Boolean(
        existingFields?.some((f) => f.kind === 'text' && f.selector === selCandidate)
      );
      if (anchor && ownerItem.contains(anchor) && (!text || alreadyHasTextForSelector)) {
        resolvedTarget = anchor;
        kind = 'link';
        attribute = 'href';
      }
    }
  }

  const selector = relativeSelector(ownerItem, resolvedTarget, sampleItems);
  const dna =
    resolvedTarget !== ownerItem ? captureElementDna(resolvedTarget, ownerItem) : undefined;
  const fallbackName =
    kind === 'image' ? 'Image' : kind === 'link' ? 'Link' : 'Column';
  const name = inferColumnLabel(resolvedTarget, fallbackName);
  const field: FieldDef = {
    id: `col_${Math.random().toString(36).slice(2, 8)}`,
    name,
    kind,
    selector,
    ...(attribute ? { attribute } : {}),
    ...(dna ? { dna } : {})
  };
  const sampleValue = extractFieldValue(ownerItem, field);
  return { field, sampleValue };
}
