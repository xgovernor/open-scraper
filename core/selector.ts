import {
  buildAnchoredCssPath,
  cssEscapeValue,
  filterStableClasses,
  findShortestUniqueSelector,
  isElementDisabled,
  querySelectorWithText
} from './dna';
import { normalizeText } from './normalize';
import {
  buildShadowAwareSelector,
  collectSearchRoots,
  getBoundaryHost,
  prefixShadowSelector,
  querySelectorShadowAll
} from './shadow';

export { cssEscapeValue as cssEscape, isElementDisabled };

function classSelector(el: Element): string {
  const classes = filterStableClasses(el).slice(0, 2);
  return classes.length ? '.' + classes.map(cssEscapeValue).join('.') : '';
}

export function selectorForElement(el: Element): string {
  const rootNode = el.getRootNode();
  if (getBoundaryHost(rootNode)) {
    return buildShadowAwareSelector(el, typeof document !== 'undefined' ? document : (rootNode as Document));
  }
  return buildAnchoredCssPath(el, document);
}

function escapeAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function matchesUniquely(root: ParentNode, selector: string, target: Element): boolean {
  try {
    const all = Array.from(root.querySelectorAll(selector));
    return all.length === 1 && all[0] === target;
  } catch {
    return false;
  }
}

export function selectorForNextButton(clicked: Element, root: ParentNode = document): string {
  const target = clicked.closest('a, button, [role="button"], input[type="button"], input[type="submit"]') ?? clicked;
  const tag = target.tagName.toLowerCase();

  const rootNode = target.getRootNode();
  if (getBoundaryHost(rootNode)) {
    return buildShadowAwareSelector(target, root.nodeType === 9 ? (root as Document) : document);
  }

  // Check shortest semantic/attribute selector first
  const shortest = findShortestUniqueSelector(target, root);
  if (!shortest.includes(':nth-of-type')) return shortest;

  // Text-anchored selector inside pagination container (invariant to Prev/page-number shifts)
  const labelText = normalizeText(target.textContent);
  if (labelText && labelText.length <= 32 && !/^\d+$/.test(labelText)) {
    let containerSel: string | null = null;
    let cur = target.parentElement;
    let depth = 0;
    while (cur && cur.tagName.toLowerCase() !== 'body' && cur.tagName.toLowerCase() !== 'html' && depth < 5) {
      const sel = cur.id
        ? `#${cssEscapeValue(cur.id)}`
        : filterStableClasses(cur).length
          ? `${cur.tagName.toLowerCase()}.${filterStableClasses(cur).slice(0, 2).map(cssEscapeValue).join('.')}`
          : cur.tagName.toLowerCase() === 'nav'
            ? 'nav'
            : null;
      if (sel) {
        try {
          if (root.querySelectorAll(sel).length === 1) {
            containerSel = sel;
            break;
          }
        } catch {
          // continue
        }
      }
      cur = cur.parentElement;
      depth++;
    }
    const base = containerSel ? `${containerSel} ${tag}` : tag;
    const textSel = `${base}:has-text("${escapeAttrValue(labelText)}")`;
    const found = findNextElement(root, textSel);
    if (
      found &&
      (found === target ||
        (normalizeText(found.textContent) === labelText &&
          found.getAttribute('href') === target.getAttribute('href')))
    ) {
      return textSel;
    }
  }

  // Last-child invariant fallback
  const parent = target.parentElement;
  if (parent && parent.lastElementChild === target) {
    const parentSel = findShortestUniqueSelector(parent, root);
    const lastSel = `${parentSel} > ${tag}:last-child`;
    if (matchesUniquely(root, lastSel, target)) return lastSel;
  }

  return shortest;
}

export function findNextElement(root: ParentNode, selector: string): HTMLElement | null {
  const matches = querySelectorWithText(root, selector);
  if (matches.length === 0) return null;
  return matches.find((el) => !isElementDisabled(el)) ?? matches[0];
}

