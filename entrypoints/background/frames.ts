import {
  formatPermissionRequiredError,
  hasOriginPermission,
  isPermissionError,
  toHostname,
  toOriginPattern
} from '../../shared/permissions';
import type { BackgroundToContentMessage, FrameInfo } from '../../shared/protocol';

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string') {
    return (error as { message: string }).message;
  }
  return String(error);
}

export async function injectContentScript(tabId: number, frameId?: number): Promise<void> {
  const hasFrame = typeof frameId === 'number' && frameId > 0;
  try {
    await browser.scripting.executeScript({
      target: hasFrame ? { tabId, frameIds: [frameId] } : { tabId },
      files: ['/content-scripts/content.js']
    });
  } catch (err) {
    if (isPermissionError(err)) {
      let targetUrl: string | undefined;
      if (hasFrame) {
        const webNav = (browser as unknown as { webNavigation?: { getFrame?: (opts: { tabId: number; frameId: number }) => Promise<{ url?: string } | null> } }).webNavigation;
        const frame = await webNav?.getFrame?.({ tabId, frameId }).catch(() => null);
        targetUrl = frame?.url;
      }
      if (!targetUrl) {
        const tab = await browser.tabs.get(tabId).catch(() => null);
        targetUrl = tab?.url;
      }
      const origin = toOriginPattern(targetUrl);
      throw new Error(formatPermissionRequiredError(origin ?? 'site'));
    }
    throw err;
  }
}

export async function sendToTab<T = unknown>(
  tabId: number,
  message: BackgroundToContentMessage,
  frameId?: number
): Promise<T> {
  const sendOpts = typeof frameId === 'number' && frameId > 0 ? { frameId } : undefined;
  try {
    return (await browser.tabs.sendMessage(tabId, message, sendOpts)) as T;
  } catch (err) {
    const msg = toErrorMessage(err);
    const missingReceiver =
      msg.includes('Receiving end does not exist') ||
      msg.includes('Could not establish connection');
    if (!missingReceiver) throw err;

    await injectContentScript(tabId, frameId);
    return (await browser.tabs.sendMessage(tabId, message, sendOpts)) as T;
  }
}

export async function listTabFrames(
  tabId: number,
  authorizedMainOrigins?: Map<number, string>
): Promise<FrameInfo[]> {
  const webNav = (browser as unknown as {
    webNavigation?: {
      getAllFrames?: (details: { tabId: number }) => Promise<Array<{ frameId: number; parentFrameId: number; url: string }> | null>;
    };
  }).webNavigation;

  if (!webNav?.getAllFrames) return [];

  let rawFrames: Array<{ frameId: number; parentFrameId: number; url: string }> | null = null;
  try {
    rawFrames = await webNav.getAllFrames({ tabId });
  } catch {
    return [];
  }
  if (!Array.isArray(rawFrames) || rawFrames.length === 0) return [];

  const mainFrame = rawFrames.find((f) => f.frameId === 0);
  const mainOrigin = toOriginPattern(mainFrame?.url);
  const activeGrantedOrigin = authorizedMainOrigins?.get(tabId);

  const subframes: FrameInfo[] = [];
  for (const frame of rawFrames) {
    if (frame.frameId === 0) continue;
    if (!frame.url || (!frame.url.startsWith('http://') && !frame.url.startsWith('https://'))) {
      continue;
    }
    const origin = toOriginPattern(frame.url);
    const hostname = toHostname(origin ?? frame.url);
    const isCrossOrigin = Boolean(origin && mainOrigin && origin !== mainOrigin);
    let granted = !isCrossOrigin;
    if (isCrossOrigin && origin) {
      granted = origin === activeGrantedOrigin || (await hasOriginPermission(frame.url));
    }

    subframes.push({
      frameId: frame.frameId,
      parentFrameId: frame.parentFrameId,
      url: frame.url,
      origin,
      hostname,
      isCrossOrigin,
      requiresPermission: isCrossOrigin && !granted
    });
  }

  return subframes;
}
