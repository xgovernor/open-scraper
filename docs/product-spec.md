# Product spec (confirmed)

Status: **confirmed** (2026-12-09)  
Implementation: not started (docs-first)

See also: [`spec.md`](./spec.md) (build-ready architecture/data/protocol spec) and [`implementation-plan.md`](./implementation-plan.md).

## 1) Product goal

Build a **general-purpose, open-source alternative to Instant Data Scraper** from day one.

The product is a **WXT-based Manifest V3 browser extension** (TypeScript), **Chrome/Edge first**, fully **local-first** (no required backend service). Optional connectors may be added later.

## 2) Problem this must solve

Instant Data Scraper works for small ad-hoc scrapes but can stall on large runs (reported case: 20k tabular records; stuck after ~10k page visits; required restart every 2–3 pages). The new design must avoid in-memory/UI-bound crawling.

## 3) Success criteria

A run is successful when it is:

- **Unattended** (no manual restart every few pages)
- **Resumable** after crash/browser restart/extension reload
- **Near-100% complete**
- **Deduped** (no duplicate-explosion)
- **Runtime secondary** to correctness/reliability

## 4) Anchor benchmark (v1 golden path)

Use this real page as the v1 reliability/performance benchmark:

- URL: `https://ratings.com.bd/hospital/page/1`
- Site section: Hospitals & clinics directory (ratings.com.bd)
- Observed (2026-12-09): **24,012 results**, **10 per page**, **2,402 pages**, URL pagination (`/hospital/page/{n}/`)
- Content: server-rendered card/list results, no login visible

**v1 done for benchmark:** scrape the full dataset unattended with checkpoint/resume and deduped CSV + JSONL output (no manual restarts).

> Note: the previously reported “10k page visits” stall was a symptom from another run; this benchmark is the confirmed acceptance target for v1 reliability.

## 5) Functional requirements (v1)

### 5.1 Extraction
- Visual picker: user clicks one row/card; engine detects repeating items.
- Auto-suggest fields/columns: visible text, link URLs, image URLs, basic attrs (`alt`, `title`).
- User can rename/remove/add fields before run.
- Works for table rows and repeating card/list layouts.
- No custom JS transforms/plugins in v1.

### 5.2 Pagination
Support all three modes (general-purpose), with URL pattern as recommended for large runs:

1. **URL template/range (recommended / first implementation)**
   - Example: `https://ratings.com.bd/hospital/page/{1..2402}/`
   - Deterministic and resumable.
2. **Next-button click (convenience)**
   - User selects next control; engine clicks and waits for row change.
3. **Infinite scroll**
   - Scroll + wait for appended rows + dedupe.

### 5.3 Dedupe
- Default: automatic stable row fingerprint (hash of normalized selected fields).
- Optional: user-selected key column (e.g. detail URL/ID) for stricter dedupe.

### 5.4 Output
- **During crawl (incremental):** stream **CSV** and **JSONL** locally (deduped).
- **After run (post-run export):** optional **XLSX** generated from stored data in chunks.
- Google Sheets: **deferred to v2** (optional connector; interface may be planned, not shipped in v1).
- Never require keeping 30k rows only in memory/UI.

### 5.5 Controls / reliability
- Single-tab sequential crawling (default safe mode).
- Configurable delay (with optional jitter).
- Wait-for-rows timeout.
- Max retries per page.
- Pause / resume / stop.
- Checkpoint after every page/batch.
- Stop + checkpoint on block/captcha/login-wall detected.

## 6) Non-functional requirements

- **Local-first & private:** scraped data stays on device by default.
- **No telemetry/remote code by default.**
- **Minimal permissions** (prefer on-demand injection over always-on broad content scripts).
- **MIT license**.
- **Performance:** handle 20k–30k records efficiently via disk-backed streaming architecture.
- **Resilience:** safe resume from last checkpoint; no duplicate explosion.

## 7) Architecture decisions (confirmed)

- **Dashboard extension page/window** = control plane + session state UI (persistent).
- **Content script** = detect/extract/paginate in page.
- **Background service worker** = lightweight coordinator/resume/downloads.
- **No popup-only crawl orchestration.**
- **IndexedDB is source of truth** for sessions, rows, checkpoints.
- Batch writes (e.g. 250–1000 rows/transaction) and incremental exports.
- UI shows progress + last N rows (virtualized/paginated query), not full dataset.

## 8) Out of scope (v1)

- Google Sheets connector (v2)
- Cloud backend / hosted crawling service
- Custom JS transforms/plugins
- Multi-tab distributed crawling
- CAPTCHA solving / anti-bot bypass
- Auth/session automation beyond user already being logged in

## 9) Open items to validate during implementation

- Final minimal permission set for WXT MV3 (Chrome/Edge) with on-demand injection.
- Best selector/fingerprint strategy for card-list pages with missing/variable fields.
- XLSX chunk/export limits for 30k+ rows in browser context (CSV/JSONL remain primary).
- Block/captcha/login-wall detection heuristics (simple, conservative).

## 10) Confirmed decisions (from grilling)

- **Q1 Goal:** General-purpose open-source Instant Data Scraper alternative from day one (not just one-off script).
- **Q2 Anchor case:** URL-pagination HTML listing; benchmark is `ratings.com.bd/hospital` (`/page/{n}/`, 2,402 pages, 24,012 results, 10/page, server-rendered, no login).
- **Q3 Success:** Unattended + resumable + zero manual restarts + near-100% complete + deduped (runtime secondary).
- **Q4 Output:** Stream local CSV + JSONL during crawl (deduped by stable key); optional XLSX post-run; Google Sheets optional/deferred.
- **Q5 Platform:** WXT MV3 TypeScript browser extension, Chrome/Edge first, local-first.
- **Q6 Pagination:** Support URL pattern/range, Next-button, infinite scroll (URL pattern recommended/first).
- **Q7 Scope:** Tables + repeating cards/lists; text/link/image/alt/title; no custom JS transforms in v1.
- **Q8 Dedupe:** Auto fingerprint + optional user-selected key column.
- **Q9 Runtime:** Dashboard window (control/UI) + content script (extract/paginate) + background (coordinator). No popup-only orchestration.
- **Q10 Storage/export:** IndexedDB source of truth; incremental CSV/JSONL; XLSX post-run chunked; Google Sheets v2.
- **Q11 Reliability:** Sequential crawl, configurable delay/jitter, wait timeout, retries, pause/resume/stop, checkpoint per page, stop+checkpoint on block/captcha/login-wall.
- **Q12-Q16 Defaults accepted:** benchmark adopted; URL template/range primary; visual picker flow; MIT + no telemetry/remote code by default + minimal permissions.
