import { normalizeText } from './normalize';
import {
  buildShadowAwareSelector,
  collectSearchRoots,
  getBoundaryHost,
  prefixShadowSelector,
  querySelectorShadowAll
} from './shadow';
import type { AncestorSignature, ContainerDna, ElementDna } from '../shared/types';

export interface DnaResolution {
  element: Element;
  confidence: number;
  strategy: 'primary' | 'dna-healed' | 'fallback';
}

export interface DnaResolveOptions {
  kind?: 'next' | 'field' | 'detail-field' | 'generic';
  minConfidence?: number;
  currentPageUrl?: string;
}

const TRANSIENT_CLASSES = new Set([
  'active',
  'selected',
  'current',
  'hover',
  'focus',
  'focused',
  'first',
  'last',
  'odd',
  'even',
  'open',
  'closed',
  'visible',
  'hidden',
  'disabled',
  'enabled',
  'loading'
]);

const EPHEMERAL_CLASS_RE = /^(css|sc|jsx|styled|emotion|tw|svelte|astro)-[a-z0-9_-]{4,}$/i;
const DYNAMIC_ID_RE = /^(ember\d+|:r[0-9a-z]+:|react-aria-\d+|headlessui-[a-z-]+-\d+|.*[0-9]{5,}.*|[0-9a-f]{8}-[0-9a-f]{4}-)/i;

const NEXT_TEXT_RE = /^(next(\s*page)?|older(\s*posts)?|load\s*more|show\s*more|more\s*results|next\s*[›»>→]|[›»>→]\s*next|[›»→])$/i;
const PREV_TEXT_RE = /^(prev(ious)?(\s*page)?|back|newer(\s*posts)?|first|last|[‹«←]|prev(ious)?\s*[‹«<←]|[‹«<←]\s*prev(ious)?)$/i;

export function cssEscapeValue(value: string): string {
  const esc = (globalThis as unknown as { CSS?: { escape?: (v: string) => string } }).CSS?.escape;
  if (esc) return esc(value);
  return value.replace(/[^a-zA-Z0-9_-]/g, (m) => `\\${m}`);
}

function escapeAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function isDynamicId(id: string): boolean {
  return !id || DYNAMIC_ID_RE.test(id);
}

export function filterStableClasses(el: Element): string[] {
  return Array.from(el.classList).filter(
    (c) =>
      c &&
      !c.startsWith('openscrape-') &&
      !TRANSIENT_CLASSES.has(c.toLowerCase()) &&
      !EPHEMERAL_CLASS_RE.test(c)
  );
}

