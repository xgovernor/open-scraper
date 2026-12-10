import {
  captureElementDna,
  cssEscapeValue,
  filterStableClasses,
  findNearbyLabelText,
  isDynamicId,
  resolveElementByDna
} from './dna';
import { extractFieldValue, suggestFields } from './extract';
import { normalizeText } from './normalize';
import type { FieldDef, FieldSource, ScrapedRow } from '../shared/types';

type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };

/* ------------------------------------------------------------------ */
/* JSON-LD                                                             */
/* ------------------------------------------------------------------ */

function parseJsonLdBlocks(doc: Document): JsonValue[] {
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

function jsonLdType(obj: Record<string, JsonValue>): string[] {
  const t = obj['@type'];
  if (Array.isArray(t)) return t.map(String);
  if (typeof t === 'string') return [t];
  return [];
}

const ARTICLE_TYPES = new Set([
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
  'NewsArticle',
  'Article',
  'BlogPosting',
  'ReportageNewsArticle',
  'OpinionNewsArticle',
  'Product',
  'ProductGroup',
  'Hospital',
  'MedicalClinic',
  'MedicalOrganization',
  'Physician',
  'Pharmacy',
  'LocalBusiness',
  'Restaurant',
  'Hotel',
  'Store',
  'RealEstateListing',
  'JobPosting',
  'Recipe',
  'Event',
  'Course',
  'Service',
  'Organization',
  'Person',
  'Place',
  'CivicStructure',
  'WebPage'
];

function getJsonLdMain(doc: Document): Record<string, JsonValue> | null {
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
      'name',
      'headline',
      'title',
      'description',
      'articleBody',
      'offers',
      'price',
      'sku',
      'brand',
      'telephone',
      'email',
      'address',
      'openingHours',
      'priceRange',
      'jobLocation',
      'hiringOrganization',
      'baseSalary'
    ]) {
      if (obj[key] != null) score += 2;
    }
    if (!best || score > best.score) best = { obj, score };
  }
  return best?.obj ?? objects[0];
}

function formatJsonLdObject(rec: Record<string, JsonValue>): string {
  // Format PostalAddress objects cleanly as a single readable address line.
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

function getJsonLdPath(obj: JsonValue, path: string): string {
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
      // For arrays of strings like openingHours or images: take first URL if URL, else join short values.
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

function cleanJsonLdInline(value: string): string {
  return normalizeText(decodeEntities(value || '').replace(/<[^>]*>/g, ' '));
}

/* ------------------------------------------------------------------ */
/* DOM helpers                                                         */
/* ------------------------------------------------------------------ */

const SKIP_TAGS = new Set([
  'script', 'style', 'noscript', 'svg', 'template', 'iframe', 'canvas', 'object', 'embed'
]);

const BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'dd', 'div', 'dl', 'dt', 'fieldset',
  'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'tbody',
  'td', 'tfoot', 'th', 'thead', 'tr', 'ul'
]);

const NOISE_TAGS = new Set([
  'nav', 'aside', 'footer', 'form', 'button', 'select', 'input', 'textarea'
]);

const NOISE_ROLES = new Set([
  'navigation', 'complementary', 'banner', 'contentinfo', 'search', 'dialog', 'menu', 'menubar'
]);

const NOISE_CLASS_RE =
  /(?:^|[\s_-])(menu|navbar|navigation|masthead|breadcrumb|breadcrumbs|share|sharing|sharethis|social|related|recommended|comments?|cookie|newsletter|subscribe|subscription|promo|advert|advertisement|ad-slot|sponsor|sidebar|widget|toolbar|popup|modal|overlay|site-header|site-footer|header-nav|footer-nav|top-bar|search-box|search-results|gcse|gsc|google-cse|related-news|more-news|print-button|fontsize|font-size|dfp|adsense|adunit|ad-unit|banner-ad|clickbait)(?:$|[\s_-])/i;

const GENERIC_NAME_RE =
  /^(?:text|column\s*\d*|link|links?|element invisible|leaf(?:\s*\d+)?|collapsed|close menu|skip to main content|button|btn|bnbtn|enbtn|detail|item|value|info|field)$/i;

const JUNK_VALUE_RE =
  /^(?:skip to (?:main )?content|close menu|close|menu|home|homepage|search|login|log in|sign in|sign up|subscribe|follow us|share|share this|print|comments?|related|related articles|latest|latest news|more|read more|next|previous|advertisement|advert|sponsored|download app|english|bangla|বাংলা|এখানে ক্লিক করুন|click here)$/i;

const SOCIAL_VALUE_RE = /^(?:facebook|twitter|x|instagram|youtube|linkedin|whatsapp|telegram|pinterest|tiktok|email|print)$/i;

const SOCIAL_HOST_RE = /(?:facebook\.com|fb\.com|twitter\.com|x\.com|instagram\.com|youtube\.com|linkedin\.com|tiktok\.com|pinterest\.com|wa\.me|whatsapp\.com|t\.me|telegram\.me)/i;

function isHeadSelector(selector: string): boolean {
  const trimmed = selector.trim().toLowerCase();
  return (
    trimmed.startsWith('meta[') ||
    trimmed.startsWith('link[') ||
    trimmed === 'title' ||
    trimmed.startsWith('head ') ||
    trimmed.startsWith('head>')
  );
}

