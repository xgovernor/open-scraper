import { extractJsonApiCandidates } from '../../core/json-api';
import { isSafeHttpUrl } from '../../shared/validate';
import type {
  DashboardReplayApiFetchResponse,
  DashboardSetApiCaptureResponse
} from '../../shared/protocol';
import type { CapturedApiEndpoint } from '../../shared/types';
import { injectContentScript } from './frames';
import { toErrorMessage } from './tab-ops';

const MAX_ENDPOINTS_PER_TAB = 20;
const capturedByTab = new Map<number, CapturedApiEndpoint[]>();
const enabledTabs = new Set<number>();

interface ContentApiCapturedMsg {
  type: 'CONTENT_API_CAPTURED';
  url: string;
  method: string;
  status: number;
  contentType: string;
  text: string;
  pageUrl?: string;
  pageTitle?: string;
}

function isContentApiCapturedMsg(value: unknown): value is ContentApiCapturedMsg {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    v.type === 'CONTENT_API_CAPTURED' &&
    typeof v.url === 'string' &&
    typeof v.text === 'string' &&
    typeof v.status === 'number'
  );
}

function recordCapturedJson(tabId: number, msg: ContentApiCapturedMsg): void {
  if (!enabledTabs.has(tabId)) return;
  if (!isSafeHttpUrl(msg.url)) return;

  let payload: unknown;
  try {
    payload = JSON.parse(msg.text);
  } catch {
    return;
  }

  const candidates = extractJsonApiCandidates(payload, msg.url, msg.pageUrl, msg.pageTitle, 100);
  if (candidates.length === 0) return;

  const existing = capturedByTab.get(tabId) ?? [];
  const method = (msg.method || 'GET').toUpperCase();
  const capturedAt = new Date().toISOString();

  // Keep the highest-scoring candidate per endpoint response (or top 2 if distinct arrays)
  const topCandidates = candidates.slice(0, 2);
  let next = [...existing];
  for (const cand of topCandidates) {
    const id = `${method}:${msg.url}::${cand.arrayPath}`;
    next = next.filter((item) => item.id !== id);
    next.unshift({
      id,
      url: msg.url,
      method,
      status: msg.status,
      contentType: msg.contentType || 'application/json',
      capturedAt,
      itemCount: cand.preview.itemCount,
      arrayPath: cand.arrayPath,
      preview: cand.preview,
      cursorPath: cand.cursorPath,
      cursorParam: cand.cursorParam
    });
  }

  if (next.length > MAX_ENDPOINTS_PER_TAB) {
    next = next.slice(0, MAX_ENDPOINTS_PER_TAB);
  }
  capturedByTab.set(tabId, next);

  void browser.runtime
    .sendMessage({
      type: 'DASHBOARD_API_CAPTURED_UPDATE',
      tabId,
      endpoints: next
    })
    .catch(() => {
      // Dashboard may not be listening at this instant
    });
}

let listenerRegistered = false;

export function initNetworkCaptureListener(): void {
  if (listenerRegistered) return;
  listenerRegistered = true;

  browser.runtime.onMessage.addListener((message: unknown, sender) => {
    if (sender.id !== browser.runtime.id) return;
    if (typeof sender.tab?.id !== 'number') return;
    if (!isContentApiCapturedMsg(message)) return;
    recordCapturedJson(sender.tab.id, message);
  });
}

export function getCapturedApisForTab(tabId: number): { enabled: boolean; endpoints: CapturedApiEndpoint[] } {
  return {
    enabled: enabledTabs.has(tabId),
    endpoints: capturedByTab.get(tabId) ?? []
  };
}

export function clearCapturedApisForTab(tabId: number): void {
  capturedByTab.delete(tabId);
}

export function cleanupTabApiCapture(tabId: number): void {
  enabledTabs.delete(tabId);
  capturedByTab.delete(tabId);
}

/**
 * Installs or toggles a lightweight MAIN-world `fetch` + `XMLHttpRequest` JSON observer
 * on the target tab. Does not modify request/response bodies or require extra permissions.
 */