export function normalizeHrefPattern(href: string | null | undefined): string | undefined {
  if (!href) return undefined;
  const trimmed = href.trim();
  if (!trimmed || trimmed === '#' || trimmed.startsWith('javascript:')) return undefined;
  try {
    const base = typeof location !== 'undefined' && location.href ? location.href : 'https://example.com';
    const url = new URL(trimmed, base);
    const path = url.pathname.replace(/\d+/g, '{n}');
    const params = Array.from(url.searchParams.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${/^\d+$/.test(v) ? '{n}' : v.replace(/\d+/g, '{n}')}`)
      .join('&');
    return params ? `${path}?${params}` : path;
  } catch {
    return trimmed.replace(/\d+/g, '{n}');
  }
}

function tokenizeText(text: string): string[] {
  if (!text) return [];
  return Array.from(
    new Set(
      text
        .toLowerCase()
        .split(/[\s,.;:!?()[\]{}|/\\]+/)
        .map((t) => t.trim())
        .filter((t) => t.length > 0 && !/^\d+$/.test(t))
    )
  ).slice(0, 12);
}

function jaccard(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let intersection = 0;
  for (const x of setA) {
    if (setB.has(x)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function extractStableDataAttrs(el: Element): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const attr of Array.from(el.attributes)) {
    if (!attr.name.startsWith('data-')) continue;
    if (attr.value.length > 64) continue;
    if (attr.name === 'data-reactid' || attr.name === 'data-v-') continue;
    // Normalize numeric page numbers inside data-page / data-index so pagination DNA stays portable
    const val = /^\d+$/.test(attr.value) ? '{n}' : attr.value;
    attrs[attr.name] = val;
    if (Object.keys(attrs).length >= 6) break;
  }
  return attrs;
}

function getSiblingPosition(el: Element): { nthFromStart: number; nthFromEnd: number } {
  const parent = el.parentElement;
  if (!parent) return { nthFromStart: 0, nthFromEnd: 0 };
  const sameTag = Array.from(parent.children).filter((c) => c.tagName === el.tagName);
  const idx = sameTag.indexOf(el);
  if (idx < 0) return { nthFromStart: 0, nthFromEnd: 0 };
  return {
    nthFromStart: idx,
    nthFromEnd: sameTag.length - 1 - idx
  };
}

function captureAncestors(el: Element, root: ParentNode, limit = 5): AncestorSignature[] {
  const ancestors: AncestorSignature[] = [];
  let cur = el.parentElement;
  while (cur && cur !== (root as Element) && cur.tagName.toLowerCase() !== 'html' && ancestors.length < limit) {
    const tag = cur.tagName.toLowerCase();
    const sig: AncestorSignature = {
      tag,
      classes: filterStableClasses(cur).slice(0, 3)
    };
    if (cur.id && !isDynamicId(cur.id)) sig.id = cur.id;
    const role = cur.getAttribute('role');
    if (role) sig.role = role;
    ancestors.push(sig);
    if (tag === 'body') break;
    cur = cur.parentElement;
  }
  return ancestors;
}

function matchesUniquely(root: ParentNode, selector: string, target: Element): boolean {
  try {
    const all = querySelectorShadowAll(root, selector);
    return all.length === 1 && all[0] === target;
  } catch {
    return false;
  }
}

export function buildAnchoredCssPath(el: Element, root: ParentNode = document): string {
  if (el.id && !isDynamicId(el.id)) {
    const idSel = `#${cssEscapeValue(el.id)}`;
    if (matchesUniquely(root, idSel, el)) return idSel;
  }
  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur && cur.nodeType === 1 && cur !== (root as Element) && cur.tagName.toLowerCase() !== 'html') {
    const tag = cur.tagName.toLowerCase();
    if (tag === 'body') {
      parts.unshift('body');
      break;
    }
    if (cur.id && !isDynamicId(cur.id)) {
      parts.unshift(`#${cssEscapeValue(cur.id)}`);
      break;
    }
    const stableCls = filterStableClasses(cur).slice(0, 2);
    let part = stableCls.length ? `${tag}.${stableCls.map(cssEscapeValue).join('.')}` : tag;
    const parentEl: Element | null = cur.parentElement;
    if (parentEl && parentEl !== (root as Element).parentElement) {
      const sameTagSiblings = Array.from(parentEl.children).filter((c) => c.tagName === cur!.tagName);
      if (sameTagSiblings.length > 1) {
        const sameSig = sameTagSiblings.filter(
          (c) => filterStableClasses(c).slice(0, 2).join('.') === stableCls.join('.')
        );
        if (sameSig.length > 1) {
          part += `:nth-of-type(${sameTagSiblings.indexOf(cur) + 1})`;
        }
      }
    }
    parts.unshift(part);
    cur = parentEl;
    if (parts.length >= 10) break;
  }
  return parts.length ? parts.join(' > ') : el.tagName.toLowerCase();
}

