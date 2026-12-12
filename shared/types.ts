export type ConnectionStatus = 'idle' | 'connecting' | 'connected' | 'error';

export interface TargetTab {
  id: number;
  url: string;
  title: string;
  incognito?: boolean;
  windowId?: number;
}

export interface PingResult {
  pageUrl: string;
  pageTitle: string;
}

export type FieldKind = 'text' | 'link' | 'image' | 'attribute';

export interface AncestorSignature {
  tag: string;
  id?: string;
  classes: string[];
  role?: string;
}

export interface ElementDna {
  version: 1;
  tag: string;
  id?: string;
  classes: string[];
  role?: string;
  type?: string;
  rel?: string;
  ariaLabel?: string;
  title?: string;
  name?: string;
  dataAttrs: Record<string, string>;
  hrefPattern?: string;
  text?: string;
  textTokens: string[];
  nthFromStart: number;
  nthFromEnd: number;
  ancestors: AncestorSignature[];
  primarySelector: string;
  fallbackSelector: string;
  /** Normalized nearby visible label text (e.g. "Phone", "Address") for detail-field DNA healing. */
  labelAnchor?: string;
}

export interface ContainerDna {
  version: 1;
  itemTag: string;
  itemClasses: string[];
  parentDna: ElementDna;
  childTags: string[];
  primarySelector: string;
}

export type FieldSource =
  | 'selector'
  | 'jsonld'
  | 'article-body'
  | 'label-value'
  | 'microdata'
  | 'meta'
  | 'embedded-json'
  | 'ai-fallback';

export type PhoneOutputFormat = 'e164' | 'international' | 'national';

export type ColumnTransform =
  | { type: 'trim' }
  | { type: 'regex-extract'; pattern: string; group?: number; flags?: string }
  | { type: 'regex-replace'; pattern: string; replacement: string; flags?: string }
  | { type: 'split'; separator: string; index: number }
  | { type: 'number'; decimals?: number }
  | { type: 'date-iso' }
  | { type: 'resolve-url' }
  | { type: 'affix'; prefix?: string; suffix?: string }
  | { type: 'email' }
  | { type: 'phone'; country?: string; format?: PhoneOutputFormat }
  | { type: 'case'; mode: 'lower' | 'upper' | 'title' }
  | { type: 'replace'; search: string; replacement: string; caseSensitive?: boolean };

export interface FieldDerivedFrom {
  sourceFieldId: string;
  separator: string;
  index: number;
}

export interface FieldDef {
  id: string;
  name: string;
  kind: FieldKind;
  selector: string;
  attribute?: string;
  dna?: ElementDna;
  /** Alternative selectors for detail pages, tried in order when `selector` misses. */
  fallbacks?: string[];
  /** Where the value comes from. Defaults to `selector`. */
  source?: FieldSource;
  /** Dotted path used when `source` is `jsonld` or `embedded-json`. */
  path?: string;
  /** Optional script selector for `embedded-json` source. */
  jsonRootSelector?: string;
  /** Normalized visible label text used for label-anchored key-value lookup on detail pages. */
  labelAnchor?: string;
  /** Latest sample preview value captured during detail sampling or picking (UI hint only). */
  sampleValue?: string;
  /** Non-destructive presentation & export transforms applied at display/export time. */
  transforms?: ColumnTransform[];
  /** Non-destructive split derivation referencing a source column. */
  derivedFrom?: FieldDerivedFrom;
  /** Hide column from grid display & export without deleting underlying raw data. */
  hidden?: boolean;
}

export interface RowCleaningConfig {
  quickFilter: string;
  hideEmptyRows: boolean;
  /** Empty string = off, '__all__' = full row dedupe, otherwise a specific field ID. */
  dedupeFieldId: string;
}

export type DatasetExportFormat = 'csv' | 'xlsx' | 'jsonl' | 'json';

export type RecipeMatchKind = 'domain' | 'path-prefix' | 'url-pattern';

export interface RecipeMatchRule {
  kind: RecipeMatchKind;
  hostname: string;
  pathPrefix?: string;
  pattern?: string;
}

