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
});