export function findShortestUniqueSelector(el: Element, root: ParentNode = document): string {
  const tag = el.tagName.toLowerCase();

  if (el.id && !isDynamicId(el.id)) {
    const idSel = `#${cssEscapeValue(el.id)}`;
    if (matchesUniquely(root, idSel, el)) return idSel;
  }

  for (const attr of ['data-testid', 'data-test', 'data-cy', 'rel', 'aria-label', 'title', 'name']) {
    const val = el.getAttribute(attr);
    if (!val || val.length > 48) continue;
    if ((attr === 'aria-label' || attr === 'title') && /\d{2,}/.test(val)) continue;
    const attrSel = `${tag}[${attr}="${escapeAttrValue(val)}"]`;
    if (matchesUniquely(root, attrSel, el)) return attrSel;
  }

  const stableCls = filterStableClasses(el);
  for (const cls of stableCls.slice(0, 4)) {
    const clsSel = `${tag}.${cssEscapeValue(cls)}`;
    if (matchesUniquely(root, clsSel, el)) return clsSel;
  }
  if (stableCls.length >= 2) {
    const twoCls = `${tag}.${stableCls.slice(0, 2).map(cssEscapeValue).join('.')}`;
    if (matchesUniquely(root, twoCls, el)) return twoCls;
  }

  // Ancestor + class/tag combinations without nth-of-type
  let ancestor = el.parentElement;
  let depth = 0;
  while (ancestor && ancestor !== (root as Element) && ancestor.tagName.toLowerCase() !== 'html' && depth < 4) {
    const ancClasses = filterStableClasses(ancestor).slice(0, 2);
    const ancPart =
      ancestor.id && !isDynamicId(ancestor.id)
        ? `#${cssEscapeValue(ancestor.id)}`
        : ancClasses.length
          ? `${ancestor.tagName.toLowerCase()}.${ancClasses.map(cssEscapeValue).join('.')}`
          : ancestor.tagName.toLowerCase();
    const targetPart = stableCls.length ? `${tag}.${cssEscapeValue(stableCls[0])}` : tag;
    const candidate = depth === 0 ? `${ancPart} > ${targetPart}` : `${ancPart} ${targetPart}`;
    if (matchesUniquely(root, candidate, el)) return candidate;
    ancestor = ancestor.parentElement;
    depth++;
  }

  return buildAnchoredCssPath(el, root);
}

function cleanLabelCandidate(raw: string | null | undefined): string | undefined {
  const text = normalizeText(raw).replace(/[:：\-–—]+$/, '').trim();
  if (!text || text.length < 2 || text.length > 60) return undefined;
  if (/^https?:\/\//i.test(text)) return undefined;
  return text;
}

/**
 * Finds the visible label paired with a detail value element (e.g. `<dt>` for `<dd>`,
 * `<th>`/first `<td>` for a table value cell, previous sibling label, or heading/label child).
 */
export function findNearbyLabelText(el: Element): string | undefined {
  const tag = el.tagName.toLowerCase();

  // 1. Definition list: <dt>Label</dt><dd>Value</dd>
  if (tag === 'dd') {
    let prev = el.previousElementSibling;
    while (prev) {
      if (prev.tagName.toLowerCase() === 'dt') return cleanLabelCandidate(prev.textContent);
      if (prev.tagName.toLowerCase() === 'dd') break;
      prev = prev.previousElementSibling;
    }
  }

  // 2. Table row: <tr><th>Label</th><td>Value</td></tr> or 2-cell <td>Label</td><td>Value</td>
  const td = tag === 'td' ? el : el.closest('td');
  if (td) {
    const tr = td.parentElement;
    if (tr && tr.tagName.toLowerCase() === 'tr') {
      const cells = Array.from(tr.children).filter(
        (c) => c.tagName.toLowerCase() === 'th' || c.tagName.toLowerCase() === 'td'
      );
      const idx = cells.indexOf(td);
      if (idx === 1 && cells.length === 2) {
        const label = cleanLabelCandidate(cells[0].textContent);
        if (label) return label;
      } else if (idx > 0 && cells[idx - 1].tagName.toLowerCase() === 'th') {
        const label = cleanLabelCandidate(cells[idx - 1].textContent);
        if (label) return label;
      }
    }
  }

  // 3. Explicit aria-labelledby or <label for="...">
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy && el.ownerDocument) {
    const labelEl = el.ownerDocument.getElementById(labelledBy.split(/\s+/)[0]);
    const label = cleanLabelCandidate(labelEl?.textContent);
    if (label) return label;
  }
  if (el.id && el.ownerDocument) {
    try {
      const forLabel = el.ownerDocument.querySelector(`label[for="${escapeAttrValue(el.id)}"]`);
      const label = cleanLabelCandidate(forLabel?.textContent);
      if (label) return label;
    } catch {
      // ignore invalid selector
    }
  }

  // 4. Direct previous sibling acting as a label inside a 2-child wrapper or label-value row
  const prev = el.previousElementSibling;
  if (prev) {
    const prevTag = prev.tagName.toLowerCase();
    const prevText = normalizeText(prev.textContent);
    const parentChildren = el.parentElement ? Array.from(el.parentElement.children) : [];
    const looksLikeLabelTag =
      prevTag === 'label' ||
      prevTag === 'dt' ||
      prevTag === 'th' ||
      prevTag === 'strong' ||
      prevTag === 'b' ||
      /^h[2-6]$/.test(prevTag) ||
      /[:：]\s*$/.test(prevText) ||
      /(?:^|[\s_-])(label|key|term|title|caption|heading|field-name|spec-name)(?:$|[\s_-])/i.test(
        `${prev.id || ''} ${typeof prev.className === 'string' ? prev.className : ''}`
      );
    if (looksLikeLabelTag || (parentChildren.length === 2 && prevText.length >= 2 && prevText.length <= 40)) {
      const label = cleanLabelCandidate(prevText);
      if (label) return label;
    }
  }

  return undefined;
}

