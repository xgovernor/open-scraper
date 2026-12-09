# v1 Spec — OpenScrape (Instant Data Scraper OSS alternative)

Status: **spec draft for build** (2026-12-09)  
Source of truth for scope: [`product-spec.md`](./product-spec.md) (confirmed)  
Implementation: not started

## 1. Summary

Build a general-purpose, local-first, open-source browser extension (WXT + MV3 + TypeScript, Chrome/Edge first) that scrapes repeating tabular/card data from web pages and exports deduped results reliably for large runs (20k–30k records).

The design prioritizes **correctness, resumability, and bounded memory** over runtime.

## 2. Goals

- General-purpose alternative to Instant Data Scraper (not a one-off script).
- Support common listing patterns: HTML tables and repeated cards/lists.
- Support pagination modes: URL pattern/range (primary), Next-button click, infinite scroll.
- Handle large runs unattended with checkpoint/resume and no manual restarts.
- Stream deduped CSV + JSONL during crawl; optional XLSX post-run export.
- Local-first, no telemetry/remote code by default, minimal permissions, MIT.

## 3. Non-goals (v1)

- Google Sheets connector (v2; interface only).
- Cloud backend / hosted crawling / multi-device sync.
- Custom JS transforms/plugins/scripting.
- Multi-tab or distributed crawling.
- CAPTCHA solving / anti-bot bypass.
- Auth automation (user must already be logged in if needed).
- Full-site crawler/spider (v1 is list/page-set extraction).

## 4. Benchmark / acceptance target

**Golden path:** `https://ratings.com.bd/hospital/page/1`

- 24,012 results, 10/page, 2,402 pages
- URL pagination: `/hospital/page/{n}/`
- Server-rendered card list, no login

**Pass criteria:**
- Completes 1..2402 unattended (or resumes after interruption) with no manual 2–3 page restarts.
- Produces deduped CSV + JSONL with near-100% row coverage.
- Dashboard remains responsive; no full-dataset in-memory rendering.
- Re-run/resume does not create duplicate-explosion.

## 5. User workflows

### 5.1 URL-range crawl (primary)
1. User opens dashboard.
2. User enters start URL / URL template (`.../page/{1..2402}/`) and run config.
3. User opens target page (or dashboard navigates active tab) and uses visual picker to select one card/row.
4. Engine suggests fields; user renames/removes/adds fields and selects dedupe key (optional).
5. User starts run.
6. Extension crawls pages sequentially, writes rows/checkpoints, appends CSV/JSONL.
7. User can pause/resume/stop; on restart, resume from last checkpoint.
8. User exports XLSX (optional) after completion.

### 5.2 Next-button / infinite-scroll crawl
Same setup, but pagination mode uses selected Next selector or scroll-until-no-new-rows. URL-range remains recommended for large jobs.

## 6. Architecture

### 6.1 WXT entrypoints

```text
entrypoints/
  background.ts          # service worker: session coordination, resume, downloads, alarms
  content.ts             # in-page scan/extract/paginate + picker overlay
  dashboard/             # persistent control plane UI
    index.html
    main.ts
    App.tsx
```

### 6.2 Core modules

```text
core/
  detect.ts      # find candidate repeating containers/items
  extract.ts     # extract fields from selected item/container
  selector.ts    # stable selectors for item/next button
  paginate.ts    # url-range / next-click / infinite-scroll strategies
  normalize.ts   # normalize text/urls/attrs
  dedupe.ts      # row fingerprint + key-based dedupe
shared/
  protocol.ts    # typed runtime messages
  types.ts       # Session, Field, Row, Checkpoint, etc.
storage/
  db.ts          # IndexedDB schema/access
  sessions.ts    # session/checkpoint CRUD
  rows.ts        # batch row writes + queries
  export-csv.ts  # incremental CSV append/export
  export-jsonl.ts# incremental JSONL append/export
  export-xlsx.ts # post-run chunked XLSX export
```

