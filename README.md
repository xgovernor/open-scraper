# OpenScrape

Local-first browser extension for scraping structured data from web pages. Built with WXT, React, and TypeScript.

## What it does

- Detects repeating items/tables on a page and extracts fields.
- Supports list scraping, “next page” / infinite-scroll crawling, and detail-page enrichment.
- Exports results as CSV, JSONL/JSON, or Excel-compatible `.xls`.
- Stores sessions/rows locally in IndexedDB (no backend required).

## Development

```bash
npm install
npm run dev          # Chrome/Chromium
npm run dev:firefox  # Firefox
```

Quality checks:

```bash
npm run typecheck
npm test
npm run build
```

Useful scripts:

- `npm run test:live` — opt-in real-site smoke tests (requires `LIVE_TESTS=1` and a local Chrome binary; see `tests/live.test.ts`).

## Load the extension

- Chrome/Chromium: load `.output/chrome-mv3` (after `npm run build`) as an unpacked extension.
- Firefox: load `.output/firefox-mv2` (after `npm run build:firefox`).

## Permissions & privacy

OpenScrape runs locally in your browser.

- `storage` — save settings and local session drafts.
- `tabs` — locate the active tab and manage scrape/navigation tabs.
- `scripting` — inject the content script when needed for extraction/picking.
- `http://*/*`, `https://*/*` host access — required so users can scrape arbitrary supported web pages they choose.

Data handling:

- Scraped rows, sessions, and optional job logs are stored locally (IndexedDB/extension storage).
- Detailed job logging is **off by default**. When enabled, logs may include request/response metadata captured from the page for debugging.
- The extension does not bypass CAPTCHAs, bot protection, or login walls; blocked pages pause for manual user action.

## Project layout

- `core/` — extraction, selectors, detail parsing, dedupe, crawl helpers.
- `entrypoints/` — background, content script, dashboard UI.
- `shared/` — types, message protocol, i18n, validation.
- `storage/` — IndexedDB persistence and export helpers.
- `tests/` — Vitest/bun-compatible unit and opt-in live tests.
