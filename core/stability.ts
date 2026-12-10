export interface DomStabilityOptions {
  /** Maximum total time to wait before extracting anyway (ms). Default: 3000. */
  maxWaitMs?: number;
  /** Quiet window with no DOM mutations required to consider the page settled (ms). Default: 450. */
  quietMs?: number;
  /** Shorter initial quiet window when the page already has substantial content and zero mutations (ms). Default: 250. */
  initialStaticQuietMs?: number;
  /**
   * Optional target-readiness predicate. When it returns `true`, the observer
   * stops waiting on unrelated page mutations (ads, tickers, chat widgets) and
   * finishes after a brief `readySettleMs` micro-settle window.
   */
  isReady?: () => boolean;
  /** Micro-settle delay after `isReady()` first returns true (ms). Default: 120. */
  readySettleMs?: number;
  /** Minimum interval between throttled `isReady()` checks during mutation bursts (ms). Default: 60. */
  checkThrottleMs?: number;
}

export interface DomStabilityResult {
  settled: boolean;
  readyEarly?: boolean;
  mutations: number;
  waitedMs: number;
}

/**
 * Wait for a dynamically rendered SPA page to become ready before running field
 * discovery or extraction. Supports field-aware early exit via `isReady` (so
 * extraction starts as soon as target data points populate, even if ads or live
 * widgets keep mutating the DOM) while preserving a MutationObserver quiet-window
 * fallback capped by `maxWaitMs`.
 */
export function waitForDomStability(
  doc: Document = document,
  options: DomStabilityOptions = {}
): Promise<DomStabilityResult> {
  const maxWaitMs = Math.max(0, Math.min(10000, options.maxWaitMs ?? 3000));
  const quietMs = Math.max(50, Math.min(maxWaitMs || 450, options.quietMs ?? 450));
  const initialStaticQuietMs = Math.max(
    50,
    Math.min(quietMs, options.initialStaticQuietMs ?? 250)
  );
  const readySettleMs = Math.max(0, Math.min(maxWaitMs || 120, options.readySettleMs ?? 120));
  const checkThrottleMs = Math.max(20, options.checkThrottleMs ?? 60);
  const isReady = options.isReady;
  const started = Date.now();

  const target = doc.body || doc.documentElement;
  if (!target || maxWaitMs === 0 || typeof MutationObserver === 'undefined') {
    return Promise.resolve({ settled: true, readyEarly: false, mutations: 0, waitedMs: 0 });
  }

  const checkReadySafely = (): boolean => {
    if (!isReady) return false;
    try {
      return Boolean(isReady());
    } catch {
      return false;
    }
  };

  // Fast path: target data is already present in the DOM.
  if (checkReadySafely()) {
    if (readySettleMs === 0) {
      return Promise.resolve({ settled: true, readyEarly: true, mutations: 0, waitedMs: 0 });
    }
    return new Promise((resolve) => {
      setTimeout(() => {
        resolve({
          settled: true,
          readyEarly: true,
          mutations: 0,
          waitedMs: Date.now() - started
        });
      }, readySettleMs);
    });
  }

  const initialTextLen = (target.textContent || '').trim().length;
  const firstQuietWindow = initialTextLen >= 120 ? initialStaticQuietMs : quietMs;

  return new Promise((resolve) => {
    let settled = false;
    let readyTriggered = false;
    let mutations = 0;
    let quietTimer: ReturnType<typeof setTimeout> | undefined;
    let maxTimer: ReturnType<typeof setTimeout> | undefined;
    let readyTimer: ReturnType<typeof setTimeout> | undefined;
    let checkTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (isSettled: boolean, readyEarly = false) => {
      if (settled) return;
      settled = true;
      if (quietTimer) clearTimeout(quietTimer);
      if (maxTimer) clearTimeout(maxTimer);
      if (readyTimer) clearTimeout(readyTimer);
      if (checkTimer) clearTimeout(checkTimer);
      observer.disconnect();
      resolve({
        settled: isSettled,
        readyEarly,
        mutations,
        waitedMs: Date.now() - started
      });
    };

    const triggerEarlyReady = () => {
      if (settled || readyTriggered) return;
      readyTriggered = true;
      if (quietTimer) clearTimeout(quietTimer);
      if (checkTimer) clearTimeout(checkTimer);
      observer.disconnect();
      if (readySettleMs === 0) {
        finish(true, true);
        return;
      }
      readyTimer = setTimeout(() => finish(true, true), readySettleMs);
    };

    const scheduleQuiet = (delay: number) => {
      if (readyTriggered) return;
      if (quietTimer) clearTimeout(quietTimer);
      quietTimer = setTimeout(() => finish(true, false), delay);
    };

    const scheduleReadyCheck = () => {
      if (!isReady || settled || readyTriggered || checkTimer) return;
      checkTimer = setTimeout(() => {
        checkTimer = undefined;
        if (settled || readyTriggered) return;
        if (checkReadySafely()) triggerEarlyReady();
      }, checkThrottleMs);
    };

    const observer = new MutationObserver((records) => {
      if (settled || readyTriggered) return;
      // Ignore pure style/class toggles unless actual content nodes or text changed.
      const meaningful = records.some(
        (r) => r.type === 'childList' || r.type === 'characterData'
      );
      if (!meaningful) return;
      mutations += records.length;
      if (isReady) {
        scheduleReadyCheck();
      }
      scheduleQuiet(quietMs);
    });

    try {
      observer.observe(target, {
        childList: true,
        subtree: true,
        characterData: true
      });
    } catch {
      finish(true, false);
      return;
    }

    maxTimer = setTimeout(() => finish(false, false), maxWaitMs);
    scheduleQuiet(firstQuietWindow);
  });
}