export function findRepeatingItems(target: Element): { selector: string; items: Element[]; parent: Element | null } {
  const rootNode = target.getRootNode();
  const scopeRoot: ParentNode =
    rootNode && (rootNode.nodeType === 11 || rootNode.nodeType === 9)
      ? (rootNode as ParentNode)
      : document;
  const boundaryHost = getBoundaryHost(scopeRoot);
  const hostPrefix = boundaryHost && typeof document !== 'undefined'
    ? buildShadowAwareSelector(boundaryHost, document)
    : '';

  let current: Element | null = target;
  while (current && current.parentElement) {
    const parent: Element = current.parentElement;
    const tag = current.tagName.toLowerCase();
    const cls = classSelector(current);
    const selector = cls ? `${tag}${cls}` : tag;
    const items = Array.from(parent.querySelectorAll(`:scope > ${selector}`));
    if (items.length >= 2) {
      const parentSelector = buildAnchoredCssPath(parent, scopeRoot);
      const localFull = parentSelector ? `${parentSelector} > ${selector}` : selector;
      const full = hostPrefix ? `${hostPrefix} >>> ${localFull}` : localFull;
      return { selector: full, items, parent };
    }
    current = parent;
  }

  // Also check direct ShadowRoot host children (e.g. direct repeated cards inside <shadow-root>)
  if (scopeRoot.nodeType === 11) {
    const tag = target.tagName.toLowerCase();
    const cls = classSelector(target);
    const selector = cls ? `${tag}${cls}` : tag;
    const items = Array.from(scopeRoot.querySelectorAll(`:scope > ${selector}`));
    if (items.length >= 2) {
      const full = hostPrefix ? `${hostPrefix} >>> ${selector}` : selector;
      return { selector: full, items, parent: (scopeRoot as ShadowRoot).host };
    }
  }

  const fallback = boundaryHost && typeof document !== 'undefined'
    ? buildShadowAwareSelector(target, document)
    : buildAnchoredCssPath(target, scopeRoot);
  return { selector: fallback, items: [target], parent: target.parentElement };
}

const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'template', 'link', 'meta', 'br', 'hr', 'head']);

function isHidden(el: Element): boolean {
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
  const style = (el as HTMLElement).style;
  if (style && (style.display === 'none' || style.visibility === 'hidden')) return true;
  return false;
}

function normalizedLen(el: Element): number {
  return normalizeText(el.textContent).length;
}

export interface TableCandidate {
  selector: string;
  parent: Element;
  items: Element[];
  score: number;
}

