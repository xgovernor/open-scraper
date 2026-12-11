import { captureElementDna, findNearbyLabelText } from '../dna';
import { extractFieldValue, suggestFields } from '../extract';
import { suggestHydrationDetailFields } from '../hydration';
import { normalizeText } from '../normalize';
import type { FieldDef } from '../../shared/types';
import {
  SOCIAL_HOST_RE,
  extractArticleBody,
  findBodyContainer,
  findContentRoot,
  isHiddenElement,
  isInsideNoise,
  valueFromElement
} from './detail-dom';
import {
  ARTICLE_TYPES,
  cleanJsonLdInline,
  getJsonLdMain,
  getJsonLdPath,
  isJunkText,
  jsonLdArticleBody,
  jsonLdCandidates,
  jsonLdType
} from './detail-jsonld';
import { extractKeyValuePairs } from './detail-kv';
import {
  GENERIC_NAME_RE,
  fieldKey,
  fieldPriority,
  mergeFieldInto,
  semanticName,
  slugify
} from './detail-schema';
import {
  escapeAttr,
  formatTokenLabel,
  inferDetailName,
  selectorCandidates,
  structuralSelector
} from './detail-selectors';

interface FieldBuilder {
  out: FieldDef[];
  usedIds: Set<string>;
  usedNames: Set<string>;
  seenValues: Set<string>;
  push: (field: FieldDef, value?: string) => void;
}

function createBuilder(): FieldBuilder {
  const out: FieldDef[] = [];
  const usedIds = new Set<string>();
  const usedNames = new Set<string>();
  const seenValues = new Set<string>();

  return {
    out,
    usedIds,
    usedNames,
    seenValues,
    push(field, value) {
      const cleanValue = value == null ? '' : normalizeText(value);
      const enrichedField: FieldDef =
        cleanValue && !field.sampleValue ? { ...field, sampleValue: cleanValue.slice(0, 140) } : field;

      const key = fieldKey(enrichedField);
      const existing = out.find((candidate) => fieldKey(candidate) === key);
      if (existing) {
        mergeFieldInto(existing, enrichedField);
        return;
      }

      const selector = enrichedField.selector;
      if (selector && selector !== '@article-body' && !selector.startsWith('jsonld:')) {
        const sameSelector = out.find(
          (candidate) => candidate.selector === selector || (candidate.fallbacks || []).includes(selector)
        );
        if (sameSelector) {
          mergeFieldInto(sameSelector, enrichedField);
          return;
        }
      }

      if (cleanValue && cleanValue.length >= 8) {
        const valueKey = cleanValue.toLowerCase().slice(0, 160);
        if (enrichedField.name !== 'Article Body' && seenValues.has(valueKey)) return;
        seenValues.add(valueKey);
      }

      let name = normalizeText(enrichedField.name) || 'Detail';
      const baseName = name;
      let n = 2;
      while (usedNames.has(name.toLowerCase())) name = `${baseName} ${n++}`;
      usedNames.add(name.toLowerCase());

      let id = slugify(name, 'detail');
      const baseId = id;
      let m = 2;
      while (usedIds.has(id)) id = `${baseId}_${m++}`;
      usedIds.add(id);

      out.push({ ...enrichedField, id, name });
    }
  };
}

function firstMeaningful(root: Element, selectors: string[]): Element | null {
  for (const selector of selectors) {
    let els: Element[] = [];
    try { els = Array.from(root.querySelectorAll(selector)); } catch { els = []; }
    for (const el of els) {
      if (isHiddenElement(el) || isInsideNoise(el, root)) continue;
      const tag = el.tagName.toLowerCase();
      if (tag === 'img' || tag === 'source') {
        if (el.getAttribute('src') || el.getAttribute('srcset') || el.getAttribute('data-src')) return el;
        continue;
      }
      if (normalizeText(el.textContent).length > 0 || el.getAttribute('content')) return el;
    }
  }
  return null;
}

const SEMANTIC_RULES: Array<{ name: string; kind: FieldDef['kind']; selectors: string[]; attribute?: string }> = [
  {
    name: 'Title',
    kind: 'text',
    selectors: [
      '[itemprop="headline"]', '[itemprop="name"]', 'h1', '.title_detail', '.article-title', '.headline',
      '.post-title', '.entry-title', '.article__title', '.product-title', '.title'
    ]
  },
  {
    name: 'Summary',
    kind: 'text',
    selectors: [
      '.intro', '.summary', '.excerpt', '.lead', '.standfirst', '.deck',
      '.article-summary', '.product-description', '[itemprop="description"]'
    ]
  },
  {
    name: 'Author',
    kind: 'text',
    selectors: [
      '[itemprop="author"]', '[rel="author"]', '.author-name', '.author', '.byline', '.unicode',
      '.writer', '.reporter', '.article-author', '.post-author'
    ]
  },
  {
    name: 'Published',
    kind: 'text',
    selectors: [
      '[itemprop="datePublished"]', 'time[datetime]', '.pub', '.publish-date', '.published',
      '.post-date', '.article-date', '.timestamp', '.date'
    ]
  },
  { name: 'Updated', kind: 'text', selectors: ['[itemprop="dateModified"]', '.updated', '.modified', '.update-date'] },
  { name: 'Price', kind: 'text', selectors: ['[itemprop="price"]', '.price', '.product-price', '.sale-price', '[data-testid="price"]'] },
  {
    name: 'Category',
    kind: 'text',
    selectors: [
      '[rel="category"]', '[itemprop="category"]', '.category', '.section-name', '.article-section',
      '.breadcrumb a:last-child', '.print-tags a', '.tag-list a', '.article-tags a', '.post-tags a', '.tags a'
    ]
  },
  {
    name: 'Image',
    kind: 'image',
    selectors: [
      '[itemprop="image"]', '.product-image img', '.gallery img',
      '.article-body img', '.article-content img', '.post-content img', 'article img', 'main img'
    ]
  }
];

