# 06: Infinite-scroll pagination mode

**What to build:** An Infinite-scroll pagination mode that reuses the same extraction, dedupe, checkpoint, and export pipeline. The user can run a crawl that scrolls, captures newly appended items, dedupes repeats, and stops when no new rows appear after configured attempts.

**Blocked by:** 04 - Incremental CSV/JSONL export + post-run XLSX export

**Status:** implemented (needs live-site validation)

- [ ] User can choose Infinite-scroll mode and run a sequential scroll-capture crawl.
- [ ] Crawler detects appended rows via DOM changes/row-count growth and captures only new rows.
- [ ] Infinite-scroll runs use the same dedupe, IndexedDB checkpoint/resume, and CSV/JSONL export pipeline.
- [ ] Pause/resume/stop works for Infinite-scroll sessions.
- [ ] Crawl stops cleanly when no new rows load after configured attempts/timeouts.
