# Benchmark run: ratings.com.bd hospitals (template)

Target (golden path): `https://ratings.com.bd/hospital/page/1`
- URL range: `https://ratings.com.bd/hospital/page/{1..2402}/`
- Expected records: 24,012 (10/page)

## Run setup
- Extension build: `npm run build` (chrome-mv3)
- Mode: URL range
- Delay/Jitter: 1000ms / 400ms (tune if blocked)
- Timeout: 15000ms
- Retries: 3
- Dedupe key: selected detail URL/title field (recommended)

## Result
- Date:
- Browser:
- Status: not run in this environment
- Pages visited:
- Rows extracted:
- Rows saved (deduped):
- Duplicates:
- Last checkpoint:
- Export files:
- Notes/blocking:

## Acceptance checklist
- [ ] Unattended full run or resumed from checkpoint without manual 2–3 page restarts
- [ ] Near-100% complete (24,012 target)
- [ ] CSV + JSONL exported
- [ ] No duplicate explosion
- [ ] Block/captcha/login-wall stops with checkpoint + clear message (if encountered)