const META_RULES: Array<{ name: string; kind: FieldDef['kind']; selector: string; attribute: string }> = [
  { name: 'Title', kind: 'attribute', selector: 'meta[property="og:title"]', attribute: 'content' },
  { name: 'Summary', kind: 'attribute', selector: 'meta[name="description"]', attribute: 'content' },
  { name: 'Image', kind: 'image', selector: 'meta[property="og:image"]', attribute: 'content' },
  { name: 'Published', kind: 'attribute', selector: 'meta[property="article:published_time"]', attribute: 'content' },
  { name: 'URL', kind: 'link', selector: 'link[rel="canonical"]', attribute: 'href' }
];

const SKIP_MICRODATA_PROPS = new Set(['articlebody', 'itemlistelement', 'position', 'item']);

export function suggestDetailFields(doc: Document = document, maxFields = 24): FieldDef[] {
  const builder = createBuilder();
  const root = findContentRoot(doc);
  const bodyContainer = root ? findBodyContainer(doc, root) : null;
  const main = getJsonLdMain(doc);
  const article = Boolean(main && jsonLdType(main).some((type) => ARTICLE_TYPES.has(type)));

  if (main) {
    for (const candidate of jsonLdCandidates(article)) {
      const raw = getJsonLdPath(main, candidate.path);
      if (!normalizeText(raw)) continue;
      const value = candidate.kind === 'text' ? cleanJsonLdInline(raw) : raw.trim();
      if (!value) continue;
      builder.push(
        { id: '', name: candidate.name, kind: candidate.kind, selector: `jsonld:${candidate.path}`, source: 'jsonld', path: candidate.path },
        value
      );
    }
  }

  if (root) {
    for (const el of Array.from(root.querySelectorAll('[itemprop]')).slice(0, 60)) {
      if (builder.out.length >= maxFields) break;
      if (isHiddenElement(el) || isInsideNoise(el, root)) continue;
      const prop = (el.getAttribute('itemprop') || '').trim();
      if (!prop || SKIP_MICRODATA_PROPS.has(prop.toLowerCase())) continue;
      if (el.hasAttribute('itemscope') && el.querySelector('[itemprop]')) continue;
      const tag = el.tagName.toLowerCase();
      const kind: FieldDef['kind'] =
        tag === 'img' || prop.toLowerCase() === 'image'
          ? 'image'
          : (tag === 'a' || tag === 'link') && prop.toLowerCase() === 'url'
            ? 'link'
            : 'text';
      const attribute = tag === 'meta' ? 'content' : undefined;
      const value = valueFromElement(el, kind, attribute);
      if (!value || isJunkText(value) || value.length > 400) continue;
      const selectors = selectorCandidates(el, doc);
      const itempropSelector = `${tag}[itemprop="${escapeAttr(prop)}"]`;
      const ordered = [itempropSelector, ...selectors.filter((s) => s !== itempropSelector)];
      const labelAnchor = findNearbyLabelText(el);
      builder.push(
        {
          id: '',
          name: inferDetailName(el, formatTokenLabel(prop) || prop) || prop,
          kind,
          selector: ordered[0],
          fallbacks: ordered.slice(1, 6),
          attribute,
          source: 'microdata',
          labelAnchor,
          dna: captureElementDna(el, root, labelAnchor)
        },
        value
      );
    }
  }

  const hasProseArticle =
    article ||
    Boolean(bodyContainer) ||
    Boolean(main && jsonLdArticleBody(main).length >= 80) ||
    Boolean(root && root.querySelectorAll('p').length >= 2);
  if (hasProseArticle) {
    const bodyText = extractArticleBody(doc, root, bodyContainer, main);
    if (normalizeText(bodyText).length >= 80) {
      builder.push(
        { id: '', name: 'Article Body', kind: 'text', selector: '@article-body', source: 'article-body' },
        bodyText
      );
    }
  }

  if (root) {
    for (const rule of SEMANTIC_RULES) {
      if (rule.name === 'Image') continue;
      const el = firstMeaningful(root, rule.selectors);
      if (!el) continue;
      const value = valueFromElement(el, rule.kind, rule.attribute);
      if (!value || isJunkText(value)) continue;
      const selectors = selectorCandidates(el, doc);
      if (selectors.length === 0) continue;
      const labelAnchor = findNearbyLabelText(el);
      builder.push(
        {
          id: '',
          name: inferDetailName(el, rule.name) || rule.name,
          kind: rule.kind,
          selector: selectors[0],
          fallbacks: selectors.slice(1, 6),
          attribute: rule.attribute,
          source: 'selector',
          labelAnchor,
          dna: captureElementDna(el, root, labelAnchor)
        },
        value
      );
    }

    const imageEl = firstMeaningful(root, SEMANTIC_RULES.find((rule) => rule.name === 'Image')!.selectors);
    if (imageEl) {
      const value = valueFromElement(imageEl, 'image');
      const selectors = selectorCandidates(imageEl, doc);
      if (value && selectors.length > 0) {
        builder.push(
          {
            id: '',
            name: 'Image',
            kind: 'image',
            selector: selectors[0],
            fallbacks: selectors.slice(1, 6),
            source: 'selector',
            dna: captureElementDna(imageEl, root)
          },
          value
        );
      }
    }

    const pairs = extractKeyValuePairs(root, bodyContainer);
    for (const pair of pairs) {
      if (builder.out.length >= maxFields) break;
      const selectors = selectorCandidates(pair.valueEl, doc);
      const primary = selectors[0] || structuralSelector(pair.valueEl, doc);
      if (!primary) continue;
      builder.push(
        {
          id: '',
          name: semanticName(pair.label),
          kind: pair.kind,
          selector: primary,
          fallbacks: selectors.slice(1, 6),
          attribute: pair.attribute,
          source: 'label-value',
          labelAnchor: pair.label,
          dna: captureElementDna(pair.valueEl, root, pair.label)
        },
        pair.value
      );
    }
  }

  for (const rule of META_RULES) {
    const el = doc.querySelector(rule.selector);
    if (!el) continue;
    const value = valueFromElement(el, rule.kind, rule.attribute);
    if (!value || isJunkText(value)) continue;
    builder.push(
      { id: '', name: rule.name, kind: rule.kind, selector: rule.selector, attribute: rule.attribute, source: 'meta' },
      value
    );
  }

  if (root && root !== doc.body && root !== doc.documentElement) {
    let discovered: FieldDef[] = [];
    try { discovered = suggestFields(root, [root]); } catch { discovered = []; }
    for (const field of discovered) {
      if (builder.out.length >= maxFields) break;
      if (!field.selector || field.selector === ':scope' || field.selector === 'title') continue;
      let el: Element | null = null;
      try { el = root.querySelector(field.selector); } catch { el = null; }
      if (!el || isHiddenElement(el) || isInsideNoise(el, root)) continue;
      if (field.kind === 'attribute') continue;
      if (field.kind === 'link') {
        const href = el.getAttribute('href') || '';
        if (!href || href.startsWith('#') || SOCIAL_HOST_RE.test(href)) continue;
      }
      if (bodyContainer && (el === bodyContainer || bodyContainer.contains(el) || el.contains(bodyContainer))) continue;
      let value = '';
      try { value = extractFieldValue(root, field); } catch { value = ''; }
      if (!value || isJunkText(value) || value.length > 500) continue;
      if (/<script|googletag|adsbygoogle|function\s*\(/i.test(value)) continue;

      const labelAnchor = findNearbyLabelText(el);
      const name = labelAnchor ? semanticName(labelAnchor) : inferDetailName(el, field.name);
      if (!name || GENERIC_NAME_RE.test(name)) continue;
      const selectors = selectorCandidates(el, doc);
      if (selectors.length === 0) continue;
      if (!selectors.some((s) => s.length < 120 && !s.includes(':nth-of-type')) && !labelAnchor) continue;

      builder.push(
        {
          id: '',
          name,
          kind: field.kind,
          selector: selectors[0],
          fallbacks: selectors.slice(1, 6),
          attribute: field.attribute,
          source: labelAnchor ? 'label-value' : 'selector',
          labelAnchor,
          dna: captureElementDna(el, root, labelAnchor)
        },
        value
      );
    }
  }

  for (const hField of suggestHydrationDetailFields(doc, Math.min(10, maxFields))) {
    if (builder.out.length >= maxFields) break;
    builder.push({ ...hField, id: '' }, hField.sampleValue);
  }

  if (!builder.out.some((field) => semanticName(field.name).toLowerCase() === 'title')) {
    const title = normalizeText(doc.title);
    if (title) builder.push({ id: '', name: 'Title', kind: 'text', selector: 'title', source: 'meta' }, title);
  }

  return builder.out
    .map((field, index) => ({ field, index }))
    .sort((a, b) => fieldPriority(a.field) - fieldPriority(b.field) || a.index - b.index)
    .slice(0, maxFields)
    .map(({ field }) => field);
}