function isDocumentAnchoredSelector(selector: string): boolean {
  const trimmed = selector.trim().toLowerCase();
  return (
    trimmed.startsWith('#') ||
    /^article(?:[\s.#[:>+~]|$)/.test(trimmed) ||
    /^main(?:[\s.#[:>+~]|$)/.test(trimmed) ||
    /^\[role=["']?main["']?\]/.test(trimmed) ||
    /^body(?:[\s.#[:>+~]|$)/.test(trimmed) ||
    /^html(?:[\s.#[:>+~]|$)/.test(trimmed)
  );
}

function stripLeadingRootScope(selector: string): string {
  return selector
    .trim()
    .replace(/^(?:article|main|\[role=["']?main["']?\])(?:\.[a-zA-Z0-9_-]+)*\s*(?:>\s*)?/i, '')
    .trim();
}

function isHiddenElement(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (SKIP_TAGS.has(tag)) return true;
  if (tag === 'meta' || tag === 'link' || tag === 'title') return false;
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
  if (
    el.classList.contains('sr-only') ||
    el.classList.contains('visually-hidden') ||
    el.classList.contains('d-none') ||
    el.classList.contains('is-hidden')
  ) {
    return true;
  }
  const style = (el as HTMLElement).style;
  if (style && (style.display === 'none' || style.visibility === 'hidden')) return true;
  return false;
}

function isNoiseElement(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'meta' || tag === 'link' || tag === 'title') return false;
  if (NOISE_TAGS.has(tag)) return true;
  const role = (el.getAttribute('role') || '').toLowerCase();
  if (NOISE_ROLES.has(role)) return true;
  const marker = `${el.id || ''} ${typeof el.className === 'string' ? el.className : ''}`;
  return NOISE_CLASS_RE.test(marker);
}

function isInsideNoise(el: Element, stopAt?: Element | null): boolean {
  let cur: Element | null = el;
  let depth = 0;
  while (cur && depth++ < 12) {
    if (cur === stopAt) break;
    if (isNoiseElement(cur)) return true;
    cur = cur.parentElement;
  }
  return false;
}

function isJunkText(value: string): boolean {
  const text = normalizeText(value);
  if (!text || text.length < 1) return true;
  if (JUNK_VALUE_RE.test(text) || SOCIAL_VALUE_RE.test(text)) return true;
  if (/^[.,;:•·|\-–—_/\\]+$/.test(text)) return true;
  return false;
}

function linkTextLength(el: Element): number {
  let total = 0;
  for (const a of Array.from(el.querySelectorAll('a'))) total += normalizeText(a.textContent).length;
  if (el.tagName.toLowerCase() === 'a') total += normalizeText(el.textContent).length;
  return total;
}

const textLengthCache = new WeakMap<Element, number>();

function meaningfulTextLength(el: Element): number {
  const cached = textLengthCache.get(el);
  if (cached !== undefined) return cached;
  let total = 0;
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === 3) {
      total += normalizeText(node.textContent || '').length;
      continue;
    }
    if (node.nodeType !== 1) continue;
    const child = node as Element;
    if (isHiddenElement(child) || isNoiseElement(child)) continue;
    total += meaningfulTextLength(child);
  }
  textLengthCache.set(el, total);
  return total;
}

/* ------------------------------------------------------------------ */
/* Readable text (paragraph preserving, works without <p>)             */
/* ------------------------------------------------------------------ */

export function extractReadableText(root: Element): string {
  const lines: string[] = [];
  let buffer = '';

  const flush = () => {
    const text = normalizeText(buffer);
    buffer = '';
    if (!text || text.length < 2 || isJunkText(text)) return;
    if (lines[lines.length - 1] === text) return;
    lines.push(text);
  };

  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      buffer += node.textContent || '';
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === 'br') {
      flush();
      return;
    }
    if (isHiddenElement(el) || isNoiseElement(el) || tag === 'figcaption') return;
    const isBlock = BLOCK_TAGS.has(tag);
    if (isBlock) flush();
    for (const child of Array.from(el.childNodes)) walk(child);
    if (isBlock) flush();
  };

  walk(root);
  flush();
  return lines.join('\n');
}

function cleanParagraphs(value: string): string {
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

/* ------------------------------------------------------------------ */
/* Content and article-body detection                                  */
/* ------------------------------------------------------------------ */

const CONTENT_ROOT_SELECTORS = [
  '[itemprop="articleBody"]',
  'article',
  'main',
  '[role="main"]',
  '.article-body',
  '.story-body',
  '.post-content',
  '.entry-content',
  '.article-content',
  '.article__body',
  '.story-content',
  '.news-content',
  '.post-body',
  '.content-body',
  '.detail-content',
  '.dtl'
];

const STRUCTURED_ROOT_SELECTORS = [
  'main',
  '[role="main"]',
  'article',
  '[itemscope]',
  '#main-content',
  '#content',
  '.product-detail',
  '.listing-detail',
  '.profile-detail',
  '.detail-page',
  '.detail-container',
  '.detail-content'
];

function hasStructuredDetailSignals(el: Element): boolean {
  if (el.querySelector('dl dt, table th, [itemprop], a[href^="tel:"], a[href^="mailto:"]')) {
    return true;
  }
  const hasHeading = Boolean(el.querySelector('h1, h2'));
  const hasTableRows = el.querySelectorAll('table tr').length >= 2;
  const hasListPairs = el.querySelectorAll('li strong, li b, li span').length >= 2;
  return hasHeading && (hasTableRows || hasListPairs);
}

export function findContentRoot(doc: Document): Element | null {
  const body = doc.body;
  if (!body) return doc.documentElement;

  // 1) Strong semantic prose containers (articles, stories, posts).
  const explicitSelectors = CONTENT_ROOT_SELECTORS.filter(
    (selector) => selector !== 'main' && selector !== '[role="main"]'
  );
  for (const selector of explicitSelectors) {
    let els: Element[] = [];
    try {
      els = Array.from(doc.querySelectorAll(selector)).slice(0, 8);
    } catch {
      continue;
    }
    const qualified = els.filter((el) => {
      if (isHiddenElement(el) || isNoiseElement(el)) return false;
      const textLen = meaningfulTextLength(el);
      if (textLen < 300) return false;
      return linkTextLength(el) <= textLen * 0.7;
    });
    if (qualified.length > 0) {
      return qualified.sort((a, b) => meaningfulTextLength(b) - meaningfulTextLength(a))[0];
    }
  }

  // 2) Prose block voting (for news/blog templates without semantic tags).
  const scored = new Map<Element, { score: number; textLen: number }>();
  const bump = (el: Element, weight: number, bonus = 0) => {
    if (el === body || el === doc.documentElement) return;
    const prev = scored.get(el);
    if (prev) prev.score += weight + bonus;
    else scored.set(el, { score: weight + bonus, textLen: meaningfulTextLength(el) });
  };

  for (const selector of CONTENT_ROOT_SELECTORS) {
    let els: Element[] = [];
    try {
      els = Array.from(doc.querySelectorAll(selector)).slice(0, 4);
    } catch {
      els = [];
    }
    const bonus =
      selector === '[itemprop="articleBody"]' ? 1000 :
      selector === 'article' ? 850 :
      selector === 'main' || selector === '[role="main"]' ? 300 :
      selector === '.dtl' ? 500 : 600;
    for (const el of els) {
      if (isHiddenElement(el)) continue;
      if (meaningfulTextLength(el) < 250) continue;
      bump(el, 0, bonus);
    }
  }

  const blocks = new Set<Element>();
  for (const el of Array.from(doc.querySelectorAll('p, blockquote, li, h1, h2, h3, time, figcaption'))) {
    blocks.add(el);
  }
  for (const el of Array.from(doc.querySelectorAll('div, section, article'))) {
    if (el.querySelector('p, div, section, article, main, ul, ol, table, blockquote')) continue;
    blocks.add(el);
  }

  for (const block of blocks) {
    if (isHiddenElement(block) || isInsideNoise(block)) continue;
    const text = meaningfulTextLength(block);
    if (text < 20) continue;
    const weight = text - linkTextLength(block) * 2;
    if (weight <= 0) continue;
    let cur: Element | null = block;
    let depth = 0;
    while (cur && cur !== body && cur !== doc.documentElement && depth++ < 14) {
      bump(cur, weight);
      cur = cur.parentElement;
    }
  }

  let best: Element | null = null;
  let bestScore = 0;
  let bestText = 0;
  for (const [el, stat] of scored) {
    if (stat.score < 300 || stat.textLen < 250) continue;
    const effective = stat.score - linkTextLength(el) * 1.5;
    if (effective > bestScore * 1.02) {
      best = el;
      bestScore = effective;
      bestText = stat.textLen;
    } else if (Math.abs(effective - bestScore) <= bestScore * 0.02 && stat.textLen > bestText) {
      best = el;
      bestText = stat.textLen;
    }
  }
  if (best) return best;

  // 3) Structured low-prose detail pages (directories, hospitals, products, profiles, jobs).
  for (const selector of STRUCTURED_ROOT_SELECTORS) {
    let els: Element[] = [];
    try {
      els = Array.from(doc.querySelectorAll(selector)).slice(0, 6);
    } catch {
      continue;
    }
    const qualified = els.filter((el) => {
      if (el === body || el === doc.documentElement) return false;
      if (isHiddenElement(el) || isNoiseElement(el)) return false;
      const textLen = meaningfulTextLength(el);
      if (textLen < 35) return false;
      return hasStructuredDetailSignals(el) || Boolean(el.querySelector('h1'));
    });
    if (qualified.length > 0) {
      return qualified.sort((a, b) => meaningfulTextLength(b) - meaningfulTextLength(a))[0];
    }
  }

  return body;
}

function findBodyContainer(doc: Document, root: Element): Element | null {
  if (!root || root === doc.body || root === doc.documentElement) return null;
  const rootText = meaningfulTextLength(root);
  if (rootText < 250) return null;

  const candidates = new Set<Element>();
  for (const selector of [
    '[itemprop="articleBody"]',
    '.article-body', '.story-body', '.post-content', '.entry-content', '.article-content',
    '.article__body', '.story-content', '.news-content', '.post-body', '.content-body',
    '.detail-content'
  ]) {
    try {
      for (const el of Array.from(root.querySelectorAll(selector))) candidates.add(el);
    } catch {
      // ignore invalid selector
    }
  }
  for (const el of Array.from(root.querySelectorAll('div, section, article, main'))) {
    candidates.add(el);
  }

  const qualified: Array<{ el: Element; score: number; depth: number; textLen: number }> = [];
  let bestScore = 0;
  for (const el of candidates) {
    if (el === root || isHiddenElement(el) || isInsideNoise(el, root)) continue;
    // Do not treat structured spec tables/dl containers as an article prose body.
    if (el.querySelector('dl, table') && el.querySelectorAll('p').length < 2) continue;
    const textLen = meaningfulTextLength(el);
    if (textLen < 200) continue;
    const blocks = Array.from(el.querySelectorAll('p, div, section, li, blockquote'))
      .filter((b) => meaningfulTextLength(b) >= 40).length;
    if (blocks < 2) continue;
    const score = textLen - linkTextLength(el) * 1.5 + blocks * 40;
    if (score < 300) continue;
    let depth = 0;
    let cur: Element | null = el;
    while (cur && cur !== root) {
      depth++;
      cur = cur.parentElement;
    }
    qualified.push({ el, score, depth, textLen });
    if (score > bestScore) bestScore = score;
  }

  let best: Element | null = null;
  let bestDepth = -1;
  let bestTextLen = 0;
  for (const candidate of qualified) {
    if (candidate.score < bestScore * 0.4) continue;
    if (candidate.depth > bestDepth || (candidate.depth === bestDepth && candidate.textLen > bestTextLen)) {
      best = candidate.el;
      bestDepth = candidate.depth;
      bestTextLen = candidate.textLen;
    }
  }
  return best;
}

function metadataValues(doc: Document, main: Record<string, JsonValue> | null, root: Element | null): Set<string> {
  const values = new Set<string>();
  const add = (value: string | null | undefined) => {
    const text = normalizeText(value);
    if (text.length >= 4 && text.length <= 160) values.add(text);
  };
  if (main) {
    for (const path of ['headline', 'name', 'description', 'author.name', 'datePublished', 'dateModified']) {
      add(cleanJsonLdInline(getJsonLdPath(main, path)));
    }
  }
  for (const selector of ['meta[property="og:title"]', 'meta[name="description"]']) {
    add(doc.querySelector(selector)?.getAttribute('content'));
  }
  if (root) {
    for (const selector of ['h1', '.title', '.title_detail', '.author', '.author-name', '.byline', '.pub', 'time']) {
      try {
        add(root.querySelector(selector)?.textContent);
      } catch {
        // ignore invalid selector
      }
    }
  }
  return values;
}

function jsonLdArticleBody(main: Record<string, JsonValue> | null): string {
  if (!main) return '';
  return cleanJsonLdText(getJsonLdPath(main, 'articleBody'));
}

export function extractArticleBody(
  doc: Document,
  root: Element | null = findContentRoot(doc),
  bodyContainer: Element | null = root ? findBodyContainer(doc, root) : null,
  main: Record<string, JsonValue> | null = getJsonLdMain(doc)
): string {
  const metadata = metadataValues(doc, main, root);
  const trim = (text: string) =>
    cleanParagraphs(text)
      .split('\n')
      .filter((line) => !metadata.has(normalizeText(line)))
      .join('\n');

  let domText = '';
  if (bodyContainer) domText = trim(extractReadableText(bodyContainer));
  else if (root) domText = trim(extractReadableText(root));

  const jsonText = jsonLdArticleBody(main);
  const domLength = normalizeText(domText).length;
  const jsonLength = normalizeText(jsonText).length;
  const useJson =
    jsonLength >= 80 &&
    (domLength < 200 ? jsonLength > domLength : jsonLength > domLength * 1.5);
  return cleanParagraphs(useJson ? jsonText : domText || jsonText);
}

/* ------------------------------------------------------------------ */
/* Selectors and naming                                                */
/* ------------------------------------------------------------------ */

const UTILITY_CLASS_RE =
  /^(?:[a-z0-9-]+:|!|-?(?:m|p)[trblxy]?-\d|space-|gap-|w-|h-|min-|max-|grid|col-|row-|flex|inline|block|hidden|relative|absolute|fixed|sticky|inset-|top-|right-|bottom-|left-|z-|overflow-|rounded|border|bg-|text-|font-|leading-|tracking-|items-|justify-|content-|self-|shrink|grow|object-|transition|duration-|ease-|shadow|ring|opacity-|cursor-|select-|truncate|sr-only|visually-hidden|group|reveal)/i;

function isHashLikeClass(cls: string): boolean {
  if (!cls) return true;
  if (cls.startsWith('_')) return true;
  const core = cls.replace(/[-_]/g, '');
  const hasDigit = /\d/.test(core);
  const hasUpper = /[A-Z]/.test(core);
  const hasLower = /[a-z]/.test(core);
  if (core.length >= 4 && core.length <= 10 && hasUpper && hasLower) return true;
  if (core.length >= 4 && core.length <= 10 && hasDigit && (hasUpper || hasLower) && !/[aeiou]{2}/i.test(core)) return true;
  return false;
}

function semanticClasses(el: Element): string[] {
  return filterStableClasses(el)
    .filter((c) => !UTILITY_CLASS_RE.test(c))
    .filter((c) => !/^\d/.test(c))
    .filter((c) => !isHashLikeClass(c))
    .slice(0, 3);
}

function escapeAttr(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function structuralSelector(el: Element, doc: Document): string {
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
      const sameClass = cls
        ? sameTag.filter((child) => semanticClasses(child).includes(cls))
        : sameTag;
      if (sameClass.length > 1) {
        part += `:nth-of-type(${sameTag.indexOf(cur) + 1})`;
      }
    }
    parts.unshift(part);
    if (tag === 'article' || tag === 'main') break;
    cur = parentEl;
  }
  const selector = parts.join(' > ');
  return selector.length <= 180 ? selector : '';
}

/** Ordered selector candidates: stable/semantic first, structural last. */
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
    if (!value || value.length > 64) continue;
    add(`${tag}[${attr}="${escapeAttr(value)}"]`);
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
    for (const scope of ['article', 'main', '[role="main"]']) {
      add(`${scope} ${primary}`);
    }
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

function formatTokenLabel(raw: string): string | null {
  const stripped = raw
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^[a-z]-/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  if (!stripped || stripped.length < 2 || stripped.length > 36) return null;
  if (!/^[a-zA-Z0-9 ]+$/.test(stripped)) return null;
  return stripped.charAt(0).toUpperCase() + stripped.slice(1);
}

function cleanLabelAnchor(raw: string): string {
  return normalizeText(raw)
    .replace(/[\s:*•·\-–—]+$/, '')
    .replace(/^[*•·\-–—\s]+/, '')
    .trim();
}

function normalizeLabelCompare(raw: string): string {
  return cleanLabelAnchor(raw)
    .toLowerCase()
    .replace(/[:：]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function inferDetailName(el: Element, fallback: string): string {
  const itemprop = (el.getAttribute('itemprop') || '').toLowerCase();
  const itempropMap: Record<string, string> = {
    headline: 'Title',
    name: 'Name',
    author: 'Author',
    datepublished: 'Published',
    datemodified: 'Updated',
    articlebody: 'Article Body',
    description: 'Summary',
    telephone: 'Phone',
    email: 'Email',
    address: 'Address',
    streetaddress: 'Address',
    addresslocality: 'City',
    addressregion: 'Region',
    postalcode: 'Postal Code',
    price: 'Price',
    pricecurrency: 'Currency',
    availability: 'Availability',
    ratingvalue: 'Rating',
    reviewcount: 'Rating Count',
    openinghours: 'Opening Hours',
    brand: 'Brand',
    sku: 'SKU',
    category: 'Category',
    url: 'URL',
    image: 'Image',
    jobtitle: 'Job Title',
    hiringorganization: 'Company',
    basesalary: 'Salary'
  };
  if (itemprop && itempropMap[itemprop]) return itempropMap[itemprop];
  if (itemprop) {
    const formatted = formatTokenLabel(itemprop);
    if (formatted) return formatted;
  }

  const marker = `${el.id || ''} ${typeof el.className === 'string' ? el.className : ''}`.toLowerCase();
  if (/(?:^|[\s_-])(?:title|headline|heading)(?:$|[\s_-])/.test(marker)) {
    if (!/(?:site|logo|brand)(?:$|[\s_-])/.test(marker)) return 'Title';
  }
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

/* ------------------------------------------------------------------ */
/* Field construction / merge                                          */
/* ------------------------------------------------------------------ */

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

function semanticName(name: string): string {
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

function fieldKey(field: FieldDef): string {
  if (field.labelAnchor) {
    const normalizedLabel = semanticName(cleanLabelAnchor(field.labelAnchor)).toLowerCase();
    if (normalizedLabel) return `name:${normalizedLabel}`;
  }
  const name = semanticName(field.name);
  if (name && KIND_AGNOSTIC_NAMES.has(name.toLowerCase())) return `name:${name.toLowerCase()}`;
  if (name && !GENERIC_NAME_RE.test(name)) return `${field.kind}|name:${name.toLowerCase()}`;
  return `${field.kind}|selector:${field.selector}|${field.attribute || ''}`;
}

function selectorList(field: FieldDef): string[] {
  return [field.selector, ...(field.fallbacks || [])].filter(
    (selector) => selector && selector !== '@article-body' && !selector.startsWith('jsonld:')
  );
}

function mergeFieldInto(existing: FieldDef, incoming: FieldDef): void {
  if (!existing.sampleValue && incoming.sampleValue) {
    existing.sampleValue = incoming.sampleValue;
  }
  if (!existing.labelAnchor && incoming.labelAnchor) {
    existing.labelAnchor = incoming.labelAnchor;
  }
  if (!existing.dna && incoming.dna) {
    existing.dna = incoming.dna;
  }

  // Upgrade a head <meta> field to a stronger structured or visible DOM field,
  // preserving the <meta> selector as a fallback.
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

  // Never let a <meta> field overwrite a working visible DOM or structured field;
  // add it as a fallback instead.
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

function slugify(name: string, fallback: string): string {
  const slug = normalizeText(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug || fallback;
}

/* ------------------------------------------------------------------ */
/* Universal Key-Value & Label-Anchor Engine                           */
/* ------------------------------------------------------------------ */

interface DiscoveredPair {
  label: string;
  valueEl: Element;
  value: string;
  kind: FieldDef['kind'];
  attribute?: string;
}

function isReasonableLabel(raw: string): boolean {
  const cleaned = cleanLabelAnchor(raw);
  if (cleaned.length < 2 || cleaned.length > 44) return false;
  if (/^\d+(?:[.,:/-]\d+)*$/.test(cleaned)) return false;
  if (/^https?:\/\//i.test(cleaned)) return false;
  if (JUNK_VALUE_RE.test(cleaned) || /^[.,;:•·|\-–—_/\\]+$/.test(cleaned)) return false;
  // Labels shouldn't be full sentences with many words.
  if (cleaned.split(/\s+/).length > 6) return false;
  return true;
}

function stripLeadingLabel(value: string, labelAnchor?: string): string {
  const cleanVal = normalizeText(value);
  if (!labelAnchor || !cleanVal) return cleanVal;
  const escaped = cleanLabelAnchor(labelAnchor).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = cleanVal.match(new RegExp(`^${escaped}\\s*[:：\\-–—]?\\s*(.+)$`, 'i'));
  return match && match[1] ? normalizeText(match[1]) : cleanVal;
}

function parseInlineLabelValue(text: string): { label: string; value: string } | null {
  const clean = normalizeText(text);
  if (!clean || clean.length < 5 || clean.length > 300) return null;
  const match = clean.match(/^([^:：]{2,42})\s*[:：]\s*(.+)$/);
  if (!match) return null;
  const label = cleanLabelAnchor(match[1]);
  const value = normalizeText(match[2]);
  if (!isReasonableLabel(label) || !value || isJunkText(value)) return null;
  // Avoid false positives on URLs ("http://...") or timestamps ("12:30 PM").
  if (/^https?$/i.test(label) || /^\d+$/.test(label)) return null;
  return { label, value };
}

function inferPairKind(el: Element): { kind: FieldDef['kind']; attribute?: string } {
  const tag = el.tagName.toLowerCase();
  if (tag === 'img') return { kind: 'image' };
  const anchor = tag === 'a' ? el : el.querySelector('a[href]');
  if (anchor) {
    const href = (anchor.getAttribute('href') || '').trim();
    const text = normalizeText(anchor.textContent).toLowerCase();
    if (
      /^https?:\/\//i.test(href) &&
      !SOCIAL_HOST_RE.test(href) &&
      (/^(?:website|visit|official|homepage|open|view|link|site|map|directions)/.test(text) || text.length < 4)
    ) {
      return { kind: 'link' };
    }
  }
  return { kind: 'text' };
}

function extractKeyValuePairs(root: Element, bodyContainer: Element | null): DiscoveredPair[] {
  const pairs: DiscoveredPair[] = [];
  const seenElements = new Set<Element>();

  const pushPair = (labelRaw: string, valueEl: Element, explicitValue?: string) => {
    if (seenElements.has(valueEl)) return;
    if (isHiddenElement(valueEl) || isInsideNoise(valueEl, root)) return;
    if (bodyContainer && (valueEl === bodyContainer || bodyContainer.contains(valueEl))) return;
    const label = cleanLabelAnchor(labelRaw);
    if (!isReasonableLabel(label)) return;

    const { kind, attribute } = inferPairKind(valueEl);
    const rawVal = explicitValue ?? valueFromElement(valueEl, kind, attribute);
    const value = kind === 'text' ? stripLeadingLabel(rawVal, label) : rawVal;
    if (!value || isJunkText(value) || value.length > 400) return;

    seenElements.add(valueEl);
    pairs.push({ label, valueEl, value, kind, attribute });
  };

  // 1) Definition lists: <dl><dt>Label</dt><dd>Value</dd></dl>
  for (const dt of Array.from(root.querySelectorAll('dl dt')).slice(0, 40)) {
    if (isHiddenElement(dt) || isInsideNoise(dt, root)) continue;
    let next = dt.nextElementSibling;
    while (next && next.tagName.toLowerCase() !== 'dd' && next.tagName.toLowerCase() !== 'dt') {
      next = next.nextElementSibling;
    }
    if (next && next.tagName.toLowerCase() === 'dd') {
      pushPair(dt.textContent || '', next);
    }
  }

  // 2) Spec / info tables: <tr><th>Label</th><td>Value</td></tr> or 2-col <tr><td>Label</td><td>Value</td></tr>
  for (const tr of Array.from(root.querySelectorAll('table tr')).slice(0, 60)) {
    if (isHiddenElement(tr) || isInsideNoise(tr, root)) continue;
    const cells = Array.from(tr.children).filter((c) => {
      const tag = c.tagName.toLowerCase();
      return (tag === 'th' || tag === 'td') && !isHiddenElement(c);
    });
    if (cells.length === 2) {
      const [first, second] = cells;
      const firstTag = first.tagName.toLowerCase();
      const firstText = normalizeText(first.textContent);
      const secondText = normalizeText(second.textContent);
      if (firstTag === 'th' || (isReasonableLabel(firstText) && secondText && firstText !== secondText)) {
        pushPair(firstText, second);
      }
    }
  }

  // 3) Inline "Label: Value" items and 2-child flex/grid key-value rows
  const rowCandidates = Array.from(root.querySelectorAll('li, p, div')).slice(0, 260);
  for (const container of rowCandidates) {
    if (isHiddenElement(container) || isInsideNoise(container, root)) continue;
    if (bodyContainer && (container === bodyContainer || bodyContainer.contains(container))) continue;
    if (container.closest('dl, table')) continue;
    // Skip large wrapper divs containing many nested block containers.
    if (container.querySelector('table, dl, ul, ol, article, section')) continue;

    const visibleChildren = Array.from(container.children).filter((c) => !isHiddenElement(c));

    // 3a) Two-child key-value row (common in Tailwind/Bootstrap/React detail cards)
    if (visibleChildren.length === 2) {
      const [first, second] = visibleChildren;
      const firstTag = first.tagName.toLowerCase();
      const secondTag = second.tagName.toLowerCase();
      if (
        !['img', 'svg', 'button', 'input', 'a'].includes(firstTag) &&
        !['button', 'input'].includes(secondTag) &&
        first.children.length <= 2 &&
        second.querySelectorAll('div, p, li').length <= 3
      ) {
        const labelText = normalizeText(first.textContent);
        const valueText = normalizeText(second.textContent);
        if (isReasonableLabel(labelText) && valueText && labelText !== valueText) {
          pushPair(labelText, second);
          continue;
        }
      }
    }

    // 3b) Inline bold/strong/span label followed by text in the same block:
    // e.g. <li><strong>Phone:</strong> +880-1711-000000</li>
    if (visibleChildren.length >= 1 && visibleChildren.length <= 2) {
      const first = visibleChildren[0];
      const firstTag = first.tagName.toLowerCase();
      if (['strong', 'b', 'label', 'span', 'dt'].includes(firstTag)) {
        const labelRaw = normalizeText(first.textContent);
        const fullText = normalizeText(container.textContent);
        if (
          isReasonableLabel(labelRaw) &&
          fullText.length > labelRaw.length + 1 &&
          fullText.toLowerCase().startsWith(labelRaw.toLowerCase())
        ) {
          const remainder = stripLeadingLabel(fullText, labelRaw);
          if (remainder && remainder !== fullText) {
            const targetEl = visibleChildren.length === 2 ? visibleChildren[1] : container;
            pushPair(labelRaw, targetEl, remainder);
            continue;
          }
        }
      }
    }

    // 3c) Plain text "Label: Value" leaf block (e.g. <p>Beds: 250</p> or <li>Address: Dhaka</li>)
    if (visibleChildren.length === 0) {
      const parsed = parseInlineLabelValue(container.textContent || '');
      if (parsed) {
        pushPair(parsed.label, container, parsed.value);
      }
    }
  }

  // 4) Contact links inside content root (tel:, mailto:, external website)
  const telEl = root.querySelector('a[href^="tel:"]');
  if (telEl && !isHiddenElement(telEl) && !isInsideNoise(telEl, root)) {
    const telVal = normalizeText(telEl.textContent) || (telEl.getAttribute('href') || '').replace(/^tel:/i, '').trim();
    if (telVal) pushPair('Phone', telEl, telVal);
  }

  const mailEl = root.querySelector('a[href^="mailto:"]');
  if (mailEl && !isHiddenElement(mailEl) && !isInsideNoise(mailEl, root)) {
    const mailVal = normalizeText(mailEl.textContent) || (mailEl.getAttribute('href') || '').replace(/^mailto:/i, '').split('?')[0].trim();
    if (mailVal) pushPair('Email', mailEl, mailVal);
  }

  return pairs;
}

/**
 * Resolve a detail value by its semantic label text (e.g. "Phone", "Beds",
 * "Address") across `<dl>`, spec `<table>`, two-child flex/grid rows, and
 * inline `Label: Value` blocks. Immune to DOM reordering and CSS hash churn.
 */
export function resolveByLabelAnchor(
  doc: Document,
  root: Element | null,
  labelAnchor: string,
  kind: FieldDef['kind'],
  attribute?: string
): { el: Element; value: string } | null {
  const targetNorm = normalizeLabelCompare(labelAnchor);
  if (!targetNorm) return null;

  const scope = root ?? doc.body ?? doc.documentElement;
  if (!scope) return null;

  const matchesLabel = (candidate: string): boolean => {
    const norm = normalizeLabelCompare(candidate);
    if (!norm) return false;
    return norm === targetNorm;
  };

  // 1) <dl> dt -> dd
  for (const dt of Array.from(scope.querySelectorAll('dl dt'))) {
    if (isHiddenElement(dt) || isInsideNoise(dt, scope)) continue;
    if (!matchesLabel(dt.textContent || '')) continue;
    let next = dt.nextElementSibling;
    while (next && next.tagName.toLowerCase() !== 'dd' && next.tagName.toLowerCase() !== 'dt') {
      next = next.nextElementSibling;
    }
    if (next && next.tagName.toLowerCase() === 'dd' && !isHiddenElement(next)) {
      const value = valueFromElement(next, kind, attribute);
      if (value && !isJunkText(value)) return { el: next, value };
    }
  }

  // 2) <table> tr (th+td or 2-col td+td)
  for (const tr of Array.from(scope.querySelectorAll('table tr'))) {
    if (isHiddenElement(tr) || isInsideNoise(tr, scope)) continue;
    const cells = Array.from(tr.children).filter((c) => {
      const tag = c.tagName.toLowerCase();
      return (tag === 'th' || tag === 'td') && !isHiddenElement(c);
    });
    if (cells.length >= 2 && matchesLabel(cells[0].textContent || '')) {
      const value = valueFromElement(cells[1], kind, attribute);
      if (value && !isJunkText(value)) return { el: cells[1], value };
    }
  }

  // 3) 2-child flex/grid rows & inline Label: Value elements
  for (const container of Array.from(scope.querySelectorAll('li, p, div')).slice(0, 350)) {
    if (isHiddenElement(container) || isInsideNoise(container, scope)) continue;
    if (container.querySelector('table, dl, ul, ol, article, section')) continue;

    const visibleChildren = Array.from(container.children).filter((c) => !isHiddenElement(c));
    if (visibleChildren.length === 2 && matchesLabel(visibleChildren[0].textContent || '')) {
      const valueEl = visibleChildren[1];
      const raw = valueFromElement(valueEl, kind, attribute);
      const value = kind === 'text' ? stripLeadingLabel(raw, labelAnchor) : raw;
      if (value && !isJunkText(value)) return { el: valueEl, value };
    }

    if (visibleChildren.length >= 1 && visibleChildren.length <= 2) {
      const first = visibleChildren[0];
      const firstTag = first.tagName.toLowerCase();
      if (['strong', 'b', 'label', 'span', 'dt'].includes(firstTag) && matchesLabel(first.textContent || '')) {
        const targetEl = visibleChildren.length === 2 ? visibleChildren[1] : container;
        const raw = valueFromElement(targetEl, kind, attribute);
        const value = kind === 'text' ? stripLeadingLabel(raw, labelAnchor) : raw;
        if (value && !isJunkText(value)) return { el: targetEl, value };
      }
    }

    if (visibleChildren.length === 0) {
      const parsed = parseInlineLabelValue(container.textContent || '');
      if (parsed && matchesLabel(parsed.label)) {
        const value = kind === 'text' ? parsed.value : valueFromElement(container, kind, attribute);
        if (value && !isJunkText(value)) return { el: container, value };
      }
    }
  }

  // 4) Contact link semantic fallbacks for Phone / Email
  if (['phone', 'telephone', 'mobile', 'hotline', 'contact'].includes(targetNorm)) {
    const tel = scope.querySelector('a[href^="tel:"]');
    if (tel && !isHiddenElement(tel) && !isInsideNoise(tel, scope)) {
      const val =
        kind === 'link'
          ? valueFromElement(tel, 'link', attribute)
          : normalizeText(tel.textContent) || (tel.getAttribute('href') || '').replace(/^tel:/i, '').trim();
      if (val) return { el: tel, value: val };
    }
  }
  if (['email', 'e-mail', 'mail'].includes(targetNorm)) {
    const mail = scope.querySelector('a[href^="mailto:"]');
    if (mail && !isHiddenElement(mail) && !isInsideNoise(mail, scope)) {
      const val =
        kind === 'link'
          ? valueFromElement(mail, 'link', attribute)
          : normalizeText(mail.textContent) || (mail.getAttribute('href') || '').replace(/^mailto:/i, '').split('?')[0].trim();
      if (val) return { el: mail, value: val };
    }
  }

  return null;
}

/* ------------------------------------------------------------------ */
/* Suggestion                                                          */
/* ------------------------------------------------------------------ */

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

  const builder: FieldBuilder = {
    out,
    usedIds,
    usedNames,
    seenValues,
    push(field, value) {
      const cleanValue = value == null ? '' : normalizeText(value);
      const enrichedField: FieldDef =
        cleanValue && !field.sampleValue
          ? { ...field, sampleValue: cleanValue.slice(0, 140) }
          : field;

      const key = fieldKey(enrichedField);
      const existing = out.find((candidate) => fieldKey(candidate) === key);
      if (existing) {
        mergeFieldInto(existing, enrichedField);
        return;
      }

      const selector = enrichedField.selector;
      if (selector && selector !== '@article-body' && !selector.startsWith('jsonld:')) {
        const sameSelector = out.find(
          (candidate) =>
            candidate.selector === selector || (candidate.fallbacks || []).includes(selector)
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
  return builder;
}

function firstMeaningful(root: Element, selectors: string[]): Element | null {
  for (const selector of selectors) {
    let els: Element[] = [];
    try {
      els = Array.from(root.querySelectorAll(selector));
    } catch {
      els = [];
    }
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

function valueFromElement(el: Element, kind: FieldDef['kind'], attribute?: string): string {
  const tag = el.tagName.toLowerCase();
  if (kind === 'link') {
    const anchor = tag === 'a' ? el : el.querySelector('a[href]');
    const target = anchor || el;
    return (
      target.getAttribute('href') ||
      (target as HTMLAnchorElement).href ||
      (attribute ? target.getAttribute(attribute) : '') ||
      target.getAttribute('content') ||
      ''
    );
  }
  if (kind === 'image') {
    const img = tag === 'img' || tag === 'source' ? el : el.querySelector('img');
    const target = img || el;
    const tTag = target.tagName.toLowerCase();
    if (tTag === 'img' || tTag === 'source') {
      return (
        target.getAttribute('src') ||
        target.getAttribute('data-src') ||
        target.getAttribute('srcset') ||
        (attribute ? target.getAttribute(attribute) : '') ||
        ''
      );
    }
    return (
      target.getAttribute('content') ||
      (attribute ? target.getAttribute(attribute) : '') ||
      target.getAttribute('src') ||
      target.getAttribute('href') ||
      ''
    );
  }
  if (attribute && kind !== 'text') return normalizeText(el.getAttribute(attribute));
  if (tag === 'meta') return normalizeText(el.getAttribute('content'));
  if (tag === 'time') return normalizeText(el.getAttribute('datetime') || el.textContent);
  return normalizeText(el.textContent) || normalizeText(el.getAttribute('content'));
}

function jsonLdCandidates(isArticle: boolean): Array<{ name: string; path: string; kind: FieldDef['kind'] }> {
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
  {
    name: 'Updated',
    kind: 'text',
    selectors: ['[itemprop="dateModified"]', '.updated', '.modified', '.update-date']
  },
  {
    name: 'Price',
    kind: 'text',
    selectors: ['[itemprop="price"]', '.price', '.product-price', '.sale-price', '[data-testid="price"]']
  },
  {
    name: 'Category',
    kind: 'text',
    selectors: [
      '[rel="category"]', '[itemprop="category"]', '.category', '.section-name', '.article-section',
      '.breadcrumb a:last-child', '.print-tags a', '.tag-list a', '.article-tags a',
      '.post-tags a', '.tags a'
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

  // 1) Structured data (JSON-LD): the most stable source across detail pages.
  if (main) {
    for (const candidate of jsonLdCandidates(article)) {
      const raw = getJsonLdPath(main, candidate.path);
      if (!normalizeText(raw)) continue;
      const value = candidate.kind === 'text' ? cleanJsonLdInline(raw) : raw.trim();
      if (!value) continue;
      builder.push(
        {
          id: '',
          name: candidate.name,
          kind: candidate.kind,
          selector: `jsonld:${candidate.path}`,
          source: 'jsonld',
          path: candidate.path
        },
        value
      );
    }
  }

  // 2) Microdata ([itemprop]) inside content root (covers products, directories, recipes, events, jobs).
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

  // 3) Article body (DOM first, JSON-LD articleBody as fallback) — only for prose-rich pages.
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

  // 4) Visible semantic metadata inside the content container.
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
  }

  // 5) Universal Key-Value & Contact Extraction (<dl>, spec <table>, Label: Value, flex/grid rows, tel/mailto).
  if (root) {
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

  // 6) Head meta tags as a fallback / cross-check for title, summary, image, published date, canonical URL.
  for (const rule of META_RULES) {
    const el = doc.querySelector(rule.selector);
    if (!el) continue;
    const value = valueFromElement(el, rule.kind, rule.attribute);
    if (!value || isJunkText(value)) continue;
    builder.push(
      {
        id: '',
        name: rule.name,
        kind: rule.kind,
        selector: rule.selector,
        attribute: rule.attribute,
        source: 'meta'
      },
      value
    );
  }

  // 7) Reuse list-page field discovery inside the content container with DNA & label anchoring.
  if (root && root !== doc.body && root !== doc.documentElement) {
    let discovered: FieldDef[] = [];
    try {
      discovered = suggestFields(root, [root]);
    } catch {
      discovered = [];
    }
    for (const field of discovered) {
      if (builder.out.length >= maxFields) break;
      if (!field.selector || field.selector === ':scope' || field.selector === 'title') continue;
      let el: Element | null = null;
      try {
        el = root.querySelector(field.selector);
      } catch {
        el = null;
      }
      if (!el || isHiddenElement(el) || isInsideNoise(el, root)) continue;
      if (field.kind === 'attribute') continue;
      if (field.kind === 'link') {
        const href = el.getAttribute('href') || '';
        if (!href || href.startsWith('#') || SOCIAL_HOST_RE.test(href)) continue;
      }
      if (
        bodyContainer &&
        (el === bodyContainer || bodyContainer.contains(el) || el.contains(bodyContainer))
      ) {
        continue;
      }
      let value = '';
      try {
        value = extractFieldValue(root, field);
      } catch {
        value = '';
      }
      if (!value || isJunkText(value) || value.length > 500) continue;
      if (/<script|googletag|adsbygoogle|function\s*\(/i.test(value)) continue;

      const labelAnchor = findNearbyLabelText(el);
      const name = labelAnchor ? semanticName(labelAnchor) : inferDetailName(el, field.name);
      if (!name || GENERIC_NAME_RE.test(name)) continue;
      const selectors = selectorCandidates(el, doc);
      if (selectors.length === 0) continue;

      const hasStableSelector = selectors.some(
        (selector) => selector.length < 120 && !selector.includes(':nth-of-type')
      );
      if (!hasStableSelector && !labelAnchor) continue;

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

  // 8) Last-resort title.
  if (!builder.out.some((field) => semanticName(field.name).toLowerCase() === 'title')) {
    const title = normalizeText(doc.title);
    if (title) {
      builder.push({ id: '', name: 'Title', kind: 'text', selector: 'title', source: 'meta' }, title);
    }
  }

  const priority = fieldPriority;
  return builder.out
    .map((field, index) => ({ field, index }))
    .sort((a, b) => priority(a.field) - priority(b.field) || a.index - b.index)
    .slice(0, maxFields)
    .map(({ field }) => field);
}

const FIELD_ORDER = [
  'title', 'name', 'article body', 'summary', 'price', 'currency', 'availability',
  'phone', 'email', 'address', 'city', 'region', 'postal code', 'website', 'opening hours',
  'author', 'published', 'updated', 'category', 'brand', 'sku', 'rating', 'rating count',
  'image', 'url'
];

function fieldPriority(field: FieldDef): number {
  const name = semanticName(field.name).toLowerCase();
  const idx = FIELD_ORDER.indexOf(name);
  return idx === -1 ? FIELD_ORDER.length : idx;
}

/* ------------------------------------------------------------------ */
/* Interactive Detail Field Builder (Visual Point-and-Click Picker)    */
/* ------------------------------------------------------------------ */

function normalizePickedDetailElement(el: Element): Element {
  const tag = el.tagName.toLowerCase();
  if ((tag === 'svg' || tag === 'path' || tag === 'i') && el.parentElement) {
    return el.parentElement;
  }
  // If user clicked a <strong> inside a "Label: Value" <li>/<p>, select the parent block
  // if the parent has text beyond the strong element.
  if ((tag === 'strong' || tag === 'b') && el.parentElement) {
    const parent = el.parentElement;
    const pTag = parent.tagName.toLowerCase();
    if (['li', 'p', 'dd', 'td'].includes(pTag)) {
      const ownLen = normalizeText(el.textContent).length;
      const parentLen = normalizeText(parent.textContent).length;
      if (parentLen > ownLen + 2) return parent;
    }
  }
  return el;
}

/**
 * Build a resilient detail `FieldDef` from an element clicked by the user on a
 * detail page, capturing label anchor, CSS selector candidates, Element DNA,
 * and a live preview value.
 */
export function buildDetailFieldFromElement(
  el: Element,
  doc: Document = el.ownerDocument || document
): { field: FieldDef; sampleValue: string } {
  const target = normalizePickedDetailElement(el);
  const root = findContentRoot(doc) ?? doc.body ?? doc.documentElement;
  const tag = target.tagName.toLowerCase();

  // Detect label anchor (paired <dt>/<th>/sibling label OR inline "Label: Value").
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

  const selectors = selectorCandidates(target, doc);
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

/* ------------------------------------------------------------------ */
/* Extraction                                                          */
/* ------------------------------------------------------------------ */

function resolveElement(
  doc: Document,
  root: Element | null,
  field: FieldDef,
  selectors: string[]
): Element | null {
  const hasScopedRoot = Boolean(root && root !== doc.body && root !== doc.documentElement);

  for (const selector of selectors) {
    const candidates: Element[] = [];

    // 1) Head elements (<meta>, <link>, <title>) ALWAYS live in <head>, never inside root.
    if (isHeadSelector(selector)) {
      try {
        const el = doc.querySelector(selector);
        if (el) {
          const value = valueFromElement(el, field.kind, field.attribute);
          if (value && !isJunkText(value)) return el;
        }
      } catch {
        // ignore invalid selector
      }
      continue;
    }

    // 2) Document-anchored selectors (e.g. `article h1.title`, `main .price`, `#main > h1`):
    // querying `articleEl.querySelector('article h1')` always fails; query `doc`
    // and verify containment inside `root` (and also try the stripped relative selector).
    if (isDocumentAnchoredSelector(selector)) {
      try {
        const matched = Array.from(doc.querySelectorAll(selector)).slice(0, 4);
        for (const el of matched) {
          if (!hasScopedRoot || !root || root.contains(el) || el === root) {
            candidates.push(el);
          }
        }
      } catch {
        // ignore invalid selector
      }
      if (hasScopedRoot && root) {
        const relative = stripLeadingRootScope(selector);
        if (relative && relative !== selector) {
          try {
            const relEl = root.querySelector(relative);
            if (relEl && !candidates.includes(relEl)) candidates.push(relEl);
          } catch {
            // ignore invalid selector
          }
        }
      }
    } else {
      // 3) Regular unscoped selector (e.g. `.reporter`, `h1.headline`):
      // stay strictly inside scoped `root` to prevent leaking unrelated page chrome.
      const scope: ParentNode = hasScopedRoot && root ? root : doc;
      try {
        const el = scope.querySelector(selector);
        if (el) candidates.push(el);
      } catch {
        // ignore invalid selector
      }
    }

    for (const el of candidates) {
      if (isHiddenElement(el) || isNoiseElement(el)) continue;
      if (isInsideNoise(el, root ?? doc.body)) continue;
      const value = valueFromElement(el, field.kind, field.attribute);
      if (value && !isJunkText(value)) return el;
    }
  }
  return null;
}

function finalizeExtractedValue(el: Element, field: FieldDef): string {
  let value = valueFromElement(el, field.kind, field.attribute);
  if (field.kind === 'text' && field.labelAnchor) {
    value = stripLeadingLabel(value, field.labelAnchor);
  }
  if (value && field.kind === 'text' && normalizeText(value).length > 600) {
    value = extractReadableText(el);
  }
  return value;
}

function hasConflictingLabel(el: Element, field: FieldDef): boolean {
  if (!field.labelAnchor) return false;
  const expected = normalizeLabelCompare(field.labelAnchor);
  if (!expected) return false;
  const found = findNearbyLabelText(el);
  if (!found) return false;
  return normalizeLabelCompare(found) !== expected;
}

export function extractDetailRecord(doc: Document, fields: FieldDef[]): ScrapedRow {
  const root = findContentRoot(doc);
  const bodyContainer = root ? findBodyContainer(doc, root) : null;
  const main = getJsonLdMain(doc);
  const row: ScrapedRow = {};

  for (const field of fields) {
    const usesJsonLdSelector = field.selector.startsWith('jsonld:');
    const isJsonLd = usesJsonLdSelector || (field.source === 'jsonld' && !field.selector && Boolean(field.path));
    const path = usesJsonLdSelector
      ? field.selector.slice('jsonld:'.length)
      : (field.path || '');

    // 1) Article body special source
    if (field.source === 'article-body' || field.selector === '@article-body') {
      row[field.id] = extractArticleBody(doc, root, bodyContainer, main);
      continue;
    }

    // 2) JSON-LD source (with automatic fallback to label-anchor, CSS selectors, and DNA)
    if (isJsonLd && path) {
      const paths = [field.selector, ...(field.fallbacks || [])]
        .filter((selector) => selector.startsWith('jsonld:'))
        .map((selector) => selector.slice('jsonld:'.length));
      if (path && !paths.includes(path)) paths.unshift(path);
      const value = main
        ? paths.map((candidate) => cleanJsonLdText(getJsonLdPath(main, candidate))).find(Boolean) || ''
        : '';
      if (value) {
        row[field.id] = value;
        continue;
      }
      if (field.labelAnchor) {
        const anchored = resolveByLabelAnchor(doc, root, field.labelAnchor, field.kind, field.attribute);
        if (anchored) {
          row[field.id] = anchored.value;
          continue;
        }
      }
      const el = resolveElement(doc, root, field, selectorList(field));
      if (el && !hasConflictingLabel(el, field)) {
        row[field.id] = finalizeExtractedValue(el, field);
        continue;
      }
      if (field.dna) {
        const healed = resolveElementByDna(field.dna, root ?? doc, {
          kind: 'detail-field',
          minConfidence: 0.42
        });
        if (
          healed?.element &&
          !isHiddenElement(healed.element) &&
          !isInsideNoise(healed.element, root ?? doc.body) &&
          !hasConflictingLabel(healed.element, field)
        ) {
          row[field.id] = finalizeExtractedValue(healed.element, field);
          continue;
        }
      }
      row[field.id] = '';
      continue;
    }

    // 3) Document <title>
    if (field.selector === 'title') {
      row[field.id] = normalizeText(doc.title);
      continue;
    }

    // 4) Label-anchored fields: always resolve by label anchor first (immune to
    // row reordering, missing optional fields, and CSS class churn). Manual CSS
    // selector edits clear `labelAnchor` and switch `source` to `'selector'`.
    if (field.labelAnchor && field.source === 'label-value') {
      const anchored = resolveByLabelAnchor(doc, root, field.labelAnchor, field.kind, field.attribute);
      if (anchored) {
        row[field.id] = anchored.value;
        continue;
      }
    }

    // 5) CSS selector + fallbacks (handles head meta/link, document-anchored, and scoped selectors)
    const selectors = selectorList(field);
    const el = resolveElement(doc, root, field, selectors);
    if (el && !hasConflictingLabel(el, field)) {
      row[field.id] = finalizeExtractedValue(el, field);
      continue;
    }

    // 6) Label-anchor fallback if selector missed
    if (field.labelAnchor) {
      const anchored = resolveByLabelAnchor(doc, root, field.labelAnchor, field.kind, field.attribute);
      if (anchored) {
        row[field.id] = anchored.value;
        continue;
      }
    }

    // 7) Adaptive Detail DNA self-healing fallback
    if (field.dna) {
      const healed = resolveElementByDna(field.dna, root ?? doc, {
        kind: 'detail-field',
        minConfidence: 0.42
      });
      if (
        healed?.element &&
        !isHiddenElement(healed.element) &&
        !isInsideNoise(healed.element, root ?? doc.body) &&
        !hasConflictingLabel(healed.element, field)
      ) {
        const value = finalizeExtractedValue(healed.element, field);
        if (value && !isJunkText(value)) {
          row[field.id] = value;
          continue;
        }
      }
    }

    row[field.id] = '';
  }
  return row;
}

/* ------------------------------------------------------------------ */
/* Sampling merge (40% consensus threshold)                            */
/* ------------------------------------------------------------------ */

interface MergeGroup {
  key: string;
  field: FieldDef;
  count: number;
  order: number;
  names: Map<string, number>;
}

export interface DetailSamplePage {
  url: string;
  fields: FieldDef[];
  row: ScrapedRow;
}

export interface MergedDetailSampleResult {
  fields: FieldDef[];
  previewByUrl: Record<string, ScrapedRow>;
}

function mergeSampleGroups(
  samples: FieldDef[][],
  maxFields: number
): Array<{ key: string; field: FieldDef }> {
  if (samples.length === 0) return [];
  const groups = new Map<string, MergeGroup>();
  let order = 0;

  for (const sample of samples) {
    const seenInSample = new Set<string>();
    for (const field of sample) {
      const key = fieldKey(field);
      if (seenInSample.has(key)) continue;
      seenInSample.add(key);

      const existing = groups.get(key);
      if (existing) {
        existing.count += 1;
        existing.names.set(field.name, (existing.names.get(field.name) || 0) + 1);
        mergeFieldInto(existing.field, field);
      } else {
        const names = new Map<string, number>();
        names.set(field.name, 1);
        const copy: FieldDef = {
          ...field,
          fallbacks: field.fallbacks ? [...field.fallbacks] : undefined
        };
        groups.set(key, { key, field: copy, count: 1, order: order++, names });
      }
    }
  }

  // Keep fields found on at least 40% of sampled pages so optional fields
  // (e.g. Emergency Phone, Fax, Website, Secondary Price) are preserved while
  // one-off single-page noise is filtered out.
  const requiredCount = Math.max(1, Math.ceil(samples.length * 0.4));
  const ranked = Array.from(groups.values())
    .filter((group) => group.count >= requiredCount)
    .sort((a, b) => {
      const byPriority = fieldPriority(a.field) - fieldPriority(b.field);
      if (byPriority !== 0) return byPriority;
      if (b.count !== a.count) return b.count - a.count;
      return a.order - b.order;
    })
    .slice(0, maxFields);

  const usedIds = new Set<string>();
  const usedNames = new Set<string>();
  return ranked.map((group, index) => {
    const bestName =
      Array.from(group.names.entries())
        .filter(([name]) => !GENERIC_NAME_RE.test(normalizeText(name)))
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ||
      group.field.name ||
      `Detail ${index + 1}`;

    let name = semanticName(bestName);
    const baseName = name;
    let n = 2;
    while (usedNames.has(name.toLowerCase())) name = `${baseName} ${n++}`;
    usedNames.add(name.toLowerCase());

    let id = `detail_${slugify(name, `column_${index + 1}`)}`;
    const baseId = id;
    let m = 2;
    while (usedIds.has(id)) id = `${baseId}_${m++}`;
    usedIds.add(id);

    return { key: group.key, field: { ...group.field, id, name } };
  });
}

export function mergeDetailFieldSamples(samples: FieldDef[][], maxFields = 24): FieldDef[] {
  return mergeSampleGroups(samples, maxFields).map((entry) => entry.field);
}

/**
 * Merge detail field samples across multiple scanned detail pages AND remap each
 * scanned page's extracted values onto the final canonical merged `FieldDef.id`s
 * so the dashboard can immediately show preview data for all scanned pages.
 */
export function mergeDetailSamplesWithPreview(
  pages: DetailSamplePage[],
  maxFields = 24
): MergedDetailSampleResult {
  if (pages.length === 0) return { fields: [], previewByUrl: {} };

  const mergedEntries = mergeSampleGroups(
    pages.map((page) => page.fields),
    maxFields
  );
  const fields = mergedEntries.map((entry) => entry.field);
  const keyToMergedId = new Map<string, string>(
    mergedEntries.map((entry) => [entry.key, entry.field.id])
  );

  const previewByUrl: Record<string, ScrapedRow> = {};
  for (const page of pages) {
    if (!page.url) continue;
    const mapped: ScrapedRow = {};
    for (const rawField of page.fields) {
      const mergedId = keyToMergedId.get(fieldKey(rawField));
      if (!mergedId || mapped[mergedId]) continue;
      const rawVal = page.row[rawField.id];
      const val = typeof rawVal === 'string' ? rawVal : rawVal != null ? String(rawVal) : '';
      if (val.trim()) {
        mapped[mergedId] = val;
      } else if (rawField.sampleValue && rawField.sampleValue.trim()) {
        mapped[mergedId] = rawField.sampleValue;
      }
    }
    if (Object.keys(mapped).length > 0) {
      previewByUrl[page.url] = mapped;
    }
  }

  return { fields, previewByUrl };
}
