import { captureElementDna, cssEscapeValue, filterStableClasses, findNearbyLabelText, isDynamicId } from '../dna';
import { normalizeText } from '../normalize';
import { buildShadowAwareSelector, getBoundaryHost } from '../shadow';
import type { FieldDef } from '../../shared/types';
import { findContentRoot, valueFromElement } from './detail-dom';
import { parseInlineLabelValue, stripLeadingLabel } from './detail-kv';
import { GENERIC_NAME_RE, semanticName, slugify } from './detail-schema';

const UTILITY_CLASS_RE =
  /^(?:[a-z0-9-]+:|!|-?(?:m|p)[trblxy]?-\d|space-|gap-|w-|h-|min-|max-|grid|col-|row-|flex|inline|block|hidden|relative|absolute|fixed|sticky|inset-|top-|right-|bottom-|left-|z-|overflow-|rounded|border|bg-|text-|font-|leading-|tracking-|items-|justify-|content-|self-|shrink|grow|object-|transition|duration-|ease-|shadow|ring|opacity-|cursor-|select-|truncate|sr-only|visually-hidden|group|reveal)/i;

function isHashLikeClass(cls: string): boolean {
  if (!cls || cls.startsWith('_')) return true;
  const core = cls.replace(/[-_]/g, '');
  const hasDigit = /\d/.test(core);
  const hasUpper = /[A-Z]/.test(core);
  const hasLower = /[a-z]/.test(core);
  if (core.length >= 4 && core.length <= 10 && hasUpper && hasLower) return true;
  if (core.length >= 4 && core.length <= 10 && hasDigit && (hasUpper || hasLower) && !/[aeiou]{2}/i.test(core)) return true;
  return false;
}

export function semanticClasses(el: Element): string[] {
  return filterStableClasses(el)
    .filter((c) => !UTILITY_CLASS_RE.test(c) && !/^\d/.test(c) && !isHashLikeClass(c))
    .slice(0, 3);
}

