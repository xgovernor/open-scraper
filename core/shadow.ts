import { finder } from '@medv/finder';
import { querySelectorAll as kagekiriQueryAll } from 'kagekiri';
import { normalizeText } from './normalize';

export interface SearchRootEntry {
  root: ParentNode;
  prefixSelectors: string[];
  kind: 'document' | 'shadow' | 'iframe';
}

const SHADOW_HOP = '>>>';
const HAS_TEXT_RE = /:has-text\((?:"((?:\\.|[^"])*)"|'((?:\\.|[^'])*)')\)\s*$/i;

/**
 * Safely returns an open OR closed ShadowRoot on an element when running in
 * Chrome/Chromium content scripts (`chrome.dom.openOrClosedShadowRoot`), falling
 * back cleanly to `el.shadowRoot` in tests or Firefox.
 */
export function getShadowRootSafe(el: Element | null | undefined): ShadowRoot | null {
  if (!el) return null;
  try {
    const extApi = (
      globalThis as unknown as {
        chrome?: { dom?: { openOrClosedShadowRoot?: (node: HTMLElement) => ShadowRoot | null } };
        browser?: { dom?: { openOrClosedShadowRoot?: (node: HTMLElement) => ShadowRoot | null } };
      }
    );
    const fn = extApi.chrome?.dom?.openOrClosedShadowRoot ?? extApi.browser?.dom?.openOrClosedShadowRoot;
    if (typeof fn === 'function') {
      const root = fn(el as HTMLElement);
      if (root) return root;
    }
  } catch {
    // Ignore when not in extension content-script context or on non-shadow hosts
  }
  try {
    return el.shadowRoot ?? null;
  } catch {
    return null;
  }
}

export function getSameOriginIframeDocument(el: Element | null | undefined): Document | null {
  if (!el || el.tagName.toLowerCase() !== 'iframe') return null;
  try {
    const iframe = el as HTMLIFrameElement;
    const doc = iframe.contentDocument;
    if (doc && doc.documentElement) return doc;
  } catch {
    // Cross-origin frame access throws SecurityError — handled by frame routing instead.
  }
  return null;
}

export function isShadowRootNode(node: Node | null | undefined): node is ShadowRoot {
  return Boolean(node && node.nodeType === 11 && 'host' in node);
}

/**
 * Finds the containing host element across a ShadowRoot or same-origin iframe Document.
 */
export function getBoundaryHost(root: Node | null | undefined): Element | null {
  if (!root) return null;
  if (isShadowRootNode(root)) return root.host;
  if (root.nodeType === 9) {
    const doc = root as Document;
    try {
      const frame = doc.defaultView?.frameElement;
      if (frame && frame instanceof Element) return frame;
    } catch {
      return null;
    }
  }
  return null;
}

