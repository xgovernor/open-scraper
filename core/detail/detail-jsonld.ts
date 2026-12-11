import { normalizeText } from '../normalize';
import type { FieldDef } from '../../shared/types';

export type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };

export function parseJsonLdBlocks(doc: Document): JsonValue[] {
  const out: JsonValue[] = [];
  for (const s of Array.from(doc.querySelectorAll('script[type="application/ld+json"]'))) {
    const raw = (s.textContent || '').trim();
    if (!raw) continue;
    try {
      out.push(JSON.parse(raw) as JsonValue);
    } catch {
      // ignore malformed JSON-LD block
    }
  }
  return out;
}

function flattenJsonLd(value: JsonValue, out: Record<string, JsonValue>[], seen: WeakSet<object>) {
  if (value == null) return;
  if (Array.isArray(value)) {
    for (const v of value) flattenJsonLd(v, out, seen);
    return;
  }
  if (typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  out.push(value as Record<string, JsonValue>);
  const graph = (value as Record<string, JsonValue>)['@graph'];
  if (graph) flattenJsonLd(graph, out, seen);
  for (const [k, v] of Object.entries(value as Record<string, JsonValue>)) {
    if (k === '@context' || k === '@graph') continue;
    if (v && typeof v === 'object') flattenJsonLd(v, out, seen);
  }
}

export function jsonLdType(obj: Record<string, JsonValue>): string[] {
  const t = obj['@type'];
  if (Array.isArray(t)) return t.map(String);
  if (typeof t === 'string') return [t];
  return [];
}

export const ARTICLE_TYPES = new Set([
  'NewsArticle',
  'Article',
  'BlogPosting',
  'ReportageNewsArticle',
  'OpinionNewsArticle',
  'AnalysisNewsArticle',
  'LiveBlogPosting',
  'TechArticle',
  'ScholarlyArticle'
]);

const PREFERRED_JSONLD_TYPES = [
  'NewsArticle', 'Article', 'BlogPosting', 'ReportageNewsArticle', 'OpinionNewsArticle',
  'Product', 'ProductGroup', 'Hospital', 'MedicalClinic', 'MedicalOrganization',
  'Physician', 'Pharmacy', 'LocalBusiness', 'Restaurant', 'Hotel', 'Store',
  'RealEstateListing', 'JobPosting', 'Recipe', 'Event', 'Course', 'Service',
  'Organization', 'Person', 'Place', 'CivicStructure', 'WebPage'
];

export function getJsonLdMain(doc: Document): Record<string, JsonValue> | null {
  const objects: Record<string, JsonValue>[] = [];
  const seen = new WeakSet<object>();
  for (const block of parseJsonLdBlocks(doc)) flattenJsonLd(block, objects, seen);
  if (objects.length === 0) return null;
  let best: { obj: Record<string, JsonValue>; score: number } | null = null;
  for (const obj of objects) {
    const types = jsonLdType(obj);
    let score = 0;
    for (let i = 0; i < PREFERRED_JSONLD_TYPES.length; i++) {
      if (types.includes(PREFERRED_JSONLD_TYPES[i])) {
        score = Math.max(score, 240 - i);
      }
    }
    for (const key of [
      'name', 'headline', 'title', 'description', 'articleBody', 'offers', 'price',
      'sku', 'brand', 'telephone', 'email', 'address', 'openingHours', 'priceRange',
      'jobLocation', 'hiringOrganization', 'baseSalary'
    ]) {
      if (obj[key] != null) score += 2;
    }
    if (!best || score > best.score) best = { obj, score };
  }
  return best?.obj ?? objects[0];
}

function formatJsonLdObject(rec: Record<string, JsonValue>): string {
  const addrParts = [
    rec.streetAddress,
    rec.addressLocality,
    rec.addressRegion,
    rec.postalCode,
    typeof rec.addressCountry === 'string'
      ? rec.addressCountry
      : rec.addressCountry && typeof rec.addressCountry === 'object'
        ? (rec.addressCountry as Record<string, JsonValue>).name
        : undefined
  ]
    .filter((v): v is string | number => typeof v === 'string' || typeof v === 'number')
    .map((v) => normalizeText(String(v)))
    .filter(Boolean);
  if (addrParts.length > 0) return addrParts.join(', ');

  for (const key of ['name', 'value', '@id', 'url', 'contentUrl']) {
    const v = rec[key];
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
  }
  return '';
}

export function getJsonLdPath(obj: JsonValue, path: string): string {
  const parts = path.split('.').filter(Boolean);
  let cur: JsonValue = obj;
  for (const part of parts) {
    if (cur == null) return '';
    if (Array.isArray(cur)) {
      const idx = Number(part);
      cur = Number.isFinite(idx) ? (cur[idx] ?? null) : (cur[0] ?? null);
      continue;
    }
    if (typeof cur !== 'object') return '';
    cur = (cur as Record<string, JsonValue>)[part] ?? null;
  }
  if (cur == null) return '';
  if (typeof cur === 'string' || typeof cur === 'number' || typeof cur === 'boolean') return String(cur);
  if (Array.isArray(cur)) {
    const scalars = cur
      .filter((v): v is string | number => typeof v === 'string' || typeof v === 'number')
      .map((v) => String(v).trim())
      .filter(Boolean);
    if (scalars.length > 0) {
      if (scalars[0].startsWith('http://') || scalars[0].startsWith('https://')) return scalars[0];
      return scalars.length <= 4 ? scalars.join('; ') : scalars[0];
    }
    for (const v of cur) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const formatted = formatJsonLdObject(v as Record<string, JsonValue>);
        if (formatted) return formatted;
      }
    }
    return '';
  }
  if (typeof cur === 'object') {
    return formatJsonLdObject(cur as Record<string, JsonValue>);
  }
  return '';
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/gi, "'")
    .replace(/&#x0*27;/gi, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, code: string) => {
      const n = Number(code);
      return Number.isFinite(n) ? String.fromCodePoint(n) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, code: string) => {
      const n = parseInt(code, 16);
      return Number.isFinite(n) ? String.fromCodePoint(n) : '';
    });
}

