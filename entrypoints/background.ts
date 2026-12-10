import { isContentPong, isPickerResultMessage } from '../shared/protocol';
import type {
  BackgroundToContentMessage,
  ContentPickerResultMessage,
  DashboardAssetBlockingResponse,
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
  DashboardPickDetailFieldResponse,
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
import {
  formatPermissionRequiredError,
  isPermissionError,
  parsePermissionRequiredError,
  toOriginPattern
} from '../shared/permissions';
import { sanitizeExtensionSettings } from '../shared/validate';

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

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
function isStr(value: unknown): value is string { return typeof value === 'string'; }
function isObj(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function isFieldDefLike(value: unknown): boolean {
  return isObj(value) && isStr(value.id) && isStr(value.name) && isStr(value.selector) && isStr(value.kind);
}
function isFieldDefArray(value: unknown): value is unknown[] { return Array.isArray(value) && value.every(isFieldDefLike); }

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

const activeTabAuthorizedIds = new Map<number, string>();
let lastClickedTabId: number | null = null;

async function injectContentScript(tabId: number): Promise<void> {
  try {
    await browser.scripting.executeScript({
      target: { tabId },
      files: ['/content-scripts/content.js']
    });
  } catch (err) {
    if (isPermissionError(err)) {
      const tab = await browser.tabs.get(tabId).catch(() => null);
      const origin = toOriginPattern(tab?.url);
      throw new Error(formatPermissionRequiredError(origin ?? 'site'));
    }
    throw err;
  }
}

async function sendToTab<T = unknown>(tabId: number, message: BackgroundToContentMessage): Promise<T> {
  try {
    return (await browser.tabs.sendMessage(tabId, message)) as T;
  } catch (err) {
    const msg = toErrorMessage(err);
    const missingReceiver = msg.includes('Receiving end does not exist') || msg.includes('Could not establish connection');
    if (!missingReceiver) throw err;

    await injectContentScript(tabId);
    return (await browser.tabs.sendMessage(tabId, message)) as T;
  }
}

async function getActiveTab(): Promise<TargetTab | null> {
  const allActive = await browser.tabs.query({ active: true });
  const dashboardUrl = browser.runtime.getURL(DASHBOARD_PATH);
  let candidates = allActive.filter(
    (t) => typeof t.id === 'number' && isSupportedPageUrl(t.url) && !t.url?.startsWith(dashboardUrl)
  );
  if (candidates.length === 0) {
    const allTabs = await browser.tabs.query({});
    candidates = allTabs
      .filter((t) => typeof t.id === 'number' && isSupportedPageUrl(t.url) && !t.url?.startsWith(dashboardUrl))
      .sort((a, b) => ((b as { lastAccessed?: number }).lastAccessed ?? 0) - ((a as { lastAccessed?: number }).lastAccessed ?? 0));
  }
  if (candidates.length === 0) return null;
  if (lastClickedTabId !== null) {
    const clicked = candidates.find((t) => t.id === lastClickedTabId);
    if (clicked) return tabToTarget(clicked);
  }
  try {
    const win = await browser.windows.getLastFocused({ windowTypes: ['normal'] });
    const inWin = candidates.find((t) => t.windowId === win.id);
    if (inWin) return tabToTarget(inWin);
  } catch {
    // ignore
  }
  return tabToTarget(candidates[0]);
}

const ASSET_BLOCK_RULE_BASE = 100000;
const HEAVY_ASSET_RESOURCE_TYPES = ['image', 'font', 'media', 'ping'] as const;
const blockedAssetTabIds = new Set<number>();

function assetBlockRuleId(tabId: number): number {
  return ASSET_BLOCK_RULE_BASE + (Math.abs(Math.floor(tabId)) % 500000);
}

async function setTabAssetBlocking(tabId: number, enabled: boolean): Promise<boolean> {
  const dnr = (browser as any).declarativeNetRequest;
  if (!dnr?.updateSessionRules) return false;
  const ruleId = assetBlockRuleId(tabId);
  try {
    if (enabled) {
      await dnr.updateSessionRules({
        removeRuleIds: [ruleId],
        addRules: [
          {
            id: ruleId,
            priority: 100,
            action: { type: 'block' },
            condition: {
              tabIds: [tabId],
              resourceTypes: [...HEAVY_ASSET_RESOURCE_TYPES]
            }
          }
        ]
      });
      blockedAssetTabIds.add(tabId);
      return true;
    }
    await dnr.updateSessionRules({ removeRuleIds: [ruleId] });
    blockedAssetTabIds.delete(tabId);
    return false;
  } catch {
    return false;
  }
}

async function clearAllAssetBlocking(): Promise<void> {
  const dnr = (browser as any).declarativeNetRequest;
  if (!dnr?.updateSessionRules) return;
  try {
    const ruleIds = new Set<number>();
    for (const tabId of blockedAssetTabIds) {
      ruleIds.add(assetBlockRuleId(tabId));
    }
    if (dnr.getSessionRules) {
      const existing = (await dnr.getSessionRules()) as Array<{ id: number }>;
      for (const rule of existing || []) {
        if (typeof rule.id === 'number' && rule.id >= ASSET_BLOCK_RULE_BASE) {
          ruleIds.add(rule.id);
        }
      }
    }
    if (ruleIds.size > 0) {
      await dnr.updateSessionRules({ removeRuleIds: Array.from(ruleIds) });
    }
    blockedAssetTabIds.clear();
  } catch {
    // ignore cleanup errors
  }
}

async function waitForTabReady(
  tabId: number,
  timeoutMs = 30000,
  waitUntil: 'domcontentloaded' | 'complete' = 'domcontentloaded',
  triggerAction?: () => Promise<unknown>
): Promise<void> {
  if (!triggerAction) {
    const tab = await browser.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error(`No tab with id: ${tabId}`);
    if (tab.status === 'complete') return;
  }

  const webNav = (browser as any).webNavigation;
  const listenDcl = waitUntil === 'domcontentloaded' && Boolean(webNav?.onDOMContentLoaded);

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timeout);
      browser.tabs.onUpdated.removeListener(updatedListener);
      browser.tabs.onRemoved.removeListener(removedListener);
      if (listenDcl) {
        webNav.onDOMContentLoaded.removeListener(dclListener);
      }
    };
    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else resolve();
    };
    const timeout = setTimeout(() => {
      done(new Error(`Timed out waiting for tab ${tabId} to finish loading`));
    }, timeoutMs);
    const updatedListener = (id: number, info: { status?: string }) => {
      if (id !== tabId || info.status !== 'complete') return;
      done();
    };
    const dclListener = (details: { tabId?: number; frameId?: number }) => {
      if (details.tabId !== tabId || details.frameId !== 0) return;
      done();
    };
    const removedListener = (id: number) => {
      if (id !== tabId) return;
      done(new Error(`No tab with id: ${tabId}`));
    };

    browser.tabs.onUpdated.addListener(updatedListener);
    browser.tabs.onRemoved.addListener(removedListener);
    if (listenDcl) {
      webNav.onDOMContentLoaded.addListener(dclListener);
    }

    if (triggerAction) {
      void triggerAction().catch((error) => {
        done(error instanceof Error ? error : new Error(toErrorMessage(error)));
      });
    }
  });
}