export function captureElementDna(el: Element, root: ParentNode = document, labelAnchor?: string): ElementDna {
  const tag = el.tagName.toLowerCase();
  const text = normalizeText(el.textContent).slice(0, 80) || undefined;
  const { nthFromStart, nthFromEnd } = getSiblingPosition(el);
  const rawHref = el.getAttribute('href');

  const dna: ElementDna = {
    version: 1,
    tag,
    classes: filterStableClasses(el).slice(0, 6),
    dataAttrs: extractStableDataAttrs(el),
    textTokens: tokenizeText(text ?? ''),
    nthFromStart,
    nthFromEnd,
    ancestors: captureAncestors(el, root),
    primarySelector: findShortestUniqueSelector(el, root),
    fallbackSelector: buildAnchoredCssPath(el, root)
  };

  if (el.id && !isDynamicId(el.id)) dna.id = el.id;
  const role = el.getAttribute('role');
  if (role) dna.role = role;
  const type = el.getAttribute('type');
  if (type) dna.type = type;
  const rel = el.getAttribute('rel');
  if (rel) dna.rel = rel;
  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel) dna.ariaLabel = ariaLabel;
  const title = el.getAttribute('title');
  if (title) dna.title = title;
  const name = el.getAttribute('name');
  if (name) dna.name = name;
  if (text) dna.text = text;
  const hrefPattern = normalizeHrefPattern(rawHref);
  if (hrefPattern) dna.hrefPattern = hrefPattern;
  const resolvedLabel = cleanLabelCandidate(labelAnchor) ?? findNearbyLabelText(el);
  if (resolvedLabel) dna.labelAnchor = resolvedLabel;

  return dna;
}

export function isElementDisabled(el: Element): boolean {
  if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') return true;
  if (el.classList.contains('disabled')) return true;
  return el.closest('[disabled], [aria-disabled="true"], .disabled') !== null;
}

function isForwardPaginationDna(dna: ElementDna): boolean {
  if (dna.rel?.toLowerCase() === 'next') return true;
  if (dna.ariaLabel && /next/i.test(dna.ariaLabel)) return true;
  if (dna.classes.some((c) => /next/i.test(c))) return true;
  if (dna.text && NEXT_TEXT_RE.test(dna.text)) return true;
  return false;
}

