import { isContentPong, isPickerResultMessage } from '../shared/protocol';
import type {
  BackgroundToContentMessage,
  ContentPickerResultMessage,
  DashboardAutoInspectResponse,
  DashboardCheckIncognitoResponse,
  DashboardCloseTabResponse,
  DashboardExtractPageResponse,
  DashboardGetActiveTabResponse,
  DashboardGetDraftResponse,
  DashboardGetSettingsResponse,
  DashboardHighlightResponse,
  DashboardNavigateTabResponse,
  DashboardNextResponse,
  DashboardOpenTabResponse,
  DashboardPickNextResponse,
  DashboardPingTabResponse,
  DashboardPreviewSelectionResponse,
  DashboardSaveDraftResponse,
  DashboardSaveSettingsResponse,
  DashboardStartPickerResponse,
  DashboardToBackgroundMessage,
  Result
} from '../shared/protocol';
import { DEFAULT_EXTENSION_SETTINGS, type ContainerDna, type ElementDna, type ExtensionSettings, type LanguageSetting, type SessionDraft, type TargetTab } from '../shared/types';
import { resolveLanguage, translateDirect } from '../shared/i18n';

const DASHBOARD_PATH = '/dashboard.html';
const LANDING_PATH = '/landing.html';
const DRAFT_KEY = 'local:sessionDraft';
const SETTINGS_KEY = 'local:extensionSettings';

let cachedLanguage: LanguageSetting | null = null;

async function bgT(key: string, params?: Record<string, string | number>): Promise<string> {
  if (cachedLanguage === null) {
    try {
      const saved = await storage.getItem<Partial<ExtensionSettings>>(SETTINGS_KEY);
      cachedLanguage = saved?.language ?? DEFAULT_EXTENSION_SETTINGS.language;
    } catch {
      cachedLanguage = DEFAULT_EXTENSION_SETTINGS.language;
    }
  }
  return translateDirect(resolveLanguage(cachedLanguage), key, params);
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string') {
    return (error as { message: string }).message;
  }
  return String(error);
}

function isSupportedPageUrl(url: string | undefined): url is string {
  if (!url) return false;
  return url.startsWith('http://') || url.startsWith('https://');
}

function tabToTarget(tab: { id?: number; url?: string; title?: string; incognito?: boolean; windowId?: number }): TargetTab | null {
  if (typeof tab.id !== 'number' || !tab.url) return null;
  return {
    id: tab.id,
    url: tab.url,
    title: tab.title || tab.url,
    incognito: tab.incognito,
    windowId: tab.windowId
  };
}

async function sendToTab<T = unknown>(tabId: number, message: BackgroundToContentMessage): Promise<T> {
  try {
    return (await browser.tabs.sendMessage(tabId, message)) as T;
  } catch (err) {
    const msg = toErrorMessage(err);
    const missingReceiver = msg.includes('Receiving end does not exist') || msg.includes('Could not establish connection');
    if (!missingReceiver) throw err;

    await browser.scripting.executeScript({
      target: { tabId },
      files: ['/content-scripts/content.js']
    });
    return (await browser.tabs.sendMessage(tabId, message)) as T;
  }
}

async function getActiveTab(): Promise<TargetTab | null> {
  const all = await browser.tabs.query({ active: true });
  const dashboardUrl = browser.runtime.getURL(DASHBOARD_PATH);
  const candidates = all.filter((t) => typeof t.id === 'number' && isSupportedPageUrl(t.url) && !t.url?.startsWith(dashboardUrl));
  if (candidates.length === 0) return null;
  try {
    const win = await browser.windows.getLastFocused({ windowTypes: ['normal'] });
    const inWin = candidates.find((t) => t.windowId === win.id);
    if (inWin) return tabToTarget(inWin);
  } catch {
    // ignore
  }
  return tabToTarget(candidates[0]);
}

async function waitForTabComplete(tabId: number, timeoutMs = 30000): Promise<void> {
  const tab = await browser.tabs.get(tabId).catch(() => null);
  if (!tab) throw new Error(`No tab with id: ${tabId}`);
  if (tab.status === 'complete') return;
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout);
      browser.tabs.onUpdated.removeListener(listener);
      browser.tabs.onRemoved.removeListener(removedListener);
    };
    const timeout = setTimeout(() => {
      cleanup();
      resolve();
    }, timeoutMs);
    const listener = (id: number, info: { status?: string }) => {
      if (id !== tabId || info.status !== 'complete') return;
      cleanup();
      resolve();
    };
    const removedListener = (id: number) => {
      if (id !== tabId) return;
      cleanup();
      reject(new Error(`No tab with id: ${tabId}`));
    };
    browser.tabs.onUpdated.addListener(listener);
    browser.tabs.onRemoved.addListener(removedListener);
  });
}

