# 01: WXT extension scaffold + persistent dashboard shell

**What to build:** An installable WXT MV3 browser extension (Chrome/Edge first) with a persistent dashboard window/tab as the control plane, a background service worker as coordinator, and a content script that can communicate with the active tab. From the dashboard, the user can open the extension, see connection/session status, and confirm the dashboard is connected to the current page.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Extension loads in Chrome/Edge as a WXT MV3 build with dashboard, background, and content-script entrypoints.
- [ ] Dashboard opens as a persistent extension page/window (not popup-only orchestration).
- [ ] Dashboard can target the active tab and complete a message roundtrip through background/content script.
- [ ] Basic session/status shell exists (idle/connected/error states) with local-first defaults and no telemetry/remote code.
