import { cssEscapeValue, filterStableClasses, isDynamicId } from './dna';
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

function getJsonLdMain(doc: Document): Record<string, JsonValue> | null {
  const objects: Record<string, JsonValue>[] = [];
  const seen = new WeakSet<object>();
  for (const block of parseJsonLdBlocks(doc)) flattenJsonLd(block, objects, seen);
  if (objects.length === 0) return null;
  const preferred = [
    'NewsArticle', 'Article', 'BlogPosting', 'ReportageNewsArticle', 'OpinionNewsArticle',
    'Product', 'Recipe', 'JobPosting', 'Event', 'LocalBusiness', 'Organization', 'Person', 'WebPage'
  ];
  let best: { obj: Record<string, JsonValue>; score: number } | null = null;
  for (const obj of objects) {
    const types = jsonLdType(obj);
    let score = 0;
    for (let i = 0; i < preferred.length; i++) {
      if (types.includes(preferred[i])) score = Math.max(score, 200 - i);
    }
    for (const key of ['name', 'headline', 'title', 'description', 'articleBody', 'offers', 'price', 'sku', 'brand']) {
      if (obj[key] != null) score += 2;
    }
    if (!best || score > best.score) best = { obj, score };
  }
  return best?.obj ?? objects[0];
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
    for (const v of cur) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
      if (v && typeof v === 'object') {
        const name = (v as Record<string, JsonValue>).name;
        if (typeof name === 'string' || typeof name === 'number') return String(name);
      }
    }
    return '';
  }
  if (typeof cur === 'object') {
    const rec = cur as Record<string, JsonValue>;
    for (const key of ['name', '@id', 'url', 'contentUrl']) {
      const v = rec[key];
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
    }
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
  /^(?:text|column\s*\d*|link|links?|element invisible|leaf(?:\s*\d+)?|collapsed|close menu|skip to main content|button|btn|bnbtn|enbtn)$/i;

const JUNK_VALUE_RE =
  /^(?:skip to (?:main )?content|close menu|close|menu|home|homepage|search|login|log in|sign in|sign up|subscribe|follow us|share|share this|print|comments?|related|related articles|latest|latest news|more|read more|next|previous|advertisement|advert|sponsored|download app|english|bangla|বাংলা|এখানে ক্লিক করুন|click here)$/i;

const SOCIAL_VALUE_RE = /^(?:facebook|twitter|x|instagram|youtube|linkedin|whatsapp|telegram|pinterest|tiktok|email|print)$/i;

function isHiddenElement(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (SKIP_TAGS.has(tag)) return true;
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
  if (NOISE_TAGS.has(el.tagName.toLowerCase())) return true;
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
  if (!text || text.length < 2) return true;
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

/**
 * Text length that ignores scripts/styles and obvious chrome. `textContent`
 * alone counts inline CSS and JSON blobs, which can make a related-news or
 * search widget look larger than the actual article.
 */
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
    if (!text || isJunkText(text)) return;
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
    .filter((line) => line && !isJunkText(line));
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

export function findContentRoot(doc: Document): Element | null {
  const body = doc.body;
  if (!body) return doc.documentElement;

  // Strong semantic containers: when one exists with real body text, trust it.
  // This keeps classless footers and related-news widgets from winning on
  // templates that use <div><span> paragraphs instead of <p> tags.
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

  const scored = new Map<Element, { score: number; textLen: number }>();
  const bump = (el: Element, weight: number, bonus = 0) => {
    if (el === body || el === doc.documentElement) return;
    const prev = scored.get(el);
    if (prev) prev.score += weight + bonus;
    else scored.set(el, { score: weight + bonus, textLen: meaningfulTextLength(el) });
  };

  // Known semantic containers get a head start. More specific containers get a
  // larger bonus so a page-wide <main> cannot swallow an <article>.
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

  // Text blocks vote for their ancestors. Blocks are <p>, list/quote items and
  // "leaf" containers whose text sits directly in inline elements (common on
  // sites that use <div><span>paragraph</span></div> instead of <p>).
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
    // Link-heavy wrappers (site chrome, related lists) lose against focused
    // article containers even when they contain more raw text.
    const effective = stat.score - linkTextLength(el) * 1.5;
    if (effective > bestScore * 1.02) {
      best = el;
      bestScore = effective;
      bestText = stat.textLen;
    } else if (Math.abs(effective - bestScore) <= bestScore * 0.02 && stat.textLen > bestText) {
      // Near-tie: prefer the wider wrapper so article metadata stays inside.
      best = el;
      bestText = stat.textLen;
    }
  }
  return best ?? body;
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
    // The body is usually most of the content mass, but pages often append
    // related-story lists to the article wrapper. 40% of the best mass plus
    // "deepest wins" isolates the real body without depending on <p> tags.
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
  // Prefer structured data when the DOM only rendered a teaser (common for
  // client-rendered and paywalled news pages).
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

  const classes = semanticClasses(el);
  if (classes.length > 0) {
    const primary = `${tag}.${cssEscapeValue(classes[0])}`;
    add(primary);
    if (classes.length > 1) add(`${tag}.${classes.map(cssEscapeValue).join('.')}`);
    for (const scope of ['article', 'main', '[role="main"]']) {
      add(`${scope} ${primary}`);
    }
  }

  // Nearest semantic ancestors give stable paths even when the element itself
  // has no class/id (e.g. <div class="print-tags"><div><a>Category</a>).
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
  const stripped = raw.replace(/^[a-z]-/i, '').replace(/[-_]+/g, ' ').trim();
  if (!stripped || stripped.length < 2 || stripped.length > 28) return null;
  if (!/^[a-zA-Z0-9 ]+$/.test(stripped)) return null;
  return stripped.charAt(0).toUpperCase() + stripped.slice(1);
}

function inferDetailName(el: Element, fallback: string): string {
  const itemprop = (el.getAttribute('itemprop') || '').toLowerCase();
  if (itemprop === 'headline' || itemprop === 'name') return 'Title';
  if (itemprop === 'author') return 'Author';
  if (itemprop === 'datepublished') return 'Published';
  if (itemprop === 'datemodified') return 'Updated';
  if (itemprop === 'articlebody') return 'Article Body';
  if (itemprop === 'description') return 'Summary';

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

  const classLabel = semanticClasses(el).map(formatTokenLabel).find((label): label is string => Boolean(label));
  if (classLabel && !GENERIC_NAME_RE.test(classLabel)) return classLabel;

  const fb = normalizeText(fallback);
  return fb && !GENERIC_NAME_RE.test(fb) ? fb : '';
}

/* ------------------------------------------------------------------ */
/* Field construction / merge                                          */
/* ------------------------------------------------------------------ */

const STRONG_SOURCES = new Set<FieldSource>(['jsonld', 'article-body']);

function isStrongField(field: FieldDef): boolean {
  return Boolean(field.source && STRONG_SOURCES.has(field.source)) ||
    field.selector.startsWith('jsonld:') ||
    field.selector === '@article-body' ||
    field.selector.startsWith('meta[') ||
    field.selector.startsWith('link[rel=');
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
    'canonical url': 'URL'
  };
  return map[text] || normalizeText(name);
}