async function pingTab(tabId: number): Promise<DashboardPingTabResponse> {
  try {
    const response = await sendToTab(tabId, { type: 'CONTENT_PING' });
    if (!isContentPong(response)) return { ok: false, error: await bgT('background.unexpectedPageResponse') };
    return { ok: true, value: { result: { pageUrl: response.pageUrl, pageTitle: response.pageTitle } } };
  } catch (error) {
    return { ok: false, error: await bgT('background.couldNotConnect', { error: toErrorMessage(error) }) };
  }
}

async function focusTab(tabId: number): Promise<void> {
  try {
    const tab = await browser.tabs.update(tabId, { active: true });
    if (typeof tab?.windowId === 'number') {
      await browser.windows.update(tab.windowId, { focused: true });
    }
  } catch {
    // ignore focus errors
  }
}

async function focusDashboardWindow(): Promise<void> {
  try {
    const dashboardUrl = browser.runtime.getURL(DASHBOARD_PATH);
    const existing = await browser.tabs.query({ url: dashboardUrl });
    const match = existing.find((t) => typeof t.id === 'number' && typeof t.windowId === 'number');
    if (match?.id && typeof match.windowId === 'number') {
      await browser.windows.update(match.windowId, { focused: true });
      await browser.tabs.update(match.id, { active: true });
    }
  } catch {
    // ignore focus errors
  }
}

async function runPicker<T>(
  tabId: number,
  mode: 'item' | 'next',
  contentMessage: BackgroundToContentMessage,
  timeoutErrorKey: string,
  mapSuccess: (message: Extract<ContentPickerResultMessage, { ok: true }>) => T | null
): Promise<Result<T>> {
  return await new Promise((resolve) => {
    let done = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: Result<T>) => {
      if (done) return;
      done = true;
      if (timeout) clearTimeout(timeout);
      browser.runtime.onMessage.removeListener(listener);
      void focusDashboardWindow();
      resolve(result);
    };
    timeout = setTimeout(() => {
      void bgT(timeoutErrorKey).then((error) => finish({ ok: false, error }));
    }, 120000);
    const listener = (message: unknown) => {
      if (!isPickerResultMessage(message)) return;
      if (message.mode && message.mode !== mode) return;
      if (!message.ok) {
        finish({ ok: false, error: message.error });
        return;
      }
      const mapped = mapSuccess(message);
      if (mapped !== null) finish({ ok: true, value: mapped });
    };
    browser.runtime.onMessage.addListener(listener);
    void sendToTab(tabId, contentMessage)
      .then(() => focusTab(tabId))
      .catch(async (error) => {
        finish({ ok: false, error: await bgT('background.couldNotStartPicker', { error: toErrorMessage(error) }) });
      });
  });
}

async function startItemPicker(tabId: number): Promise<DashboardStartPickerResponse> {
  const promptText = await bgT('picker.promptItem');
  return runPicker(
    tabId,
    'item',
    { type: 'CONTENT_START_PICKER', promptText },
    'background.itemPickerTimeout',
    (msg) => (msg.preview ? { preview: msg.preview } : null)
  );
}

async function startNextPicker(tabId: number): Promise<DashboardPickNextResponse> {
  const promptText = await bgT('picker.promptNext');
  return runPicker(
    tabId,
    'next',
    { type: 'CONTENT_PICK_NEXT', promptText },
    'background.nextPickerTimeout',
    (msg) => (msg.nextSelector ? { nextSelector: msg.nextSelector, nextDna: msg.nextDna } : null)
  );
}

async function saveDraft(draft: SessionDraft): Promise<DashboardSaveDraftResponse> {
  await storage.setItem(DRAFT_KEY, draft);
  return { ok: true, value: { saved: true } };
}

async function getDraft(): Promise<DashboardGetDraftResponse> {
  const draft = await storage.getItem<SessionDraft>(DRAFT_KEY);
  return { ok: true, value: { draft: draft ?? null } };
}

async function getSettings(): Promise<DashboardGetSettingsResponse> {
  const saved = await storage.getItem<Partial<ExtensionSettings>>(SETTINGS_KEY);
  const merged = { ...DEFAULT_EXTENSION_SETTINGS, ...(saved ?? {}) };
  cachedLanguage = merged.language;
  return { ok: true, value: { settings: merged } };
}

