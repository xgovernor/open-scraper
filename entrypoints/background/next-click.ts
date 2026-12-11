import type { DashboardNextResponse, Result } from '../../shared/protocol';
import type { ContainerDna, ElementDna } from '../../shared/types';
import { sendToTab } from './frames';
import { bgT, toErrorMessage, waitForTabReady } from './tab-ops';

type PageSnapshot = { count: number; first: string; url: string; blocked?: string };

async function getPageSnapshot(
  tabId: number,
  itemSelector: string,
  itemDna?: ContainerDna,
  frameId?: number
): Promise<PageSnapshot> {
  const res = await sendToTab<Result<PageSnapshot>>(
    tabId,
    {
      type: 'CONTENT_PAGE_SNAPSHOT',
      itemSelector,
      itemDna
    },
    frameId
  );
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

export async function clickNextInTab(
  tabId: number,
  nextSelector: string,
  nextDna: ElementDna | undefined,
  itemSelector: string,
  itemDna: ContainerDna | undefined,
  timeoutMs: number,
  frameId?: number
): Promise<DashboardNextResponse> {
  const beforeTab = await browser.tabs.get(tabId);
  const before = await getPageSnapshot(tabId, itemSelector, itemDna, frameId);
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
      const clickRes = await sendToTab<DashboardNextResponse>(
        tabId,
        {
          type: 'CONTENT_CLICK_NEXT',
          nextSelector,
          nextDna,
          itemSelector,
          itemDna,
          timeoutMs
        },
        frameId
      );
      if (!clickRes.ok) return clickRes;
      if (!clickRes.value.changed) return clickRes;
    } catch (error) {
      const msg = toErrorMessage(error);
      if (isTabGoneMessage(msg)) return { ok: false, error: msg };
      if (!isChannelClosedError(msg)) {
        return { ok: false, error: await bgT('background.clickNextFailed', { error: msg }) };
      }
      navigationObserved = true;
    }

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
        const snap = await getPageSnapshot(tabId, itemSelector, itemDna, frameId);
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
