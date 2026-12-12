import type {
  DashboardAssetBlockingResponse,
  DashboardAutoInspectResponse,
  DashboardClearCapturedApisResponse,
  DashboardClearDraftResponse,
  DashboardExtractPageResponse,
  DashboardFetchBinaryResponse,
  DashboardGetActiveTabResponse,
  DashboardGetCapturedApisResponse,
  DashboardGetDraftResponse,
  DashboardGetSettingsResponse,
  DashboardHighlightResponse,
  DashboardListFramesResponse,
  DashboardNavigateTabResponse,
  DashboardNextResponse,
  DashboardOpenExtensionSettingsResponse,
  DashboardOpenTabResponse,
  DashboardPreviewSelectionResponse,
  DashboardReplayApiFetchResponse,
  DashboardRunPreActionsResponse,
  DashboardSaveDraftResponse,
  DashboardSaveSettingsResponse,
  DashboardSetApiCaptureResponse,
  DashboardToBackgroundMessage,
  DashboardVirtualScrollStepResponse
} from '../shared/protocol';
import { parsePermissionRequiredError, toOriginPattern } from '../shared/permissions';
import type { ExtensionSettings, SessionDraft } from '../shared/types';
import { isSafeHttpUrl, sanitizeExtensionSettings } from '../shared/validate';
import { clearAllAssetBlocking, setTabAssetBlocking } from './background/asset-blocking';
import { injectContentScript, listTabFrames, sendToTab } from './background/frames';
import {
  cleanupTabApiCapture,
  clearCapturedApisForTab,
  getCapturedApisForTab,
  initNetworkCaptureListener,
  replayApiFetchInTab,
  setTabApiCapture
} from './background/network-capture';
import { clickNextInTab } from './background/next-click';
import {
  startActionPicker,
  startDetailFieldPicker,
  startItemPicker,
  startListColumnPicker,
  startNextPicker
} from './background/picker-bridge';
import {
  LANDING_PATH,
  SETTINGS_KEY,
  bgT,
  checkIncognitoAccess,
  closeTabSafely,
  getActiveTab,
  getLastClickedTabId,
  isFieldDefArray,
  isFiniteNumber,
  isObj,
  isStr,
  isSupportedPageUrl,
  navigateTab,
  openOrFocusDashboard,
  openRegularTab,
  openSandboxTab,
  pingTab,
  setBgLanguage,
  setLastClickedTabId,
  toErrorMessage
} from './background/tab-ops';

const DRAFT_KEY = 'local:sessionDraft';
const activeTabAuthorizedIds = new Map<number, string>();

async function saveDraft(draft: SessionDraft): Promise<DashboardSaveDraftResponse> {
  await storage.setItem(DRAFT_KEY, draft);
  return { ok: true, value: { saved: true } };
}

async function getDraft(): Promise<DashboardGetDraftResponse> {
  const draft = await storage.getItem<SessionDraft>(DRAFT_KEY);
  return { ok: true, value: { draft: draft ?? null } };
}

async function clearDraft(): Promise<DashboardClearDraftResponse> {
  await storage.removeItem(DRAFT_KEY);
  return { ok: true, value: { cleared: true } };
}

async function getSettings(): Promise<DashboardGetSettingsResponse> {
  const saved = await storage.getItem<Partial<ExtensionSettings>>(SETTINGS_KEY);
  const merged = sanitizeExtensionSettings(saved);
  setBgLanguage(merged.language);
  return { ok: true, value: { settings: merged } };
}

async function saveSettings(settings: ExtensionSettings): Promise<DashboardSaveSettingsResponse> {
  const merged = sanitizeExtensionSettings(settings);
  setBgLanguage(merged.language);
  await storage.setItem(SETTINGS_KEY, merged);
  return { ok: true, value: { saved: true } };
}

const MAX_BINARY_FETCH_BYTES = 25 * 1024 * 1024;

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function fetchBinaryInBackground(url: string): Promise<DashboardFetchBinaryResponse> {
  if (!isSafeHttpUrl(url)) {
    return { ok: false, error: 'Unsupported URL protocol' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(url, { signal: controller.signal, credentials: 'omit' });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_BINARY_FETCH_BYTES) {
      return { ok: false, error: 'File exceeds 25 MB limit' };
    }
    const bytes = new Uint8Array(buf);
    return {
      ok: true,
      value: {
        base64: uint8ToBase64(bytes),
        contentType: res.headers.get('content-type') || 'application/octet-stream',
        size: bytes.byteLength
      }
    };
  } catch (error) {
    return { ok: false, error: toErrorMessage(error) };
  } finally {
    clearTimeout(timer);
  }
}

