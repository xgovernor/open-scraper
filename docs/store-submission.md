# Store Submission Guide (Chrome Web Store & Firefox AMO)

This document provides the single-purpose summary, permission justifications, and reproducible source build instructions required for **Chrome Web Store** and **Mozilla Add-ons (AMO)** review.

---

## Single Purpose Statement

> OpenScrape is a local-first web data extraction tool that detects repeating tables, lists, and linked detail pages on user-chosen webpages and exports the structured results to CSV, Excel (`.xlsx`), or JSONL directly in the browser.

---

## Permission Justifications

OpenScrape follows a **least-privilege Manifest V3** architecture with **zero install-time `host_permissions`** and **zero static `content_scripts`**.

| Permission | Scope | Justification |
| --- | --- | --- |
| `activeTab` | Required | Grants temporary, user-initiated access to the currently active webpage only when the user clicks the OpenScrape toolbar button, allowing instant table auto-detection and single-page extraction with zero all-sites install warning. |
| `optional_host_permissions` (`http://*/*`, `https://*/*`) | Optional (per-site on demand) | Requested strictly on user click for the specific target site origin(s) (`https://<host>/*`) when running multi-page pagination, URL-range crawls, linked detail-page extraction, or fast HTML fetch. Users can view and revoke individual site grants inside **Extension Settings → Site Access**. |
| `scripting` | Required | Dynamically injects OpenScrape's content script (`/content-scripts/content.js`) into the user-authorized target tab on demand for DOM inspection, element picking, and data extraction. |
| `storage` | Required | Persists local user preferences (language, theme, crawl defaults, CSV formatting) and column drafts in `browser.storage.local`. |
| `tabs` | Required | Locates the user's active HTTP/HTTPS tab from the standalone Dashboard popup window, navigates target/worker tabs during pagination or detail-page scraping, and cleans up closed tabs safely. |
| `declarativeNetRequest` | Required | Applies temporary, session-scoped **block-only** rules (`tabIds` limited to active scraping tabs) to skip heavy images, fonts, and media during multi-page crawls when enabled by the user. Rules are cleared automatically when a run finishes or the tab closes. |
| `webNavigation` | Required | Listens for `onDOMContentLoaded` on the active scraping tab so page extraction begins as soon as the DOM is ready without waiting for slow third-party resources. |

### Remote Code Declaration

- **Does OpenScrape execute remote code?** **No.** All JavaScript, CSS, and assets are bundled locally inside the extension package at build time.

---

## Firefox AMO Data Collection Declaration

In `manifest.json` (`browser_specific_settings.gecko`):

```json
{
  "id": "openscrape@openscrape.dev",
  "strict_min_version": "128.0",
  "data_collection_permissions": {
    "required": ["none"]
  }
}
```

OpenScrape collects no telemetry, analytics, or personal data.

---

## Firefox AMO Reviewer Build Instructions (Reproducible Build)

### Prerequisites

- **Node.js:** `22.x` LTS (tested on Node 22)
- **npm:** `10.x` (bundled with Node 22)
- **Operating System:** Linux, macOS, or Windows

### Steps to Reproduce `.output/openscrape-<version>-firefox.zip`

1. Extract `openscrape-<version>-sources.zip` into an empty directory.
2. Install exact dependencies:
   ```bash
   npm ci
   ```
3. Build and zip the Firefox MV3 extension:
   ```bash
   npm run zip:firefox
   ```
4. The compiled Firefox package is written to:
   ```text
   .output/openscrape-<version>-firefox.zip
   ```
   and the unpacked build directory is at `.output/firefox-mv3/`.
5. Optional verification (typecheck, unit tests, manifest integrity, SHA-256 checksums, and `addons-linter`):
   ```bash
   npm run package
   ```
