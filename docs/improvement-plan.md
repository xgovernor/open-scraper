# Improvement plan for a better “Instant Data Scraper”-style extension

> Status: early brainstorming (pre-confirmation). The confirmed plan is in [`product-spec.md`](./product-spec.md) and [`implementation-plan.md`](./implementation-plan.md).

## Product goal

Build a trustworthy, local-first browser extension that extracts structured data from list/table pages with higher accuracy and less cleanup than Instant Data Scraper.

## Guiding principles

- **Local-first / privacy-first:** scraped data stays in browser by default.
- **Minimal permissions:** only what is needed for user-initiated scraping.
- **Deterministic + inspectable:** show why rows/columns were detected; let user correct.
- **Reliable over “magic”:** heuristics with user override beat opaque behavior.

## MVP (recommended)

### Features
- One-click scan of current tab (activeTab only).
- Auto-detect top 3 candidate lists/tables; user can switch candidate.
- Preview grid with column rename/hide/reorder.
- Field extraction: text, link URL, image URL, image alt.
- Pagination modes: Next button click + infinite scroll.
- Delay controls + “wait for selector/network idle-ish” option.
- Export: CSV, JSON, XLSX.
- Save per-domain template (selector + column map) locally.

### Tech
- Chrome Extension **MV3**.
- Content script in TypeScript (DOM APIs only).
- Side panel or popup + dashboard window for large previews.
- Small message protocol: `SCAN`, `PICK_NEXT`, `START_CRAWL`, `STOP`, `EXPORT`.
- Tests: HTML fixture pages for common patterns.

### Acceptance criteria
- Works on 20 representative sites (ecommerce listing, directory, jobs, table pages).
- Correct row count on paginated test pages with >95% accuracy.
- No network calls in default mode (verifiable).

## V2

- List + detail page enrichment (follow link column, merge fields).
- Shadow DOM / same-origin iframe support (opt-in).
- Schema types + transforms (price/date/number/email extraction).
- Dedupe rules, checkpoints/resume, change-diff mode.
- Template import/export.
- Webhooks / Google Sheets / Airtable (explicit opt-in connectors).

## V3 (optional power mode)

- Companion Playwright runner for scheduled/headless jobs using same extraction script.
- Job queue, retries, proxy/rate controls, audit logs.
- Team-shared recipes with versioning.

## Differentiators vs Instant Data Scraper

- Open, auditable code and minimal permissions.
- Better column alignment and field typing.
- Detail-page merge and reusable templates.
- Local-first privacy posture.
- Export/API/webhook options without forcing data collection.