function ancestorSimilarity(candEl: Element, dnaAncestors: AncestorSignature[], root: ParentNode): number {
  if (dnaAncestors.length === 0) return 0.5;
  const candAncestors = captureAncestors(candEl, root, dnaAncestors.length);
  const len = Math.min(candAncestors.length, dnaAncestors.length);
  if (len === 0) return 0;
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const a = candAncestors[i];
    const b = dnaAncestors[i];
    let step = 0;
    if (a.tag === b.tag) step += 0.4;
    if (b.id && a.id === b.id) step += 0.35;
    if (b.classes.length > 0) step += 0.25 * jaccard(a.classes, b.classes);
    else if (a.classes.length === 0) step += 0.15;
    sum += Math.min(1, step);
  }
  return sum / dnaAncestors.length;
}

export function scoreCandidateAgainstDna(
  candidate: Element,
  dna: ElementDna,
  options: DnaResolveOptions = {},
  root: ParentNode = document
): number {
  const candTag = candidate.tagName.toLowerCase();
  const candText = normalizeText(candidate.textContent);
  const candRel = candidate.getAttribute('rel')?.toLowerCase();
  const candAria = candidate.getAttribute('aria-label');
  const candTitle = candidate.getAttribute('title');

  // Hard semantic disqualification for Next-button pagination
  if (options.kind === 'next') {
    if (candRel === 'prev') return 0;
    if (candAria && /\bprev(ious)?\b/i.test(candAria)) return 0;
    if (isForwardPaginationDna(dna)) {
      if (candText && (PREV_TEXT_RE.test(candText) || /\bprev(ious)?\b|[‹«←]/i.test(candText) || /^\d+$/.test(candText))) {
        return 0;
      }
    }
    if (dna.text && candText && dna.text.toLowerCase() !== candText.toLowerCase()) {
      const tokenSim = jaccard(tokenizeText(candText), dna.textTokens);
      if (tokenSim === 0 && candRel !== 'next' && !(candAria && /next/i.test(candAria))) {
        return 0.1;
      }
    }
    if (options.currentPageUrl && candidate.tagName.toLowerCase() === 'a') {
      const href = candidate.getAttribute('href');
      if (href && !href.startsWith('#') && !href.startsWith('javascript:')) {
        try {
          const resolved = new URL(href, options.currentPageUrl).href;
          if (resolved === options.currentPageUrl) return 0.05;
        } catch {
          // ignore invalid URL
        }
      }
    }
  }

  const isDetailField = options.kind === 'detail-field';

  let earned = 0;
  let possible = 0;

  // Tag / interactive compatibility
  const tagWeight = isDetailField ? 0.14 : 0.12;
  possible += tagWeight;
  if (candTag === dna.tag) earned += tagWeight;
  else if (options.kind === 'next' && ['a', 'button'].includes(candTag) && ['a', 'button'].includes(dna.tag)) {
    earned += 0.06;
  }

  if (dna.id) {
    possible += 0.25;
    if (candidate.id === dna.id) earned += 0.25;
  }

  if (dna.rel) {
    possible += 0.25;
    if (candRel === dna.rel.toLowerCase()) earned += 0.25;
  }

  if (dna.ariaLabel) {
    possible += 0.22;
    if (candAria && candAria.toLowerCase() === dna.ariaLabel.toLowerCase()) earned += 0.22;
    else if (candAria) earned += 0.22 * jaccard(tokenizeText(candAria), tokenizeText(dna.ariaLabel));
  }

  if (dna.title) {
    possible += 0.15;
    if (candTitle && candTitle.toLowerCase() === dna.title.toLowerCase()) earned += 0.15;
  }

  const dnaDataKeys = Object.keys(dna.dataAttrs);
  if (dnaDataKeys.length > 0) {
    const dataWeight = isDetailField ? 0.22 : 0.2;
    possible += dataWeight;
    const candData = extractStableDataAttrs(candidate);
    let matches = 0;
    for (const k of dnaDataKeys) {
      if (candData[k] === dna.dataAttrs[k]) matches++;
    }
    earned += dataWeight * (matches / dnaDataKeys.length);
  }

  // Detail values change on every detail page (different phone, address, price, title),
  // so detail-field mode scores nearby label anchors instead of raw text value equality.
  if (isDetailField) {
    if (dna.labelAnchor) {
      possible += 0.34;
      const candLabel = findNearbyLabelText(candidate);
      if (candLabel) {
        if (candLabel.toLowerCase() === dna.labelAnchor.toLowerCase()) {
          earned += 0.34;
        } else {
          const sim = jaccard(tokenizeText(candLabel), tokenizeText(dna.labelAnchor));
          if (sim === 0) return 0.05;
          earned += 0.28 * sim;
        }
      }
    }
  } else if (dna.text) {
    possible += 0.3;
    if (candText.toLowerCase() === dna.text.toLowerCase()) {
      earned += 0.3;
    } else if (dna.textTokens.length > 0) {
      earned += 0.24 * jaccard(tokenizeText(candText), dna.textTokens);
    }
  }

  if (dna.hrefPattern) {
    possible += 0.22;
    const candPattern = normalizeHrefPattern(candidate.getAttribute('href'));
    if (candPattern === dna.hrefPattern) earned += 0.22;
  }

  if (dna.classes.length > 0) {
    const classWeight = isDetailField ? 0.2 : 0.16;
    possible += classWeight;
    earned += classWeight * jaccard(filterStableClasses(candidate), dna.classes);
  }

  if (dna.ancestors.length > 0) {
    const ancWeight = isDetailField ? 0.28 : 0.2;
    possible += ancWeight;
    earned += ancWeight * ancestorSimilarity(candidate, dna.ancestors, root);
  }

  // Reverse position bonus (survives Prev insertion on Page 2+)
  const pos = getSiblingPosition(candidate);
  possible += 0.12;
  if (pos.nthFromEnd === dna.nthFromEnd) earned += 0.09;
  if (pos.nthFromStart === dna.nthFromStart) earned += 0.03;

  return possible === 0 ? 0 : Math.min(1, earned / possible);
}

