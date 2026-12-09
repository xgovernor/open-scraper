import type { FieldDef, PingResult, SelectionPreview, SessionDraft, TargetTab } from './types';

export const PROTOCOL_VERSION = 1;

export type DashboardToBackgroundMessage =
  | { type: 'DASHBOARD_GET_ACTIVE_TAB' }
  | { type: 'DASHBOARD_PING_TAB'; tabId: number }
  | { type: 'DASHBOARD_OPEN_TAB'; url: string }
  | { type: 'DASHBOARD_START_PICKER'; tabId: number }
  | { type: 'DASHBOARD_PREVIEW_SELECTION'; tabId: number; itemSelector: string; fields: FieldDef[] }
  | { type: 'DASHBOARD_SAVE_DRAFT'; draft: SessionDraft }
  | { type: 'DASHBOARD_GET_DRAFT' };

export type BackgroundToContentMessage =
  | { type: 'CONTENT_PING' }
  | { type: 'CONTENT_START_PICKER' }
  | { type: 'CONTENT_PREVIEW_SELECTION'; itemSelector: string; fields: FieldDef[] };

export type ContentToBackgroundResponse = {
  type: 'CONTENT_PONG';
  version: number;
  pageUrl: string;
  pageTitle: string;
};

export type ContentPickerResultMessage = {
  type: 'CONTENT_PICKER_RESULT';
  ok: true;
  preview: SelectionPreview;
} | {
  type: 'CONTENT_PICKER_RESULT';
  ok: false;
  error: string;
};

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export type DashboardGetActiveTabResponse = Result<{ tab: TargetTab | null }>;
export type DashboardPingTabResponse = Result<{ result: PingResult }>;
export type DashboardOpenTabResponse = Result<{ tab: TargetTab }>;
export type DashboardStartPickerResponse = Result<{ preview: SelectionPreview }>;
export type DashboardPreviewSelectionResponse = Result<{ preview: SelectionPreview }>;
export type DashboardSaveDraftResponse = Result<{ saved: true }>;
export type DashboardGetDraftResponse = Result<{ draft: SessionDraft | null }>;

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

export function isPickerResultMessage(value: unknown): value is ContentPickerResultMessage {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (v.type !== 'CONTENT_PICKER_RESULT' || typeof v.ok !== 'boolean') return false;
  if (v.ok === false) return typeof v.error === 'string';
  return !!v.preview && typeof v.preview === 'object';
}
