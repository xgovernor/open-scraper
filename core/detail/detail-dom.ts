import { normalizeText } from '../normalize';
import { extractReadabilityArticle } from '../readability-helper';
import type { FieldDef } from '../../shared/types';
import {
  cleanJsonLdInline,
  cleanParagraphs,
  getJsonLdMain,
  getJsonLdPath,
  isJunkText,
  jsonLdArticleBody,
  type JsonValue
} from './detail-jsonld';

export const SKIP_TAGS = new Set([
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

export const SOCIAL_HOST_RE =
  /(?:facebook\.com|fb\.com|twitter\.com|x\.com|instagram\.com|youtube\.com|linkedin\.com|tiktok\.com|pinterest\.com|wa\.me|whatsapp\.com|t\.me|telegram\.me)/i;

export function isHeadSelector(selector: string): boolean {
  const trimmed = selector.trim().toLowerCase();
  return (
    trimmed.startsWith('meta[') ||
    trimmed.startsWith('link[') ||
    trimmed === 'title' ||
    trimmed.startsWith('head ') ||
    trimmed.startsWith('head>')
  );
}

export function isDocumentAnchoredSelector(selector: string): boolean {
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

export function stripLeadingRootScope(selector: string): string {
  return selector
    .trim()
    .replace(/^(?:article|main|\[role=["']?main["']?\])(?:\.[a-zA-Z0-9_-]+)*\s*(?:>\s*)?/i, '')
    .trim();
}

export function isHiddenElement(el: Element): boolean {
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

export function isNoiseElement(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'meta' || tag === 'link' || tag === 'title') return false;
  if (NOISE_TAGS.has(tag)) return true;
  const role = (el.getAttribute('role') || '').toLowerCase();
  if (NOISE_ROLES.has(role)) return true;
  const marker = `${el.id || ''} ${typeof el.className === 'string' ? el.className : ''}`;
  return NOISE_CLASS_RE.test(marker);
}

export function isInsideNoise(el: Element, stopAt?: Element | null): boolean {
  let cur: Element | null = el;
  let depth = 0;
  while (cur && depth++ < 12) {
    if (cur === stopAt) break;
    if (isNoiseElement(cur)) return true;
    cur = cur.parentElement;
  }
  return false;
}

function linkTextLength(el: Element): number {
  let total = 0;
  for (const a of Array.from(el.querySelectorAll('a'))) total += normalizeText(a.textContent).length;
  if (el.tagName.toLowerCase() === 'a') total += normalizeText(el.textContent).length;
  return total;
}

const textLengthCache = new WeakMap<Element, number>();

export function meaningfulTextLength(el: Element): number {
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

export function valueFromElement(el: Element, kind: FieldDef['kind'], attribute?: string): string {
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

const CONTENT_ROOT_SELECTORS = [
  '[itemprop="articleBody"]', 'article', 'main', '[role="main"]',
  '.article-body', '.story-body', '.post-content', '.entry-content', '.article-content',
  '.article__body', '.story-content', '.news-content', '.post-body', '.content-body',
  '.detail-content', '.dtl'
];

const STRUCTURED_ROOT_SELECTORS = [
  'main', '[role="main"]', 'article', '[itemscope]', '#main-content', '#content',
  '.product-detail', '.listing-detail', '.profile-detail', '.detail-page', '.detail-container', '.detail-content'
];

function hasStructuredDetailSignals(el: Element): boolean {
  if (el.querySelector('dl dt, table th, [itemprop], a[href^="tel:"], a[href^="mailto:"]')) return true;
  const hasHeading = Boolean(el.querySelector('h1, h2'));
  const hasTableRows = el.querySelectorAll('table tr').length >= 2;
  const hasListPairs = el.querySelectorAll('li strong, li b, li span').length >= 2;
  return hasHeading && (hasTableRows || hasListPairs);
}

export function findContentRoot(doc: Document): Element | null {
  const body = doc.body;
  if (!body) return doc.documentElement;

  const explicitSelectors = CONTENT_ROOT_SELECTORS.filter(
    (selector) => selector !== 'main' && selector !== '[role="main"]'
  );
  for (const selector of explicitSelectors) {
    let els: Element[] = [];
    try { els = Array.from(doc.querySelectorAll(selector)).slice(0, 8); } catch { continue; }
    const qualified = els.filter((el) => {
      if (isHiddenElement(el) || isNoiseElement(el)) return false;
      const textLen = meaningfulTextLength(el);
      return textLen >= 300 && linkTextLength(el) <= textLen * 0.7;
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

  for (const selector of CONTENT_ROOT_SELECTORS) {
    let els: Element[] = [];
    try { els = Array.from(doc.querySelectorAll(selector)).slice(0, 4); } catch { els = []; }
    const bonus =
      selector === '[itemprop="articleBody"]' ? 1000 :
      selector === 'article' ? 850 :
      selector === 'main' || selector === '[role="main"]' ? 300 :
      selector === '.dtl' ? 500 : 600;
    for (const el of els) {
      if (!isHiddenElement(el) && meaningfulTextLength(el) >= 250) bump(el, 0, bonus);
    }
  }

  const blocks = new Set<Element>();
  for (const el of Array.from(doc.querySelectorAll('p, blockquote, li, h1, h2, h3, time, figcaption'))) {
    blocks.add(el);
  }
  for (const el of Array.from(doc.querySelectorAll('div, section, article'))) {
    if (!el.querySelector('p, div, section, article, main, ul, ol, table, blockquote')) blocks.add(el);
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

  for (const selector of STRUCTURED_ROOT_SELECTORS) {
    let els: Element[] = [];
    try { els = Array.from(doc.querySelectorAll(selector)).slice(0, 6); } catch { continue; }
    const qualified = els.filter((el) => {
      if (el === body || el === doc.documentElement) return false;
      if (isHiddenElement(el) || isNoiseElement(el)) return false;
      return meaningfulTextLength(el) >= 35 && (hasStructuredDetailSignals(el) || Boolean(el.querySelector('h1')));
    });
    if (qualified.length > 0) {
      return qualified.sort((a, b) => meaningfulTextLength(b) - meaningfulTextLength(a))[0];
    }
  }

  return body;
}

export function findBodyContainer(doc: Document, root: Element): Element | null {
  if (!root || root === doc.body || root === doc.documentElement) return null;
  if (meaningfulTextLength(root) < 250) return null;

  const candidates = new Set<Element>();
  for (const selector of [
    '[itemprop="articleBody"]', '.article-body', '.story-body', '.post-content', '.entry-content',
    '.article-content', '.article__body', '.story-content', '.news-content', '.post-body', '.content-body', '.detail-content'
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
      try { add(root.querySelector(selector)?.textContent); } catch { /* ignore */ }
    }
  }
  return values;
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
  let resolved = cleanParagraphs(useJson ? jsonText : domText || jsonText);

  if (normalizeText(resolved).length < 160) {
    const readable = extractReadabilityArticle(doc);
    if (readable && normalizeText(readable.textContent).length > normalizeText(resolved).length) {
      resolved = cleanParagraphs(trim(readable.textContent) || readable.textContent);
    }
  }
  return resolved;
}
