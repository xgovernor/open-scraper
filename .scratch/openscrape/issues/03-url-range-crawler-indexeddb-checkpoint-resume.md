# 03: URL-range crawler with IndexedDB checkpoint/resume (golden path)

**What to build:** The primary large-run crawler for URL template/range pagination. The user can configure a URL range (`{start..end}`), crawl settings (delay/jitter, timeout, retries, batch size), and run a sequential crawl that extracts rows page-by-page, dedupes them, stores them in IndexedDB, checkpoints after each page, and can pause/resume/stop safely. This must satisfy the golden-path reliability case (ratings.com.bd hospitals) without manual 2–3 page restarts.

**Blocked by:** 02 - Visual picker + repeating-item extraction preview

**Status:** implemented (needs live benchmark validation)

- [ ] User can configure URL template/range mode and start a sequential crawl.
- [ ] Crawler extracts selected fields per page, normalizes values, and dedupes by auto fingerprint plus optional user-selected key.
- [ ] Rows/sessions/checkpoints are persisted in IndexedDB in batches (no full dataset held in memory/UI).
- [ ] Dashboard shows live progress (pages, extracted/saved/duplicates), status, last checkpoint, and last N rows preview.
- [ ] Pause/resume/stop works, and restart/reopen resumes from last checkpoint without duplicate-explosion.
