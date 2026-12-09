# 02: Visual picker + repeating-item extraction preview

**What to build:** A visual picker flow that lets the user select a repeating row/card on a page and preview structured extraction before crawling. The user can start picking from the dashboard, hover/click an item, see similar items highlighted, review auto-suggested fields (visible text, link URL, image URL, `alt`/`title`), then rename/remove/add fields and optionally choose a dedupe key.

**Blocked by:** 01 - WXT extension scaffold + persistent dashboard shell

**Status:** ready-for-agent

- [ ] User can launch picker mode on the active page from the dashboard.
- [ ] Hover highlights candidate repeating items; click confirms a selection.
- [ ] Extraction preview shows sample rows and auto-suggested columns for text/links/images/alt-title.
- [ ] User can rename/remove/add fields and select an optional dedupe key before starting a crawl.
- [ ] Selected item/field configuration is saved into a session draft for the crawl engine.