export async function setTabApiCapture(tabId: number, enabled: boolean): Promise<DashboardSetApiCaptureResponse> {
  try {
    if (enabled) {
      await injectContentScript(tabId);
      enabledTabs.add(tabId);
    } else {
      enabledTabs.delete(tabId);
    }

    await browser.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      args: [enabled],
      func: (shouldEnable: boolean) => {
        const w = window as unknown as {
          __openscrapeApiCaptureInstalled?: boolean;
          __openscrapeApiCaptureEnabled?: boolean;
        };
        w.__openscrapeApiCaptureEnabled = shouldEnable;
        if (w.__openscrapeApiCaptureInstalled) return;
        w.__openscrapeApiCaptureInstalled = true;

        const MAX_BYTES = 512 * 1024;
        const emit = (url: string, method: string, status: number, contentType: string, text: string) => {
          if (!w.__openscrapeApiCaptureEnabled) return;
          if (!text || text.length > MAX_BYTES) return;
          const trimmed = text.trim();
          if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return;
          try {
            window.postMessage(
              {
                __openscrapeApiCapture: true,
                url,
                method,
                status,
                contentType,
                text: trimmed
              },
              '*'
            );
          } catch {
            // ignore postMessage errors
          }
        };

        const origFetch = window.fetch.bind(window);
        window.fetch = async function (...args: Parameters<typeof fetch>) {
          const response = await origFetch(...args);
          if (w.__openscrapeApiCaptureEnabled) {
            try {
              const req = args[0];
              const init = args[1];
              const reqUrl = typeof req === 'string' ? req : req instanceof Request ? req.url : String(req);
              const method = (init?.method || (req instanceof Request ? req.method : 'GET') || 'GET').toUpperCase();
              const ct = response.headers.get('content-type') || '';
              if (response.ok && (ct.includes('json') || ct.includes('javascript') || ct === '')) {
                const clone = response.clone();
                void clone
                  .text()
                  .then((text) => {
                    const resolvedUrl = response.url || new URL(reqUrl, location.href).toString();
                    emit(resolvedUrl, method, response.status, ct, text);
                  })
                  .catch(() => {});
              }
            } catch {
              // never disrupt page fetch
            }
          }
          return response;
        };

        const origOpen = XMLHttpRequest.prototype.open;
        const origSend = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.open = function (
          method: string,
          url: string | URL,
          async?: boolean,
          username?: string | null,
          password?: string | null
        ) {
          (this as unknown as { __osMethod?: string; __osUrl?: string }).__osMethod = String(method || 'GET').toUpperCase();
          (this as unknown as { __osMethod?: string; __osUrl?: string }).__osUrl = String(url || '');
          return origOpen.call(this, method, url, async ?? true, username ?? null, password ?? null);
        };
        XMLHttpRequest.prototype.send = function (body?: Document | XMLHttpRequestBodyInit | null) {
          this.addEventListener('load', () => {
            if (!w.__openscrapeApiCaptureEnabled) return;
            try {
              if (this.status < 200 || this.status >= 300) return;
              if (this.responseType && this.responseType !== 'text' && this.responseType !== 'json') return;
              const ct = this.getResponseHeader('content-type') || '';
              const text =
                this.responseType === 'json'
                  ? JSON.stringify(this.response)
                  : typeof this.responseText === 'string'
                    ? this.responseText
                    : '';
              const meta = this as unknown as { __osMethod?: string; __osUrl?: string };
              const resolvedUrl = this.responseURL || new URL(meta.__osUrl || '', location.href).toString();
              emit(resolvedUrl, meta.__osMethod || 'GET', this.status, ct, text);
            } catch {
              // ignore XHR capture errors
            }
          });
          return origSend.call(this, body);
        };
      }
    });

    return { ok: true, value: { enabled } };
  } catch (error) {
    enabledTabs.delete(tabId);
    return { ok: false, error: toErrorMessage(error) };
  }
}

/**
 * Replays a JSON API request inside the target tab's MAIN world so same-origin
 * cookies and authenticated browser session state are automatically included.
 */
export async function replayApiFetchInTab(
  tabId: number,
  url: string,
  method = 'GET'
): Promise<DashboardReplayApiFetchResponse> {
  if (!isSafeHttpUrl(url)) {
    return { ok: false, error: 'Unsupported URL protocol' };
  }
  const safeMethod = method.toUpperCase() === 'POST' ? 'POST' : 'GET';
  try {
    const results = await browser.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      args: [url, safeMethod],
      func: async (targetUrl: string, reqMethod: string) => {
        try {
          const response = await fetch(targetUrl, {
            method: reqMethod,
            credentials: 'include',
            headers: {
              Accept: 'application/json, text/plain, */*'
            }
          });
          const text = await response.text();
          if (!response.ok) {
            return {
              ok: false as const,
              error: `HTTP ${response.status}: ${text.slice(0, 140)}`
            };
          }
          const payload = JSON.parse(text);
          return {
            ok: true as const,
            url: response.url || targetUrl,
            status: response.status,
            payload
          };
        } catch (err) {
          return {
            ok: false as const,
            error: err instanceof Error ? err.message : String(err)
          };
        }
      }
    });

    const first = results[0]?.result as
      | { ok: true; url: string; status: number; payload: unknown }
      | { ok: false; error: string }
      | undefined;
    if (!first) return { ok: false, error: 'No response from tab API replay' };
    if (!first.ok) return { ok: false, error: first.error };
    return {
      ok: true,
      value: { url: first.url, status: first.status, payload: first.payload }
    };
  } catch (error) {
    return { ok: false, error: toErrorMessage(error) };
  }
}
