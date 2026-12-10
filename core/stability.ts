export interface DomStabilityOptions {
  /** Maximum total time to wait before extracting anyway (ms). Default: 3000. */
  maxWaitMs?: number;
  /** Quiet window with no DOM mutations required to consider the page settled (ms). Default: 450. */
  quietMs?: number;
  /** Shorter initial quiet window when the page already has substantial content and zero mutations (ms). Default: 250. */
  initialStaticQuietMs?: number;
}

/**
 * Wait for a dynamically rendered SPA detail page to settle before running
 * field discovery or extraction. Uses a MutationObserver quiet window capped
 * by `maxWaitMs` so static pages resolve quickly while async React/Vue/Next
 * data fetches finish rendering before scraping.
 */
export function waitForDomStability(
  doc: Document = document,
  options: DomStabilityOptions = {}
): Promise<{ settled: boolean; mutations: number; waitedMs: number }> {
  const maxWaitMs = Math.max(0, Math.min(10000, options.maxWaitMs ?? 3000));
  const quietMs = Math.max(50, Math.min(maxWaitMs || 450, options.quietMs ?? 450));
  const initialStaticQuietMs = Math.max(
    50,
    Math.min(quietMs, options.initialStaticQuietMs ?? 250)
  );
  const started = Date.now();

  const target = doc.body || doc.documentElement;
  if (!target || maxWaitMs === 0 || typeof MutationObserver === 'undefined') {
    return Promise.resolve({ settled: true, mutations: 0, waitedMs: 0 });
  }

  const initialTextLen = (target.textContent || '').trim().length;
  const firstQuietWindow = initialTextLen >= 120 ? initialStaticQuietMs : quietMs;

  return new Promise((resolve) => {
    let settled = false;
    let mutations = 0;
    let quietTimer: ReturnType<typeof setTimeout> | undefined;
    let maxTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (isSettled: boolean) => {
      if (settled) return;
      settled = true;
      if (quietTimer) clearTimeout(quietTimer);
      if (maxTimer) clearTimeout(maxTimer);
      observer.disconnect();
      resolve({
        settled: isSettled,
        mutations,
        waitedMs: Date.now() - started
      });
    };

    const scheduleQuiet = (delay: number) => {
      if (quietTimer) clearTimeout(quietTimer);
      quietTimer = setTimeout(() => finish(true), delay);
    };

    const observer = new MutationObserver((records) => {
      if (settled) return;
      // Ignore pure style/class toggles unless actual content nodes or text changed.
      const meaningful = records.some(
        (r) => r.type === 'childList' || r.type === 'characterData'
      );
      if (!meaningful) return;
      mutations += records.length;
      scheduleQuiet(quietMs);
    });

    try {
      observer.observe(target, {
        childList: true,
        subtree: true,
        characterData: true
      });
    } catch {
      finish(true);
      return;
    }

    maxTimer = setTimeout(() => finish(false), maxWaitMs);
    scheduleQuiet(firstQuietWindow);
  });
}
