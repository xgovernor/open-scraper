# OpenScrape Privacy Policy

**Effective Date:** December 2026  
**Extension:** OpenScrape (`openscrape@openscrape.dev`)

OpenScrape is a **100% local-first, open-source browser extension**. We do not operate any backend servers, analytics pipelines, or telemetry endpoints.

## 1. Data We Collect

**None.** OpenScrape does **not** collect, transmit, sell, or share any personal data, browsing history, webpage contents, cookies, IP addresses, or usage analytics.

## 2. How Webpage Data Is Processed

- OpenScrape only inspects or extracts content from webpages when you explicitly click the OpenScrape toolbar icon or initiate an action inside the OpenScrape Dashboard.
- All DOM inspection, table detection, pagination, detail extraction, and CSV/Excel/JSONL export generation run **entirely inside your browser**.
- Optional host permissions (`http://*/*`, `https://*/*`) are requested **on demand per site origin** only when needed (for example, multi-page scraping, detail-page enrichment, or fast HTML fetch). You can inspect and revoke granted site permissions at any time in **Extension Settings → Site Access** or your browser's extension settings.

## 3. Local Storage

OpenScrape stores your settings, saved scraping sessions, extracted rows, and optional debug logs exclusively on your own device using standard browser storage APIs:

- `browser.storage.local` — Extension preferences and draft column configurations.
- `IndexedDB` — Scraped datasets, checkpoints, and optional per-job diagnostic logs.
- Origin Private File System (`OPFS`) — Streaming local export buffers for large datasets.

You can delete individual datasets from the **Saved datasets** menu or wipe all local data at any time via **Extension Settings → Clear scrape history**. Uninstalling the extension also deletes all locally stored extension data.

## 4. Third-Party Services & External Network Requests

- OpenScrape loads **zero external scripts, fonts, or tracking pixels**.
- The only network requests OpenScrape makes are user-initiated fetches or tab navigations to the exact target website URLs you choose to scrape.

## 5. Contact

If you have questions about this privacy policy or OpenScrape's permissions, please open an issue in the OpenScrape repository.
