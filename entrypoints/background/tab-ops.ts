import type {
  DashboardCheckIncognitoResponse,
  DashboardNavigateTabResponse,
  DashboardOpenTabResponse,
  DashboardPingTabResponse
} from '../../shared/protocol';
import { isContentPong } from '../../shared/protocol';
import { resolveLanguage, translateDirect } from '../../shared/i18n';
import { parsePermissionRequiredError } from '../../shared/permissions';
import { DEFAULT_EXTENSION_SETTINGS, type ExtensionSettings, type LanguageSetting, type TargetTab } from '../../shared/types';
import { setTabAssetBlocking } from './asset-blocking';
import { sendToTab } from './frames';

export const DASHBOARD_PATH = '/dashboard.html';
export const LANDING_PATH = '/landing.html';
export const SETTINGS_KEY = 'local:extensionSettings';

let cachedLanguage: LanguageSetting | null = null;
let lastClickedTabId: number | null = null;

export function setBgLanguage(lang: LanguageSetting): void {
  cachedLanguage = lang;
}

export function setLastClickedTabId(tabId: number | null): void {
  lastClickedTabId = tabId;
}

export function getLastClickedTabId(): number | null {
  return lastClickedTabId;
}

export async function bgT(key: string, params?: Record<string, string | number>): Promise<string> {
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

export function toErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string') {
    return (error as { message: string }).message;
  }
  return String(error);
}

export function isSupportedPageUrl(url: string | undefined): url is string {
  if (!url) return false;
  return url.startsWith('http://') || url.startsWith('https://');
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isStr(value: unknown): value is string {
  return typeof value === 'string';
}

export function isObj(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function isFieldDefLike(value: unknown): boolean {
  return isObj(value) && isStr(value.id) && isStr(value.name) && isStr(value.selector) && isStr(value.kind);
}

export function isFieldDefArray(value: unknown): value is unknown[] {
  return Array.isArray(value) && value.every(isFieldDefLike);
}

export function tabToTarget(tab: {
  id?: number;
  url?: string;
  title?: string;
  incognito?: boolean;
  windowId?: number;
}): TargetTab | null {
  if (typeof tab.id !== 'number' || !tab.url) return null;
  return {
    id: tab.id,
    url: tab.url,
    title: tab.title || tab.url,
    incognito: tab.incognito,
    windowId: tab.windowId
  };
}

export async function getActiveTab(): Promise<TargetTab | null> {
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

export async function waitForTabReady(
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

export async function pingTab(tabId: number, frameId?: number): Promise<DashboardPingTabResponse> {
  try {
    const response = await sendToTab(tabId, { type: 'CONTENT_PING' }, frameId);
    if (!isContentPong(response)) return { ok: false, error: await bgT('background.unexpectedPageResponse') };
    return { ok: true, value: { result: { pageUrl: response.pageUrl, pageTitle: response.pageTitle } } };
  } catch (error) {
    const raw = toErrorMessage(error);
    if (parsePermissionRequiredError(raw)) return { ok: false, error: raw };
    return { ok: false, error: await bgT('background.couldNotConnect', { error: raw }) };
  }
}

export async function focusTab(tabId: number): Promise<void> {
  try {
    const tab = await browser.tabs.update(tabId, { active: true });
    if (typeof tab?.windowId === 'number') {
      await browser.windows.update(tab.windowId, { focused: true });
    }
  } catch {
    // ignore focus errors
  }
}

export async function focusDashboardWindow(): Promise<void> {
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

export async function openOrFocusDashboard(): Promise<void> {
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

export async function checkIncognitoAccess(): Promise<DashboardCheckIncognitoResponse> {
  try {
    const allowed = await browser.extension.isAllowedIncognitoAccess();
    return { ok: true, value: { allowed } };
  } catch (error) {
    return { ok: false, error: toErrorMessage(error) };
  }
}

export async function openRegularTab(
  url: string,
  opts?: { active?: boolean; waitUntil?: 'domcontentloaded' | 'complete'; blockAssets?: boolean }
): Promise<DashboardOpenTabResponse> {
  if (!isSupportedPageUrl(url)) {
    return { ok: false, error: 'Only http/https URLs are supported.' };
  }
  const active = opts?.active ?? true;
  const waitUntil = opts?.waitUntil ?? 'domcontentloaded';
  if (opts?.blockAssets) {
    const tab = await browser.tabs.create({ url: 'about:blank', active });
    if (typeof tab.id !== 'number') return { ok: false, error: await bgT('background.missingTabId') };
    await setTabAssetBlocking(tab.id, true);
    await waitForTabReady(tab.id, 30000, waitUntil, () => browser.tabs.update(tab.id!, { url }));
    const updated = await browser.tabs.get(tab.id);
    const target = tabToTarget(updated);
    if (!target) return { ok: false, error: await bgT('background.missingTabId') };
    return { ok: true, value: { tab: target } };
  }
  const tab = await browser.tabs.create({ url, active });
  if (typeof tab.id === 'number') await waitForTabReady(tab.id, 30000, waitUntil);
  const updated = typeof tab.id === 'number' ? await browser.tabs.get(tab.id) : tab;
  const target = tabToTarget(updated);
  if (!target) return { ok: false, error: await bgT('background.missingTabId') };
  return { ok: true, value: { tab: target } };
}

export async function openSandboxTab(
  url: string,
  opts?: { waitUntil?: 'domcontentloaded' | 'complete'; blockAssets?: boolean }
): Promise<DashboardOpenTabResponse> {
  if (!isSupportedPageUrl(url)) {
    return { ok: false, error: 'Only http/https URLs are supported.' };
  }
  const allowed = await browser.extension.isAllowedIncognitoAccess();
  if (!allowed) {
    return { ok: false, error: await bgT('background.allowIncognito') };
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

export async function closeTabSafely(tabId: number): Promise<{ ok: true; value: { closed: true } }> {
  await setTabAssetBlocking(tabId, false).catch(() => {});
  await browser.tabs.remove(tabId).catch(() => {});
  return { ok: true, value: { closed: true } };
}

export async function navigateTab(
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
