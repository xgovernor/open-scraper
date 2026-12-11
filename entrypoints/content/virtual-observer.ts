import { detectBlockedReason } from '../../core/blocked';
import { extractRows } from '../../core/extract';
import { buildVirtualRowKey, findScrollableListContainer } from '../../core/virtual-scroll';
import type { DashboardVirtualScrollStepResponse } from '../../shared/protocol';
import type { ContainerDna, FieldDef, ScrapedRow } from '../../shared/types';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getScrollMetrics(container: HTMLElement | null): {
  top: number;
  clientHeight: number;
  scrollHeight: number;
} {
  if (container) {
    return {
      top: container.scrollTop,
      clientHeight: container.clientHeight,
      scrollHeight: container.scrollHeight
    };
  }
  const se = document.scrollingElement || document.documentElement || document.body;
  return {
    top: window.scrollY || se?.scrollTop || 0,
    clientHeight: window.innerHeight || se?.clientHeight || 600,
    scrollHeight: se?.scrollHeight || document.body?.scrollHeight || 0
  };
}

/**
 * Performs an incremental viewport scroll step while observing DOM mutations so
 * rows rendered by virtualized / recycled scrollers (e.g. TanStack Virtual,
 * react-window) are captured even if unmounted immediately afterward.
 */
export async function runVirtualScrollStep(
  itemSelector: string,
  itemDna: ContainerDna | undefined,
  fields: FieldDef[],
  stepPx?: number,
  timeoutMs = 1500
): Promise<DashboardVirtualScrollStepResponse> {
  try {
    const collected = new Map<string, ScrapedRow>();
    const captureNow = () => {
      const { rows } = extractRows(document, itemSelector, fields, itemDna);
      for (const r of rows) {
        const key = buildVirtualRowKey(r, fields);
        if (key && !collected.has(key)) collected.set(key, r);
      }
    };

    captureNow();

    const container = findScrollableListContainer(document, itemSelector, itemDna);
    const before = getScrollMetrics(container);
    const delta = Math.max(200, stepPx ?? Math.round(before.clientHeight * 0.75));
    const targetTop = Math.min(
      Math.max(0, before.scrollHeight - before.clientHeight),
      before.top + delta
    );

    const observerRoot = container ?? document.body ?? document.documentElement;
    const observer =
      typeof MutationObserver !== 'undefined' && observerRoot
        ? new MutationObserver(() => captureNow())
        : null;
    observer?.observe(observerRoot, { childList: true, subtree: true });

    try {
      if (container) {
        container.scrollTo({ top: targetTop, behavior: 'instant' as ScrollBehavior });
      } else {
        window.scrollTo({ top: targetTop, behavior: 'instant' as ScrollBehavior });
      }

      // Wait for virtualizer frames & lazy image/data fetches to settle while capturing mutations
      const waitWindow = Math.min(900, Math.max(240, timeoutMs));
      const slices = 3;
      for (let s = 0; s < slices; s++) {
        await sleep(Math.round(waitWindow / slices));
        captureNow();
      }
    } finally {
      observer?.disconnect();
    }

    const after = getScrollMetrics(container);
    const moved = Math.abs(after.top - before.top) >= 4 || after.scrollHeight > before.scrollHeight;
    const atBottom = after.top + after.clientHeight >= after.scrollHeight - 6;

    const rows = Array.from(collected.values());
    const blocked = detectBlockedReason(document, rows.length);

    return {
      ok: true,
      value: {
        rows,
        atBottom,
        changed: moved || rows.length > 0,
        url: location.href,
        title: document.title || location.href,
        blocked
      }
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