### 6.3 Responsibilities

- **Dashboard (persistent):** create/configure runs, show progress, preview last N rows, pause/resume/stop, trigger exports. No full dataset rendering.
- **Content script:** scan page, run picker, extract rows from selected container, detect/wait for row changes, perform next click/scroll actions.
- **Background:** orchestrates session state transitions, handles navigation/download APIs, resumes interrupted sessions, owns alarms/watchdog.
- **IndexedDB:** source of truth for sessions, rows, checkpoints, export metadata.

## 7. Data model (IndexedDB)

### 7.1 `sessions`
- `id` (pk, uuid)
- `name`
- `mode` (`url-range` | `next-button` | `infinite-scroll`)
- `startUrl`
- `urlTemplate` (nullable)
- `pageStart` / `pageEnd` (nullable)
- `currentPageIndex` (nullable)
- `nextSelector` (nullable)
- `itemSelector` (container/item selector)
- `fields` (array of field defs)
- `dedupeKeyFieldId` (nullable)
- `config` (delayMs, jitterMs, timeoutMs, maxRetries, batchSize, maxPages)
- `status` (`idle|scanning|ready|running|paused|error|done|stopped`)
- `totals` (`pagesVisited`, `rowsExtracted`, `rowsSaved`, `duplicates`)
- `createdAt`, `updatedAt`, `lastError` (nullable)

### 7.2 `rows`
- `id` (pk, auto/uuid)
- `sessionId` (index)
- `pageIndex` (index)
- `sourceUrl`
- `data` (object: fieldId -> value)
- `fingerprint` (string)
- `dedupeKey` (nullable string)
- `createdAt`

Indexes:
- `by_session`: `sessionId`
- `by_session_page`: `[sessionId+pageIndex]`
- `by_session_fingerprint`: `[sessionId+fingerprint]` (unique)
- `by_session_dedupe_key`: `[sessionId+dedupeKey]` (unique when present)

### 7.3 `checkpoints`
- `sessionId` (pk)
- `mode`
- `lastCompletedPageIndex`
- `nextUrl` (nullable)
- `nextSelector` (nullable)
- `lastFingerprint` (nullable)
- `lastRowCount`
- `updatedAt`

### 7.4 `exports`
- `id` (pk)
- `sessionId`
- `format` (`csv|jsonl|xlsx`)
- `status` (`pending|running|done|error`)
- `pathOrDownloadId` (nullable)
- `rowsExported`
- `createdAt`, `updatedAt`

## 8. Message protocol (typed)

Dashboard/background/content communicate via typed messages:

```ts
type Msg =
  | { type: 'SCAN_PAGE'; tabId: number }
  | { type: 'SCAN_RESULT'; candidates: Candidate[] }
  | { type: 'PICK_ITEM_START'; tabId: number }
  | { type: 'PICK_ITEM_RESULT'; selection: Selection }
  | { type: 'START_SESSION'; session: SessionConfig }
  | { type: 'PAUSE_SESSION'; sessionId: string }
  | { type: 'RESUME_SESSION'; sessionId: string }
  | { type: 'STOP_SESSION'; sessionId: string }
  | { type: 'EXTRACT_PAGE'; payload: { sessionId: string; selector: string; fields: FieldDef[] } }
  | { type: 'PAGE_EXTRACTED'; payload: PageResult }
  | { type: 'NAVIGATE_NEXT'; payload: NextAction }
  | { type: 'CHECKPOINT_SAVED'; payload: Checkpoint }
  | { type: 'EXPORT_REQUEST'; payload: { sessionId: string; format: 'csv'|'jsonl'|'xlsx' } }
  | { type: 'EXPORT_PROGRESS'; payload: { sessionId: string; format: string; rows: number } }
  | { type: 'ERROR'; payload: { sessionId?: string; code: string; message: string; pageUrl?: string } };
```

