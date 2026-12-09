export type ConnectionStatus = 'idle' | 'connecting' | 'connected' | 'error';

export interface TargetTab {
  id: number;
  url: string;
  title: string;
}

export interface PingResult {
  pageUrl: string;
  pageTitle: string;
}

export type FieldKind = 'text' | 'link' | 'image' | 'attribute';

export interface FieldDef {
  id: string;
  name: string;
  kind: FieldKind;
  selector: string;
  attribute?: string;
}

export interface ScrapedRow {
  [fieldId: string]: string;
}

export interface SelectionPreview {
  itemSelector: string;
  itemCount: number;
  fields: FieldDef[];
  rows: ScrapedRow[];
  pageUrl: string;
  pageTitle: string;
}

export interface SessionDraft {
  version: 1;
  createdAt: string;
  updatedAt: string;
  sourceUrl: string;
  pageTitle: string;
  itemSelector: string;
  fields: FieldDef[];
  dedupeKeyFieldId: string | null;
  previewRows: ScrapedRow[];
}

export type CrawlMode = 'url-range' | 'next-button' | 'infinite-scroll';
export type SessionStatus = 'idle' | 'running' | 'paused' | 'done' | 'error' | 'stopped';

export interface CrawlConfig {
  delayMs: number;
  jitterMs: number;
  timeoutMs: number;
  maxRetries: number;
  maxPages: number;
  maxScrollsPerPage: number;
}

export interface SessionConfig {
  mode: CrawlMode;
  name: string;
  startUrl: string;
  urlTemplate?: string;
  nextSelector?: string;
  itemSelector: string;
  fields: FieldDef[];
  dedupeKeyFieldId: string | null;
  config: CrawlConfig;
}

export interface SessionTotals {
  pagesVisited: number;
  rowsExtracted: number;
  rowsSaved: number;
  duplicates: number;
}

export interface SessionState {
  id: string;
  config: SessionConfig;
  status: SessionStatus;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  currentUrl?: string;
  currentPageIndex: number;
  nextUrl?: string;
  totals: SessionTotals;
  lastError?: string;
  lastCheckpointAt?: string;
}

export interface StoredRow {
  sessionId: string;
  pageIndex: number;
  sourceUrl: string;
  fingerprint: string;
  dedupeKey: string | null;
  data: ScrapedRow;
  createdAt: string;
}

export interface PageExtraction {
  url: string;
  title: string;
  rows: ScrapedRow[];
  blockedReason?: string;
}
