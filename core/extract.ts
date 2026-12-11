import { captureContainerDna } from './dna';
import { suggestFields } from './extract-fields';
import { extractFieldValue, extractRows, findItemsWithHealing } from './extract-value';
import { discoverHydrationTables } from './hydration';
import { findRepeatingItems, findTableCandidates } from './selector';
import { getBoundaryHost, isShadowRootNode } from './shadow';
import { detectVirtualizedContainer } from './virtual-scroll';
import type { ScrapedRow, SelectionPreview } from '../shared/types';

export { extractFieldValue, extractRows, findItemsWithHealing, suggestFields };

function detectPreviewSourceKind(selector: string, items: Element[]): 'dom' | 'shadow' | 'iframe' {
  const sample = items[0];
  let curRoot: Node | null = sample ? sample.getRootNode() : null;
  let sawShadow = false;
  let guard = 0;
  while (curRoot && guard++ < 8) {
    if (isShadowRootNode(curRoot)) {
      sawShadow = true;
      curRoot = curRoot.host.getRootNode();
      continue;
    }
    const host = getBoundaryHost(curRoot);
    if (host) {
      if (host.tagName.toLowerCase() === 'iframe') return 'iframe';
      sawShadow = true;
      curRoot = host.getRootNode();
      continue;
    }
    break;
  }
  if (sawShadow || selector.includes('>>>')) return 'shadow';
  return 'dom';
}

function buildPreviewFromItems(
  selector: string,
  items: Element[],
  maxRows: number,
  parent?: Element | null
): SelectionPreview {
  const sample = items[0];
  const fields = sample ? suggestFields(sample, items) : [];
  const rows = items.slice(0, maxRows).map((item) => {
    const row: ScrapedRow = {};
    for (const field of fields) row[field.id] = extractFieldValue(item, field);
    return row;
  });
  const containerParent = parent ?? sample?.parentElement ?? null;
  const itemDna = containerParent ? captureContainerDna(containerParent, items, selector) : undefined;
  const sourceKind = detectPreviewSourceKind(selector, items);
  const ownerDoc = sample?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
  const suggestedVirtualScroll = ownerDoc ? detectVirtualizedContainer(ownerDoc, selector, itemDna) : false;

  return {
    itemSelector: selector,
    itemDna,
    itemCount: items.length,
    fields,
    rows,
    pageUrl: typeof location !== 'undefined' ? location.href : '',
    pageTitle: typeof document !== 'undefined' ? (document.title || location.href) : '',
    sourceKind,
    ...(suggestedVirtualScroll ? { suggestedVirtualScroll: true } : {})
  };
}

export function buildSelectionPreview(clicked: Element, maxRows = 50): SelectionPreview {
  const { selector, items, parent } = findRepeatingItems(clicked);
  return buildPreviewFromItems(selector, items, maxRows, parent);
}

export function autoInspectPage(root: ParentNode = document, maxRows = 50, maxCandidates = 8): SelectionPreview[] {
  const domCandidates = findTableCandidates(root, maxCandidates).map((c) =>
    buildPreviewFromItems(c.selector, c.items, maxRows, c.parent)
  );
  const hydrationCandidates =
    root.nodeType === 9
      ? discoverHydrationTables(
          root as Document,
          typeof location !== 'undefined' ? location.href : ((root as Document).URL || ''),
          maxRows,
          3
        )
      : [];

  if (domCandidates.length === 0) return hydrationCandidates.slice(0, maxCandidates);
  if (hydrationCandidates.length === 0) return domCandidates;

  // Keep top DOM table primary when present, while appending rich embedded-JSON tables for "Try another table"
  return [...domCandidates, ...hydrationCandidates].slice(0, maxCandidates + 2);
}
