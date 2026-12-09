# Instant Data Scraper research & v1 plan (docs)

Research date: 2026-12-09  
Workspace: `/home/nethan/Workshop/alumni-portal/instant-scrapper`

## Status

- Research: complete (initial)
- Product direction: **confirmed** (general-purpose open-source alternative)
- Implementation: **not started** (docs upgraded before coding)

## Contents

- [`spec.md`](./spec.md) — **Build spec (v1)**: architecture, data model, message protocol, workflows, reliability/export behavior, acceptance criteria.
- [`product-spec.md`](./product-spec.md) — **Confirmed v1 spec** (goal, success criteria, benchmark, scope, architecture decisions).
- [`implementation-plan.md`](./implementation-plan.md) — Milestone-by-milestone build plan, file layout, tests, defaults.
- [`instant-data-scraper-research.md`](./instant-data-scraper-research.md) — What Instant Data Scraper is, how it works, product status/ownership, UX, limitations, and trust/privacy notes.
- [`scraping-system-and-libraries.md`](./scraping-system-and-libraries.md) — What libraries/system it uses to scrape (based on downloaded CRX/source inspection), how the extraction engine works, and concrete enhancement options.
- [`wxt-architecture-proposal.md`](./wxt-architecture-proposal.md) — WXT-based open-source alternative design for 20k-30k records (checkpointing, IndexedDB streaming, performance fixes).
- [`improvement-plan.md`](./improvement-plan.md) — Early MVP/v2/v3 ideas (superseded by confirmed spec/implementation plan where they differ).

## Evidence inspected

Live sources:
- Web Robots product page: https://webrobots.io/instantdata/
- Chrome Web Store listing: https://chromewebstore.google.com/detail/instant-data-scraper/ofaokhiedipichpaobibbnahnkdoiiah?hl=en-US
- Usage/limits guide: https://link.sc/blog/instant-data-scraper-guide
- Ownership/privacy review: https://grabbywebscraper.com/blog/instant-data-scraper-review
- Web Scraper code review note (v1.7.1): https://webscraper.io/blog/data-scraper-1-7-1-data-collection

Code/packages downloaded for analysis (local temp):
- Latest store CRX unpacked: `/tmp/opencode/ids_unpacked/` (manifest v1.10.2)
- Open-source clean clone: `/tmp/opencode/open-data-scraper/` (https://github.com/iblead/open-data-scraper, MIT)
- Older unpacked version: `/tmp/opencode/chrome_extension_instant_data_scraper/` (https://github.com/fimtestxyz/chrome_extension_instant_data_scraper)

> Note: latest v1.10.2 background/content bundles are minified; conclusions about them are based on manifest, visible script structure, strings, and comparison with older/clone implementations.