export interface SiteRecipe {
  id: string;
  schemaVersion: 1;
  name: string;
  createdAt: string;
  updatedAt: string;
  match: RecipeMatchRule;
  sampleUrl: string;
  mode: CrawlMode | 'single-page';
  scrapeMode: 'list' | 'details';
  itemSelector: string;
  itemDna?: ContainerDna;
  fields: FieldDef[];
  dedupeKeyFieldId: string | null;
  nextSelector?: string;
  nextDna?: ElementDna;
  virtualScroll?: boolean;
  preExtractActions?: PreExtractAction[];
  urlTemplate?: string;
  detail?: DetailConfig;
  config?: Partial<CrawlConfig>;
}

export interface RecipeExportEnvelope {
  schemaVersion: 1;
  app: 'openscrape';
  exportedAt: string;
  recipes: SiteRecipe[];
}

export interface ScrapedRow {
  [fieldId: string]: string;
}

export interface SelectionPreview {
  itemSelector: string;
  itemDna?: ContainerDna;
  itemCount: number;
  fields: FieldDef[];
  rows: ScrapedRow[];
  pageUrl: string;
  pageTitle: string;
  frameId?: number;
  frameUrl?: string;
  sourceKind?: 'dom' | 'shadow' | 'iframe' | 'embedded-json' | 'api-json';
  sourceDetail?: string;
  suggestedVirtualScroll?: boolean;
  apiReplay?: ApiReplayConfig;
}

export interface ApiReplayConfig {
  endpointUrl: string;
  arrayPath: string;
  method?: string;
  cursorPath?: string;
  cursorParam?: string;
}

export interface CapturedApiEndpoint {
  id: string;
  url: string;
  method: string;
  status: number;
  contentType: string;
  capturedAt: string;
  itemCount: number;
  arrayPath: string;
  preview: SelectionPreview;
  cursorPath?: string;
  cursorParam?: string;
}

export interface SessionDraft {
  version: 1;
  createdAt: string;
  updatedAt: string;
  sourceUrl: string;
  pageTitle: string;
  itemSelector: string;
  itemDna?: ContainerDna;
  fields: FieldDef[];
  dedupeKeyFieldId: string | null;
  previewRows: ScrapedRow[];
  frameId?: number;
  frameUrl?: string;
}

export type CrawlMode = 'url-range' | 'next-button' | 'infinite-scroll' | 'load-more';
export type SessionStatus = 'idle' | 'running' | 'paused' | 'done' | 'error' | 'stopped';

export interface PreExtractAction {
  type: 'click' | 'dismiss' | 'wait';
  selector?: string;
  dna?: ElementDna;
  waitMs?: number;
  label?: string;
}

export type UrlQueueSource = 'range' | 'sitemap' | 'list';

export interface UrlQueueConfig {
  source: UrlQueueSource;
  urls: string[];
  rawUrls?: string[];
  filterPattern?: string;
  discoveredFrom?: string;
}

export interface CrawlConfig {
  delayMs: number;
  jitterMs: number;
  timeoutMs: number;
  maxRetries: number;
  maxPages: number;
  maxScrollsPerPage: number;
  concurrency?: number;
}

export interface DetailConfig {
  enabled: boolean;
  urlFieldId: string;
  fields: FieldDef[];
  sampleCount: number;
}

export interface SessionConfig {
  mode: CrawlMode;
  name: string;
  startUrl: string;
  urlTemplate?: string;
  urlQueue?: UrlQueueConfig;
  nextSelector?: string;
  nextDna?: ElementDna;
  frameId?: number;
  frameUrl?: string;
  virtualScroll?: boolean;
  preExtractActions?: PreExtractAction[];
  itemSelector: string;
  itemDna?: ContainerDna;
  fields: FieldDef[];
  dedupeKeyFieldId: string | null;
  config: CrawlConfig;
  detail?: DetailConfig;
  apiReplay?: ApiReplayConfig;
}

