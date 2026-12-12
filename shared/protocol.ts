import type {
  CapturedApiEndpoint,
  ContainerDna,
  ElementDna,
  ExtensionSettings,
  FieldDef,
  PageExtraction,
  PingResult,
  PreExtractAction,
  ScrapedRow,
  SelectionPreview,
  SessionDraft,
  TargetTab
} from './types';

export const PROTOCOL_VERSION = 1;

export interface FrameInfo {
  frameId: number;
  parentFrameId: number;
  url: string;
  origin: string | null;
  hostname: string | null;
  isCrossOrigin: boolean;
  requiresPermission: boolean;
}

export type DashboardToBackgroundMessage =
  | { type: 'DASHBOARD_GET_ACTIVE_TAB' }
  | { type: 'DASHBOARD_PING_TAB'; tabId: number; frameId?: number }
  | { type: 'DASHBOARD_LIST_FRAMES'; tabId: number }
  | { type: 'DASHBOARD_OPEN_TAB'; url: string; active?: boolean; waitUntil?: 'domcontentloaded' | 'complete'; blockAssets?: boolean }
  | { type: 'DASHBOARD_NAVIGATE_TAB'; tabId: number; url: string; active?: boolean; waitUntil?: 'domcontentloaded' | 'complete' }
  | { type: 'DASHBOARD_AUTO_INSPECT'; tabId: number; frameId?: number; maxRows?: number; highlight?: boolean; detectNext?: boolean }
  | { type: 'DASHBOARD_HIGHLIGHT_SELECTOR'; tabId: number; frameId?: number; itemSelector: string }
  | { type: 'DASHBOARD_START_PICKER'; tabId: number; frameId?: number }
  | { type: 'DASHBOARD_PICK_LIST_COLUMN'; tabId: number; frameId?: number; itemSelector: string; itemDna?: ContainerDna; existingFields?: FieldDef[] }
  | { type: 'DASHBOARD_PICK_NEXT'; tabId: number; frameId?: number }
  | { type: 'DASHBOARD_PICK_DETAIL_FIELD'; tabId: number; frameId?: number }
  | { type: 'DASHBOARD_PICK_ACTION'; tabId: number; frameId?: number }
  | { type: 'DASHBOARD_PREVIEW_SELECTION'; tabId: number; frameId?: number; itemSelector: string; itemDna?: ContainerDna; fields: FieldDef[]; maxRows?: number }
  | { type: 'DASHBOARD_EXTRACT_PAGE'; tabId: number; frameId?: number; itemSelector: string; itemDna?: ContainerDna; fields: FieldDef[]; waitForItems?: boolean; waitTimeoutMs?: number; preExtractActions?: PreExtractAction[] }
  | { type: 'DASHBOARD_SUGGEST_DETAIL_FIELDS'; tabId: number; frameId?: number; maxFields?: number; waitForStability?: boolean; stabilityTimeoutMs?: number; preExtractActions?: PreExtractAction[] }
  | { type: 'DASHBOARD_EXTRACT_DETAIL_PAGE'; tabId: number; frameId?: number; fields: FieldDef[]; waitForStability?: boolean; stabilityTimeoutMs?: number; preExtractActions?: PreExtractAction[]; includePageText?: boolean }
  | { type: 'DASHBOARD_CLICK_NEXT'; tabId: number; frameId?: number; nextSelector: string; nextDna?: ElementDna; itemSelector: string; itemDna?: ContainerDna; timeoutMs: number }
  | { type: 'DASHBOARD_CLICK_LOAD_MORE'; tabId: number; frameId?: number; nextSelector: string; nextDna?: ElementDna; itemSelector: string; itemDna?: ContainerDna; timeoutMs: number }
  | { type: 'DASHBOARD_SCROLL_NEXT'; tabId: number; frameId?: number; itemSelector: string; itemDna?: ContainerDna; timeoutMs: number }
  | { type: 'DASHBOARD_VIRTUAL_SCROLL_STEP'; tabId: number; frameId?: number; itemSelector: string; itemDna?: ContainerDna; fields: FieldDef[]; stepPx?: number; timeoutMs: number }
  | { type: 'DASHBOARD_RUN_PRE_ACTIONS'; tabId: number; frameId?: number; actions: PreExtractAction[] }
  | { type: 'DASHBOARD_GET_NETWORK_LOG'; tabId: number }
  | { type: 'DASHBOARD_SAVE_DRAFT'; draft: SessionDraft }
  | { type: 'DASHBOARD_GET_DRAFT' }
  | { type: 'DASHBOARD_CLEAR_DRAFT' }
  | { type: 'DASHBOARD_GET_SETTINGS' }
  | { type: 'DASHBOARD_SAVE_SETTINGS'; settings: ExtensionSettings }
  | { type: 'DASHBOARD_CHECK_INCOGNITO' }
  | { type: 'DASHBOARD_OPEN_SANDBOX_TAB'; url: string; waitUntil?: 'domcontentloaded' | 'complete'; blockAssets?: boolean }
  | { type: 'DASHBOARD_CLOSE_TAB'; tabId: number }
  | { type: 'DASHBOARD_SET_ASSET_BLOCKING'; tabId: number; enabled: boolean }
  | { type: 'DASHBOARD_CLEAR_ASSET_BLOCKING' }
  | { type: 'DASHBOARD_OPEN_EXTENSION_SETTINGS' }
  | { type: 'DASHBOARD_SET_API_CAPTURE'; tabId: number; enabled: boolean }
  | { type: 'DASHBOARD_GET_CAPTURED_APIS'; tabId: number }
  | { type: 'DASHBOARD_CLEAR_CAPTURED_APIS'; tabId: number }
  | { type: 'DASHBOARD_REPLAY_API_FETCH'; tabId: number; url: string; method?: string }
  | { type: 'DASHBOARD_FETCH_BINARY'; url: string };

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
  | { type: 'CONTENT_PICK_LIST_COLUMN'; itemSelector: string; itemDna?: ContainerDna; existingFields?: FieldDef[]; promptText?: string }
  | { type: 'CONTENT_PICK_NEXT'; promptText?: string }
  | { type: 'CONTENT_PICK_DETAIL_FIELD'; promptText?: string }
  | { type: 'CONTENT_PICK_ACTION'; promptText?: string }
  | { type: 'CONTENT_PREVIEW_SELECTION'; itemSelector: string; itemDna?: ContainerDna; fields: FieldDef[]; maxRows?: number }
  | { type: 'CONTENT_EXTRACT_PAGE'; itemSelector: string; itemDna?: ContainerDna; fields: FieldDef[]; waitForItems?: boolean; waitTimeoutMs?: number; preExtractActions?: PreExtractAction[] }
  | { type: 'CONTENT_SUGGEST_DETAIL_FIELDS'; maxFields?: number; waitForStability?: boolean; stabilityTimeoutMs?: number; preExtractActions?: PreExtractAction[] }
  | { type: 'CONTENT_EXTRACT_DETAIL_PAGE'; fields: FieldDef[]; waitForStability?: boolean; stabilityTimeoutMs?: number; preExtractActions?: PreExtractAction[]; includePageText?: boolean }
  | { type: 'CONTENT_PAGE_SNAPSHOT'; itemSelector: string; itemDna?: ContainerDna }
  | { type: 'CONTENT_CLICK_NEXT'; nextSelector: string; nextDna?: ElementDna; itemSelector: string; itemDna?: ContainerDna; timeoutMs: number }
  | { type: 'CONTENT_CLICK_LOAD_MORE'; nextSelector: string; nextDna?: ElementDna; itemSelector: string; itemDna?: ContainerDna; timeoutMs: number }
  | { type: 'CONTENT_SCROLL_NEXT'; itemSelector: string; itemDna?: ContainerDna; timeoutMs: number }
  | { type: 'CONTENT_VIRTUAL_SCROLL_STEP'; itemSelector: string; itemDna?: ContainerDna; fields: FieldDef[]; stepPx?: number; timeoutMs: number }
  | { type: 'CONTENT_RUN_PRE_ACTIONS'; actions: PreExtractAction[] }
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
      mode?: 'item' | 'next' | 'detail' | 'action' | 'column';
      preview?: SelectionPreview;
      nextSelector?: string;
      nextDna?: ElementDna;
      detailField?: FieldDef;
      sampleValue?: string;
      actionSelector?: string;
      actionDna?: ElementDna;
      actionLabel?: string;
    }
  | { type: 'CONTENT_PICKER_RESULT'; ok: false; mode?: 'item' | 'next' | 'detail' | 'action' | 'column'; error: string };

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export type DashboardGetActiveTabResponse = Result<{ tab: TargetTab | null }>;
export type DashboardPingTabResponse = Result<{ result: PingResult }>;
export type DashboardListFramesResponse = Result<{ frames: FrameInfo[] }>;
export type DashboardOpenTabResponse = Result<{ tab: TargetTab }>;
export type DashboardNavigateTabResponse = Result<{ tab: TargetTab }>;
export type DashboardAutoInspectResponse = Result<{
  candidates: SelectionPreview[];
  suggestedNext?: { selector: string; dna: ElementDna };
}>;
export type DashboardHighlightResponse = Result<{ count: number }>;
export type DashboardStartPickerResponse = Result<{ preview: SelectionPreview }>;
export type DashboardPickListColumnResponse = Result<{ field: FieldDef; sampleValue: string }>;
export type DashboardPickNextResponse = Result<{ nextSelector: string; nextDna?: ElementDna }>;
export type DashboardPickDetailFieldResponse = Result<{ field: FieldDef; sampleValue: string }>;
export type DashboardPickActionResponse = Result<{ selector: string; dna?: ElementDna; label: string }>;
export type DashboardPreviewSelectionResponse = Result<{ preview: SelectionPreview }>;
export type DashboardExtractPageResponse = Result<{ extraction: PageExtraction; blocked?: string }>;
export type DashboardSuggestDetailFieldsResponse = Result<{ fields: FieldDef[]; pageUrl: string; pageTitle: string; blocked?: string }>;
export type DashboardExtractDetailPageResponse = Result<{ extraction: { url: string; title: string; row: ScrapedRow; compactText?: string }; blocked?: string }>;
export type DashboardNextResponse = Result<{ changed: boolean; blocked?: string; url: string }>;
export type DashboardVirtualScrollStepResponse = Result<{
  rows: ScrapedRow[];
  atBottom: boolean;
  changed: boolean;
  url: string;
  title: string;
  blocked?: string;
}>;
export type DashboardRunPreActionsResponse = Result<{ executed: number }>;
export type DashboardNetworkLogResponse = Result<{ entries: NetworkLogEntry[]; url: string; title: string }>;
export type DashboardSaveDraftResponse = Result<{ saved: true }>;
export type DashboardGetDraftResponse = Result<{ draft: SessionDraft | null }>;
export type DashboardClearDraftResponse = Result<{ cleared: true }>;
export type DashboardGetSettingsResponse = Result<{ settings: ExtensionSettings }>;
export type DashboardSaveSettingsResponse = Result<{ saved: true }>;
export type DashboardCheckIncognitoResponse = Result<{ allowed: boolean }>;
export type DashboardCloseTabResponse = Result<{ closed: true }>;
export type DashboardAssetBlockingResponse = Result<{ active: boolean }>;
export type DashboardOpenExtensionSettingsResponse = Result<{ opened: boolean; browser: 'chrome' | 'firefox' }>;
export type DashboardSetApiCaptureResponse = Result<{ enabled: boolean }>;
export type DashboardGetCapturedApisResponse = Result<{ enabled: boolean; endpoints: CapturedApiEndpoint[] }>;
export type DashboardClearCapturedApisResponse = Result<{ cleared: true }>;
export type DashboardReplayApiFetchResponse = Result<{ url: string; status: number; payload: unknown }>;
export type DashboardFetchBinaryResponse = Result<{ base64: string; contentType: string; size: number }>;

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
    typeof v.actionSelector === 'string' ||
    (!!v.detailField && typeof v.detailField === 'object')
  );
}