const HAS_TEXT_RE = /:has-text\((?:"((?:\\.|[^"])*)"|'((?:\\.|[^'])*)')\)\s*$/i;

export function querySelectorWithText(root: ParentNode, selector: string): HTMLElement[] {
  const trimmed = selector.trim();
  if (!trimmed) return [];
  if (trimmed.includes('>>>')) {
    return querySelectorShadowAll(root, trimmed, true) as HTMLElement[];
  }
  const textMatch = trimmed.match(HAS_TEXT_RE);
  if (!textMatch) {
    try {
      return querySelectorShadowAll(root, trimmed) as HTMLElement[];
    } catch {
      return [];
    }
  }
  const rawText = (textMatch[1] ?? textMatch[2] ?? '').replace(/\\(["'\\])/g, '$1');
  const wanted = normalizeText(rawText).toLowerCase();
  const cssPart = trimmed.slice(0, textMatch.index).trim() || '*';
  let candidates: HTMLElement[] = [];
  try {
    candidates = querySelectorShadowAll(root, cssPart) as HTMLElement[];
  } catch {
    return [];
  }
  const exact = candidates.filter((el) => normalizeText(el.textContent).toLowerCase() === wanted);
  if (exact.length > 0) return exact;
  return candidates.filter((el) => normalizeText(el.textContent).toLowerCase().includes(wanted));
}

export function resolveElementByDna(
  dna: ElementDna,
  root: ParentNode = document,
  options: DnaResolveOptions = {}
): DnaResolution | null {
  const minConfidence = options.minConfidence ?? (options.kind === 'detail-field' ? 0.42 : 0.45);
  const verifyThreshold = options.kind === 'next' ? 0.55 : options.kind === 'detail-field' ? 0.42 : 0.45;

  // 1. Primary selector fast path + DNA sanity verification
  const primaryMatches = querySelectorWithText(root, dna.primarySelector);
  if (primaryMatches.length > 0) {
    let bestPrimary: Element | null = null;
    let bestPrimaryScore = -1;
    for (const match of primaryMatches) {
      const score = scoreCandidateAgainstDna(match, dna, options, root);
      if (
        score > bestPrimaryScore ||
        (score === bestPrimaryScore && bestPrimary && isElementDisabled(bestPrimary) && !isElementDisabled(match))
      ) {
        bestPrimary = match;
        bestPrimaryScore = score;
      }
    }
    if (bestPrimary && bestPrimaryScore >= verifyThreshold) {
      return { element: bestPrimary, confidence: bestPrimaryScore, strategy: 'primary' };
    }
  }

  // 2. Fallback selector check
  if (dna.fallbackSelector && dna.fallbackSelector !== dna.primarySelector) {
    const fallbackMatches = querySelectorWithText(root, dna.fallbackSelector);
    if (fallbackMatches[0]) {
      const score = scoreCandidateAgainstDna(fallbackMatches[0], dna, options, root);
      if (score >= verifyThreshold) {
        return { element: fallbackMatches[0], confidence: score, strategy: 'fallback' };
      }
    }
  }

  // 3. Full DNA self-healing scan across matching DOM candidates
  const candidateQuery =
    options.kind === 'next'
      ? 'a, button, [role="button"], input[type="button"], input[type="submit"]'
      : options.kind === 'field'
        ? '*'
        : dna.tag;

  let pool: Element[] = [];
  try {
    pool = querySelectorShadowAll(root, candidateQuery, false);
  } catch {
    pool = [];
  }
  if (pool.length === 0 && options.kind === 'detail-field' && dna.labelAnchor) {
    try {
      pool = querySelectorShadowAll(root, 'dd, td, span, div, p, a, time, li, strong, b', false);
    } catch {
      pool = [];
    }
  }

  let bestEl: Element | null = null;
  let bestScore = 0;

  for (const cand of pool) {
    const score = scoreCandidateAgainstDna(cand, dna, options, root);
    if (score > bestScore) {
      bestScore = score;
      bestEl = cand;
    } else if (score === bestScore && bestEl && isElementDisabled(bestEl) && !isElementDisabled(cand)) {
      bestEl = cand;
    }
  }

  if (bestEl && bestScore >= minConfidence) {
    return { element: bestEl, confidence: bestScore, strategy: 'dna-healed' };
  }

  return null;
}

export function detectNextButton(root: ParentNode = document): { element: HTMLElement; dna: ElementDna; score: number } | null {
  const searchRoots = collectSearchRoots(root, { includeIframes: true });
  let best: { element: HTMLElement; dna: ElementDna; score: number } | null = null;

  for (const entry of searchRoots) {
    let candidates: HTMLElement[] = [];
    try {
      candidates = Array.from(
        entry.root.querySelectorAll('a, button, [role="button"], input[type="button"], input[type="submit"]')
      ) as HTMLElement[];
    } catch {
      candidates = [];
    }

    for (const el of candidates) {
      if (isElementDisabled(el)) continue;
      const text = normalizeText(el.textContent);
      const rel = el.getAttribute('rel')?.toLowerCase() ?? '';
      const aria = el.getAttribute('aria-label')?.toLowerCase() ?? '';
      const title = el.getAttribute('title')?.toLowerCase() ?? '';
      const cls = Array.from(el.classList).join(' ').toLowerCase();

      if (rel === 'prev' || PREV_TEXT_RE.test(text) || /\bprev(ious)?\b/.test(aria)) continue;

      let score = 0;
      if (rel === 'next') score += 50;
      if (/\bnext\b/.test(aria) || /\bnext\b/.test(title)) score += 35;
      if (/\bnext\b/.test(cls) || el.parentElement?.classList.contains('next')) score += 30;
      if (NEXT_TEXT_RE.test(text)) score += 40;
      if (el.closest('nav, .pagination, .pager, .nav-links, [role="navigation"]')) score += 20;
      if (normalizeHrefPattern(el.getAttribute('href'))?.includes('{n}')) score += 10;

      if (score < 35) continue;
      if (!best || score > best.score) {
        const dna = captureElementDna(el, entry.root);
        if (entry.prefixSelectors.length > 0 && getBoundaryHost(entry.root)) {
          const shadowSel = buildShadowAwareSelector(el, root.nodeType === 9 ? (root as Document) : document);
          dna.primarySelector = shadowSel;
          dna.fallbackSelector = prefixShadowSelector(entry.prefixSelectors, dna.fallbackSelector);
        }
        best = { element: el, dna, score };
      }
    }
  }

  return best;
}

export function resolveNextButton(
  nextSelector: string,
  nextDna: ElementDna | undefined,
  root: ParentNode = document,
  currentPageUrl?: string
): HTMLElement | null {
  const trimmed = nextSelector.trim();
  if (trimmed) {
    const matches = querySelectorWithText(root, trimmed);
    if (matches.length > 0) {
      if (!nextDna) {
        return matches.find((el) => !isElementDisabled(el)) ?? matches[0];
      }
      // Verify selector matches Next DNA (prevents shifted :nth-of-type from clicking Prev/page numbers)
      let bestMatch: HTMLElement | null = null;
      let bestScore = -1;
      for (const el of matches) {
        const s = scoreCandidateAgainstDna(el, nextDna, { kind: 'next', currentPageUrl }, root);
        if (s > bestScore || (s === bestScore && bestMatch && isElementDisabled(bestMatch) && !isElementDisabled(el))) {
          bestMatch = el;
          bestScore = s;
        }
      }
      if (bestMatch && bestScore >= 0.45) return bestMatch;
    }
  }

  if (nextDna) {
    const resolved = resolveElementByDna(nextDna, root, {
      kind: 'next',
      minConfidence: 0.45,
      currentPageUrl
    });
    if (resolved) return resolved.element as HTMLElement;
  }

  return null;
}

export function captureContainerDna(
  parent: Element,
  items: Element[],
  itemSelector: string,
  root: ParentNode = document
): ContainerDna {
  const sample = items[0];
  const itemTag = sample ? sample.tagName.toLowerCase() : 'div';
  const itemClasses = sample ? filterStableClasses(sample).slice(0, 3) : [];
  const childTags = sample
    ? Array.from(new Set(Array.from(sample.children).map((c) => c.tagName.toLowerCase()))).slice(0, 6)
    : [];

  return {
    version: 1,
    itemTag,
    itemClasses,
    parentDna: captureElementDna(parent, root),
    childTags,
    primarySelector: itemSelector
  };
}

export function resolveContainerByDna(dna: ContainerDna, root: ParentNode = document): Element[] {
  // 1. Fast path (supports Shadow DOM `>>>` selectors too)
  try {
    const direct = querySelectorShadowAll(root, dna.primarySelector, true);
    if (direct.length > 0) return direct;
  } catch {
    // ignore invalid selector
  }

  // 2. Heal parent container via ElementDna, then match repeating item children
  const parentMatch = resolveElementByDna(dna.parentDna, root, { kind: 'generic', minConfidence: 0.4 });
  const itemPart = dna.itemClasses.length
    ? `${dna.itemTag}.${dna.itemClasses.map(cssEscapeValue).join('.')}`
    : dna.itemTag;

  if (parentMatch) {
    try {
      const children = Array.from(parentMatch.element.querySelectorAll(`:scope > ${itemPart}`));
      if (children.length > 0) return children;
      const tagOnly = Array.from(parentMatch.element.querySelectorAll(`:scope > ${dna.itemTag}`));
      if (tagOnly.length > 0) return tagOnly;
    } catch {
      // ignore
    }
  }

  // 3. Global repeating class/tag fallback scoped by child tags
  if (dna.itemClasses.length > 0) {
    try {
      const byClass = querySelectorShadowAll(root, itemPart, true);
      if (byClass.length >= 2) return byClass;
    } catch {
      // ignore
    }
  }

  return [];
}
