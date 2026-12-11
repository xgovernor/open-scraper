import { expect, test } from './fixtures';

test.describe('OpenScrape MV3 Extension E2E Matrix', () => {
  test('1. Enforces least-privilege optional host permissions & Site Access revocation UI', async ({
    fixtureServer,
    launchExtension
  }) => {
    // 1a. Fresh install with ZERO host permissions -> Dashboard must prompt instead of reading silently
    const unprivileged = await launchExtension([]);
    const unprivTarget = await unprivileged.context.newPage();
    await unprivTarget.goto(`${fixtureServer.baseUrl}/list/ssr`, { waitUntil: 'domcontentloaded' });
    await unprivTarget.bringToFront();

    const unprivDashboard = await unprivileged.openDashboard();
    await expect(unprivDashboard.getByRole('button', { name: /Grant access to 127\.0\.0\.1/i })).toBeVisible();
    await unprivileged.close();

    // 1b. With http://127.0.0.1/* granted -> Dashboard auto-inspects & Settings -> Site Access can revoke it
    const authorized = await launchExtension(['http://127.0.0.1/*']);
    const targetPage = await authorized.context.newPage();
    await targetPage.goto(`${fixtureServer.baseUrl}/list/ssr`, { waitUntil: 'domcontentloaded' });
    await targetPage.bringToFront();

    const dashboard = await authorized.openDashboard();
    await expect(dashboard.locator('.hero-message')).toContainText(/6 items/i);

    await dashboard.getByRole('button', { name: /Extension settings/i }).click();
    await expect(dashboard.getByText('Site Access')).toBeVisible();
    await expect(dashboard.locator('.site-access-origin', { hasText: 'http://127.0.0.1' })).toBeVisible();

    await dashboard.getByRole('button', { name: /Revoke access to http:\/\/127\.0\.0\.1/i }).click();
    await expect(dashboard.getByText(/No persistent site permissions granted yet/i)).toBeVisible();
  });

  test('2. Auto-detects and scrapes SSR catalog with exact rows, row selection, and Saved Datasets menu', async ({
    fixtureServer,
    launchExtension
  }) => {
    const ext = await launchExtension(['http://127.0.0.1/*']);
    const targetPage = await ext.context.newPage();
    await targetPage.goto(`${fixtureServer.baseUrl}/list/ssr`, { waitUntil: 'domcontentloaded' });
    await targetPage.bringToFront();

    const dashboard = await ext.openDashboard();
    await expect(dashboard.locator('.hero-message')).toContainText(/6 items/i);

    // Run single-page scrape
    await dashboard.getByRole('button', { name: /Start scraping/i }).click();
    await expect(dashboard.locator('.hero-message')).toContainText(/Finished: 6 rows saved/i);

    // Hover first serial-number cell -> checkbox appears -> select row -> Delete contextual button appears
    const firstSerialCell = dashboard.locator('.ag-row-num-cell').first();
    await firstSerialCell.hover();
    await firstSerialCell.locator('input[type="checkbox"]').check({ force: true });

    await expect(dashboard.locator('.selection-count-badge')).toContainText(/1 selected/i);
    await expect(dashboard.getByRole('button', { name: /^Copy$/i })).toBeVisible();
    await expect(dashboard.getByRole('button', { name: /^Export CSV$/i })).toBeVisible();
    await dashboard.getByRole('button', { name: /^Delete$/i }).click();
    await expect(dashboard.locator('.hero-message')).toContainText(/Deleted 1 row/i);

    // Open header Saved Datasets menu -> verify dataset is listed with Download & Delete actions
    await dashboard.getByRole('button', { name: /Saved datasets/i }).click();
    await expect(dashboard.locator('.datasets-popover')).toBeVisible();
    await expect(dashboard.locator('.datasets-item')).toHaveCount(1);
    await expect(dashboard.locator('.datasets-item').first()).toContainText(/5 rows/i);

    // Delete dataset from Saved Datasets menu
    await dashboard.locator('.datasets-item button[aria-label^="Delete "]').first().click();
    await expect(dashboard.getByText(/No scraped datasets yet/i)).toBeVisible();
  });

  test('3. Waits for delayed SPA hydration and extracts async cards accurately', async ({
    fixtureServer,
    launchExtension
  }) => {
    const ext = await launchExtension(['http://127.0.0.1/*']);
    const targetPage = await ext.context.newPage();
    await targetPage.goto(`${fixtureServer.baseUrl}/list/spa`, { waitUntil: 'domcontentloaded' });
    await expect(targetPage.locator('.product-card')).toHaveCount(5);
    await targetPage.bringToFront();

    const dashboard = await ext.openDashboard();
    await expect(dashboard.locator('.hero-message')).toContainText(/5 items/i);

    await dashboard.getByRole('button', { name: /Start scraping/i }).click();
    await expect(dashboard.locator('.hero-message')).toContainText(/Finished: 5 rows saved/i);
  });

  test('4. Paginates via Next button, URL range, and Infinite Scroll', async ({
    fixtureServer,
    launchExtension
  }) => {
    const ext = await launchExtension(['http://127.0.0.1/*']);

    // 4a. Next-button pagination (/list/page/1..3 -> 12 rows)
    const targetPage = await ext.context.newPage();
    await targetPage.goto(`${fixtureServer.baseUrl}/list/page/1`, { waitUntil: 'domcontentloaded' });
    await targetPage.bringToFront();

    const dashboard = await ext.openDashboard();
    await expect(dashboard.locator('.hero-message')).toContainText(/4 items/i);

    await dashboard.locator('#advanced-toggle-btn').click();
    await dashboard.locator('.advanced-drawer-body select').first().selectOption('next-button');
    await dashboard.getByLabel(/Min delay/i).fill('50');
    await dashboard.getByLabel(/Jitter/i).fill('0');
    await dashboard.getByLabel(/Next selector/i).fill('a.next-page');
    await dashboard.getByRole('button', { name: /^Close$/i }).click();

    await dashboard.getByRole('button', { name: /Start scraping/i }).click();
    await expect(dashboard.locator('.hero-message')).toContainText(/12 rows/i);

    // 4b. URL-range pagination (/list/page/{1..3} -> 12 rows)
    await targetPage.goto(`${fixtureServer.baseUrl}/list/page/1`, { waitUntil: 'domcontentloaded' });
    await targetPage.bringToFront();
    await dashboard.reload({ waitUntil: 'domcontentloaded' });
    await expect(dashboard.locator('.hero-message')).toContainText(/4 items/i);

    await dashboard.locator('#advanced-toggle-btn').click();
    await dashboard.locator('.advanced-drawer-body select').first().selectOption('url-range');
    await dashboard.getByLabel(/URL template/i).fill(`${fixtureServer.baseUrl}/list/page/{1..3}`);
    await dashboard.getByLabel(/Min delay/i).fill('50');
    await dashboard.getByLabel(/Jitter/i).fill('0');
    await dashboard.getByRole('button', { name: /^Close$/i }).click();

    await dashboard.getByRole('button', { name: /Start scraping/i }).click();
    await expect(dashboard.locator('.hero-message')).toContainText(/12 rows/i);

    // 4c. Infinite scroll (/list/infinite-scroll -> 12 rows across 3 batches)
    await targetPage.goto(`${fixtureServer.baseUrl}/list/infinite-scroll`, { waitUntil: 'domcontentloaded' });
    await targetPage.bringToFront();
    await dashboard.reload({ waitUntil: 'domcontentloaded' });
    await expect(dashboard.locator('.hero-message')).toContainText(/4 items/i);

    await dashboard.locator('#advanced-toggle-btn').click();
    await dashboard.locator('.advanced-drawer-body select').first().selectOption('infinite-scroll');
    await dashboard.getByLabel(/Max pages/i).fill('5');
    await dashboard.getByLabel(/Min delay/i).fill('100');
    await dashboard.getByLabel(/Jitter/i).fill('0');
    await dashboard.getByLabel(/Timeout/i).fill('2000');
    await dashboard.getByRole('button', { name: /^Close$/i }).click();

    await dashboard.getByRole('button', { name: /Start scraping/i }).click();
    await expect(dashboard.locator('.hero-message')).toContainText(/12 rows/i);
  });

  test('5. Detail mode discovers fields and runs hybrid fast-fetch (SSR) + automatic tab fallback (SPA)', async ({
    fixtureServer,
    launchExtension
  }) => {
    const ext = await launchExtension(['http://127.0.0.1/*']);

    // 5a. SSR detail pages (fast HTML fetch path)
    const ssrPage = await ext.context.newPage();
    await ssrPage.goto(`${fixtureServer.baseUrl}/list/ssr`, { waitUntil: 'domcontentloaded' });
    await ssrPage.bringToFront();

    const dashboard = await ext.openDashboard();
    await expect(dashboard.locator('.hero-message')).toContainText(/6 items/i);

    await dashboard.getByRole('switch', { name: /Details mode/i }).click();
    await dashboard.getByRole('button', { name: /Generate detail columns/i }).click();
    await expect(dashboard.locator('.hero-message')).toContainText(/Detail columns ready/i);

    await dashboard.locator('#advanced-toggle-btn').click();
    await dashboard.getByLabel(/Min delay/i).fill('20');
    await dashboard.getByLabel(/Jitter/i).fill('0');
    await dashboard.getByRole('button', { name: /^Close$/i }).click();

    await dashboard.getByRole('button', { name: /Start scraping/i }).click();
    await expect(dashboard.locator('.hero-message')).toContainText(/scraped 6 detail pages/i);

    // 5b. SPA detail pages (fast-fetch yields empty shell -> auto-falls back to tab)
    await ssrPage.goto(`${fixtureServer.baseUrl}/list/spa`, { waitUntil: 'domcontentloaded' });
    await expect(ssrPage.locator('.product-card')).toHaveCount(5);
    await ssrPage.bringToFront();

    await dashboard.reload({ waitUntil: 'domcontentloaded' });
    await expect(dashboard.locator('.hero-message')).toContainText(/5 items/i);

    await dashboard.getByRole('switch', { name: /Details mode/i }).click();
    await dashboard.getByRole('button', { name: /Generate detail columns/i }).click();
    await expect(dashboard.locator('.hero-message')).toContainText(/Detail columns ready/i);

    await dashboard.locator('#advanced-toggle-btn').click();
    await dashboard.getByLabel(/Min delay/i).fill('20');
    await dashboard.getByLabel(/Jitter/i).fill('0');
    await dashboard.getByRole('button', { name: /^Close$/i }).click();

    await dashboard.getByRole('button', { name: /Start scraping/i }).click();
    await expect(dashboard.locator('.hero-message')).toContainText(/scraped 5 detail pages/i);
  });

  test('6. Pauses on anti-bot CAPTCHA block and resumes cleanly once resolved', async ({
    fixtureServer,
    launchExtension
  }) => {
    const ext = await launchExtension(['http://127.0.0.1/*']);
    fixtureServer.setCaptchaResolved(false);

    const targetPage = await ext.context.newPage();
    await targetPage.goto(`${fixtureServer.baseUrl}/blocked/start`, { waitUntil: 'domcontentloaded' });
    await targetPage.bringToFront();

    const dashboard = await ext.openDashboard();
    await expect(dashboard.locator('.hero-message')).toContainText(/4 items/i);

    await dashboard.locator('#advanced-toggle-btn').click();
    await dashboard.locator('.advanced-drawer-body select').first().selectOption('next-button');
    await dashboard.getByLabel(/Next selector/i).fill('a.next-page');
    await dashboard.getByLabel(/Min delay/i).fill('50');
    await dashboard.getByLabel(/Jitter/i).fill('0');
    await dashboard.getByRole('button', { name: /^Close$/i }).click();

    await dashboard.getByRole('button', { name: /Start scraping/i }).click();

    const resumeBtn = dashboard.getByRole('button', { name: /Resume after check/i });
    await expect(resumeBtn).toBeVisible();
    await expect(resumeBtn).toBeEnabled();
    await expect(dashboard.locator('.hero-message')).toContainText(/CAPTCHA|anti-bot/i);

    fixtureServer.setCaptchaResolved(true);
    await targetPage.reload({ waitUntil: 'domcontentloaded' });
    await expect(targetPage.locator('.product-card')).toHaveCount(4);

    await dashboard.bringToFront();
    await resumeBtn.click();
    await expect(dashboard.locator('.hero-message')).toContainText(/Finished: 8 rows/i);
  });

  test('7. Extracts open Shadow DOM cards, same-origin iframes, and Next.js __NEXT_DATA__ state', async ({
    fixtureServer,
    launchExtension
  }) => {
    const ext = await launchExtension(['http://127.0.0.1/*']);

    // 7a. Shadow DOM component list
    const page = await ext.context.newPage();
    await page.goto(`${fixtureServer.baseUrl}/list/shadow`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();

    const dashboard = await ext.openDashboard();
    await expect(dashboard.locator('.hero-message')).toContainText(/3 items/i);
    await dashboard.getByRole('button', { name: /Start scraping/i }).click();
    await expect(dashboard.locator('.hero-message')).toContainText(/Finished: 3 rows saved/i);
    await expect(dashboard.getByRole('grid')).toContainText('Shadow Keyboard S1');

    // 7b. Same-origin iframe catalog (auto-inspected without extra prompts)
    await page.goto(`${fixtureServer.baseUrl}/list/iframe-host`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();
    await dashboard.reload({ waitUntil: 'domcontentloaded' });
    await expect(dashboard.locator('.hero-message')).toContainText(/6 items/i);
    await dashboard.getByRole('button', { name: /Start scraping/i }).click();
    await expect(dashboard.locator('.hero-message')).toContainText(/Finished: 6 rows saved/i);

    // 7c. Next.js __NEXT_DATA__ hydration state candidate
    await page.goto(`${fixtureServer.baseUrl}/list/next-state`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();
    await dashboard.reload({ waitUntil: 'domcontentloaded' });
    await expect(dashboard.locator('.hero-message')).toContainText(/3 items/i);
    await expect(dashboard.locator('.toolbar-left')).toContainText(/Next\.js state/i);
    await expect(dashboard.getByRole('grid')).toContainText('Next Headless Monitor');

    // 7d. Nuxt __NUXT_DATA__ candidate switching via "Try another table"
    await page.goto(`${fixtureServer.baseUrl}/list/nuxt-state`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();
    await dashboard.reload({ waitUntil: 'domcontentloaded' });
    await expect(dashboard.locator('.hero-message')).toContainText(/Found/i);
    const tryOtherBtn = dashboard.getByRole('button', { name: /Try another table/i });
    await expect(tryOtherBtn).toBeEnabled();
    await tryOtherBtn.click();
    await expect(dashboard.locator('.toolbar-left')).toContainText(/Nuxt state/i);
    await expect(dashboard.getByRole('grid')).toContainText('Nuxt Slate Tablet');
    await dashboard.getByRole('button', { name: /Start scraping/i }).click();
    await expect(dashboard.locator('.hero-message')).toContainText(/Finished: 3 rows saved/i);
  });

  test('8. Handles virtualized scroll, pre-extract action + Load More, and column transforms', async ({
    fixtureServer,
    launchExtension
  }) => {
    const ext = await launchExtension(['http://127.0.0.1/*']);
    const page = await ext.context.newPage();

    // 8a. Virtualized / recycled list capture -> captures all 12 rows across viewport recycling
    await page.goto(`${fixtureServer.baseUrl}/list/virtual`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();
    const dashboard = await ext.openDashboard();
    await expect(dashboard.locator('.hero-message')).toContainText(/4 items/i);

    await dashboard.locator('#advanced-toggle-btn').click();
    await dashboard.locator('.advanced-drawer-body select').first().selectOption('infinite-scroll');
    await dashboard.getByLabel(/Virtualized \/ recycled list capture/i).check();
    await dashboard.getByLabel(/Max pages/i).fill('10');
    await dashboard.getByLabel(/Min delay/i).fill('60');
    await dashboard.getByLabel(/Jitter/i).fill('0');
    await dashboard.getByLabel(/Timeout/i).fill('1200');
    await dashboard.getByRole('button', { name: /^Close$/i }).click();

    await dashboard.getByRole('button', { name: /Start scraping/i }).click();
    await expect(dashboard.locator('.hero-message')).toContainText(/12 rows/i);

    // 8b. Pre-extract action ("Reveal prices") + Load More pagination + Number transform in grid
    await page.goto(`${fixtureServer.baseUrl}/list/load-more`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();
    await dashboard.reload({ waitUntil: 'domcontentloaded' });
    await expect(dashboard.locator('.hero-message')).toContainText(/3 items/i);

    await dashboard.locator('#advanced-toggle-btn').click();
    await dashboard.locator('.advanced-drawer-body select').first().selectOption('load-more');
    await dashboard.getByLabel(/Load more selector/i).fill('button.load-more-btn');
    await dashboard.getByLabel(/Min delay/i).fill('50');
    await dashboard.getByLabel(/Jitter/i).fill('0');
    // Pick trigger click action visually
    await dashboard.getByRole('button', { name: /Pick trigger click/i }).click();
    await page.bringToFront();
    await page.locator('button.reveal-btn').click();
    await dashboard.bringToFront();
    await expect(dashboard.locator('.pre-actions-list')).toContainText(/Click/i);
    await dashboard.getByRole('button', { name: /^Close$/i }).click();

    await dashboard.getByRole('button', { name: /Start scraping/i }).click();
    await expect(dashboard.locator('.hero-message')).toContainText(/6 rows/i);
    await expect(dashboard.getByRole('grid')).toContainText('$30.00');
    await expect(dashboard.getByRole('grid')).toContainText('$105.00');

    // Apply non-destructive Number transform on Product price column via header popover
    const priceHeader = dashboard
      .locator('.ag-editable-header')
      .filter({ has: dashboard.getByRole('button', { name: /Transform Product price/i }) });
    await priceHeader.hover();
    await priceHeader.getByRole('button', { name: /Transform Product price/i }).click();
    const popover = dashboard.locator('.transform-popover');
    await expect(popover).toBeVisible();
    await popover.locator('select').selectOption('number');
    await popover.getByRole('button', { name: /Add step/i }).click();
    await popover.getByRole('button', { name: /^Close$/i }).click();
    await expect(dashboard.locator('.toolbar-left')).toContainText(/Transformed/i);
    await expect(dashboard.getByRole('grid')).toContainText('105');
  });

  test('9. Discovers URLs via Sitemap/RSS, supports live filter clearing, and scrapes pasted URL list', async ({
    fixtureServer,
    launchExtension
  }) => {
    const ext = await launchExtension(['http://127.0.0.1/*']);
    const page = await ext.context.newPage();

    await page.goto(`${fixtureServer.baseUrl}/list/page/1`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();
    const dashboard = await ext.openDashboard();
    await expect(dashboard.locator('.hero-message')).toContainText(/4 items/i);

    // 9a. RSS feed discovery + live filter narrowing & clearing restoration
    await dashboard.locator('#advanced-toggle-btn').click();
    await dashboard.locator('.advanced-drawer-body select').first().selectOption('url-range');
    await dashboard.getByRole('tab', { name: /Sitemap \/ RSS/i }).click();
    await dashboard.getByLabel(/Sitemap, RSS, or site URL/i).fill(`${fixtureServer.baseUrl}/feed.xml`);
    await dashboard.getByRole('button', { name: /Discover URLs/i }).click();
    await expect(dashboard.getByText(/3 URLs queued/i)).toBeVisible();

    const filterInput = dashboard.getByLabel(/Filter pattern/i);
    await filterInput.fill('/page/2');
    await expect(dashboard.getByText(/1 URLs queued/i)).toBeVisible();
    await filterInput.fill('');
    await expect(dashboard.getByText(/3 URLs queued/i)).toBeVisible();

    await dashboard.getByLabel(/Min delay/i).fill('30');
    await dashboard.getByLabel(/Jitter/i).fill('0');
    await dashboard.getByRole('button', { name: /^Close$/i }).click();

    await dashboard.getByRole('button', { name: /Start scraping/i }).click();
    await expect(dashboard.locator('.hero-message')).toContainText(/12 rows/i);

    // 9b. Paste bulk URL list -> scrape 2 pages (8 rows)
    await page.goto(`${fixtureServer.baseUrl}/list/page/1`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();
    await dashboard.reload({ waitUntil: 'domcontentloaded' });
    await expect(dashboard.locator('.hero-message')).toContainText(/4 items/i);

    await dashboard.locator('#advanced-toggle-btn').click();
    await dashboard.locator('.advanced-drawer-body select').first().selectOption('url-range');
    await dashboard.getByRole('tab', { name: /URL list/i }).click();
    await dashboard
      .getByLabel(/Paste URLs/i)
      .fill(`${fixtureServer.baseUrl}/list/page/1\n${fixtureServer.baseUrl}/list/page/3`);
    await expect(dashboard.getByText(/2 URLs queued/i)).toBeVisible();
    await dashboard.getByLabel(/Min delay/i).fill('30');
    await dashboard.getByLabel(/Jitter/i).fill('0');
    await dashboard.getByRole('button', { name: /^Close$/i }).click();

    await dashboard.getByRole('button', { name: /Start scraping/i }).click();
    await expect(dashboard.locator('.hero-message')).toContainText(/8 rows/i);
  });

  test('10. Prompts for ungranted cross-origin iframes, auto-scans when granted, and renders Built-in AI controls', async ({
    fixtureServer,
    launchExtension
  }) => {
    // 10a. Main origin granted (127.0.0.1), iframe origin NOT granted (localhost) -> button prompts explicitly
    const partialExt = await launchExtension(['http://127.0.0.1/*']);
    const hostPage = await partialExt.context.newPage();
    await hostPage.goto(`${fixtureServer.baseUrl}/list/cross-iframe-host`, { waitUntil: 'domcontentloaded' });
    await expect(hostPage.frameLocator('#cross-catalog-frame').locator('.product-card')).toHaveCount(6);
    await hostPage.bringToFront();

    const partialDash = await partialExt.openDashboard();
    await expect(partialDash.getByRole('button', { name: /Scan embedded frame \(localhost\)/i })).toBeVisible();

    // Verify Built-in AI fallback toggle & status render in Details mode and Settings drawer
    await partialDash.getByRole('switch', { name: /Details mode/i }).click();
    await partialDash.locator('#advanced-toggle-btn').click();
    await expect(partialDash.getByLabel(/Chrome Built-in AI \(Gemini Nano\) detail fallback/i)).toBeVisible();
    await partialDash.getByRole('button', { name: /^Close$/i }).click();

    await partialDash.getByRole('button', { name: /Extension settings/i }).click();
    await expect(partialDash.getByLabel(/Chrome Built-in AI \(Gemini Nano\) detail fallback/i)).toBeVisible();
    await partialExt.close();

    // 10b. Both origins granted (127.0.0.1 + localhost) -> cross-origin iframe auto-scans & offers Back to main page
    const grantedExt = await launchExtension(['http://127.0.0.1/*', 'http://localhost/*']);
    const grantedHost = await grantedExt.context.newPage();
    await grantedHost.goto(`${fixtureServer.baseUrl}/list/cross-iframe-host`, { waitUntil: 'domcontentloaded' });
    await expect(grantedHost.frameLocator('#cross-catalog-frame').locator('.product-card')).toHaveCount(6);
    await grantedHost.bringToFront();

    const grantedDash = await grantedExt.openDashboard();
    await expect(grantedDash.locator('.hero-message')).toContainText(/6 items/i);
    await expect(grantedDash.locator('.toolbar-left')).toContainText(/Iframe/i);
    await expect(grantedDash.getByRole('button', { name: /Back to main page/i })).toBeVisible();

    await grantedDash.getByRole('button', { name: /Start scraping/i }).click();
    await expect(grantedDash.locator('.hero-message')).toContainText(/Finished: 6 rows saved/i);
  });
});
