# 07: Hardening + benchmark acceptance pass

**What to build:** Final reliability hardening and acceptance validation for v1. Add conservative block/captcha/login-wall detection (stop + checkpoint), retry/backoff/watchdog tuning, diagnostics, and a minimal-permission/privacy audit. Validate the golden-path benchmark and document the run/result.

**Blocked by:** 05 - Next-button pagination mode, 06 - Infinite-scroll pagination mode

**Status:** partially implemented (code hardening added; benchmark run pending)

- [ ] Crawler detects likely block/captcha/login-wall states conservatively and stops with checkpoint + clear error/status.
- [ ] Retries/backoff/watchdog prevent silent hangs and avoid manual 2–3 page restart loops.
- [ ] Permissions/manifest are audited to minimal required set; no telemetry/remote code by default is verified.
- [ ] Benchmark run on `https://ratings.com.bd/hospital/page/1` URL range (`1..2402`) is documented with outcome and counts.
- [ ] Acceptance confirmed: unattended, resumable, near-100% complete, deduped CSV/JSONL output for the benchmark case.