const KIND_AGNOSTIC_NAMES = new Set([
  'title', 'summary', 'author', 'published', 'updated', 'category', 'article body',
  'image', 'url', 'name', 'brand', 'sku', 'price', 'currency', 'availability',
  'rating', 'rating count'
]);

function fieldKey(field: FieldDef): string {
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
  if (isStrongField(incoming) && !isStrongField(existing)) {
    existing.selector = incoming.selector;
    existing.source = incoming.source;
    existing.path = incoming.path;
    existing.attribute = incoming.attribute;
  } else if (incoming.selector.startsWith('jsonld:') && existing.selector.startsWith('jsonld:')) {
    // Keep the other structured-data path as a fallback for templates that
    // omit one of the fields.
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
    if (!incoming.selector.startsWith('jsonld:')) selectors.add(incoming.selector);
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
      const key = fieldKey(field);
      const existing = out.find((candidate) => fieldKey(candidate) === key);
      if (existing) {
        mergeFieldInto(existing, field);
        return;
      }

      // The same element discovered under two names (e.g. a semantic "Category"
      // rule and the visible label "রাজধানী") is one column, not two.
      const selector = field.selector;
      if (selector && selector !== '@article-body' && !selector.startsWith('jsonld:')) {
        const sameSelector = out.find(
          (candidate) =>
            candidate.selector === selector || (candidate.fallbacks || []).includes(selector)
        );
        if (sameSelector) {
          mergeFieldInto(sameSelector, field);
          return;
        }
      }

      const cleanValue = value == null ? '' : normalizeText(value);
      if (cleanValue && cleanValue.length >= 8) {
        const valueKey = cleanValue.toLowerCase().slice(0, 160);
        if (field.name !== 'Article Body' && seenValues.has(valueKey)) return;
        seenValues.add(valueKey);
      }

      let name = normalizeText(field.name) || 'Detail';
      const baseName = name;
      let n = 2;
      while (usedNames.has(name.toLowerCase())) name = `${baseName} ${n++}`;
      usedNames.add(name.toLowerCase());

      let id = slugify(name, 'detail');
      const baseId = id;
      let m = 2;
      while (usedIds.has(id)) id = `${baseId}_${m++}`;
      usedIds.add(id);

      out.push({ ...field, id, name });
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
      if (isHiddenElement(el) || isInsideNoise(el)) continue;
      if (normalizeText(el.textContent).length > 0) return el;
    }
  }
  return null;
}