export const JUNK_VALUE_RE =
  /^(?:skip to (?:main )?content|close menu|close|menu|home|homepage|search|login|log in|sign in|sign up|subscribe|follow us|share|share this|print|comments?|related|related articles|latest|latest news|more|read more|next|previous|advertisement|advert|sponsored|download app|english|bangla|বাংলা|এখানে ক্লিক করুন|click here)$/i;

export const SOCIAL_VALUE_RE = /^(?:facebook|twitter|x|instagram|youtube|linkedin|whatsapp|telegram|pinterest|tiktok|email|print)$/i;

export function isJunkText(value: string): boolean {
  const text = normalizeText(value);
  if (!text || text.length < 1) return true;
  if (JUNK_VALUE_RE.test(text) || SOCIAL_VALUE_RE.test(text)) return true;
  if (/^[.,;:•·|\-–—_/\\]+$/.test(text)) return true;
  return false;
}

export function cleanParagraphs(value: string): string {
  const lines = value
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((line) => normalizeText(line))
    .filter((line) => line && line.length >= 2 && !isJunkText(line));
  const out: string[] = [];
  for (const line of lines) {
    if (out[out.length - 1] === line) continue;
    out.push(line);
  }
  return out.join('\n');
}

/** Convert a JSON-LD string (possibly escaped HTML) into paragraph text. */
export function cleanJsonLdText(value: string): string {
  const decoded = decodeEntities(value || '');
  const withBreaks = decoded.replace(
    /<\s*\/?\s*(?:p|div|section|article|h[1-6]|li|blockquote|tr|br)\b[^>]*>/gi,
    '\n'
  );
  const stripped = withBreaks.replace(/<[^>]*>/g, ' ');
  return cleanParagraphs(stripped);
}

export function cleanJsonLdInline(value: string): string {
  return normalizeText(decodeEntities(value || '').replace(/<[^>]*>/g, ' '));
}

export function jsonLdArticleBody(main: Record<string, JsonValue> | null): string {
  if (!main) return '';
  return cleanJsonLdText(getJsonLdPath(main, 'articleBody'));
}

export function jsonLdCandidates(isArticle: boolean): Array<{ name: string; path: string; kind: FieldDef['kind'] }> {
  return [
    isArticle
      ? { name: 'Title', path: 'headline', kind: 'text' }
      : { name: 'Name', path: 'name', kind: 'text' },
    isArticle
      ? { name: 'Title', path: 'name', kind: 'text' }
      : { name: 'Title', path: 'headline', kind: 'text' },
    { name: 'Summary', path: 'description', kind: 'text' },
    { name: 'Author', path: 'author.name', kind: 'text' },
    { name: 'Author', path: 'author.0.name', kind: 'text' },
    { name: 'Published', path: 'datePublished', kind: 'text' },
    { name: 'Updated', path: 'dateModified', kind: 'text' },
    { name: 'Phone', path: 'telephone', kind: 'text' },
    { name: 'Email', path: 'email', kind: 'text' },
    { name: 'Address', path: 'address', kind: 'text' },
    { name: 'Address', path: 'address.streetAddress', kind: 'text' },
    { name: 'City', path: 'address.addressLocality', kind: 'text' },
    { name: 'Region', path: 'address.addressRegion', kind: 'text' },
    { name: 'Postal Code', path: 'address.postalCode', kind: 'text' },
    { name: 'Opening Hours', path: 'openingHours', kind: 'text' },
    { name: 'Price Range', path: 'priceRange', kind: 'text' },
    { name: 'Brand', path: 'brand.name', kind: 'text' },
    { name: 'Brand', path: 'brand', kind: 'text' },
    { name: 'SKU', path: 'sku', kind: 'text' },
    { name: 'Category', path: 'category', kind: 'text' },
    { name: 'Price', path: 'offers.price', kind: 'text' },
    { name: 'Price', path: 'offers.0.price', kind: 'text' },
    { name: 'Currency', path: 'offers.priceCurrency', kind: 'text' },
    { name: 'Currency', path: 'offers.0.priceCurrency', kind: 'text' },
    { name: 'Availability', path: 'offers.availability', kind: 'text' },
    { name: 'Availability', path: 'offers.0.availability', kind: 'text' },
    { name: 'Company', path: 'hiringOrganization.name', kind: 'text' },
    { name: 'Location', path: 'jobLocation.address.addressLocality', kind: 'text' },
    { name: 'Employment Type', path: 'employmentType', kind: 'text' },
    { name: 'Salary', path: 'baseSalary.value.value', kind: 'text' },
    { name: 'Salary', path: 'baseSalary.value', kind: 'text' },
    { name: 'Rating', path: 'aggregateRating.ratingValue', kind: 'text' },
    { name: 'Rating Count', path: 'aggregateRating.reviewCount', kind: 'text' },
    { name: 'Image', path: 'image', kind: 'image' },
    { name: 'Image', path: 'image.0', kind: 'image' },
    { name: 'URL', path: 'url', kind: 'link' }
  ];
}