export function escapeAttr(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function structuralSelector(el: Element, doc: Document): string {
  const parts: string[] = [];
  let cur: Element | null = el;
  let depth = 0;
  while (cur && cur !== doc.body && cur !== doc.documentElement && depth++ < 10) {
    const tag = cur.tagName.toLowerCase();
    if (cur.id && !isDynamicId(cur.id)) {
      parts.unshift(`#${cssEscapeValue(cur.id)}`);
      break;
    }
    const cls = semanticClasses(cur)[0];
    let part = cls ? `${tag}.${cssEscapeValue(cls)}` : tag;
    const parentEl: Element | null = cur.parentElement;
    if (parentEl) {
      const sameTag = (Array.from(parentEl.children) as Element[]).filter(
        (child) => child.tagName === tag.toUpperCase()
      );
      const sameClass = cls ? sameTag.filter((child) => semanticClasses(child).includes(cls)) : sameTag;
      if (sameClass.length > 1) part += `:nth-of-type(${sameTag.indexOf(cur) + 1})`;
    }
    parts.unshift(part);
    if (tag === 'article' || tag === 'main') break;
    cur = parentEl;
  }
  const selector = parts.join(' > ');
  return selector.length <= 180 ? selector : '';
}

export function selectorCandidates(el: Element, doc: Document): string[] {
  const out: string[] = [];
  const add = (selector: string | null | undefined) => {
    if (!selector || out.includes(selector)) return;
    try {
      if (doc.querySelector(selector) === el) out.push(selector);
    } catch {
      // ignore invalid selector
    }
  };

  const tag = el.tagName.toLowerCase();
  if (el.id && !isDynamicId(el.id)) add(`#${cssEscapeValue(el.id)}`);

  for (const attr of ['itemprop', 'data-testid', 'data-test', 'data-qa', 'data-cy', 'data-name', 'name']) {
    const value = el.getAttribute(attr);
    if (value && value.length <= 64) add(`${tag}[${attr}="${escapeAttr(value)}"]`);
  }

  const aria = el.getAttribute('aria-label');
  if (aria && aria.length <= 64) add(`${tag}[aria-label="${escapeAttr(aria)}"]`);

  if (tag === 'a') {
    const href = (el.getAttribute('href') || '').trim();
    if (href.startsWith('tel:')) add('a[href^="tel:"]');
    if (href.startsWith('mailto:')) add('a[href^="mailto:"]');
  }

  const classes = semanticClasses(el);
  if (classes.length > 0) {
    const primary = `${tag}.${cssEscapeValue(classes[0])}`;
    add(primary);
    if (classes.length > 1) add(`${tag}.${classes.map(cssEscapeValue).join('.')}`);
    for (const scope of ['article', 'main', '[role="main"]']) add(`${scope} ${primary}`);
  }

  let ancestor: Element | null = el.parentElement;
  for (let depth = 0; ancestor && ancestor !== doc.body && depth < 3; depth++) {
    const ancestorClass = semanticClasses(ancestor)[0];
    if (ancestorClass) {
      const ancestorTag = ancestor.tagName.toLowerCase();
      const scope = `.${cssEscapeValue(ancestorClass)}`;
      add(`${ancestorTag}${scope} ${tag}`);
      add(`${ancestorTag}${scope} > ${tag}`);
      if (depth > 0) add(`${scope} ${tag}`);
    }
    ancestor = ancestor.parentElement;
  }

  add(structuralSelector(el, doc));
  return out;
}

export function formatTokenLabel(raw: string): string | null {
  const stripped = raw
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^[a-z]-/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  if (!stripped || stripped.length < 2 || stripped.length > 36) return null;
  if (!/^[a-zA-Z0-9 ]+$/.test(stripped)) return null;
  return stripped.charAt(0).toUpperCase() + stripped.slice(1);
}

const ITEMPROP_LABEL_MAP: Record<string, string> = {
  headline: 'Title', name: 'Name', author: 'Author', datepublished: 'Published', datemodified: 'Updated',
  articlebody: 'Article Body', description: 'Summary', telephone: 'Phone', email: 'Email', address: 'Address',
  streetaddress: 'Address', addresslocality: 'City', addressregion: 'Region', postalcode: 'Postal Code',
  price: 'Price', pricecurrency: 'Currency', availability: 'Availability', ratingvalue: 'Rating',
  reviewcount: 'Rating Count', openinghours: 'Opening Hours', brand: 'Brand', sku: 'SKU',
  category: 'Category', url: 'URL', image: 'Image', jobtitle: 'Job Title', hiringorganization: 'Company',
  basesalary: 'Salary'
};

export function inferDetailName(el: Element, fallback: string): string {
  const itemprop = (el.getAttribute('itemprop') || '').toLowerCase();
  if (itemprop && ITEMPROP_LABEL_MAP[itemprop]) return ITEMPROP_LABEL_MAP[itemprop];
  if (itemprop) {
    const formatted = formatTokenLabel(itemprop);
    if (formatted) return formatted;
  }

  const marker = `${el.id || ''} ${typeof el.className === 'string' ? el.className : ''}`.toLowerCase();
  if (/(?:^|[\s_-])(?:title|headline|heading)(?:$|[\s_-])/.test(marker) && !/(?:site|logo|brand)(?:$|[\s_-])/.test(marker)) return 'Title';
  if (/(?:^|[\s_-])(?:author|byline|writer|reporter|journalist|unicode)(?:$|[\s_-])/.test(marker)) return 'Author';
  if (/(?:^|[\s_-])(?:updated|modified)(?:$|[\s_-])/.test(marker)) return 'Updated';
  if (/(?:^|[\s_-])(?:date|publish|posted|pub|timestamp|dateline)(?:$|[\s_-])/.test(marker)) return 'Published';
  if (/(?:^|[\s_-])(?:summary|excerpt|lead|standfirst|deck|intro)(?:$|[\s_-])/.test(marker)) return 'Summary';
  if (/(?:^|[\s_-])(?:category|section|topic|breadcrumb)(?:$|[\s_-])/.test(marker)) return 'Category';
  if (/(?:^|[\s_-])(?:image|photo|thumbnail|hero)(?:$|[\s_-])/.test(marker)) return 'Image';
  if (/(?:^|[\s_-])(?:phone|tel|telephone|mobile|hotline|contact-number)(?:$|[\s_-])/.test(marker)) return 'Phone';
  if (/(?:^|[\s_-])(?:email|e-mail|mail)(?:$|[\s_-])/.test(marker)) return 'Email';
  if (/(?:^|[\s_-])(?:address|location|street|venue)(?:$|[\s_-])/.test(marker)) return 'Address';
  if (/(?:^|[\s_-])(?:price|cost|fee|salary|rate)(?:$|[\s_-])/.test(marker)) return 'Price';
  if (/(?:^|[\s_-])(?:rating|score|stars)(?:$|[\s_-])/.test(marker)) return 'Rating';
  if (/(?:^|[\s_-])(?:hours|timing|schedule|open)(?:$|[\s_-])/.test(marker)) return 'Opening Hours';

  const classLabel = semanticClasses(el).map(formatTokenLabel).find((label): label is string => Boolean(label));
  if (classLabel && !GENERIC_NAME_RE.test(classLabel)) return classLabel;

  const fb = normalizeText(fallback);
  return fb && !GENERIC_NAME_RE.test(fb) ? fb : '';
}

function normalizePickedDetailElement(el: Element): Element {
  const tag = el.tagName.toLowerCase();
  if ((tag === 'svg' || tag === 'path' || tag === 'i') && el.parentElement) return el.parentElement;
  if ((tag === 'strong' || tag === 'b') && el.parentElement) {
    const parent = el.parentElement;
    if (['li', 'p', 'dd', 'td'].includes(parent.tagName.toLowerCase())) {
      if (normalizeText(parent.textContent).length > normalizeText(el.textContent).length + 2) return parent;
    }
  }
  return el;
}

export function buildDetailFieldFromElement(
  el: Element,
  doc: Document = el.ownerDocument || document
): { field: FieldDef; sampleValue: string } {
  const target = normalizePickedDetailElement(el);
  const root = findContentRoot(doc) ?? doc.body ?? doc.documentElement;
  const tag = target.tagName.toLowerCase();

  let labelAnchor = findNearbyLabelText(target);
  if (!labelAnchor) {
    const inline = parseInlineLabelValue(target.textContent || '');
    if (inline) labelAnchor = inline.label;
  }

  let kind: FieldDef['kind'] = 'text';
  if (tag === 'img' || (tag === 'picture' && target.querySelector('img'))) {
    kind = 'image';
  } else if (tag === 'a') {
    const href = (target.getAttribute('href') || '').trim();
    const text = normalizeText(target.textContent).toLowerCase();
    if (
      /^https?:\/\//i.test(href) &&
      (/^(?:website|visit|official|homepage|open|view|link|site|map|directions)/.test(text) || text.length < 4)
    ) {
      kind = 'link';
    }
  }

  const rawValue = valueFromElement(target, kind);
  const sampleValue = kind === 'text' ? stripLeadingLabel(rawValue, labelAnchor) : rawValue;

  const inferredName =
    (labelAnchor ? semanticName(labelAnchor) : '') ||
    inferDetailName(target, '') ||
    (kind === 'image' ? 'Image' : kind === 'link' ? 'Link' : 'Detail Field');

  const selectors = getBoundaryHost(target.getRootNode())
    ? [buildShadowAwareSelector(target, doc), ...selectorCandidates(target, doc)]
    : selectorCandidates(target, doc);
  const primarySelector = selectors[0] || structuralSelector(target, doc) || tag;
  const dna = captureElementDna(target, root, labelAnchor);

  const field: FieldDef = {
    id: `detail_${slugify(inferredName, 'field')}`,
    name: inferredName,
    kind,
    selector: primarySelector,
    fallbacks: selectors.slice(1, 6),
    source: labelAnchor ? 'label-value' : 'selector',
    labelAnchor,
    dna,
    sampleValue: sampleValue.slice(0, 140)
  };

  return { field, sampleValue };
}
