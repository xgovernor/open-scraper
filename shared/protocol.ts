import type { PingResult, TargetTab } from './types';

export const PROTOCOL_VERSION = 1;

export type DashboardToBackgroundMessage =
  | { type: 'DASHBOARD_GET_ACTIVE_TAB' }
  | { type: 'DASHBOARD_PING_TAB'; tabId: number }
  | { type: 'DASHBOARD_OPEN_TAB'; url: string };

export type BackgroundToContentMessage = { type: 'CONTENT_PING' };

export type ContentToBackgroundResponse = {
  type: 'CONTENT_PONG';
  version: number;
  pageUrl: string;
  pageTitle: string;
};

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export type DashboardGetActiveTabResponse = Result<{ tab: TargetTab | null }>;
export type DashboardPingTabResponse = Result<{ result: PingResult }>;
export type DashboardOpenTabResponse = Result<{ tab: TargetTab }>;

export function isContentPong(value: unknown): value is ContentToBackgroundResponse {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    v.type === 'CONTENT_PONG' &&
    typeof v.version === 'number' &&
    typeof v.pageUrl === 'string' &&
    typeof v.pageTitle === 'string'
  );
}
