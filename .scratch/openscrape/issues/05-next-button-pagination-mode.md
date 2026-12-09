# 05: Next-button pagination mode

**What to build:** A Next-button pagination mode that reuses the same extraction, dedupe, checkpoint, and export pipeline. The user can pick the site's Next control, run a sequential crawl, and the engine clicks Next and waits for row changes before extracting the next page.

**Blocked by:** 04 - Incremental CSV/JSONL export + post-run XLSX export

**Status:** implemented (needs live-site validation)

- [ ] User can choose Next-button mode and select a Next control on the page.
- [ ] Crawler clicks Next and waits for row/content change with timeout (not fixed sleep only).
- [ ] Next-button runs use the same dedupe, IndexedDB checkpoint/resume, and CSV/JSONL export pipeline.
- [ ] Pause/resume/stop works for Next-button sessions.
- [ ] End-of-pagination is detected and recorded cleanly (done state, no hang).
