import { isContentPong, isPickerResultMessage } from '../shared/protocol';
import type {
  DashboardGetActiveTabResponse,
  DashboardGetDraftResponse,
  DashboardOpenTabResponse,
  DashboardPingTabResponse,
  DashboardSaveDraftResponse,
  DashboardStartPickerResponse,
  DashboardToBackgroundMessage
} from '../shared/protocol';
import type { SessionDraft, TargetTab } from '../shared/types';

const DASHBOARD_PATH = '/dashboard.html';
const DRAFT_KEY = 'local:sessionDraft';

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isSupportedPageUrl(url: string | undefined): url is string {
  if (!url) return false;
  return url.startsWith('http://') || url.startsWith('https://');
}

async function getActiveTab(): Promise<TargetTab | null> {
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  const tab = tabs.find((t) => typeof t.id === 'number' && isSupportedPageUrl(t.url));
  if (!tab || typeof tab.id !== 'number' || !tab.url) return null;
  return { id: tab.id, url: tab.url, title: tab.title || tab.url };
}

async function pingTab(tabId: number): Promise<DashboardPingTabResponse> {
  try {
    const response = await browser.tabs.sendMessage(tabId, { type: 'CONTENT_PING' });
    if (!isContentPong(response)) {
      return { ok: false, error: 'Unexpected response from content script' };
    }
    return {
      ok: true,
      value: { result: { pageUrl: response.pageUrl, pageTitle: response.pageTitle } }
    };
  } catch (error) {
    return { ok: false, error: `Could not reach content script: ${toErrorMessage(error)}` };
  }
}

async function startPicker(tabId: number): Promise<DashboardStartPickerResponse> {
  return await new Promise((resolve) => {
    let done = false;
    const timeout = setTimeout(() => {
      if (done) return;
      done = true;
      browser.runtime.onMessage.removeListener(listener);
      resolve({ ok: false, error: 'Picker timed out. Click an item on the page or press Esc, then try again.' });
    }, 120000);

    const listener = (message: unknown) => {
      if (!isPickerResultMessage(message) || done) return;
      done = true;
      clearTimeout(timeout);
      browser.runtime.onMessage.removeListener(listener);
      if (message.ok) resolve({ ok: true, value: { preview: message.preview } });
      else resolve({ ok: false, error: message.error });
    };

    browser.runtime.onMessage.addListener(listener);
    void browser.tabs.sendMessage(tabId, { type: 'CONTENT_START_PICKER' }).catch((error) => {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      browser.runtime.onMessage.removeListener(listener);
      resolve({ ok: false, error: `Could not start picker: ${toErrorMessage(error)}` });
    });
  });
}

async function saveDraft(draft: SessionDraft): Promise<DashboardSaveDraftResponse> {
  await storage.setItem(DRAFT_KEY, draft);
  return { ok: true, value: { saved: true } };
}

async function getDraft(): Promise<DashboardGetDraftResponse> {
  const draft = await storage.getItem<SessionDraft>(DRAFT_KEY);
  return { ok: true, value: { draft: draft ?? null } };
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
            return { ok: true, value: { tab: await getActiveTab() } };
          } catch (error) {
            return { ok: false, error: toErrorMessage(error) };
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
            return { ok: true, value: { tab: { id: tab.id, url: tab.url, title: tab.title || tab.url } } };
          } catch (error) {
            return { ok: false, error: toErrorMessage(error) };
          }
        })();

      case 'DASHBOARD_START_PICKER':
        return startPicker(message.tabId);

      case 'DASHBOARD_SAVE_DRAFT':
        return (async () => {
          try {
            return await saveDraft(message.draft);
          } catch (error) {
            return { ok: false, error: toErrorMessage(error) } as DashboardSaveDraftResponse;
          }
        })();

      case 'DASHBOARD_GET_DRAFT':
        return (async () => {
          try {
            return await getDraft();
          } catch (error) {
            return { ok: false, error: toErrorMessage(error) } as DashboardGetDraftResponse;
          }
        })();

      default:
        return undefined;
    }
  });
});
