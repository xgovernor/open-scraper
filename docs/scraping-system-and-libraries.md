# Scraping system & libraries (Instant Data Scraper)

This documents what Instant Data Scraper uses to scrape, based on inspection of the downloaded Chrome Web Store package (v1.10.2, unpacked at `/tmp/opencode/ids_unpacked/`), an older unpacked version (`/tmp/opencode/chrome_extension_instant_data_scraper/`, v1.2.1-style), and the clean OSS clone (`/tmp/opencode/open-data-scraper/`).

## High-level system

Instant Data Scraper is **not** a server-side crawler. It is an **in-browser DOM scraper** implemented as a Chrome extension:

1. **Content script (injected into the page)** inspects the live DOM, finds repeating “row” elements, extracts fields, and performs pagination/scroll actions.
2. **Extension UI (popup/dashboard)** shows preview, controls (“Try another table”, locate next, delay), and exports data.
3. **Background/service worker** coordinates extension state/messaging; in latest versions also handles alarms/config/telemetry-related logic.
4. **Export happens locally in browser** (CSV/XLSX generation in extension context).

This means scraping capability is bounded by what the browser DOM exposes (after JS renders), and by extension permissions/page access.

## Libraries observed

### Latest store package (v1.10.2)

**Manifest (`manifest.json`)**
- MV3 service worker: `src/background.js`
- Content scripts: `js/jquery-3.1.1.min.js`, `js/sha256.min.js`, `src/onload.js`, `src/onload_start.js`, `src/onload_fr.js` (all frames), `src/optInHook/optInHook.js`, `src/privacyNotice/privacyNotice.js`, `src/content/serp-badge/serpBadge.js`
- Permissions: `webRequest`, `tabs`, `webNavigation`, `scripting`, `storage`, `alarms`, `contextMenus`; host permissions `<all_urls>`

**Popup/UI libraries (`src/popup.html`)**
- `js/papaparse.min.js` — CSV parsing/generation.
- `js/FileSaver.js` — client-side file download/save.
- `js/handsontable.full.min.js` (+ CSS) — spreadsheet-like preview grid.
- `js/xlsx.full.min.js` — Excel (XLSX) export.

**Other bundled libs (files present)**
- `js/jquery-3.1.1.min.js` — DOM querying/manipulation in content scripts.
- `js/sha256.min.js` — hashing (used for dedupe/change detection in older code; likely same role).
- Bootstrap CSS/fonts — UI styling.

**Background bundle strings (minified) indicate embedded systems**
- GrowthBook-like feature-flag/experimentation code (strings/symbols present).
- Mixpanel / Google Analytics related code paths.
- Remote config/fetch and uninstall/telemetry plumbing.
- `webRequest` listeners/handling.

> v1.10.2 `background.js` and `onload.js` are minified/bundled, so exact current scraping logic is not readable line-by-line; library/system identification above is from manifest, bundled assets, and strings.

### Older unpacked version (v1.2.1, readable)

From `onload.js` (minified but structurally readable):
- **jQuery (`$`)** is the main DOM/scraping runtime (selection, traversal, text extraction, class checks, event handling, scrolling animation).
- **sha256.min.js** used to hash table text (`localStorage.visited`) to detect “table not changed”.
- **Custom selector builder** generates CSS selectors from tag/id/class path.
- **Browser DOM APIs** used for click simulation (`MouseEvents`) and scrolling.

No external crawling framework (no Puppeteer/Playwright/Cheerio/Scrapy). It runs inside the page.

### Open-source clone (reference)

`iblead/open-data-scraper` uses:
- Plain browser DOM/WebExtension APIs (no jQuery).
- Vendored `xlsx.full.min.js` (SheetJS, Apache-2.0) for XLSX export.
- Custom heuristic detector/extractor/picker implemented in `src/content.js`.

## How the scraping works (engine)

### A) Table/list detection (heuristic)

**Older/v1.2.1 approach (`findTables`)**
- Scan `body *` elements.
- Ignore tiny elements (<2% of body area heuristic) and containers with <3 children.
- For each container, group children by class-signature similarity (`goodClasses`) and count matching children.
- Score candidate: `area * children_count * children_count` (favors large repeated lists).
- Keep top 5 candidates; user cycles with “Try another table”.
- Mark selected table/rows with CSS classes.