async function pingTab(tabId: number): Promise<DashboardPingTabResponse> {
  try {
    const response = await sendToTab(tabId, { type: 'CONTENT_PING' });
    if (!isContentPong(response)) return { ok: false, error: await bgT('background.unexpectedPageResponse') };
    return { ok: true, value: { result: { pageUrl: response.pageUrl, pageTitle: response.pageTitle } } };
  } catch (error) {
    const raw = toErrorMessage(error);
    if (parsePermissionRequiredError(raw)) return { ok: false, error: raw };
    return { ok: false, error: await bgT('background.couldNotConnect', { error: raw }) };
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
  mode: 'item' | 'next' | 'detail',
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
    const listener = (message: unknown, sender: any) => {
      if (sender?.id !== browser.runtime.id) return;
      if (sender?.tab?.id !== tabId) return;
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
        const raw = toErrorMessage(error);
        if (parsePermissionRequiredError(raw)) {
          finish({ ok: false, error: raw });
          return;
        }
        finish({ ok: false, error: await bgT('background.couldNotStartPicker', { error: raw }) });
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

async function startDetailFieldPicker(tabId: number): Promise<DashboardPickDetailFieldResponse> {
  const promptText = await bgT('picker.promptDetail');
  return runPicker(
    tabId,
    'detail',
    { type: 'CONTENT_PICK_DETAIL_FIELD', promptText },
    'background.detailPickerTimeout',
    (msg) => (msg.detailField ? { field: msg.detailField, sampleValue: msg.sampleValue ?? '' } : null)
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
  const merged = sanitizeExtensionSettings(saved);
  cachedLanguage = merged.language;
  return { ok: true, value: { settings: merged } };
}

async function saveSettings(settings: ExtensionSettings): Promise<DashboardSaveSettingsResponse> {
  const merged = sanitizeExtensionSettings(settings);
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
  const webNav = (browser as any).webNavigation;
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
  const dclListener = (details: { tabId?: number; frameId?: number }) => {
    if (details.tabId !== tabId || details.frameId !== 0) return;
    navigationObserved = true;
    navigationCompleted = true;
  };
  const removedListener = (id: number) => {
    if (id !== tabId) return;
    tabClosed = true;
  };
  browser.tabs.onUpdated.addListener(navListener);
  browser.tabs.onRemoved.addListener(removedListener);
  if (webNav?.onDOMContentLoaded) {
    webNav.onDOMContentLoaded.addListener(dclListener);
  }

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
    await new Promise((r) => setTimeout(r, 150));

    if (navigationObserved) {
      if (!navigationCompleted) await waitForTabReady(tabId, timeoutMs, 'domcontentloaded');
      const afterTab = await browser.tabs.get(tabId);
      return { ok: true, value: { changed: true, url: afterTab.url || before.url } };
    }

    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (tabClosed) throw new Error(`No tab with id: ${tabId}`);
      if (navigationObserved) {
        if (!navigationCompleted) await waitForTabReady(tabId, timeoutMs, 'domcontentloaded');
        const afterTab = await browser.tabs.get(tabId);
        return { ok: true, value: { changed: true, url: afterTab.url || before.url } };
      }
      try {
        const currentTab = await browser.tabs.get(tabId);
        if (currentTab.status === 'loading' || (currentTab.url && currentTab.url !== before.url)) {
          navigationObserved = true;
          await waitForTabReady(tabId, timeoutMs, 'domcontentloaded');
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
          await waitForTabReady(tabId, timeoutMs, 'domcontentloaded');
          const afterTab = await browser.tabs.get(tabId);
          return { ok: true, value: { changed: true, url: afterTab.url || before.url } };
        }
      }
      await new Promise((r) => setTimeout(r, 180));
    }

    return { ok: true, value: { changed: false, url: before.url } };
  } finally {
    browser.tabs.onUpdated.removeListener(navListener);
    browser.tabs.onRemoved.removeListener(removedListener);
    if (webNav?.onDOMContentLoaded) {
      webNav.onDOMContentLoaded.removeListener(dclListener);
    }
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

async function openSandboxTab(
  url: string,
  opts?: { waitUntil?: 'domcontentloaded' | 'complete'; blockAssets?: boolean }
): Promise<DashboardOpenTabResponse> {
  if (!isSupportedPageUrl(url)) {
    return { ok: false, error: 'Only http/https URLs are supported.' };
  }
  const allowed = await browser.extension.isAllowedIncognitoAccess();
  if (!allowed) {
    return {
      ok: false,
      error: await bgT('background.allowIncognito')
    };
  }
  const waitUntil = opts?.waitUntil ?? 'domcontentloaded';
  const win = await browser.windows.create({
    url: opts?.blockAssets ? 'about:blank' : url,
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
  if (opts?.blockAssets) {
    await setTabAssetBlocking(tab.id, true);
    await waitForTabReady(tab.id, 30000, waitUntil, () => browser.tabs.update(tab!.id!, { url }));
  } else {
    await waitForTabReady(tab.id, 30000, waitUntil);
  }
  const updated = await browser.tabs.get(tab.id);
  const target = tabToTarget(updated);
  if (!target) return { ok: false, error: await bgT('background.incognitoTabUnavailable') };
  return { ok: true, value: { tab: target } };
}

async function closeTabSafely(tabId: number): Promise<DashboardCloseTabResponse> {
  await setTabAssetBlocking(tabId, false).catch(() => {});
  await browser.tabs.remove(tabId).catch(() => {});
  return { ok: true, value: { closed: true } };
}

async function navigateTab(
  tabId: number,
  url: string,
  opts?: { active?: boolean; waitUntil?: 'domcontentloaded' | 'complete' }
): Promise<DashboardNavigateTabResponse> {
  if (!isSupportedPageUrl(url)) {
    return { ok: false, error: 'Only http/https URLs are supported.' };
  }
  const waitUntil = opts?.waitUntil ?? 'domcontentloaded';
  const updateProps: { url: string; active?: boolean } = { url };
  if (opts?.active !== undefined) updateProps.active = opts.active;
  await waitForTabReady(tabId, 30000, waitUntil, () => browser.tabs.update(tabId, updateProps));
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

  browser.action.onClicked.addListener((tab) => {
    if (typeof tab?.id === 'number' && isSupportedPageUrl(tab.url)) {
      const origin = toOriginPattern(tab.url);
      if (origin) {
        activeTabAuthorizedIds.set(tab.id, origin);
      }
      lastClickedTabId = tab.id;
      void injectContentScript(tab.id).catch(() => {});
    }
    void openOrFocusDashboard();
  });

  browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (!changeInfo.url) return;
    const recordedOrigin = activeTabAuthorizedIds.get(tabId);
    if (!recordedOrigin) return;
    const nextOrigin = toOriginPattern(changeInfo.url);
    if (nextOrigin !== recordedOrigin) {
      activeTabAuthorizedIds.delete(tabId);
    }
  });

  browser.tabs.onRemoved.addListener((tabId) => {
    activeTabAuthorizedIds.delete(tabId);
    if (lastClickedTabId === tabId) lastClickedTabId = null;
    void setTabAssetBlocking(tabId, false);
  });

  browser.runtime.onMessage.addListener((message: DashboardToBackgroundMessage, sender) => {
    if (sender.id !== browser.runtime.id) return;
    const senderUrl = sender.url || '';
    const isExtensionPage = senderUrl.startsWith(browser.runtime.getURL(''));
    // Dashboard/control commands must come from extension pages (dashboard/popup/landing), not web content scripts.
    if (!isExtensionPage) return;
    if (!message || typeof message !== 'object' || typeof (message as any).type !== 'string') return;

    switch (message.type) {
      case 'DASHBOARD_GET_ACTIVE_TAB':
        return (async (): Promise<DashboardGetActiveTabResponse> => {
          try { return { ok: true, value: { tab: await getActiveTab() } }; }
          catch (error) { return { ok: false, error: toErrorMessage(error) }; }
        })();
      case 'DASHBOARD_PING_TAB':
        if (!isFiniteNumber((message as any).tabId)) return { ok: false, error: 'Invalid tabId' };
        return pingTab((message as any).tabId);
      case 'DASHBOARD_OPEN_TAB':
        return (async (): Promise<DashboardOpenTabResponse> => {
          try {
            if (!isSupportedPageUrl(message.url)) {
              return { ok: false, error: 'Only http/https URLs are supported.' };
            }
            const active = message.active ?? true;
            const waitUntil = message.waitUntil ?? 'domcontentloaded';
            if (message.blockAssets) {
              const tab = await browser.tabs.create({ url: 'about:blank', active });
              if (typeof tab.id !== 'number') return { ok: false, error: await bgT('background.missingTabId') };
              await setTabAssetBlocking(tab.id, true);
              await waitForTabReady(tab.id, 30000, waitUntil, () => browser.tabs.update(tab.id!, { url: message.url }));
              const updated = await browser.tabs.get(tab.id);
              const target = tabToTarget(updated);
              if (!target) return { ok: false, error: await bgT('background.missingTabId') };
              return { ok: true, value: { tab: target } };
            }
            const tab = await browser.tabs.create({ url: message.url, active });
            if (typeof tab.id === 'number') await waitForTabReady(tab.id, 30000, waitUntil);
            const updated = typeof tab.id === 'number' ? await browser.tabs.get(tab.id) : tab;
            const target = tabToTarget(updated);
            if (!target) return { ok: false, error: await bgT('background.missingTabId') };
            return { ok: true, value: { tab: target } };
          } catch (error) { return { ok: false, error: toErrorMessage(error) }; }
        })();
      case 'DASHBOARD_NAVIGATE_TAB': {
        const m = message as any;
        if (!isFiniteNumber(m.tabId) || typeof m.url !== 'string') return { ok: false, error: 'Invalid payload' } as DashboardNavigateTabResponse;
        const waitUntil = m.waitUntil === 'complete' ? 'complete' : 'domcontentloaded';
        const active = typeof m.active === 'boolean' ? m.active : undefined;
        return navigateTab(m.tabId, m.url, { active, waitUntil }).catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardNavigateTabResponse));
      }
      case 'DASHBOARD_AUTO_INSPECT': {
        if (!isFiniteNumber((message as any).tabId)) return { ok: false, error: 'Invalid tabId' } as DashboardAutoInspectResponse;
        const maxRows = (message as any).maxRows;
        const highlight = (message as any).highlight;
        const detectNext = (message as any).detectNext;
        if (maxRows !== undefined && !isFiniteNumber(maxRows)) return { ok: false, error: 'Invalid maxRows' } as DashboardAutoInspectResponse;
        if (highlight !== undefined && typeof highlight !== 'boolean') return { ok: false, error: 'Invalid highlight' } as DashboardAutoInspectResponse;
        if (detectNext !== undefined && typeof detectNext !== 'boolean') return { ok: false, error: 'Invalid detectNext' } as DashboardAutoInspectResponse;
        return sendToTab<DashboardAutoInspectResponse>((message as any).tabId, {
          type: 'CONTENT_AUTO_INSPECT',
          maxRows,
          highlight,
          detectNext
        }).catch(async (error) => {
          const raw = toErrorMessage(error);
          if (parsePermissionRequiredError(raw)) return { ok: false, error: raw } as DashboardAutoInspectResponse;
          return { ok: false, error: await bgT('background.autoInspectFailed', { error: raw }) } as DashboardAutoInspectResponse;
        });
      }
      case 'DASHBOARD_HIGHLIGHT_SELECTOR':
        if (!isFiniteNumber((message as any).tabId) || !isStr((message as any).itemSelector)) return { ok: false, error: 'Invalid payload' } as DashboardHighlightResponse;
        return sendToTab<DashboardHighlightResponse>((message as any).tabId, { type: 'CONTENT_HIGHLIGHT_SELECTOR', itemSelector: (message as any).itemSelector })
          .catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardHighlightResponse));
      case 'DASHBOARD_START_PICKER':
        if (!isFiniteNumber((message as any).tabId)) return { ok: false, error: 'Invalid tabId' };
        return startItemPicker((message as any).tabId);
      case 'DASHBOARD_PICK_NEXT':
        if (!isFiniteNumber((message as any).tabId)) return { ok: false, error: 'Invalid tabId' };
        return startNextPicker((message as any).tabId);
      case 'DASHBOARD_PICK_DETAIL_FIELD':
        if (!isFiniteNumber((message as any).tabId)) return { ok: false, error: 'Invalid tabId' };
        return startDetailFieldPicker((message as any).tabId);
      case 'DASHBOARD_PREVIEW_SELECTION': {
        const m = message as any;
        if (!isFiniteNumber(m.tabId) || !isStr(m.itemSelector) || !isFieldDefArray(m.fields)) return { ok: false, error: 'Invalid payload' } as DashboardPreviewSelectionResponse;
        if (m.maxRows !== undefined && !isFiniteNumber(m.maxRows)) return { ok: false, error: 'Invalid maxRows' } as DashboardPreviewSelectionResponse;
        return sendToTab<DashboardPreviewSelectionResponse>(m.tabId, {
          type: 'CONTENT_PREVIEW_SELECTION',
          itemSelector: m.itemSelector,
          itemDna: m.itemDna,
          fields: m.fields,
          maxRows: m.maxRows
        }).catch(async (error) => {
          const raw = toErrorMessage(error);
          if (parsePermissionRequiredError(raw)) return { ok: false, error: raw } as DashboardPreviewSelectionResponse;
          return { ok: false, error: await bgT('background.previewFailed', { error: raw }) } as DashboardPreviewSelectionResponse;
        });
      }
      case 'DASHBOARD_EXTRACT_PAGE': {
        const m = message as any;
        if (!isFiniteNumber(m.tabId) || !isStr(m.itemSelector) || !isFieldDefArray(m.fields)) return { ok: false, error: 'Invalid payload' } as DashboardExtractPageResponse;
        return sendToTab<DashboardExtractPageResponse>(m.tabId, {
          type: 'CONTENT_EXTRACT_PAGE',
          itemSelector: m.itemSelector,
          itemDna: m.itemDna,
          fields: m.fields,
          waitForItems: typeof m.waitForItems === 'boolean' ? m.waitForItems : undefined,
          waitTimeoutMs: isFiniteNumber(m.waitTimeoutMs) ? m.waitTimeoutMs : undefined
        }).catch(async (error) => {
          const raw = toErrorMessage(error);
          if (parsePermissionRequiredError(raw)) return { ok: false, error: raw } as DashboardExtractPageResponse;
          return { ok: false, error: await bgT('background.extractFailed', { error: raw }) } as DashboardExtractPageResponse;
        });
      }
      case 'DASHBOARD_SUGGEST_DETAIL_FIELDS': {
        const m = message as any;
        if (!isFiniteNumber(m.tabId)) return { ok: false, error: 'Invalid tabId' };
        if (m.maxFields !== undefined && !isFiniteNumber(m.maxFields)) return { ok: false, error: 'Invalid maxFields' };
        if (m.waitForStability !== undefined && typeof m.waitForStability !== 'boolean') return { ok: false, error: 'Invalid waitForStability' };
        if (m.stabilityTimeoutMs !== undefined && !isFiniteNumber(m.stabilityTimeoutMs)) return { ok: false, error: 'Invalid stabilityTimeoutMs' };
        return sendToTab(m.tabId, {
          type: 'CONTENT_SUGGEST_DETAIL_FIELDS',
          maxFields: m.maxFields,
          waitForStability: m.waitForStability,
          stabilityTimeoutMs: m.stabilityTimeoutMs
        }).catch(async (error) => ({ ok: false, error: toErrorMessage(error) }));
      }
      case 'DASHBOARD_EXTRACT_DETAIL_PAGE': {
        const m = message as any;
        if (!isFiniteNumber(m.tabId) || !isFieldDefArray(m.fields)) return { ok: false, error: 'Invalid payload' };
        if (m.waitForStability !== undefined && typeof m.waitForStability !== 'boolean') return { ok: false, error: 'Invalid waitForStability' };
        if (m.stabilityTimeoutMs !== undefined && !isFiniteNumber(m.stabilityTimeoutMs)) return { ok: false, error: 'Invalid stabilityTimeoutMs' };
        return sendToTab(m.tabId, {
          type: 'CONTENT_EXTRACT_DETAIL_PAGE',
          fields: m.fields,
          waitForStability: m.waitForStability,
          stabilityTimeoutMs: m.stabilityTimeoutMs
        }).catch(async (error) => ({ ok: false, error: toErrorMessage(error) }));
      }
      case 'DASHBOARD_CLICK_NEXT': {
        const m = message as any;
        if (!isFiniteNumber(m.tabId) || !isStr(m.nextSelector) || !isStr(m.itemSelector) || !isFiniteNumber(m.timeoutMs)) {
          return { ok: false, error: 'Invalid payload' } as DashboardNextResponse;
        }
        return clickNextInTab(m.tabId, m.nextSelector, m.nextDna, m.itemSelector, m.itemDna, m.timeoutMs)
          .catch(async (error) => ({ ok: false, error: await bgT('background.clickNextFailed', { error: toErrorMessage(error) }) } as DashboardNextResponse));
      }
      case 'DASHBOARD_SCROLL_NEXT': {
        const m = message as any;
        if (!isFiniteNumber(m.tabId) || !isStr(m.itemSelector) || !isFiniteNumber(m.timeoutMs)) {
          return { ok: false, error: 'Invalid payload' } as DashboardNextResponse;
        }
        return sendToTab<DashboardNextResponse>(m.tabId, {
          type: 'CONTENT_SCROLL_NEXT',
          itemSelector: m.itemSelector,
          itemDna: m.itemDna,
          timeoutMs: m.timeoutMs
        }).catch(async (error) => ({ ok: false, error: await bgT('background.scrollFailed', { error: toErrorMessage(error) }) } as DashboardNextResponse));
      }
      case 'DASHBOARD_GET_NETWORK_LOG':
        if (!isFiniteNumber((message as any).tabId)) return { ok: false, error: 'Invalid tabId' };
        return sendToTab((message as any).tabId, { type: 'CONTENT_GET_NETWORK_LOG' })
          .catch((error) => ({ ok: false, error: toErrorMessage(error) }));
      case 'DASHBOARD_SAVE_DRAFT':
        if (!isObj((message as any).draft)) return { ok: false, error: 'Invalid draft' } as DashboardSaveDraftResponse;
        return saveDraft((message as any).draft).catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardSaveDraftResponse));
      case 'DASHBOARD_GET_DRAFT':
        return getDraft().catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardGetDraftResponse));
      case 'DASHBOARD_GET_SETTINGS':
        return getSettings().catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardGetSettingsResponse));
      case 'DASHBOARD_SAVE_SETTINGS':
        if (!isObj((message as any).settings)) return { ok: false, error: 'Invalid settings' } as DashboardSaveSettingsResponse;
        return saveSettings((message as any).settings).catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardSaveSettingsResponse));
      case 'DASHBOARD_CHECK_INCOGNITO':
        return checkIncognitoAccess();
      case 'DASHBOARD_OPEN_SANDBOX_TAB': {
        const m = message as any;
        if (!isStr(m.url)) return { ok: false, error: 'Invalid url' } as DashboardOpenTabResponse;
        return openSandboxTab(m.url, {
          waitUntil: m.waitUntil === 'complete' ? 'complete' : 'domcontentloaded',
          blockAssets: Boolean(m.blockAssets)
        }).catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardOpenTabResponse));
      }
      case 'DASHBOARD_CLOSE_TAB':
        if (!isFiniteNumber((message as any).tabId)) return { ok: false, error: 'Invalid tabId' };
        return closeTabSafely((message as any).tabId);
      case 'DASHBOARD_SET_ASSET_BLOCKING': {
        const m = message as any;
        if (!isFiniteNumber(m.tabId) || typeof m.enabled !== 'boolean') {
          return { ok: false, error: 'Invalid payload' } as DashboardAssetBlockingResponse;
        }
        return setTabAssetBlocking(m.tabId, m.enabled)
          .then((active): DashboardAssetBlockingResponse => ({ ok: true, value: { active } }))
          .catch((error): DashboardAssetBlockingResponse => ({ ok: false, error: toErrorMessage(error) }));
      }
      case 'DASHBOARD_CLEAR_ASSET_BLOCKING':
        return clearAllAssetBlocking()
          .then((): DashboardAssetBlockingResponse => ({ ok: true, value: { active: false } }))
          .catch((error): DashboardAssetBlockingResponse => ({ ok: false, error: toErrorMessage(error) }));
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
