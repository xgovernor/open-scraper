import type { ExtensionSettings, ScrapeLogEntry } from '../../../shared/types';
import { addLogEntries } from '../../../storage/db';

export interface EngineLogger {
  logScrapeEvent: (
    sessionId: string,
    level: ScrapeLogEntry['level'],
    event: string,
    message: string,
    data?: unknown
  ) => Promise<void>;
  captureNetworkLog: (sessionId: string, tabId: number, label: string) => Promise<void>;
}

export function createEngineLogger(getExtensionSettings: () => ExtensionSettings): EngineLogger {
  const logScrapeEvent: EngineLogger['logScrapeEvent'] = async (sessionId, level, event, message, data) => {
    if (!getExtensionSettings().detailedLogging) return;
    const entry: ScrapeLogEntry = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
      sessionId,
      ts: new Date().toISOString(),
      level,
      event,
      message,
      data
    };
    try {
      await addLogEntries([entry]);
    } catch {
      // Logging must never break scraping.
    }
  };

  const captureNetworkLog: EngineLogger['captureNetworkLog'] = async (sessionId, tabId, label) => {
    if (!getExtensionSettings().detailedLogging) return;
    try {
      const res = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_GET_NETWORK_LOG',
        tabId
      })) as any;
      if (res?.ok) {
        await logScrapeEvent(sessionId, 'info', 'network.snapshot', label, {
          url: res.value?.url,
          title: res.value?.title,
          count: Array.isArray(res.value?.entries) ? res.value.entries.length : 0,
          entries: res.value?.entries ?? []
        });
      } else {
        await logScrapeEvent(sessionId, 'warn', 'network.snapshot_failed', label, {
          error: res?.error || 'unknown'
        });
      }
    } catch (err) {
      await logScrapeEvent(sessionId, 'warn', 'network.snapshot_failed', label, {
        error: err instanceof Error ? err.message : String(err)
      });
    }
  };

  return { logScrapeEvent, captureNetworkLog };
}
