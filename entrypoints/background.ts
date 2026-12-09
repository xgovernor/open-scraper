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
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: DashboardStartPickerResponse) => {
      if (done) return;
      done = true;
      if (timeout) clearTimeout(timeout);
      browser.runtime.onMessage.removeListener(listener);
      resolve(result);
    };

    timeout = setTimeout(() => {
      finish({ ok: false, error: 'Picker timed out. Click an item on the page or press Esc, then try again.' });
    }, 120000);

    const listener = (message: unknown) => {
      if (!isPickerResultMessage(message)) return;
      if (message.ok) finish({ ok: true, value: { preview: message.preview } });
      else finish({ ok: false, error: message.error });
    };

    browser.runtime.onMessage.addListener(listener);
    void browser.tabs.sendMessage(tabId, { type: 'CONTENT_START_PICKER' }).catch((error) => {
      finish({ ok: false, error: `Could not start picker: ${toErrorMessage(error)}` });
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

      case 'DASHBOARD_PREVIEW_SELECTION':
        return (async () => {
          try {
            return await browser.tabs.sendMessage(message.tabId, {
              type: 'CONTENT_PREVIEW_SELECTION',
              itemSelector: message.itemSelector,
              fields: message.fields
            });
          } catch (error) {
            return { ok: false, error: `Could not preview selection: ${toErrorMessage(error)}` };
          }
        })();

      case 'DASHBOARD_SAVE_DRAFT':
        return saveDraft(message.draft).catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardSaveDraftResponse));

      case 'DASHBOARD_GET_DRAFT':
        return getDraft().catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardGetDraftResponse));

      default:
        return undefined;
    }
  });
});
