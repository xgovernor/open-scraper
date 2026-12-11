import { detectBlockedReason } from '../../core/blocked';
import { resolveNextButton } from '../../core/dna';
import { findItemsWithHealing } from '../../core/extract';
import { executePreExtractActions, triggerHumanClick } from '../../core/pre-actions';
import { isElementDisabled } from '../../core/selector';
import type { DashboardNextResponse } from '../../shared/protocol';
import type { ContainerDna, ElementDna, PreExtractAction } from '../../shared/types';

export { executePreExtractActions };

/**
 * Clicks a "Load More" control and waits for the matched container count to
 * strictly increase (`afterCount > beforeCount`) without navigating away.
 */
export async function clickLoadMore(
  nextSelector: string,
  nextDna: ElementDna | undefined,
  itemSelector: string,
  itemDna: ContainerDna | undefined,
  timeoutMs: number
): Promise<DashboardNextResponse> {
  try {
    const beforeItems = findItemsWithHealing(document, itemSelector, itemDna);
    const beforeCount = beforeItems.length;
    const blockedBefore = detectBlockedReason(document, beforeCount);
    if (blockedBefore) {
      return { ok: true, value: { changed: false, blocked: blockedBefore, url: location.href } };
    }

    const el = resolveNextButton(nextSelector, nextDna, document, location.href);
    if (!el || isElementDisabled(el)) {
      return { ok: true, value: { changed: false, url: location.href } };
    }

    triggerHumanClick(el);

    const deadline = Date.now() + Math.max(800, timeoutMs);
    let grown = false;

    await new Promise<void>((resolve) => {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        observer?.disconnect();
        clearInterval(poll);
        clearTimeout(hardTimer);
        resolve();
      };

      const check = () => {
        const count = findItemsWithHealing(document, itemSelector, itemDna).length;
        if (count > beforeCount) {
          grown = true;
          done();
          return;
        }
        if (Date.now() >= deadline) done();
      };

      const observer =
        typeof MutationObserver !== 'undefined' && document.body
          ? new MutationObserver(check)
          : null;
      observer?.observe(document.body, { childList: true, subtree: true });

      const poll = setInterval(check, 180);
      const hardTimer = setTimeout(done, Math.max(800, timeoutMs));
    });

    const afterCount = findItemsWithHealing(document, itemSelector, itemDna).length;
    const blockedAfter = detectBlockedReason(document, afterCount);
    return {
      ok: true,
      value: { changed: grown || afterCount > beforeCount, blocked: blockedAfter, url: location.href }
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function runPreActionsInPage(actions: PreExtractAction[]): Promise<number> {
  return executePreExtractActions(document, actions);
}