function queryLocal(root: ParentNode, selector: string): Element[] {
  const trimmed = selector.trim();
  if (!trimmed) return [];
  const textMatch = trimmed.match(HAS_TEXT_RE);
  if (!textMatch) {
    try {
      return Array.from(root.querySelectorAll(trimmed));
    } catch {
      return [];
    }
  }
  const rawText = (textMatch[1] ?? textMatch[2] ?? '').replace(/\\(["'\\])/g, '$1');
  const wanted = normalizeText(rawText).toLowerCase();
  const cssPart = trimmed.slice(0, textMatch.index).trim() || '*';
  let candidates: Element[] = [];
  try {
    candidates = Array.from(root.querySelectorAll(cssPart));
  } catch {
    return [];
  }
  const exact = candidates.filter((el) => normalizeText(el.textContent).toLowerCase() === wanted);
  if (exact.length > 0) return exact;
  return candidates.filter((el) => normalizeText(el.textContent).toLowerCase().includes(wanted));
}

function collectDescendantsWithClosedRoots(
  root: ParentNode,
  selector: string,
  out: Element[],
  seen: Set<Element>,
  depth = 0
): void {
  if (depth > 8) return;
  for (const el of queryLocal(root, selector)) {
    if (!seen.has(el)) {
      seen.add(el);
      out.push(el);
    }
  }
  let all: Element[] = [];
  try {
    all = Array.from(root.querySelectorAll('*'));
  } catch {
    all = [];
  }
  for (const el of all) {
    const sr = getShadowRootSafe(el);
    if (sr) {
      collectDescendantsWithClosedRoots(sr, selector, out, seen, depth + 1);
    }
    const iframeDoc = getSameOriginIframeDocument(el);
    if (iframeDoc) {
      collectDescendantsWithClosedRoots(iframeDoc, selector, out, seen, depth + 1);
    }
  }
}

/**
 * Queries `selector` across Shadow DOM (`>>>` hops, open & closed roots) and same-origin iframes.
 * Supports `:has-text("...")` on the final selector segment.
 */
export function querySelectorShadowAll(root: ParentNode, selector: string, includeSubframes = false): Element[] {
  const trimmed = selector.trim();
  if (!trimmed) return [];

  if (trimmed.includes(SHADOW_HOP)) {
    const segments = trimmed
      .split(/\s*>>>\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length === 0) return [];

    let currentRoots: ParentNode[] = [root];
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const isLast = i === segments.length - 1;
      const nextMatches: Element[] = [];
      const seen = new Set<Element>();

      for (const curRoot of currentRoots) {
        const local = queryLocal(curRoot, seg);
        for (const el of local) {
          if (!seen.has(el)) {
            seen.add(el);
            nextMatches.push(el);
          }
        }
        // Fallback through nested open/closed shadow roots if intermediate host wasn't directly under curRoot
        if (local.length === 0 && !seg.startsWith(':scope')) {
          try {
            for (const el of kagekiriQueryAll(seg, curRoot as Node)) {
              if (!seen.has(el)) {
                seen.add(el);
                nextMatches.push(el);
              }
            }
          } catch {
            // ignore kagekiri error on pseudo selectors like :has-text
          }
        }
      }

      if (isLast) return nextMatches;

      const hoppedRoots: ParentNode[] = [];
      for (const host of nextMatches) {
        const sr = getShadowRootSafe(host);
        if (sr) hoppedRoots.push(sr);
        const frameDoc = getSameOriginIframeDocument(host);
        if (frameDoc) hoppedRoots.push(frameDoc);
      }
      if (hoppedRoots.length === 0) return [];
      currentRoots = hoppedRoots;
    }
    return [];
  }

  const out: Element[] = [];
  const seen = new Set<Element>();

  for (const el of queryLocal(root, trimmed)) {
    seen.add(el);
    out.push(el);
  }

  if (!trimmed.startsWith(':scope') && !HAS_TEXT_RE.test(trimmed)) {
    try {
      for (const el of kagekiriQueryAll(trimmed, root as Node)) {
        if (!seen.has(el)) {
          seen.add(el);
          out.push(el);
        }
      }
    } catch {
      // Ignore selector syntax unsupported by kagekiri (e.g. :scope)
    }
  }

  if (includeSubframes || out.length === 0) {
    collectDescendantsWithClosedRoots(root, trimmed, out, seen, 0);
  }

  return out;
}

export function querySelectorShadow(root: ParentNode, selector: string, includeSubframes = false): Element | null {
  return querySelectorShadowAll(root, selector, includeSubframes)[0] ?? null;
}

function findUniqueLocalSelector(el: Element, scopeRoot: ParentNode): string {
  const rootEl =
    scopeRoot.nodeType === 9
      ? (scopeRoot as Document).documentElement
      : (scopeRoot as Element);
  try {
    if (rootEl) {
      return finder(el, {
        root: rootEl,
        className: (name) => !name.startsWith('openscrape-') && !/^(active|selected|hover|focus)$/i.test(name),
        idName: (name) => Boolean(name && !/^:r[0-9a-z]+:/i.test(name) && !/[0-9a-f]{8}-/.test(name)),
        timeoutMs: 80
      });
    }
  } catch {
    // Fallback below if @medv/finder encounters a ShadowRoot host element edge case
  }
  const tag = el.tagName.toLowerCase();
  const cls = Array.from(el.classList).filter((c) => c && !c.startsWith('openscrape-')).slice(0, 2);
  return cls.length ? `${tag}.${cls.join('.')}` : tag;
}

/**
 * Generates a selector chain with `>>>` hops whenever `el` resides inside one or
 * more ShadowRoots or same-origin `<iframe>` documents.
 */
export function buildShadowAwareSelector(el: Element, topDoc: Document = document): string {
  const segments: string[] = [];
  let current: Element | null = el;
  let guard = 0;

  while (current && guard++ < 8) {
    const rootNode = current.getRootNode();
    const scopeRoot: ParentNode =
      isShadowRootNode(rootNode) || rootNode.nodeType === 9 ? (rootNode as ParentNode) : topDoc;
    segments.unshift(findUniqueLocalSelector(current, scopeRoot));

    if (scopeRoot === topDoc) break;
    const host = getBoundaryHost(scopeRoot);
    if (!host) break;
    current = host;
  }

  return segments.join(` ${SHADOW_HOP} `);
}

/**
 * Enumerates the top document plus all reachable open/closed ShadowRoots and same-origin iframes.
 */
export function collectSearchRoots(
  root: ParentNode,
  opts: { includeIframes?: boolean; maxDepth?: number } = {}
): SearchRootEntry[] {
  const includeIframes = opts.includeIframes ?? true;
  const maxDepth = opts.maxDepth ?? 6;
  const results: SearchRootEntry[] = [{ root, prefixSelectors: [], kind: 'document' }];
  const visitedRoots = new Set<ParentNode>([root]);

  function walk(nodeRoot: ParentNode, prefix: string[], depth: number): void {
    if (depth >= maxDepth) return;
    let all: Element[] = [];
    try {
      all = Array.from(nodeRoot.querySelectorAll('*'));
    } catch {
      all = [];
    }
    for (const el of all) {
      const sr = getShadowRootSafe(el);
      if (sr && !visitedRoots.has(sr)) {
        visitedRoots.add(sr);
        const hostSel = findUniqueLocalSelector(el, nodeRoot);
        const nextPrefix = [...prefix, hostSel];
        results.push({ root: sr, prefixSelectors: nextPrefix, kind: 'shadow' });
        walk(sr, nextPrefix, depth + 1);
      }

      if (includeIframes) {
        const iframeDoc = getSameOriginIframeDocument(el);
        if (iframeDoc && !visitedRoots.has(iframeDoc)) {
          visitedRoots.add(iframeDoc);
          const frameSel = findUniqueLocalSelector(el, nodeRoot);
          const nextPrefix = [...prefix, frameSel];
          results.push({ root: iframeDoc, prefixSelectors: nextPrefix, kind: 'iframe' });
          walk(iframeDoc, nextPrefix, depth + 1);
        }
      }
    }
  }

  walk(root, [], 0);
  return results;
}

export function prefixShadowSelector(prefixSelectors: string[], localSelector: string): string {
  if (prefixSelectors.length === 0) return localSelector;
  return `${prefixSelectors.join(` ${SHADOW_HOP} `)} ${SHADOW_HOP} ${localSelector}`;
}
