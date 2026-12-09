# Implementation plan (v1)

Based on the confirmed spec in [`product-spec.md`](./product-spec.md).

## Milestone 0 — Repo/bootstrap (WXT)

- Initialize WXT + TypeScript MV3 extension (Chrome/Edge target).
- Add lint/typecheck/test setup (Vitest for core logic).
- Create entrypoints:
  - `entrypoints/dashboard/` (persistent window/page)
  - `entrypoints/content.ts`
  - `entrypoints/background.ts`
- Define typed message protocol (`shared/protocol.ts`).

## Milestone 1 — Core extraction engine (general-purpose)

- `core/detect.ts`: find table/list/card candidates and score them.
- `core/extract.ts`: extract visible text/link/image/alt/title from selected repeating item.
- `core/selector.ts`: stable selector generation for selected item and next button.
- Visual picker UI in content script overlay (select row/card, preview fields, rename/remove/add columns).

**Acceptance:** on benchmark page, user can pick a hospital card and see suggested columns (name, detail URL, location/metadata, image if present).

## Milestone 2 — URL-pattern crawler (golden path)

- URL template parser: `{start..end}` (and simple `{page}` support).
- Session config UI: template/range, delay/jitter, timeout, retries, dedupe key.
- Crawl loop for URL mode (sequential):
  1. open/navigate page
  2. wait for rows
  3. extract rows
  4. normalize + fingerprint
  5. write batch to IndexedDB
  6. append CSV/JSONL
  7. checkpoint
  8. next URL

**Acceptance:** full `ratings.com.bd/hospital` 1..2402 run unattended.

## Milestone 3 — Storage, checkpoint, resume

- IndexedDB schema (Dexie or `idb`):
  - `sessions`, `rows`, `checkpoints`, `exports`
- Batch writes (250–1000 rows/tx).
- Dedupe index by `sessionId+fingerprint` (and optional key-column index).
- Resume from last checkpoint on dashboard open / extension restart.
- Pause/stop state persisted.

**Acceptance:** kill/reload mid-run; resume continues without duplicates or missing pages.

## Milestone 4 — Export

- Incremental CSV writer (append-safe, UTF-8, escaped).
- Incremental JSONL writer (one row per line).
- Post-run XLSX export from IndexedDB in chunks (lazy-load SheetJS).
- Export UI: download CSV/JSONL/XLSX, row counts, dedupe stats.

**Acceptance:** 24k-row export completes without freezing dashboard.

## Milestone 5 — Next-button and infinite scroll modes

- Next-button picker + click + row-change detection (MutationObserver + timeout).
- Infinite scroll mode with repeated capture + dedupe + stop condition.
- Same checkpoint/dedupe/export pipeline.

**Acceptance:** mode works on representative test pages; URL mode remains recommended for large crawls.

## Milestone 6 — Hardening

- Block/captcha/login-wall detection (conservative heuristics) -> stop + checkpoint.
- Retry/backoff per page.
- Watchdog for stuck waits.
- Logs (local) and session diagnostics.
- Minimal permissions audit.

## Status (2026-12-09)

Implemented in code:
- WXT scaffold + dashboard/content/background + typed protocol
- Visual picker + field editor + draft save
- URL-range / next-button / infinite-scroll crawl modes
- IndexedDB sessions/rows/checkpoints (batch dedupe + resume)
- Incremental CSV/JSONL export (OPFS) + Excel-compatible `.xls` export
- Basic block/captcha/login-wall detection + retry/backoff

Still needs real-browser validation:
- Run full benchmark (`/hospital/page/{1..2402}/`) and record results in `docs/benchmark-hospital-run.md`.
- Tune selector heuristics on live pages if needed.
- Consider bundling true XLSX library if strict `.xlsx` is required (current export is Excel-compatible `.xls`).

## Suggested file layout

```text
entrypoints/
  background.ts
  content.ts
  dashboard/
    index.html
    main.ts
    App.tsx
core/
  detect.ts
  extract.ts
  selector.ts
  paginate.ts
  normalize.ts
  dedupe.ts
storage/
  db.ts
  checkpoints.ts
  export-csv.ts
  export-jsonl.ts
  export-xlsx.ts
shared/
  protocol.ts
  types.ts
  constants.ts
```

## Test plan

- Unit tests (core): selector generation, fingerprint/dedupe, URL template expansion, CSV escaping.
- Fixture tests: saved HTML pages for table/list/card patterns.
- Manual benchmark: ratings.com.bd hospitals full run (2,402 pages) with resume interruption test.
- Performance checks: memory stable during run; UI responsive; no full-dataset render.

## Default config (v1)

- Mode: URL template/range
- Concurrency: 1 tab/page at a time
- Delay: 1000–2000ms + jitter
- Wait timeout: 15s
- Retries: 3
- Batch size: 500 rows
- Save checkpoint: every page
- Export: CSV + JSONL on; XLSX manual post-run