export default defineBackground(() => {
  initNetworkCaptureListener();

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
      setLastClickedTabId(tab.id);
      void injectContentScript(tab.id).catch(() => {});
    }
    void openOrFocusDashboard();
  });

  browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (!changeInfo.url) return;
    const recordedOrigin = activeTabAuthorizedIds.get(tabId);
    if (!recordedOrigin) return;
    if (toOriginPattern(changeInfo.url) !== recordedOrigin) {
      activeTabAuthorizedIds.delete(tabId);
    }
  });

  browser.tabs.onRemoved.addListener((tabId) => {
    activeTabAuthorizedIds.delete(tabId);
    cleanupTabApiCapture(tabId);
    if (getLastClickedTabId() === tabId) setLastClickedTabId(null);
    void setTabAssetBlocking(tabId, false);
  });

  browser.runtime.onMessage.addListener((message: DashboardToBackgroundMessage, sender) => {
    if (sender.id !== browser.runtime.id) return;
    const senderUrl = sender.url || '';
    // Dashboard/control commands must come from extension pages (dashboard/popup/landing), not web content scripts.
    if (!senderUrl.startsWith(browser.runtime.getURL(''))) return;
    if (!message || typeof message !== 'object' || typeof (message as any).type !== 'string') return;

    const m = message as any;
    switch (message.type) {
      case 'DASHBOARD_GET_ACTIVE_TAB':
        return (async (): Promise<DashboardGetActiveTabResponse> => {
          try { return { ok: true, value: { tab: await getActiveTab() } }; }
          catch (error) { return { ok: false, error: toErrorMessage(error) }; }
        })();

      case 'DASHBOARD_PING_TAB':
        if (!isFiniteNumber(m.tabId)) return { ok: false, error: 'Invalid tabId' };
        return pingTab(m.tabId, isFiniteNumber(m.frameId) ? m.frameId : undefined);

      case 'DASHBOARD_LIST_FRAMES':
        if (!isFiniteNumber(m.tabId)) return { ok: false, error: 'Invalid tabId' } as DashboardListFramesResponse;
        return listTabFrames(m.tabId, activeTabAuthorizedIds)
          .then((frames): DashboardListFramesResponse => ({ ok: true, value: { frames } }))
          .catch((error): DashboardListFramesResponse => ({ ok: false, error: toErrorMessage(error) }));

      case 'DASHBOARD_OPEN_TAB':
        return openRegularTab(message.url, {
          active: message.active,
          waitUntil: message.waitUntil,
          blockAssets: message.blockAssets
        }).catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardOpenTabResponse));

      case 'DASHBOARD_NAVIGATE_TAB': {
        if (!isFiniteNumber(m.tabId) || !isStr(m.url)) return { ok: false, error: 'Invalid payload' } as DashboardNavigateTabResponse;
        return navigateTab(m.tabId, m.url, {
          active: typeof m.active === 'boolean' ? m.active : undefined,
          waitUntil: m.waitUntil === 'complete' ? 'complete' : 'domcontentloaded'
        }).catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardNavigateTabResponse));
      }

      case 'DASHBOARD_AUTO_INSPECT': {
        if (!isFiniteNumber(m.tabId)) return { ok: false, error: 'Invalid tabId' } as DashboardAutoInspectResponse;
        const frameId = isFiniteNumber(m.frameId) ? m.frameId : undefined;
        if (m.maxRows !== undefined && !isFiniteNumber(m.maxRows)) return { ok: false, error: 'Invalid maxRows' } as DashboardAutoInspectResponse;
        if (m.highlight !== undefined && typeof m.highlight !== 'boolean') return { ok: false, error: 'Invalid highlight' } as DashboardAutoInspectResponse;
        if (m.detectNext !== undefined && typeof m.detectNext !== 'boolean') return { ok: false, error: 'Invalid detectNext' } as DashboardAutoInspectResponse;
        return sendToTab<DashboardAutoInspectResponse>(
          m.tabId,
          { type: 'CONTENT_AUTO_INSPECT', maxRows: m.maxRows, highlight: m.highlight, detectNext: m.detectNext },
          frameId
        )
          .then((res) => {
            if (res.ok && frameId && frameId > 0) {
              return {
                ok: true as const,
                value: {
                  ...res.value,
                  candidates: res.value.candidates.map((c) => ({
                    ...c,
                    frameId,
                    frameUrl: c.pageUrl,
                    sourceKind: c.sourceKind === 'shadow' ? 'shadow' : ('iframe' as const)
                  }))
                }
              };
            }
            return res;
          })
          .catch(async (error) => {
            const raw = toErrorMessage(error);
            if (parsePermissionRequiredError(raw)) return { ok: false, error: raw } as DashboardAutoInspectResponse;
            return { ok: false, error: await bgT('background.autoInspectFailed', { error: raw }) } as DashboardAutoInspectResponse;
          });
      }

      case 'DASHBOARD_HIGHLIGHT_SELECTOR':
        if (!isFiniteNumber(m.tabId) || !isStr(m.itemSelector)) return { ok: false, error: 'Invalid payload' } as DashboardHighlightResponse;
        return sendToTab<DashboardHighlightResponse>(
          m.tabId,
          { type: 'CONTENT_HIGHLIGHT_SELECTOR', itemSelector: m.itemSelector },
          isFiniteNumber(m.frameId) ? m.frameId : undefined
        ).catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardHighlightResponse));

      case 'DASHBOARD_START_PICKER':
        if (!isFiniteNumber(m.tabId)) return { ok: false, error: 'Invalid tabId' };
        return startItemPicker(m.tabId, isFiniteNumber(m.frameId) ? m.frameId : undefined);

      case 'DASHBOARD_PICK_LIST_COLUMN':
        if (!isFiniteNumber(m.tabId) || !isStr(m.itemSelector)) return { ok: false, error: 'Invalid payload' };
        return startListColumnPicker(
          m.tabId,
          m.itemSelector,
          m.itemDna,
          Array.isArray(m.existingFields) ? m.existingFields : undefined,
          isFiniteNumber(m.frameId) ? m.frameId : undefined
        );

      case 'DASHBOARD_PICK_NEXT':
        if (!isFiniteNumber(m.tabId)) return { ok: false, error: 'Invalid tabId' };
        return startNextPicker(m.tabId, isFiniteNumber(m.frameId) ? m.frameId : undefined);

      case 'DASHBOARD_PICK_DETAIL_FIELD':
        if (!isFiniteNumber(m.tabId)) return { ok: false, error: 'Invalid tabId' };
        return startDetailFieldPicker(m.tabId, isFiniteNumber(m.frameId) ? m.frameId : undefined);

      case 'DASHBOARD_PICK_ACTION':
        if (!isFiniteNumber(m.tabId)) return { ok: false, error: 'Invalid tabId' };
        return startActionPicker(m.tabId, isFiniteNumber(m.frameId) ? m.frameId : undefined);

      case 'DASHBOARD_PREVIEW_SELECTION': {
        if (!isFiniteNumber(m.tabId) || !isStr(m.itemSelector) || !isFieldDefArray(m.fields)) {
          return { ok: false, error: 'Invalid payload' } as DashboardPreviewSelectionResponse;
        }
        if (m.maxRows !== undefined && !isFiniteNumber(m.maxRows)) {
          return { ok: false, error: 'Invalid maxRows' } as DashboardPreviewSelectionResponse;
        }
        const frameId = isFiniteNumber(m.frameId) ? m.frameId : undefined;
        return sendToTab<DashboardPreviewSelectionResponse>(
          m.tabId,
          {
            type: 'CONTENT_PREVIEW_SELECTION',
            itemSelector: m.itemSelector,
            itemDna: m.itemDna,
            fields: m.fields,
            maxRows: m.maxRows
          },
          frameId
        )
          .then((res) => {
            if (res.ok && frameId && frameId > 0) {
              return {
                ok: true as const,
                value: {
                  preview: {
                    ...res.value.preview,
                    frameId,
                    frameUrl: res.value.preview.pageUrl,
                    sourceKind: res.value.preview.sourceKind === 'shadow' ? 'shadow' : ('iframe' as const)
                  }
                }
              };
            }
            return res;
          })
          .catch(async (error) => {
            const raw = toErrorMessage(error);
            if (parsePermissionRequiredError(raw)) return { ok: false, error: raw } as DashboardPreviewSelectionResponse;
            return { ok: false, error: await bgT('background.previewFailed', { error: raw }) } as DashboardPreviewSelectionResponse;
          });
      }

      case 'DASHBOARD_EXTRACT_PAGE': {
        if (!isFiniteNumber(m.tabId) || !isStr(m.itemSelector) || !isFieldDefArray(m.fields)) {
          return { ok: false, error: 'Invalid payload' } as DashboardExtractPageResponse;
        }
        return sendToTab<DashboardExtractPageResponse>(
          m.tabId,
          {
            type: 'CONTENT_EXTRACT_PAGE',
            itemSelector: m.itemSelector,
            itemDna: m.itemDna,
            fields: m.fields,
            waitForItems: typeof m.waitForItems === 'boolean' ? m.waitForItems : undefined,
            waitTimeoutMs: isFiniteNumber(m.waitTimeoutMs) ? m.waitTimeoutMs : undefined,
            preExtractActions: Array.isArray(m.preExtractActions) ? m.preExtractActions : undefined
          },
          isFiniteNumber(m.frameId) ? m.frameId : undefined
        ).catch(async (error) => {
          const raw = toErrorMessage(error);
          if (parsePermissionRequiredError(raw)) return { ok: false, error: raw } as DashboardExtractPageResponse;
          return { ok: false, error: await bgT('background.extractFailed', { error: raw }) } as DashboardExtractPageResponse;
        });
      }

      case 'DASHBOARD_SUGGEST_DETAIL_FIELDS': {
        if (!isFiniteNumber(m.tabId)) return { ok: false, error: 'Invalid tabId' };
        if (m.maxFields !== undefined && !isFiniteNumber(m.maxFields)) return { ok: false, error: 'Invalid maxFields' };
        if (m.waitForStability !== undefined && typeof m.waitForStability !== 'boolean') return { ok: false, error: 'Invalid waitForStability' };
        if (m.stabilityTimeoutMs !== undefined && !isFiniteNumber(m.stabilityTimeoutMs)) return { ok: false, error: 'Invalid stabilityTimeoutMs' };
        return sendToTab(
          m.tabId,
          {
            type: 'CONTENT_SUGGEST_DETAIL_FIELDS',
            maxFields: m.maxFields,
            waitForStability: m.waitForStability,
            stabilityTimeoutMs: m.stabilityTimeoutMs,
            preExtractActions: Array.isArray(m.preExtractActions) ? m.preExtractActions : undefined
          },
          isFiniteNumber(m.frameId) ? m.frameId : undefined
        ).catch((error) => ({ ok: false, error: toErrorMessage(error) }));
      }

      case 'DASHBOARD_EXTRACT_DETAIL_PAGE': {
        if (!isFiniteNumber(m.tabId) || !isFieldDefArray(m.fields)) return { ok: false, error: 'Invalid payload' };
        if (m.waitForStability !== undefined && typeof m.waitForStability !== 'boolean') return { ok: false, error: 'Invalid waitForStability' };
        if (m.stabilityTimeoutMs !== undefined && !isFiniteNumber(m.stabilityTimeoutMs)) return { ok: false, error: 'Invalid stabilityTimeoutMs' };
        return sendToTab(
          m.tabId,
          {
            type: 'CONTENT_EXTRACT_DETAIL_PAGE',
            fields: m.fields,
            waitForStability: m.waitForStability,
            stabilityTimeoutMs: m.stabilityTimeoutMs,
            preExtractActions: Array.isArray(m.preExtractActions) ? m.preExtractActions : undefined,
            includePageText: typeof m.includePageText === 'boolean' ? m.includePageText : undefined
          },
          isFiniteNumber(m.frameId) ? m.frameId : undefined
        ).catch((error) => ({ ok: false, error: toErrorMessage(error) }));
      }

      case 'DASHBOARD_CLICK_NEXT':
        if (!isFiniteNumber(m.tabId) || !isStr(m.nextSelector) || !isStr(m.itemSelector) || !isFiniteNumber(m.timeoutMs)) {
          return { ok: false, error: 'Invalid payload' } as DashboardNextResponse;
        }
        return clickNextInTab(
          m.tabId,
          m.nextSelector,
          m.nextDna,
          m.itemSelector,
          m.itemDna,
          m.timeoutMs,
          isFiniteNumber(m.frameId) ? m.frameId : undefined
        ).catch(async (error) => ({ ok: false, error: await bgT('background.clickNextFailed', { error: toErrorMessage(error) }) } as DashboardNextResponse));

      case 'DASHBOARD_CLICK_LOAD_MORE':
        if (!isFiniteNumber(m.tabId) || !isStr(m.nextSelector) || !isStr(m.itemSelector) || !isFiniteNumber(m.timeoutMs)) {
          return { ok: false, error: 'Invalid payload' } as DashboardNextResponse;
        }
        return sendToTab<DashboardNextResponse>(
          m.tabId,
          {
            type: 'CONTENT_CLICK_LOAD_MORE',
            nextSelector: m.nextSelector,
            nextDna: m.nextDna,
            itemSelector: m.itemSelector,
            itemDna: m.itemDna,
            timeoutMs: m.timeoutMs
          },
          isFiniteNumber(m.frameId) ? m.frameId : undefined
        ).catch(async (error) => ({ ok: false, error: await bgT('background.clickNextFailed', { error: toErrorMessage(error) }) } as DashboardNextResponse));

      case 'DASHBOARD_SCROLL_NEXT':
        if (!isFiniteNumber(m.tabId) || !isStr(m.itemSelector) || !isFiniteNumber(m.timeoutMs)) {
          return { ok: false, error: 'Invalid payload' } as DashboardNextResponse;
        }
        return sendToTab<DashboardNextResponse>(
          m.tabId,
          { type: 'CONTENT_SCROLL_NEXT', itemSelector: m.itemSelector, itemDna: m.itemDna, timeoutMs: m.timeoutMs },
          isFiniteNumber(m.frameId) ? m.frameId : undefined
        ).catch(async (error) => ({ ok: false, error: await bgT('background.scrollFailed', { error: toErrorMessage(error) }) } as DashboardNextResponse));

      case 'DASHBOARD_VIRTUAL_SCROLL_STEP':
        if (!isFiniteNumber(m.tabId) || !isStr(m.itemSelector) || !isFieldDefArray(m.fields) || !isFiniteNumber(m.timeoutMs)) {
          return { ok: false, error: 'Invalid payload' } as DashboardVirtualScrollStepResponse;
        }
        return sendToTab<DashboardVirtualScrollStepResponse>(
          m.tabId,
          {
            type: 'CONTENT_VIRTUAL_SCROLL_STEP',
            itemSelector: m.itemSelector,
            itemDna: m.itemDna,
            fields: m.fields,
            stepPx: isFiniteNumber(m.stepPx) ? m.stepPx : undefined,
            timeoutMs: m.timeoutMs
          },
          isFiniteNumber(m.frameId) ? m.frameId : undefined
        ).catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardVirtualScrollStepResponse));

      case 'DASHBOARD_RUN_PRE_ACTIONS':
        if (!isFiniteNumber(m.tabId) || !Array.isArray(m.actions)) {
          return { ok: false, error: 'Invalid payload' } as DashboardRunPreActionsResponse;
        }
        return sendToTab<DashboardRunPreActionsResponse>(
          m.tabId,
          { type: 'CONTENT_RUN_PRE_ACTIONS', actions: m.actions },
          isFiniteNumber(m.frameId) ? m.frameId : undefined
        ).catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardRunPreActionsResponse));

      case 'DASHBOARD_GET_NETWORK_LOG':
        if (!isFiniteNumber(m.tabId)) return { ok: false, error: 'Invalid tabId' };
        return sendToTab(m.tabId, { type: 'CONTENT_GET_NETWORK_LOG' }).catch((error) => ({ ok: false, error: toErrorMessage(error) }));

      case 'DASHBOARD_SAVE_DRAFT':
        if (!isObj(m.draft)) return { ok: false, error: 'Invalid draft' } as DashboardSaveDraftResponse;
        return saveDraft(m.draft).catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardSaveDraftResponse));

      case 'DASHBOARD_GET_DRAFT':
        return getDraft().catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardGetDraftResponse));

      case 'DASHBOARD_CLEAR_DRAFT':
        return clearDraft().catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardClearDraftResponse));

      case 'DASHBOARD_GET_SETTINGS':
        return getSettings().catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardGetSettingsResponse));

      case 'DASHBOARD_SAVE_SETTINGS':
        if (!isObj(m.settings)) return { ok: false, error: 'Invalid settings' } as DashboardSaveSettingsResponse;
        return saveSettings(m.settings).catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardSaveSettingsResponse));

      case 'DASHBOARD_CHECK_INCOGNITO':
        return checkIncognitoAccess();

      case 'DASHBOARD_OPEN_SANDBOX_TAB':
        if (!isStr(m.url)) return { ok: false, error: 'Invalid url' } as DashboardOpenTabResponse;
        return openSandboxTab(m.url, {
          waitUntil: m.waitUntil === 'complete' ? 'complete' : 'domcontentloaded',
          blockAssets: Boolean(m.blockAssets)
        }).catch((error) => ({ ok: false, error: toErrorMessage(error) } as DashboardOpenTabResponse));

      case 'DASHBOARD_CLOSE_TAB':
        if (!isFiniteNumber(m.tabId)) return { ok: false, error: 'Invalid tabId' };
        return closeTabSafely(m.tabId);

      case 'DASHBOARD_SET_ASSET_BLOCKING':
        if (!isFiniteNumber(m.tabId) || typeof m.enabled !== 'boolean') {
          return { ok: false, error: 'Invalid payload' } as DashboardAssetBlockingResponse;
        }
        return setTabAssetBlocking(m.tabId, m.enabled)
          .then((active): DashboardAssetBlockingResponse => ({ ok: true, value: { active } }))
          .catch((error): DashboardAssetBlockingResponse => ({ ok: false, error: toErrorMessage(error) }));

      case 'DASHBOARD_CLEAR_ASSET_BLOCKING':
        return clearAllAssetBlocking()
          .then((): DashboardAssetBlockingResponse => ({ ok: true, value: { active: false } }))
          .catch((error): DashboardAssetBlockingResponse => ({ ok: false, error: toErrorMessage(error) }));

      case 'DASHBOARD_OPEN_EXTENSION_SETTINGS': {
        const isFirefox = browser.runtime.getURL('').startsWith('moz-extension://');
        if (isFirefox) {
          return Promise.resolve<DashboardOpenExtensionSettingsResponse>({
            ok: true,
            value: { opened: false, browser: 'firefox' }
          });
        }
        return browser.tabs
          .create({ url: `chrome://extensions/?id=${browser.runtime.id}` })
          .then((): DashboardOpenExtensionSettingsResponse => ({
            ok: true,
            value: { opened: true, browser: 'chrome' }
          }))
          .catch((error): DashboardOpenExtensionSettingsResponse => ({ ok: false, error: toErrorMessage(error) }));
      }

      case 'DASHBOARD_SET_API_CAPTURE':
        if (!isFiniteNumber(m.tabId) || typeof m.enabled !== 'boolean') {
          return { ok: false, error: 'Invalid payload' } as DashboardSetApiCaptureResponse;
        }
        return setTabApiCapture(m.tabId, m.enabled);

      case 'DASHBOARD_GET_CAPTURED_APIS':
        if (!isFiniteNumber(m.tabId)) {
          return { ok: false, error: 'Invalid tabId' } as DashboardGetCapturedApisResponse;
        }
        return Promise.resolve<DashboardGetCapturedApisResponse>({
          ok: true,
          value: getCapturedApisForTab(m.tabId)
        });

      case 'DASHBOARD_CLEAR_CAPTURED_APIS':
        if (!isFiniteNumber(m.tabId)) {
          return { ok: false, error: 'Invalid tabId' } as DashboardClearCapturedApisResponse;
        }
        clearCapturedApisForTab(m.tabId);
        return Promise.resolve<DashboardClearCapturedApisResponse>({
          ok: true,
          value: { cleared: true }
        });

      case 'DASHBOARD_REPLAY_API_FETCH':
        if (!isFiniteNumber(m.tabId) || !isStr(m.url)) {
          return { ok: false, error: 'Invalid payload' } as DashboardReplayApiFetchResponse;
        }
        return replayApiFetchInTab(m.tabId, m.url, isStr(m.method) ? m.method : 'GET');

      case 'DASHBOARD_FETCH_BINARY':
        if (!isStr(m.url)) {
          return { ok: false, error: 'Invalid url' } as DashboardFetchBinaryResponse;
        }
        return fetchBinaryInBackground(m.url);

      default:
        return undefined;
    }
  });
});
