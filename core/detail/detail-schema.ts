import { normalizeText } from '../normalize';
import type { FieldDef, FieldSource } from '../../shared/types';
import { isHeadSelector } from './detail-dom';
import { cleanLabelAnchor } from './detail-kv';

export const GENERIC_NAME_RE =
  /^(?:text|column\s*\d*|link|links?|element invisible|leaf(?:\s*\d+)?|collapsed|close menu|skip to main content|button|btn|bnbtn|enbtn|detail|item|value|info|field)$/i;

const STRONG_SOURCES = new Set<FieldSource>(['jsonld', 'article-body', 'microdata', 'label-value']);

function isMetaField(field: FieldDef): boolean {
  return field.source === 'meta' || isHeadSelector(field.selector);
}

function isStrongField(field: FieldDef): boolean {
  if (isMetaField(field)) return false;
  return (
    Boolean(field.source && STRONG_SOURCES.has(field.source)) ||
    field.selector.startsWith('jsonld:') ||
    field.selector === '@article-body' ||
    Boolean(field.labelAnchor)
  );
}

export function semanticName(name: string): string {
  const text = normalizeText(name).toLowerCase();
  const map: Record<string, string> = {
    headline: 'Title',
    'date published': 'Published',
    datepublished: 'Published',
    'date modified': 'Updated',
    datemodified: 'Updated',
    description: 'Summary',
    'article body': 'Article Body',
    articlebody: 'Article Body',
    'canonical url': 'URL',
    telephone: 'Phone',
    'phone number': 'Phone',
    tel: 'Phone',
    'e-mail': 'Email',
    'email address': 'Email',
    'street address': 'Address'
  };
  return map[text] || normalizeText(name);
}

const KIND_AGNOSTIC_NAMES = new Set([
  'title', 'summary', 'author', 'published', 'updated', 'category', 'article body',
  'image', 'url', 'name', 'brand', 'sku', 'price', 'currency', 'availability',
  'rating', 'rating count', 'phone', 'email', 'address', 'website', 'opening hours',
  'city', 'region', 'postal code', 'salary', 'company', 'location'
]);

export function fieldKey(field: FieldDef): string {
  if (field.labelAnchor) {
    const normalizedLabel = semanticName(cleanLabelAnchor(field.labelAnchor)).toLowerCase();
    if (normalizedLabel) return `name:${normalizedLabel}`;
  }
  const name = semanticName(field.name);
  if (name && KIND_AGNOSTIC_NAMES.has(name.toLowerCase())) return `name:${name.toLowerCase()}`;
  if (name && !GENERIC_NAME_RE.test(name)) return `${field.kind}|name:${name.toLowerCase()}`;
  return `${field.kind}|selector:${field.selector}|${field.attribute || ''}`;
}

export function mergeFieldInto(existing: FieldDef, incoming: FieldDef): void {
  if (!existing.sampleValue && incoming.sampleValue) existing.sampleValue = incoming.sampleValue;
  if (!existing.labelAnchor && incoming.labelAnchor) existing.labelAnchor = incoming.labelAnchor;
  if (!existing.dna && incoming.dna) existing.dna = incoming.dna;

  if (isMetaField(existing) && !isMetaField(incoming)) {
    const prevSelector = existing.selector;
    const fallbacks = new Set([...(existing.fallbacks || []), ...(incoming.fallbacks || [])]);
    if (prevSelector) fallbacks.add(prevSelector);
    fallbacks.delete(incoming.selector);
    existing.selector = incoming.selector;
    existing.source = incoming.source;
    existing.path = incoming.path;
    existing.attribute = incoming.attribute;
    existing.kind = incoming.kind;
    if (incoming.labelAnchor) existing.labelAnchor = incoming.labelAnchor;
    if (incoming.dna) existing.dna = incoming.dna;
    if (incoming.sampleValue) existing.sampleValue = incoming.sampleValue;
    existing.fallbacks = Array.from(fallbacks).slice(0, 8);
    return;
  }

  if (isMetaField(incoming) && !isMetaField(existing)) {
    if (incoming.selector && incoming.selector !== existing.selector) {
      const fallbacks = new Set(existing.fallbacks || []);
      fallbacks.add(incoming.selector);
      existing.fallbacks = Array.from(fallbacks).slice(0, 8);
    }
    return;
  }

  if (isStrongField(incoming) && !isStrongField(existing)) {
    const prevSelector = existing.selector;
    const fallbacks = new Set([...(existing.fallbacks || []), ...(incoming.fallbacks || [])]);
    if (prevSelector && prevSelector !== '@article-body' && !prevSelector.startsWith('jsonld:')) {
      fallbacks.add(prevSelector);
    }
    fallbacks.delete(incoming.selector);
    existing.selector = incoming.selector;
    existing.source = incoming.source;
    existing.path = incoming.path;
    existing.attribute = incoming.attribute;
    if (incoming.labelAnchor) existing.labelAnchor = incoming.labelAnchor;
    if (incoming.dna) existing.dna = incoming.dna;
    existing.fallbacks = Array.from(fallbacks).slice(0, 8);
  } else if (incoming.selector.startsWith('jsonld:') && existing.selector.startsWith('jsonld:')) {
    if (incoming.selector !== existing.selector) {
      const fallbacks = new Set(existing.fallbacks || []);
      fallbacks.add(incoming.selector);
      fallbacks.delete(existing.selector);
      existing.fallbacks = Array.from(fallbacks).slice(0, 6);
    }
  } else if (incoming.selector && incoming.selector !== '@article-body' && !incoming.selector.startsWith('jsonld:')) {
    const selectors = new Set(existing.fallbacks || []);
    if (existing.selector && existing.selector !== '@article-body' && !existing.selector.startsWith('jsonld:')) {
      selectors.add(existing.selector);
    }
    selectors.add(incoming.selector);
    for (const selector of incoming.fallbacks || []) selectors.add(selector);
    selectors.delete(existing.selector);
    existing.fallbacks = Array.from(selectors).slice(0, 8);
  } else if (incoming.fallbacks?.length) {
    const selectors = new Set([...(existing.fallbacks || []), ...incoming.fallbacks]);
    selectors.delete(existing.selector);
    existing.fallbacks = Array.from(selectors).slice(0, 8);
  }
}

export function slugify(name: string, fallback: string): string {
  const slug = normalizeText(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug || fallback;
}

const FIELD_ORDER = [
  'title', 'name', 'article body', 'summary', 'price', 'currency', 'availability',
  'phone', 'email', 'address', 'city', 'region', 'postal code', 'website', 'opening hours',
  'author', 'published', 'updated', 'category', 'brand', 'sku', 'rating', 'rating count',
  'image', 'url'
];

export function fieldPriority(field: FieldDef): number {
  const name = semanticName(field.name).toLowerCase();
  const idx = FIELD_ORDER.indexOf(name);
  return idx === -1 ? FIELD_ORDER.length : idx;
}