(Exact shapes finalized during implementation; keep protocol versioned.)

## 9. Core behavior

### 9.1 Detection
- Scan DOM for repeating siblings/containers (tables/lists/cards).
- Score by repetition count, text density, link presence, visual size.
- Return top candidates; user can switch.

### 9.2 Extraction
- For selected container/item selector, extract one record per item.
- Field types: text, attribute, href/src URL, image alt/title.
- Normalize whitespace; resolve relative URLs.
- Skip empty rows.

### 9.3 Pagination
- **URL-range:** generate URL list from template/range; no DOM next-click dependency. (Primary)
- **Next-button:** click selector, wait for row change (MutationObserver) or timeout.
- **Infinite scroll:** scroll container/window, capture newly appended items, stop when no growth after N attempts.

### 9.4 Dedupe
- Compute `fingerprint = hash(normalized selected field values)`.
- If `dedupeKeyFieldId` set, also require unique `dedupeKey`.
- Duplicate rows are counted but not written/exported.

### 9.5 Checkpoint/resume
- Checkpoint after each page/batch commit.
- Resume uses checkpoint + session config to continue next URL/page.
- On error/block, save checkpoint and mark session `paused`/`error` with reason.

### 9.6 Export
- CSV/JSONL appended incrementally during crawl (or stream from DB in chunks).
- XLSX generated post-run from IndexedDB in chunks; lazy-load SheetJS.
- Export never loads full dataset into UI table.

## 10. Reliability & performance

- Sequential single-tab crawling.
- Configurable: delay, jitter, timeout, retries, batch size, max pages.
- Backoff retry for transient navigation/extraction failures.
- Wait strategy: MutationObserver + timeout (not fixed long sleep only).
- Bounded memory: process current page/batch only.
- UI preview: last 50–100 rows via paged DB query.
- Stop + checkpoint on detected block/captcha/login wall.

## 11. Security / privacy / permissions

- MIT license.
- No analytics, no remote code, no third-party data upload by default.
- Minimal permissions (target): `storage`, `downloads`, `activeTab`, `scripting`, `tabs`/`sidePanel` only as needed.
- Prefer on-demand script injection over broad always-on content scripts where feasible.
- All scraped data stored locally (IndexedDB/files chosen by user download flow).

## 12. UX requirements

- Dashboard shows: session config, status, pages visited, rows extracted/saved/duplicates, last error, last checkpoint time.
- Controls: Start, Pause, Resume, Stop, Export CSV/JSONL/XLSX.
- Picker overlay: highlight candidates, confirm selection, preview extracted sample rows.
- Clear warning when selected mode is risky for large runs (recommend URL-range).

## 13. Testing / acceptance

### Automated
- Unit tests: URL template expansion, dedupe fingerprint/key, selector stability helpers, CSV escaping, JSONL line output.
- Fixture tests: HTML table, card list, next-button pagination, infinite-scroll append.

### Manual (required)
- Benchmark: `ratings.com.bd/hospital` pages 1..2402 (or configured range) unattended.
- Interrupt test: close/reload mid-run, resume from checkpoint.
- Verify no duplicate-explosion; verify CSV+JSONL row counts match saved rows.
- Verify dashboard responsive during run.

## 14. Delivery milestones

1. WXT scaffold + dashboard/content/background skeleton + protocol/types.
2. Picker + detect/extract for table/card.
3. URL-range crawler + IndexedDB + checkpoint/resume.
4. Incremental CSV/JSONL + post-run XLSX.
5. Next-button + infinite-scroll modes.
6. Hardening (block detection, retries, diagnostics, permission audit).

## 15. Open implementation choices (to settle in tickets)

- Dexie vs `idb` (prefer simplest reliable wrapper).
- Dashboard as tab vs extension window (both acceptable; persistent).
- CSV/JSONL write mechanism during crawl (File System Access where available vs download stream fallback) while keeping local-first UX.
