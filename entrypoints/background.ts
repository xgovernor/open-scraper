import { isContentPong } from '../shared/protocol';
import type {
  DashboardGetActiveTabResponse,
  DashboardOpenTabResponse,
  DashboardPingTabResponse,
  DashboardToBackgroundMessage
} from '../shared/protocol';
import type { TargetTab } from '../shared/types';

const DASHBOARD_PATH = '/dashboard.html';

async function getActiveTab(): Promise<TargetTab | null> {
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  const tab = tabs.find((t) => typeof t.id === 'number' && !!t.url);
  if (!tab || typeof tab.id !== 'number' || !tab.url) return null;
  return {
    id: tab.id,
    url: tab.url,
    title: tab.title || tab.url
  };
}

async function pingTab(tabId: number): Promise<DashboardPingTabResponse> {
  try {
    const response = await browser.tabs.sendMessage(tabId, { type: 'CONTENT_PING' });
    if (!isContentPong(response)) {
      return { ok: false, error: 'Unexpected response from content script' };
    }
    return {
      ok: true,
      result: {
        ok: true,
        pageUrl: response.pageUrl,
        pageTitle: response.pageTitle
      }
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `Could not reach content script: ${message}` };
  }
}

async function openOrFocusDashboard(): Promise<void> {
  const dashboardUrl = browser.runtime.getURL(DASHBOARD_PATH);
  const existing = await browser.tabs.query({ url: dashboardUrl });
  const match = existing.find((t) => typeof t.id === 'number');
  if (match?.id) {
    await browser.tabs.update(match.id, { active: true });
    if (typeof match.windowId === 'number') {
      await browser.windows.update(match.windowId, { focused: true });
    }
    return;
  }
  await browser.tabs.create({ url: dashboardUrl });
}

export default defineBackground(() => {
  browser.action.onClicked.addListener(() => {
    void openOrFocusDashboard();
  });

  browser.runtime.onMessage.addListener((message: DashboardToBackgroundMessage) => {
    switch (message.type) {
      case 'DASHBOARD_GET_ACTIVE_TAB':
        return (async (): Promise<DashboardGetActiveTabResponse> => {
          try {
            return { ok: true, tab: await getActiveTab() };
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            return { ok: false, error: msg };
          }
        })();

      case 'DASHBOARD_PING_TAB':
        return pingTab(message.tabId);

      case 'DASHBOARD_OPEN_TAB':
        return (async (): Promise<DashboardOpenTabResponse> => {
          try {
            const tab = await browser.tabs.create({ url: message.url });
            if (typeof tab.id !== 'number' || !tab.url) {
              return { ok: false, error: 'Browser did not return a tab id' };
            }
            return { ok: true, tab: { id: tab.id, url: tab.url, title: tab.title || tab.url } };
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            return { ok: false, error: msg };
          }
        })();

      default:
        return undefined;
    }
  });
});