function valueFromElement(el: Element, kind: FieldDef['kind'], attribute?: string): string {
  const tag = el.tagName.toLowerCase();
  if (kind === 'link') {
    return (
      el.getAttribute('href') ||
      (el as HTMLAnchorElement).href ||
      (attribute ? el.getAttribute(attribute) : '') ||
      el.getAttribute('content') ||
      ''
    );
  }
  if (kind === 'image') {
    if (tag === 'img' || tag === 'source') {
      return el.getAttribute('src') || el.getAttribute('srcset') || (attribute ? el.getAttribute(attribute) : '') || '';
    }
    return el.getAttribute('content') || (attribute ? el.getAttribute(attribute) : '') ||
      el.getAttribute('src') || el.getAttribute('href') || '';
  }
  if (attribute && kind !== 'text') return normalizeText(el.getAttribute(attribute));
  if (tag === 'meta') return normalizeText(el.getAttribute('content'));
  if (tag === 'time') return normalizeText(el.getAttribute('datetime') || el.textContent);
  return normalizeText(el.textContent);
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
    { name: 'Brand', path: 'brand.name', kind: 'text' },
    { name: 'Brand', path: 'brand', kind: 'text' },
    { name: 'SKU', path: 'sku', kind: 'text' },
    { name: 'Price', path: 'offers.price', kind: 'text' },
    { name: 'Price', path: 'offers.0.price', kind: 'text' },
    { name: 'Currency', path: 'offers.priceCurrency', kind: 'text' },
    { name: 'Currency', path: 'offers.0.priceCurrency', kind: 'text' },
    { name: 'Availability', path: 'offers.availability', kind: 'text' },
    { name: 'Availability', path: 'offers.0.availability', kind: 'text' },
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
      '[itemprop="headline"]', 'h1', '.title_detail', '.article-title', '.headline',
      '.post-title', '.entry-title', '.article__title', '.title'
    ]
  },
  {
    name: 'Summary',
    kind: 'text',
    selectors: ['.intro', '.summary', '.excerpt', '.lead', '.standfirst', '.deck', '.article-summary', '[itemprop="description"]']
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
    name: 'Category',
    kind: 'text',
    selectors: [
      '[rel="category"]', '.category', '.section-name', '.article-section',
      '.breadcrumb a:last-child', '.print-tags a', '.tag-list a', '.article-tags a',
      '.post-tags a', '.tags a'
    ]
  },
  {
    name: 'Image',
    kind: 'image',
    selectors: ['[itemprop="image"]', '.article-body img', '.article-content img', '.post-content img', 'article img']
  }
];

const META_RULES: Array<{ name: string; kind: FieldDef['kind']; selector: string; attribute: string }> = [
  { name: 'Title', kind: 'attribute', selector: 'meta[property="og:title"]', attribute: 'content' },
  { name: 'Summary', kind: 'attribute', selector: 'meta[name="description"]', attribute: 'content' },
  { name: 'Image', kind: 'image', selector: 'meta[property="og:image"]', attribute: 'content' },
  { name: 'Published', kind: 'attribute', selector: 'meta[property="article:published_time"]', attribute: 'content' },
  { name: 'URL', kind: 'link', selector: 'link[rel="canonical"]', attribute: 'href' }
];