async function saveSettings(settings: ExtensionSettings): Promise<DashboardSaveSettingsResponse> {
  const merged = { ...DEFAULT_EXTENSION_SETTINGS, ...settings };
  cachedLanguage = merged.language;
  await storage.setItem(SETTINGS_KEY, merged);
  return { ok: true, value: { saved: true } };
}

async function openOrFocusDashboard(): Promise<void> {
  const dashboardUrl = browser.runtime.getURL(DASHBOARD_PATH);
  const existing = await browser.tabs.query({ url: dashboardUrl });
  const match = existing.find((t) => typeof t.id === 'number' && typeof t.windowId === 'number');
  if (match?.id && typeof match.windowId === 'number') {
    await browser.windows.update(match.windowId, { focused: true });
    await browser.tabs.update(match.id, { active: true });
    void browser.runtime.sendMessage({ type: 'DASHBOARD_REFRESH_REQUEST' }).catch(() => {});
    return;
  }
  await browser.windows.create({
    url: dashboardUrl,
    type: 'popup',
    width: 1320,
    height: 760,
    focused: true
  });
}

type PageSnapshot = { count: number; first: string; url: string; blocked?: string };

async function getPageSnapshot(tabId: number, itemSelector: string, itemDna?: ContainerDna): Promise<PageSnapshot> {
  const res = await sendToTab<Result<PageSnapshot>>(tabId, {
    type: 'CONTENT_PAGE_SNAPSHOT',
    itemSelector,
    itemDna
  });
  if (!res.ok) throw new Error(res.error);
  return res.value;
}

function isChannelClosedError(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (
    lower.includes('back/forward cache') ||
    lower.includes('message channel is closed') ||
    lower.includes('message port closed') ||
    lower.includes('receiving end does not exist')
  );
}

function isTabGoneMessage(msg: string): boolean {
  const lower = msg.toLowerCase();
  return lower.includes('no tab with id') || (lower.includes('tab') && lower.includes('not found'));
}

