import type { ContainerDna, ElementDna, ExtensionSettings, FieldDef, PageExtraction, PingResult, ScrapedRow, SelectionPreview, SessionConfig, SessionDraft, SessionState, TargetTab } from './types';

export const PROTOCOL_VERSION = 1;

export type DashboardToBackgroundMessage =
  | { type: 'DASHBOARD_GET_ACTIVE_TAB' }
  | { type: 'DASHBOARD_PING_TAB'; tabId: number }
  | { type: 'DASHBOARD_OPEN_TAB'; url: string; active?: boolean; waitUntil?: 'domcontentloaded' | 'complete'; blockAssets?: boolean }
  | { type: 'DASHBOARD_NAVIGATE_TAB'; tabId: number; url: string; active?: boolean; waitUntil?: 'domcontentloaded' | 'complete' }
  | { type: 'DASHBOARD_AUTO_INSPECT'; tabId: number; maxRows?: number; highlight?: boolean; detectNext?: boolean }
  | { type: 'DASHBOARD_HIGHLIGHT_SELECTOR'; tabId: number; itemSelector: string }
  | { type: 'DASHBOARD_START_PICKER'; tabId: number }
  | { type: 'DASHBOARD_PICK_NEXT'; tabId: number }
  | { type: 'DASHBOARD_PICK_DETAIL_FIELD'; tabId: number }
  | { type: 'DASHBOARD_PREVIEW_SELECTION'; tabId: number; itemSelector: string; itemDna?: ContainerDna; fields: FieldDef[]; maxRows?: number }
  | { type: 'DASHBOARD_EXTRACT_PAGE'; tabId: number; itemSelector: string; itemDna?: ContainerDna; fields: FieldDef[]; waitForItems?: boolean; waitTimeoutMs?: number }
  | { type: 'DASHBOARD_SUGGEST_DETAIL_FIELDS'; tabId: number; maxFields?: number; waitForStability?: boolean; stabilityTimeoutMs?: number }
  | { type: 'DASHBOARD_EXTRACT_DETAIL_PAGE'; tabId: number; fields: FieldDef[]; waitForStability?: boolean; stabilityTimeoutMs?: number }
  | { type: 'DASHBOARD_CLICK_NEXT'; tabId: number; nextSelector: string; nextDna?: ElementDna; itemSelector: string; itemDna?: ContainerDna; timeoutMs: number }
  | { type: 'DASHBOARD_SCROLL_NEXT'; tabId: number; itemSelector: string; itemDna?: ContainerDna; timeoutMs: number }
  | { type: 'DASHBOARD_GET_NETWORK_LOG'; tabId: number }
  | { type: 'DASHBOARD_SAVE_DRAFT'; draft: SessionDraft }
  | { type: 'DASHBOARD_GET_DRAFT' }
  | { type: 'DASHBOARD_GET_SETTINGS' }
  | { type: 'DASHBOARD_SAVE_SETTINGS'; settings: ExtensionSettings }
  | { type: 'DASHBOARD_CHECK_INCOGNITO' }
  | { type: 'DASHBOARD_OPEN_SANDBOX_TAB'; url: string; waitUntil?: 'domcontentloaded' | 'complete'; blockAssets?: boolean }
  | { type: 'DASHBOARD_CLOSE_TAB'; tabId: number }
  | { type: 'DASHBOARD_SET_ASSET_BLOCKING'; tabId: number; enabled: boolean }
  | { type: 'DASHBOARD_CLEAR_ASSET_BLOCKING' }
  | { type: 'DASHBOARD_OPEN_EXTENSION_SETTINGS' };

export interface NetworkLogEntry {
  name: string;
  url: string;
  initiatorType: string;
  method?: string;
  startTime: number;
  duration: number;
  transferSize?: number;
  encodedBodySize?: number;
  decodedBodySize?: number;
  responseStatus?: number;
  nextHopProtocol?: string;
  type?: string;
}