export interface SessionTotals {
  pagesVisited: number;
  rowsExtracted: number;
  rowsSaved: number;
  duplicates: number;
  detailsVisited: number;
  detailsSaved: number;
  detailsFailed: number;
}

export type RunPhase = 'list' | 'details';

export interface SessionState {
  id: string;
  config: SessionConfig;
  status: SessionStatus;
  phase?: RunPhase;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  currentUrl?: string;
  currentPageIndex: number;
  detailCursor?: number;
  nextUrl?: string;
  totals: SessionTotals;
  lastError?: string;
  lastCheckpointAt?: string;
  /** Incremental UTF-8 byte estimate for rows + logs stored in IndexedDB. */
  estimatedBytes?: number;
}

export interface StoredRow {
  sessionId: string;
  pageIndex: number;
  sourceUrl: string;
  fingerprint: string;
  dedupeKey: string | null;
  data: ScrapedRow;
  detailUrl?: string;
  detailStatus?: 'pending' | 'done' | 'failed' | 'skipped';
  createdAt: string;
}

export interface PageExtraction {
  url: string;
  title: string;
  rows: ScrapedRow[];
  blockedReason?: string;
}

export type CsvDelimiter = ',' | ';' | '\t';
export type SupportedLocale = 'en' | 'bn';
export type LanguageSetting = 'auto' | SupportedLocale;
export const AI_LANGUAGES = ['de', 'en', 'es', 'fr', 'ja'] as const;
export type AiLanguage = (typeof AI_LANGUAGES)[number];
export const VALID_GRID_PAGE_SIZES = [250, 500, 1000] as const;
export type GridPageSize = (typeof VALID_GRID_PAGE_SIZES)[number];
export type ThemeSetting = 'light' | 'dark';
export type BlockReasonCode =
  | 'captcha'
  | 'access_denied'
  | 'rate_limit'
  | 'bot_verification'
  | 'login_wall';

export interface ExtensionSettings {
  version: 1;
  language: LanguageSetting;
  theme: ThemeSetting;
  autoInspectOnOpen: boolean;
  highlightOnInspect: boolean;
  maxPreviewRows: number;
  autoDetectNext: boolean;
  skipAdAnalyticsFrames: boolean;
  defaultDelayMs: number;
  defaultJitterMs: number;
  defaultTimeoutMs: number;
  defaultMaxRetries: number;
  defaultConcurrency: number;
  blockHeavyAssets: boolean;
  enableFastFetch: boolean;
  enableBuiltInAiFallback: boolean;
  aiInputLanguage: AiLanguage;
  aiOutputLanguage: AiLanguage;
  stopOnBlock: boolean;
  sandboxIncognito: boolean;
  detailedLogging: boolean;
  gridPageSize: GridPageSize;
  csvDelimiter: CsvDelimiter;
  csvIncludeBom: boolean;
  csvFormulaGuard: boolean;
  includeSourceUrl: boolean;
  emptyCellValue: string;
}

export const DEFAULT_EXTENSION_SETTINGS: ExtensionSettings = {
  version: 1,
  language: 'auto',
  theme: 'light',
  autoInspectOnOpen: true,
  highlightOnInspect: true,
  maxPreviewRows: 100,
  autoDetectNext: false,
  skipAdAnalyticsFrames: true,
  defaultDelayMs: 1000,
  defaultJitterMs: 400,
  defaultTimeoutMs: 15000,
  defaultMaxRetries: 3,
  defaultConcurrency: 1,
  blockHeavyAssets: true,
  enableFastFetch: true,
  enableBuiltInAiFallback: false,
  aiInputLanguage: 'en',
  aiOutputLanguage: 'en',
  stopOnBlock: true,
  sandboxIncognito: false,
  detailedLogging: false,
  gridPageSize: 500,
  csvDelimiter: ',',
  csvIncludeBom: true,
  csvFormulaGuard: false,
  includeSourceUrl: true,
  emptyCellValue: ''
};

export interface ScrapeLogEntry {
  id: string;
  sessionId: string;
  ts: string;
  level: 'info' | 'warn' | 'error';
  event: string;
  message: string;
  data?: unknown;
}