export function findTableCandidates(root: ParentNode = document, maxCandidates = 10): TableCandidate[] {
  const candidates: TableCandidate[] = [];
  const seenSelectors = new Set<string>();
  const searchRoots = collectSearchRoots(root, { includeIframes: true });

  for (const entry of searchRoots) {
    const scopeRoot = entry.root;
    const startNode = (scopeRoot as Document).body ?? (scopeRoot as ShadowRoot | Element);
    if (!startNode) continue;

    const parents: Element[] = [];
    if (startNode.nodeType === 1) parents.push(startNode as Element);
    let allEls: Element[] = [];
    try {
      allEls = Array.from(startNode.querySelectorAll('*'));
    } catch {
      allEls = [];
    }
    for (const el of allEls) {
      const tag = el.tagName.toLowerCase();
      if (SKIP_TAGS.has(tag) || isHidden(el)) continue;
      if (el.children.length >= 2) parents.push(el);
    }

    // For ShadowRoots, direct children of the ShadowRoot may themselves be the repeating list
    const containers: Array<{ node: ParentNode; parentEl: Element; localPrefix: string | null }> = [];
    if (scopeRoot.nodeType === 11) {
      const hostEl = (scopeRoot as ShadowRoot).host;
      containers.push({ node: scopeRoot, parentEl: hostEl, localPrefix: '' });
    }
    for (const p of parents) {
      const path = buildAnchoredCssPath(p, scopeRoot);
      if (path) containers.push({ node: p, parentEl: p, localPrefix: path });
    }

    for (const { node, parentEl, localPrefix } of containers) {
      if (localPrefix === null) continue;
      const children = Array.from(node.children).filter(
        (c) => !SKIP_TAGS.has(c.tagName.toLowerCase()) && !isHidden(c)
      );
      if (children.length < 2) continue;

      const groups = new Map<string, Element[]>();
      for (const child of children) {
        const tag = child.tagName.toLowerCase();
        if (tag === 'tr') {
          const hasTd = child.querySelector(':scope > td') !== null;
          if (!hasTd) continue;
        }
        const cls = classSelector(child);
        const key = cls ? `${tag}${cls}` : tag;
        const list = groups.get(key) ?? [];
        list.push(child);
        groups.set(key, list);

        if (cls && (tag === 'tr' || tag === 'li' || tag === 'article')) {
          const tagList = groups.get(tag) ?? [];
          tagList.push(child);
          groups.set(tag, tagList);
        }
      }

      for (const [childKey, groupItems] of groups) {
        if (groupItems.length < 2) continue;
        const localSelector = localPrefix ? `${localPrefix} > ${childKey}` : childKey;
        const fullSelector = prefixShadowSelector(entry.prefixSelectors, localSelector);
        if (seenSelectors.has(fullSelector)) continue;

        let matched: Element[] = [];
        try {
          matched = entry.prefixSelectors.length > 0
            ? querySelectorShadowAll(root, fullSelector, true)
            : Array.from(scopeRoot.querySelectorAll(localSelector));
        } catch {
          continue;
        }
        if (matched.length < 2) continue;
        seenSelectors.add(fullSelector);

        const sample = matched.slice(0, 8);
        const lengths = sample.map(normalizedLen);
        const nonEmpty = lengths.filter((l) => l > 0).length;
        if (nonEmpty < 2) continue;

        const avgLen = lengths.reduce((a, b) => a + b, 0) / sample.length;
        if (avgLen < 3) continue;

        const first = sample[0];
        const linkCount = querySelectorShadowAll(first, 'a[href]', false).length;
        const blockCount = querySelectorShadowAll(first, 'h1,h2,h3,h4,h5,h6,p,td,th,span,div,li,img', false).length;
        const richness = Math.min(12, Math.max(1, Math.min(blockCount, 12)));

        let score = Math.min(matched.length, 40) * 3 + (matched.length >= 3 ? 25 : 0) + richness * 8;
        if (avgLen >= 15 && avgLen <= 1200) score += 30;
        else if (avgLen > 1200) score -= 20;

        const inMain = Boolean(parentEl.closest?.('main, article, table, [role="main"]'));
        if (inMain) score *= 1.35;

        const inNoise = Boolean(parentEl.closest?.('nav, header, footer, [role="navigation"], [role="banner"], [role="contentinfo"]'));
        if (inNoise) score *= 0.15;
        else if (avgLen < 22 && linkCount >= 1 && richness <= 2) score *= 0.35;

        if (childKey.startsWith('tr')) score *= 1.25;

        candidates.push({ selector: fullSelector, parent: parentEl, items: matched, score });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  const deduped: TableCandidate[] = [];
  const seenFirstLast = new Set<string>();
  for (const c of candidates) {
    const first = c.items[0];
    const last = c.items[c.items.length - 1];
    const sig = `${c.items.length}:${first?.tagName}:${normalizedLen(first)}:${normalizedLen(last)}`;
    const duplicateItems = deduped.some(
      (d) => d.items.length === c.items.length && d.items[0] === first && d.items[d.items.length - 1] === last
    );
    if (duplicateItems || seenFirstLast.has(sig)) continue;
    seenFirstLast.add(sig);
    deduped.push(c);
    if (deduped.length >= maxCandidates) break;
  }

  return deduped;
}