export type BackgroundToContentMessage =
  | { type: 'CONTENT_PING' }
  | { type: 'CONTENT_AUTO_INSPECT'; maxRows?: number; highlight?: boolean; detectNext?: boolean }
  | { type: 'CONTENT_HIGHLIGHT_SELECTOR'; itemSelector: string }
  | { type: 'CONTENT_START_PICKER'; promptText?: string }
  | { type: 'CONTENT_PICK_NEXT'; promptText?: string }
  | { type: 'CONTENT_PICK_DETAIL_FIELD'; promptText?: string }
  | { type: 'CONTENT_PREVIEW_SELECTION'; itemSelector: string; itemDna?: ContainerDna; fields: FieldDef[]; maxRows?: number }
  | { type: 'CONTENT_EXTRACT_PAGE'; itemSelector: string; itemDna?: ContainerDna; fields: FieldDef[]; waitForItems?: boolean; waitTimeoutMs?: number }
  | { type: 'CONTENT_SUGGEST_DETAIL_FIELDS'; maxFields?: number; waitForStability?: boolean; stabilityTimeoutMs?: number }
  | { type: 'CONTENT_EXTRACT_DETAIL_PAGE'; fields: FieldDef[]; waitForStability?: boolean; stabilityTimeoutMs?: number }
  | { type: 'CONTENT_PAGE_SNAPSHOT'; itemSelector: string; itemDna?: ContainerDna }
  | { type: 'CONTENT_CLICK_NEXT'; nextSelector: string; nextDna?: ElementDna; itemSelector: string; itemDna?: ContainerDna; timeoutMs: number }
  | { type: 'CONTENT_SCROLL_NEXT'; itemSelector: string; itemDna?: ContainerDna; timeoutMs: number }
  | { type: 'CONTENT_GET_NETWORK_LOG' };

export type ContentToBackgroundResponse = {
  type: 'CONTENT_PONG';
  version: number;
  pageUrl: string;
  pageTitle: string;
};

export type ContentPickerResultMessage =
  | {
      type: 'CONTENT_PICKER_RESULT';
      ok: true;
      mode?: 'item' | 'next' | 'detail';
      preview?: SelectionPreview;
      nextSelector?: string;
      nextDna?: ElementDna;
      detailField?: FieldDef;
      sampleValue?: string;
    }
  | { type: 'CONTENT_PICKER_RESULT'; ok: false; mode?: 'item' | 'next' | 'detail'; error: string };

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export type DashboardGetActiveTabResponse = Result<{ tab: TargetTab | null }>;
export type DashboardPingTabResponse = Result<{ result: PingResult }>;
export type DashboardOpenTabResponse = Result<{ tab: TargetTab }>;
export type DashboardNavigateTabResponse = Result<{ tab: TargetTab }>;
export type DashboardAutoInspectResponse = Result<{
  candidates: SelectionPreview[];
  suggestedNext?: { selector: string; dna: ElementDna };
}>;
export type DashboardHighlightResponse = Result<{ count: number }>;
export type DashboardStartPickerResponse = Result<{ preview: SelectionPreview }>;
export type DashboardPickNextResponse = Result<{ nextSelector: string; nextDna?: ElementDna }>;
export type DashboardPickDetailFieldResponse = Result<{ field: FieldDef; sampleValue: string }>;
export type DashboardPreviewSelectionResponse = Result<{ preview: SelectionPreview }>;
export type DashboardExtractPageResponse = Result<{ extraction: PageExtraction; blocked?: string }>;
export type DashboardSuggestDetailFieldsResponse = Result<{ fields: FieldDef[]; pageUrl: string; pageTitle: string; blocked?: string }>;
export type DashboardExtractDetailPageResponse = Result<{ extraction: { url: string; title: string; row: ScrapedRow }; blocked?: string }>;
export type DashboardNextResponse = Result<{ changed: boolean; blocked?: string; url: string }>;
export type DashboardNetworkLogResponse = Result<{ entries: NetworkLogEntry[]; url: string; title: string }>;
export type DashboardSaveDraftResponse = Result<{ saved: true }>;
export type DashboardGetDraftResponse = Result<{ draft: SessionDraft | null }>;
export type DashboardGetSettingsResponse = Result<{ settings: ExtensionSettings }>;
export type DashboardSaveSettingsResponse = Result<{ saved: true }>;
export type DashboardCheckIncognitoResponse = Result<{ allowed: boolean }>;
export type DashboardCloseTabResponse = Result<{ closed: true }>;
export type DashboardAssetBlockingResponse = Result<{ active: boolean }>;

export function isContentPong(value: unknown): value is ContentToBackgroundResponse {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return v.type === 'CONTENT_PONG' && typeof v.version === 'number' && typeof v.pageUrl === 'string' && typeof v.pageTitle === 'string';
}

export function isPickerResultMessage(value: unknown): value is ContentPickerResultMessage {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (v.type !== 'CONTENT_PICKER_RESULT' || typeof v.ok !== 'boolean') return false;
  if (v.ok === false) return typeof v.error === 'string';
  return (
    (!!v.preview && typeof v.preview === 'object') ||
    typeof v.nextSelector === 'string' ||
    (!!v.detailField && typeof v.detailField === 'object')
  );
}
