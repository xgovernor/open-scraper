import { resolveElementByDna } from './dna';
import { querySelectorShadowAll } from './shadow';
import type { PreExtractAction } from '../shared/types';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitForDomSettled(
  root: Node,
  quietMs = 220,
  maxWaitMs = 2000
): Promise<void> {
  if (typeof MutationObserver === 'undefined') {
    await sleep(Math.min(quietMs, maxWaitMs));
    return;
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    let quietTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (quietTimer) clearTimeout(quietTimer);
      clearTimeout(hardTimer);
      observer.disconnect();
      resolve();
    };

    const bump = () => {
      if (quietTimer) clearTimeout(quietTimer);
      quietTimer = setTimeout(finish, quietMs);
    };

    const observer = new MutationObserver(bump);
    try {
      observer.observe(root, { childList: true, subtree: true, attributes: true });
    } catch {
      finish();
      return;
    }

    const hardTimer = setTimeout(finish, maxWaitMs);
    bump();
  });
}

function resolveActionTarget(doc: Document, action: PreExtractAction): HTMLElement | null {
  if (action.selector) {
    const matches = querySelectorShadowAll(doc, action.selector, true) as HTMLElement[];
    if (matches.length > 0) return matches[0];
  }
  if (action.dna) {
    const resolved = resolveElementByDna(action.dna, doc, { kind: 'generic', minConfidence: 0.42 });
    if (resolved) return resolved.element as HTMLElement;
  }
  return null;
}

export function triggerHumanClick(el: HTMLElement): void {
  try {
    el.scrollIntoView({ behavior: 'instant', block: 'center' });
  } catch {
    // ignore scroll errors in non-visual DOMs
  }
  try {
    el.click();
  } catch {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }));
  }
}

/**
 * Runs configured interactive pre-extract actions (e.g. "Show Phone" reveal buttons,
 * modal dismiss clicks, or wait delays) before extraction reads the DOM.
 */
export async function executePreExtractActions(
  doc: Document,
  actions: PreExtractAction[] | undefined
): Promise<number> {
  if (!actions || actions.length === 0) return 0;
  let executed = 0;

  for (const action of actions) {
    if (action.type === 'wait') {
      const waitMs = Math.max(50, Math.min(10000, action.waitMs ?? 500));
      await sleep(waitMs);
      executed++;
      continue;
    }

    const target = resolveActionTarget(doc, action);
    if (!target) {
      // Optional dismiss/click actions silently continue when absent on a given page
      continue;
    }
    triggerHumanClick(target);
    executed++;
    await waitForDomSettled(doc.body ?? doc.documentElement, 200, Math.max(400, action.waitMs ?? 1500));
  }

  return executed;
}