async function clickNextInTab(
  tabId: number,
  nextSelector: string,
  nextDna: ElementDna | undefined,
  itemSelector: string,
  itemDna: ContainerDna | undefined,
  timeoutMs: number
): Promise<DashboardNextResponse> {
  const beforeTab = await browser.tabs.get(tabId);
  const before = await getPageSnapshot(tabId, itemSelector, itemDna);
  if (before.blocked) {
    return { ok: true, value: { changed: false, blocked: before.blocked, url: before.url } };
  }

  let navigationObserved = false;
  let navigationCompleted = false;

  let tabClosed = false;
  const navListener = (id: number, info: { status?: string; url?: string }) => {
    if (id !== tabId) return;
    if (info.status === 'loading' || (info.url && info.url !== beforeTab.url)) {
      navigationObserved = true;
      navigationCompleted = false;
    }
    if (info.status === 'complete' && navigationObserved) {
      navigationCompleted = true;
    }
  };
  const removedListener = (id: number) => {
    if (id !== tabId) return;
    tabClosed = true;
  };
  browser.tabs.onUpdated.addListener(navListener);
  browser.tabs.onRemoved.addListener(removedListener);

  try {
    try {
      const clickRes = await sendToTab<DashboardNextResponse>(tabId, {
        type: 'CONTENT_CLICK_NEXT',
        nextSelector,
        nextDna,
        itemSelector,
        itemDna,
        timeoutMs
      });
      if (!clickRes.ok) return clickRes;
      if (!clickRes.value.changed) return clickRes;
    } catch (error) {
      const msg = toErrorMessage(error);
      if (isTabGoneMessage(msg)) {
        return { ok: false, error: msg };
      }
      if (!isChannelClosedError(msg)) {
        return { ok: false, error: await bgT('background.clickNextFailed', { error: msg }) };
      }
      navigationObserved = true;
    }

    // Give browser a moment to begin navigation if click triggered an <a href> or form submit
    await new Promise((r) => setTimeout(r, 200));

    if (navigationObserved) {
      if (!navigationCompleted) await waitForTabComplete(tabId, timeoutMs);
      const afterTab = await browser.tabs.get(tabId);
      return { ok: true, value: { changed: true, url: afterTab.url || before.url } };
    }

    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (tabClosed) throw new Error(`No tab with id: ${tabId}`);
      if (navigationObserved) {
        if (!navigationCompleted) await waitForTabComplete(tabId, timeoutMs);
        const afterTab = await browser.tabs.get(tabId);
        return { ok: true, value: { changed: true, url: afterTab.url || before.url } };
      }
      try {
        const currentTab = await browser.tabs.get(tabId);
        if (currentTab.status === 'loading' || (currentTab.url && currentTab.url !== before.url)) {
          navigationObserved = true;
          await waitForTabComplete(tabId, timeoutMs);
          const afterTab = await browser.tabs.get(tabId);
          return { ok: true, value: { changed: true, url: afterTab.url || before.url } };
        }
        const snap = await getPageSnapshot(tabId, itemSelector, itemDna);
        if (snap.blocked) {
          return { ok: true, value: { changed: false, blocked: snap.blocked, url: snap.url } };
        }
        if (snap.count !== before.count || (snap.first && snap.first !== before.first) || snap.url !== before.url) {
          return { ok: true, value: { changed: true, url: snap.url } };
        }
      } catch (error) {
        const msg = toErrorMessage(error);
        if (tabClosed || isTabGoneMessage(msg)) throw new Error(`No tab with id: ${tabId}`);
        if (navigationObserved || isChannelClosedError(msg)) {
          await waitForTabComplete(tabId, timeoutMs);
          const afterTab = await browser.tabs.get(tabId);
          return { ok: true, value: { changed: true, url: afterTab.url || before.url } };
        }
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    return { ok: true, value: { changed: false, url: before.url } };
  } finally {
    browser.tabs.onUpdated.removeListener(navListener);
    browser.tabs.onRemoved.removeListener(removedListener);
  }
}

async function checkIncognitoAccess(): Promise<DashboardCheckIncognitoResponse> {
  try {
    const allowed = await browser.extension.isAllowedIncognitoAccess();
    return { ok: true, value: { allowed } };
  } catch (error) {
    return { ok: false, error: toErrorMessage(error) };
  }
}

async function openSandboxTab(url: string): Promise<DashboardOpenTabResponse> {
  const allowed = await browser.extension.isAllowedIncognitoAccess();
  if (!allowed) {
    return {
      ok: false,
      error: await bgT('background.allowIncognito')
    };
  }
  const win = await browser.windows.create({
    url,
    incognito: true,
    focused: false
  });
  let tab = win?.tabs?.[0];
  if (!tab && typeof win?.id === 'number') {
    const tabs = await browser.tabs.query({ windowId: win.id });
    tab = tabs[0];
  }
  if (!tab || typeof tab.id !== 'number') {
    return { ok: false, error: await bgT('background.couldNotOpenIncognito') };
  }
  await waitForTabComplete(tab.id);
  const updated = await browser.tabs.get(tab.id);
  const target = tabToTarget(updated);
  if (!target) return { ok: false, error: await bgT('background.incognitoTabUnavailable') };
  return { ok: true, value: { tab: target } };
}

async function closeTabSafely(tabId: number): Promise<DashboardCloseTabResponse> {
  await browser.tabs.remove(tabId).catch(() => {});
  return { ok: true, value: { closed: true } };
}

async function navigateTab(tabId: number, url: string): Promise<DashboardNavigateTabResponse> {
  await browser.tabs.update(tabId, { url, active: true });
  await waitForTabComplete(tabId);
  const tab = await browser.tabs.get(tabId);
  const target = tabToTarget(tab);
  if (!target) return { ok: false, error: await bgT('background.targetTabUnavailable') };
  return { ok: true, value: { tab: target } };
}

export default defineBackground(() => {
  browser.runtime.onInstalled.addListener((details) => {
    if (details.reason !== 'install') return;
    void browser.tabs.create({ url: browser.runtime.getURL(LANDING_PATH) });
  });

  browser.action.onClicked.addListener(() => {
    void openOrFocusDashboard();
  });

  browser.runtime.onMessage.addListener((message: DashboardToBackgroundMessage) => {
    switch (message.type) {
      case 'DASHBOARD_GET_ACTIVE_TAB':
        return (async (): Promise<DashboardGetActiveTabResponse> => {
          try { return { ok: true, value: { tab: await getActiveTab() } }; }
          catch (error) { return { ok: false, error: toErrorMessage(error) }; }
        })();
      case 'DASHBOARD_PING_TAB':
        return pingTab(message.tabId);
      case 'DASHBOARD_OPEN_TAB':
        return (async (): Promise<DashboardOpenTabResponse> => {
          try {
            const tab = await browser.tabs.create({ url: message.url });
            if (typeof tab.id === 'number') await waitForTabComplete(tab.id);
            const updated = typeof tab.id === 'number' ? await browser.tabs.get(tab.id) : tab;
            const target = tabToTarget(updated);
            if (!target) return { ok: false, error: await bgT('background.missingTabId') };
            return { ok: true, value: { tab: target } };
          } catch (error) { return { ok: false, error: toErrorMessage(error) }; }
        })();
      case 'DASHBOARD_NAVIGATE_TAB':
        return navigateTab(message.tabId, message.url).catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardNavigateTabResponse));
      case 'DASHBOARD_AUTO_INSPECT':
        return sendToTab<DashboardAutoInspectResponse>(message.tabId, {
          type: 'CONTENT_AUTO_INSPECT',
          maxRows: message.maxRows,
          highlight: message.highlight,
          detectNext: message.detectNext
        }).catch(async (error) => ({ ok: false, error: await bgT('background.autoInspectFailed', { error: toErrorMessage(error) }) } as DashboardAutoInspectResponse));
      case 'DASHBOARD_HIGHLIGHT_SELECTOR':
        return sendToTab<DashboardHighlightResponse>(message.tabId, { type: 'CONTENT_HIGHLIGHT_SELECTOR', itemSelector: message.itemSelector })
          .catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardHighlightResponse));
      case 'DASHBOARD_START_PICKER':
        return startItemPicker(message.tabId);
      case 'DASHBOARD_PICK_NEXT':
        return startNextPicker(message.tabId);
      case 'DASHBOARD_PREVIEW_SELECTION':
        return sendToTab<DashboardPreviewSelectionResponse>(message.tabId, {
          type: 'CONTENT_PREVIEW_SELECTION',
          itemSelector: message.itemSelector,
          itemDna: message.itemDna,
          fields: message.fields,
          maxRows: message.maxRows
        }).catch(async (error) => ({ ok: false, error: await bgT('background.previewFailed', { error: toErrorMessage(error) }) } as DashboardPreviewSelectionResponse));
      case 'DASHBOARD_EXTRACT_PAGE':
        return sendToTab<DashboardExtractPageResponse>(message.tabId, {
          type: 'CONTENT_EXTRACT_PAGE',
          itemSelector: message.itemSelector,
          itemDna: message.itemDna,
          fields: message.fields
        }).catch(async (error) => ({ ok: false, error: await bgT('background.extractFailed', { error: toErrorMessage(error) }) } as DashboardExtractPageResponse));
      case 'DASHBOARD_SUGGEST_DETAIL_FIELDS':
        return sendToTab(message.tabId, {
          type: 'CONTENT_SUGGEST_DETAIL_FIELDS',
          maxFields: message.maxFields
        }).catch(async (error) => ({ ok: false, error: toErrorMessage(error) }));
      case 'DASHBOARD_EXTRACT_DETAIL_PAGE':
        return sendToTab(message.tabId, {
          type: 'CONTENT_EXTRACT_DETAIL_PAGE',
          fields: message.fields
        }).catch(async (error) => ({ ok: false, error: toErrorMessage(error) }));
      case 'DASHBOARD_CLICK_NEXT':
        return clickNextInTab(message.tabId, message.nextSelector, message.nextDna, message.itemSelector, message.itemDna, message.timeoutMs)
          .catch(async (error) => ({ ok: false, error: await bgT('background.clickNextFailed', { error: toErrorMessage(error) }) } as DashboardNextResponse));
      case 'DASHBOARD_SCROLL_NEXT':
        return sendToTab<DashboardNextResponse>(message.tabId, {
          type: 'CONTENT_SCROLL_NEXT',
          itemSelector: message.itemSelector,
          itemDna: message.itemDna,
          timeoutMs: message.timeoutMs
        }).catch(async (error) => ({ ok: false, error: await bgT('background.scrollFailed', { error: toErrorMessage(error) }) } as DashboardNextResponse));
      case 'DASHBOARD_SAVE_DRAFT':
        return saveDraft(message.draft).catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardSaveDraftResponse));
      case 'DASHBOARD_GET_DRAFT':
        return getDraft().catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardGetDraftResponse));
      case 'DASHBOARD_GET_SETTINGS':
        return getSettings().catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardGetSettingsResponse));
      case 'DASHBOARD_SAVE_SETTINGS':
        return saveSettings(message.settings).catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardSaveSettingsResponse));
      case 'DASHBOARD_CHECK_INCOGNITO':
        return checkIncognitoAccess();
      case 'DASHBOARD_OPEN_SANDBOX_TAB':
        return openSandboxTab(message.url).catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardOpenTabResponse));
      case 'DASHBOARD_CLOSE_TAB':
        return closeTabSafely(message.tabId);
      case 'DASHBOARD_OPEN_EXTENSION_SETTINGS':
        return browser.tabs
          .create({ url: `chrome://extensions/?id=${browser.runtime.id}` })
          .then(() => ({ ok: true }))
          .catch((error) => ({ ok: false, error: toErrorMessage(error) }));
      default:
        return undefined;
    }
  });
});
