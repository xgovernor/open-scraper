# 04: Incremental CSV/JSONL export + post-run XLSX export

**What to build:** Reliable local exports for large crawls. During a run, saved (deduped) rows are streamed/appended to CSV and JSONL. After a run (or from stored session data), the user can export CSV/JSONL and optionally generate an XLSX file from IndexedDB in chunks.

**Blocked by:** 03 - URL-range crawler with IndexedDB checkpoint/resume (golden path)

**Status:** implemented (CSV/JSONL + Excel .xls fallback; strict XLSX optional)

- [ ] CSV and JSONL are produced incrementally during crawl for saved deduped rows.
- [ ] User can download CSV/JSONL for a session from the dashboard.
- [ ] User can generate/download XLSX post-run from stored rows without freezing the dashboard.
- [ ] Exported row counts/metadata match saved deduped rows in IndexedDB.
- [ ] Export flow is local-first and does not require a backend or telemetry.