**Clone approach (cleaner reference)**
- Scan `body *`, require >=3 children.
- Build child signature = `TAG.sortedClasses|firstChildTags`.
- Score = `repeatCount*10 + min(textDensity, 500)/5`.
- Pick best parent/signature; rows are children matching signature.

**Enhancement opportunity:** combine structural repetition + semantic signals (`table`, `li`, `article`, ARIA roles), visual alignment, and user “teach by example”.

### B) Row/field extraction

**Older/v1.2.1 approach (`getTableData`)**
- For each selected row element, recursively walk DOM.
- Build a key from node path (`/tag.class.class...`) and store:
  - text content (`innerText/text` trimmed)
  - `href` for links
  - `src` for images
- Return array of row objects; popup normalizes columns.

Pros: generic. Cons: unstable/noisy keys, misalignment across rows, duplicates, weak typing.

**Clone approach**
- Walk DOM in document order and collect leaf text/link/image/alt.
- Assign stable column keys by positional path + visual position (top/left) to preserve reading order.
- Emit friendly headers (`text_n`, `link_n`, link text, image alt).

Pros: much cleaner columns/order. Cons: still heuristic; may miss complex widgets.

### C) Pagination / navigation

- **Next button mode:** user picks element; extension builds a CSS selector and clicks it (older code dispatches mouse events; clone resolves clickable target and clicks).
- Selector is stored per host (older: `localStorage nextSelector:<hostname>`).
- **Infinite scroll mode:** find scrollable ancestor / scroll window, wait for growth, stop when no new rows/scroll height unchanged.
- **Dedupe/stop:** older code hashes visited table text with SHA-256 to detect unchanged page.

### D) Preview & export

- **Handsontable** renders preview grid in popup.
- **PapaParse** handles CSV.
- **SheetJS (`xlsx.full.min.js`)** handles XLSX.
- **FileSaver** triggers downloads.

## What “AI” likely means here

Marketing says “uses AI to predict which data is most relevant…” In inspected codebases, the core extraction is **rule/heuristic DOM scoring** (structural repetition + size/text). Latest version may add remote-config/ML-assisted heuristics, but there is no visible in-page LLM model. Be precise in product claims.

## Enhancement recommendations (system/library level)

### 1) Keep the core in-page DOM engine, but modernize it

- Use **plain DOM APIs + TypeScript** (drop jQuery) for smaller, safer content scripts.
- Split into modules: `detect`, `extract`, `paginate`, `selector`, `transport`.
- Run extraction in content script; keep heavy UI in side panel/dashboard window.

### 2) Better detection/extraction libraries/techniques

- **Selector generation:** use a robust library approach (e.g. `@medv/finder`-style strategy) or maintain custom generator with fallback (CSS path -> XPath -> text anchor).
- **Readability/semantic parsing (optional):** Mozilla Readability for article pages; not for lists but useful for detail pages.
- **Table parsing:** explicit support for HTML `<table>` via DOM table APIs.
- **Visual/layout cues:** use `getBoundingClientRect()` clustering (already in clone) to align columns.
- **Shadow DOM:** traverse `element.shadowRoot` recursively.
- **Iframes:** same-origin iframe traversal via `all_frames` only with explicit opt-in; never silently broaden access.

### 3) Reliability & data quality

- Row identity/dedupe by stable key (link/id/text hash) instead of whole-table hash only.
- MutationObserver-based “wait for new rows” (instead of fixed delays).
- Virtualized-list handling: incremental scroll + capture visible rows + dedupe.
- Schema inference: detect number/price/date/url/image/email columns.

### 4) Export/storage upgrades

- Keep **SheetJS** for XLSX, but load lazily.
- For CSV use lightweight generator (PapaParse optional; native CSV is enough for export).
- Add JSON/JSONL export for pipelines.
- Use `chrome.storage.local` / IndexedDB for large datasets/checkpoints (avoid localStorage limits).

### 5) Optional automation/backend (V2, explicit opt-in)

If you want scheduled/large crawls, add a separate runner:
- **Playwright** (Node) service/CLI reusing same extraction script via `page.evaluate()`.
- Queue + retry/backoff + robots/policy controls + proxy management.
- This should be a separate product mode; keep extension local-only by default.

### 6) Security/privacy enhancements

- Minimal permissions (`activeTab`, `scripting`, `storage`); no `webRequest` unless strictly needed.
- No analytics by default; open-source + reproducible build.
- Clear data boundary: scraped data never leaves device unless user exports/sends.
- CSP-safe code (no remote script injection, no eval).
