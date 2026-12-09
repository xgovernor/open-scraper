# WXT-based open-source alternative — architecture proposal

> Status: proposal validated by confirmed spec (`product-spec.md`). Use this as architecture reference; implementation details live in `implementation-plan.md`.

## Feasibility

Yes. This is a good fit for **WXT (MV3, Vite, TypeScript)**. WXT gives the extension scaffolding; the scraping engine is custom.

WXT helps with:
- File-based entrypoints (`background`, `content`, `popup`/`sidepanel`/`dashboard`, `options`)
- Vite build/HMR, TypeScript
- Browser API polyfills (`browser.*` / chrome)
- Storage/messaging helpers and manifest generation
- Cross-browser packaging (Chrome/Edge/Firefox)

## Why Instant Data Scraper stalls on large runs (likely)

Symptoms reported: 20k tabular records; stuck after ~10k page visits; must restart every 2-3 pages.

Likely causes (common in this design):
- **All rows kept in memory** (JS arrays + UI state) -> RAM growth.
- **Preview grid renders too much data** (Handsontable/spreadsheet DOM) -> UI freezes.
- **No checkpoint/resume** -> crash/stall loses progress.
- **Whole-page DOM rescans** (`body *`) and repeated heavy extraction on growing pages.
- **Infinite scroll pages grow huge** (DOM nodes accumulate), slowing selectors/layout.
- **Popup lifecycle/state fragility**; orchestration not durable.
- **Fixed-delay waits** instead of observing DOM changes; brittle on slow/variable pages.
- **No backpressure/streaming export**; final export builds giant objects.

For 20k-30k records, the design must be **streaming + checkpointed + disk-backed**, not in-memory + popup-rendered.

## Target architecture

```text
entrypoints/
  background.ts        # session coordinator, alarms, resume, exports
  content.ts           # in-page detector/extractor/paginator (lightweight)
  dashboard/           # persistent extension page (UI)
    index.html
    main.tsx
core/
  detect.ts            # candidate table/list detection
  extract.ts           # row extraction + schema normalization
  selector.ts          # stable selector generation/fallback
  paginate.ts          # next-click / infinite-scroll / url-pattern strategies
  dedupe.ts            # row fingerprinting
storage/
  db.ts                # IndexedDB (Dexie/idb) tables: sessions, rows, checkpoints
  export.ts            # chunked CSV/JSONL/XLSX export
shared/
  protocol.ts          # typed messages
  types.ts
```

### Runtime model

- **Dashboard (extension page/tab)** = control plane/UI. Persistent, not a disappearing popup.
- **Content script** = data plane. Extracts only selected container rows and paginates.
- **Background** = lightweight coordinator (resume, alarms, permissions, downloads).
- **IndexedDB** = source of truth for rows/checkpoints.

## Performance design for 20k-30k records

### 1) Disk-backed, not memory-backed
- Write rows in batches (e.g. 250-1000 rows/transaction) to IndexedDB.
- Keep only current page/batch in memory.
- Store checkpoint after every successful page:
  - `sessionId`, `startUrl`, `pageIndex`, `nextSelector`, `lastRowHash`, `totalRows`, `status`, `updatedAt`.

### 2) No giant DOM preview
- Do not render 20k rows.
- UI shows count + last N rows (paginated query from IndexedDB).
- Use virtualized table (TanStack Virtual) only for viewed slice.

### 3) Efficient extraction
- Detect once, then extract from a specific container selector (not `body *` every cycle).
- Extract only needed fields (text/link/src/attrs selected by schema).
- Use `MutationObserver` to detect appended rows / next-page content; fallback timeout.
- Chunk long extraction with `requestIdleCallback`/small async blocks to avoid jank.

### 4) Durable crawl loop
- State machine: `idle -> detecting -> ready -> crawling -> paused/error -> done`.
- Auto-resume from checkpoint on reload/crash.
- Retry with backoff for wait-for-rows/next-click failures.
- Hard limits + watchdog: max pages, max idle time, max retries per page.
- Deduplicate rows by stable fingerprint (e.g. hash of selected key fields).

### 5) Pagination strategy
- Prefer **next-button click** with row-change detection.
- Infinite scroll only when needed; detect end by no-new-rows + height stable.
- Best option when available: **URL/page-number pattern** (most stable, lowest DOM bloat).
- For virtualized/infinite-scroll sites, capture incrementally and dedupe aggressively.

### 6) Export strategy
- **CSV/JSONL streaming** from IndexedDB in chunks (safe for large datasets).
- XLSX generated from chunks at end (or offer CSV/JSONL for very large runs).
- Never build one giant in-memory sheet for 30k+ unless tested.

## Suggested data model (IndexedDB)

- `sessions`: id, name, url, selector, pagination config, schema, status, totals
- `rows`: [sessionId+id], sessionId, pageIndex, data, fingerprint, createdAt
- `checkpoints`: sessionId, pageIndex, nextCursor/selector, lastFingerprint, updatedAt

Indexes: `rows.sessionId`, `rows.sessionId+fingerprint` (dedupe), `sessions.updatedAt`.

## WXT entrypoint sketch

- `entrypoints/content.ts`
  - receives `SCAN_PAGE`, `EXTRACT_PAGE`, `CLICK_NEXT`, `SCROLL_NEXT`
  - returns candidate selectors + extracted rows + next-state
- `entrypoints/background.ts`
  - manages session lifecycle, permissions, downloads
- `entrypoints/dashboard/App.tsx`
  - start/pause/resume, preview, export

Message contract (typed):
```ts
type Msg =
  | { type: 'SCAN_PAGE' }
  | { type: 'START_SESSION'; payload: SessionConfig }
  | { type: 'PAGE_RESULT'; payload: { rows: Row[]; nextFound: boolean; fingerprint: string } }
  | { type: 'CHECKPOINT'; payload: Checkpoint }
  | { type: 'EXPORT'; payload: { sessionId: string; format: 'csv'|'jsonl'|'xlsx' } };
```

## Practical limits / expectations

- 20k-30k records is realistic with disk-backed batching and checkpointing.
- "10k page visits" is extreme for a browser-tab crawl; feasible only with aggressive checkpointing, low per-page overhead, and stable pagination. Expect hours and occasional site throttling.
- Infinite-scroll pages are hardest (DOM bloat). Pagination by URL/next is preferred.
- Browser extension memory is limited; UI must never hold full dataset.

## MVP scope (build this first)

1. WXT + TS + dashboard page.
2. Manual container pick + auto-detect candidates.
3. Next-button pagination + MutationObserver wait.
4. IndexedDB batch writes + checkpoint/resume.
5. CSV/JSONL export.
6. Row dedupe + progress counters.

Then add: XLSX streaming strategy, selector healing, URL-pattern pagination, detail-page enrichment.