export function suggestDetailFields(doc: Document = document, maxFields = 24): FieldDef[] {
  const builder = createBuilder();
  const root = findContentRoot(doc);
  const bodyContainer = root ? findBodyContainer(doc, root) : null;
  const main = getJsonLdMain(doc);
  const article = Boolean(main && jsonLdType(main).some((type) => ARTICLE_TYPES.has(type)));

  // 1) Structured data: the most stable source across detail pages.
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

  // 2) Article body (DOM first, JSON-LD articleBody as fallback).
  const bodyText = extractArticleBody(doc, root, bodyContainer, main);
  if (normalizeText(bodyText).length >= 80) {
    builder.push(
      { id: '', name: 'Article Body', kind: 'text', selector: '@article-body', source: 'article-body' },
      bodyText
    );
  }

  // 3) Visible metadata inside the content container.
  if (root) {
    for (const rule of SEMANTIC_RULES) {
      if (rule.name === 'Image') continue; // handles <img> separately below
      const el = firstMeaningful(root, rule.selectors);
      if (!el) continue;
      const value = valueFromElement(el, rule.kind, rule.attribute);
      if (!value || isJunkText(value)) continue;
      const selectors = selectorCandidates(el, doc);
      if (selectors.length === 0) continue;
      builder.push(
        {
          id: '',
          name: inferDetailName(el, rule.name) || rule.name,
          kind: rule.kind,
          selector: selectors[0],
          fallbacks: selectors.slice(1, 6),
          attribute: rule.attribute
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
          { id: '', name: 'Image', kind: 'image', selector: selectors[0], fallbacks: selectors.slice(1, 6) },
          value
        );
      }
    }
  }

  // 4) Meta tags (head) as a cross-check for title/summary/image/date.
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
        attribute: rule.attribute
      },
      value
    );
  }

  // 5) Reuse the list-page field discovery inside the content container. This
  // keeps detail mode aligned with list mode while filtering page chrome and
  // the article body (which already has its own column).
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
      if (!el || isHiddenElement(el) || isInsideNoise(el)) continue;
      if (field.kind === 'link' || field.kind === 'attribute') continue;
      // List items are repeated collections (tags, related links), not a
      // single detail value, and their selectors are inherently positional.
      if (el.closest('ul, ol')) continue;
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

      const name = inferDetailName(el, field.name);
      if (!name || GENERIC_NAME_RE.test(name)) continue;
      const selectors = selectorCandidates(el, doc);
      if (selectors.length === 0) continue;
      // If the only usable selector is a deep positional path, it will break
      // on the next article. JSON-LD/meta/semantic fields already cover the
      // important metadata, so skip brittle discoveries.
      const primary = selectors[0];
      if (!selectors.some((selector) => selector.length < 120 && !selector.includes(':nth-of-type'))) continue;
      builder.push(
        {
          id: '',
          name,
          kind: field.kind,
          selector: selectors[0],
          fallbacks: selectors.slice(1, 6),
          attribute: field.attribute
        },
        value
      );
    }
  }

  // 6) Last-resort title.
  if (!builder.out.some((field) => semanticName(field.name).toLowerCase() === 'title')) {
    const title = normalizeText(doc.title);
    if (title) {
      builder.push({ id: '', name: 'Title', kind: 'text', selector: 'title' }, title);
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
  'title', 'article body', 'summary', 'author', 'published', 'updated',
  'category', 'image', 'url'
];

function fieldPriority(field: FieldDef): number {
  const name = semanticName(field.name).toLowerCase();
  const idx = FIELD_ORDER.indexOf(name);
  return idx === -1 ? FIELD_ORDER.length : idx;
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
  const scopes: ParentNode[] = [];
  if (root) scopes.push(root);
  // Only fall back to the full document when there is no scoped content root.
  // A scoped root means we detected an article/content container; searching the
  // whole document would leak unrelated nav/sidebar/footer values.
  if (!root || root === doc.body || root === doc.documentElement) scopes.push(doc);

  for (const selector of selectors) {
    const candidates: Element[] = [];
    for (const scope of scopes) {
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

    if (field.source === 'article-body' || field.selector === '@article-body') {
      row[field.id] = extractArticleBody(doc, root, bodyContainer, main);
      continue;
    }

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
      // Structured data can be missing on some templates; fall back to DOM.
      const el = resolveElement(doc, root, field, selectorList(field));
      row[field.id] = el ? valueFromElement(el, field.kind, field.attribute) : '';
      continue;
    }

    if (field.selector === 'title') {
      row[field.id] = normalizeText(doc.title);
      continue;
    }

    const selectors = selectorList(field);
    const el = resolveElement(doc, root, field, selectors);
    if (!el) {
      row[field.id] = '';
      continue;
    }

    let value = valueFromElement(el, field.kind, field.attribute);
    if (value && field.kind === 'text' && normalizeText(value).length > 600) {
      value = extractReadableText(el);
    }
    row[field.id] = value;
  }
  return row;
}

/* ------------------------------------------------------------------ */
/* Sampling merge                                                      */
/* ------------------------------------------------------------------ */

interface MergeGroup {
  field: FieldDef;
  count: number;
  order: number;
  names: Map<string, number>;
}

export function mergeDetailFieldSamples(samples: FieldDef[][], maxFields = 24): FieldDef[] {
  const groups = new Map<string, MergeGroup>();
  let order = 0;

  for (const sample of samples) {
    for (const field of sample) {
      const key = fieldKey(field);
      const existing = groups.get(key);
      if (existing) {
        existing.count += 1;
        existing.names.set(field.name, (existing.names.get(field.name) || 0) + 1);
        mergeFieldInto(existing.field, field);
      } else {
        const names = new Map<string, number>();
        names.set(field.name, 1);
        const copy: FieldDef = { ...field, fallbacks: field.fallbacks ? [...field.fallbacks] : undefined };
        groups.set(key, { field: copy, count: 1, order: order++, names });
      }
    }
  }

  // Only keep columns that produced a value on every sampled page. This is the
  // difference between "looks plausible" and "never creates an empty cell".
  const requiredCount = samples.length;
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
    const bestName = Array.from(group.names.entries())
      .filter(([name]) => !GENERIC_NAME_RE.test(normalizeText(name)))
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ||
      group.field.name || `Detail ${index + 1}`;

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

    return { ...group.field, id, name };
  });
}
