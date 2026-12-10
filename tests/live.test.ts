// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"handleDisabledFileLoadingAsSuccess":true}}
/**
 * Live regression tests against real news sites.
 *
 * These are opt-in because they need network access and a local Chrome build:
 *
 *   npm run test:live
 *
 * The extension scrapes the rendered DOM, so the pages are rendered with
 * headless Chrome instead of being fetched as static HTML. That is what makes
 * the JS-heavy sites (Prothom Alo) behave like they do inside the extension.
 */
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { autoInspectPage, extractRows } from '../core/extract';
import {
  extractDetailRecord,
  mergeDetailFieldSamples,
  suggestDetailFields
} from '../core/detail';

const execFileAsync = promisify(execFile);

const RUN_LIVE = process.env.LIVE_TESTS === '1';
const RENDER_BUDGET_MS = Number(process.env.LIVE_RENDER_BUDGET_MS || 8000);

const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  'google-chrome-stable',
  'google-chrome',
  'chromium',
  'chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].filter(Boolean) as string[];

function findChrome(): string | null {
  for (const candidate of CHROME_CANDIDATES) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore', timeout: 15000 });
      return candidate;
    } catch {
      // try the next binary
    }
  }
  return null;
}

const chrome = findChrome();
let profileDir = '';

async function render(url: string): Promise<Document> {
  const { stdout: html } = await execFileAsync(
    chrome!,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      `--user-data-dir=${profileDir}`,
      `--virtual-time-budget=${RENDER_BUDGET_MS}`,
      '--dump-dom',
      url
    ],
    {
      maxBuffer: 96 * 1024 * 1024,
      timeout: 90000,
      encoding: 'utf8'
    }
  );
  return parseRenderedHtml(html);
}

/**
 * happy-dom logs a DOMException for every external stylesheet/iframe it
 * refuses to load. Those blocks are intentional in tests, so keep the run
 * output focused on real failures.
 */
function parseRenderedHtml(html: string): Document {
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    const text = args.map((arg) => String(arg)).join(' ');
    if (/loading is disabled/i.test(text)) return;
    originalError(...args);
  };
  try {
    return new DOMParser().parseFromString(html, 'text/html');
  } finally {
    console.error = originalError;
  }
}

async function renderWithRetry(url: string, attempts = 2): Promise<Document> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const doc = await render(url);
      if ((doc.body?.textContent || '').trim().length > 200) return doc;
      lastError = new Error(`Empty render for ${url}`);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`Failed to render ${url}`);
}

interface SiteFixture {
  name: string;
  listUrl: string;
  /** Known article links; used for sites whose list page is hard to discover. */
  detailUrls?: string[];
}

const SITES: SiteFixture[] = [
  { name: 'TBS News', listUrl: 'https://www.tbsnews.net/bangla/Economy' },
  { name: 'Prothom Alo', listUrl: 'https://www.prothomalo.com/bangladesh' },
  { name: 'Jai Jai Din', listUrl: 'https://www.jaijaidin.news/menu/107' }
];

const REPORTED_PROTHOM_LINKS = [
  'https://www.prothomalo.com/bangladesh/crime/ewpd8gixr5',
  'https://www.prothomalo.com/bangladesh/district/nk5ar1u46g',
  'https://www.prothomalo.com/bangladesh/district/hy0twtl9be',
  'https://www.prothomalo.com/bangladesh/mhvlh1w8hv'
];

function resolveLink(raw: string, base: string): string | null {
  try {
    const url = new URL(raw, base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * How much a URL looks like an article permalink rather than a section/menu
 * link. All three sites use a numeric or mixed-alphanumeric id as the last path
 * segment.
 */
function articleLinkWeight(url: string, listUrl: string): number {
  const parsed = new URL(url);
  const list = new URL(listUrl);
  if (parsed.host !== list.host) return 0;
  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parts.length === 0) return 0;
  const last = parts[parts.length - 1].toLowerCase();
  if (['', 'index.html', 'index.php', 'latest', 'all'].includes(last)) return 0;
  let score = 0;
  if (/\d/.test(last)) score += 3;
  if (/^[a-z0-9]{8,}$/i.test(last) && /[a-z]/i.test(last) && /\d/.test(last)) score += 2;
  if (parts.length >= 2) score += 1;
  if (parts.length >= 3) score += 1;
  return score;
}

function pickArticleLinksFromPreview(
  preview: NonNullable<ReturnType<typeof autoInspectPage>[number]>,
  listUrl: string,
  limit: number
): string[] {
  const linkField = preview.fields.find((field) => field.kind === 'link');
  if (!linkField) return [];
  const seen = new Set<string>();
  const scored: Array<{ url: string; score: number }> = [];
  for (const row of preview.rows) {
    const resolved = resolveLink(row[linkField.id] || '', listUrl);
    if (!resolved || seen.has(resolved) || resolved === listUrl) continue;
    seen.add(resolved);
    const score = articleLinkWeight(resolved, listUrl);
    if (score >= 3) scored.push({ url: resolved, score });
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.url);
}

async function discoverArticleLinks(listUrl: string, limit: number): Promise<string[]> {
  const doc = await renderWithRetry(listUrl);
  const previews = autoInspectPage(doc, 20, 12);
  let best: { urls: string[]; score: number } = { urls: [], score: 0 };
  for (const preview of previews) {
    if (preview.itemCount < 3) continue;
    const urls = pickArticleLinksFromPreview(preview, listUrl, limit);
    const score = urls.reduce((sum, url) => sum + articleLinkWeight(url, listUrl), 0);
    if (score > best.score) best = { urls, score };
  }
  return best.urls;
}

function extractSample(doc: Document) {
  const fields = suggestDetailFields(doc, 24);
  const row = extractDetailRecord(doc, fields);
  return fields.filter((field) => String(row[field.id] || '').trim().length > 0);
}

function detailRow(doc: Document, fields: ReturnType<typeof suggestDetailFields>) {
  const row = extractDetailRecord(doc, fields);
  const bodyField = fields.find((field) => field.name === 'Article Body');
  const titleField = fields.find((field) => field.name === 'Title');
  return {
    row,
    title: String(titleField ? row[titleField.id] || '' : '').trim(),
    body: String(bodyField ? row[bodyField.id] || '' : '').trim(),
    empties: fields
      .filter((field) => !String(row[field.id] || '').trim())
      .map((field) => field.name)
  };
}

function paragraphCount(text: string): number {
  return text.split('\n').filter((line) => line.trim().length > 0).length;
}

describe.skipIf(!RUN_LIVE || !chrome)('live news sites', () => {
  beforeAll(() => {
    profileDir = mkdtempSync(join(tmpdir(), 'openscrape-live-'));
  });

  afterAll(() => {
    if (profileDir) rmSync(profileDir, { recursive: true, force: true });
  });

  for (const site of SITES) {
    it(
      `${site.name}: list detection and detail extraction`,
      async () => {
        const detailUrls = site.detailUrls || (await discoverArticleLinks(site.listUrl, 3));
        expect(detailUrls.length, `no article links discovered for ${site.name}`).toBeGreaterThanOrEqual(2);

        const docs: Document[] = [];
        for (const url of detailUrls) docs.push(await renderWithRetry(url));
        const samples = docs.map(extractSample);
        const merged = mergeDetailFieldSamples(samples, 24);

        expect(merged.length, `${site.name} produced too few columns`).toBeGreaterThanOrEqual(4);
        expect(merged.some((field) => field.name === 'Title')).toBe(true);
        expect(merged.some((field) => field.name === 'Article Body')).toBe(true);

        docs.forEach((doc, index) => {
          const result = detailRow(doc, merged);
          expect(result.title, `${site.name} article ${index + 1} title`).not.toBe('');
          expect(result.empties, `${site.name} article ${index + 1} empty columns`).toEqual([]);
          expect(
            result.body.length,
            `${site.name} article ${index + 1} body too short`
          ).toBeGreaterThanOrEqual(300);
          expect(
            paragraphCount(result.body),
            `${site.name} article ${index + 1} lost paragraph breaks`
          ).toBeGreaterThanOrEqual(2);
        });
      },
      300000
    );
  }

  it(
    'Prothom Alo: the reported detail links keep working',
    async () => {
      const docs: Document[] = [];
      for (const url of REPORTED_PROTHOM_LINKS) docs.push(await renderWithRetry(url));
      const samples = docs.map(extractSample);
      const merged = mergeDetailFieldSamples(samples, 24);

      expect(merged.length).toBeGreaterThanOrEqual(4);
      docs.forEach((doc, index) => {
        const result = detailRow(doc, merged);
        expect(result.title, `reported link ${index + 1} title`).not.toBe('');
        expect(result.empties, `reported link ${index + 1} empty columns`).toEqual([]);
        expect(result.body.length, `reported link ${index + 1} body too short`).toBeGreaterThanOrEqual(300);
        expect(paragraphCount(result.body), `reported link ${index + 1} paragraph count`).toBeGreaterThanOrEqual(2);
      });
    },
    300000
  );

  it(
    'list rows expose article URLs before detail sampling',
    async () => {
      for (const site of SITES) {
        const doc = await renderWithRetry(site.listUrl);
        const previews = autoInspectPage(doc, 20, 12);
        const best = previews
          .map((preview) => ({
            preview,
            urls: pickArticleLinksFromPreview(preview, site.listUrl, 3)
          }))
          .sort((a, b) => b.urls.length - a.urls.length)[0];

        expect(best, `${site.name} list candidates`).toBeDefined();
        expect(best.urls.length, `${site.name} article links in list preview`).toBeGreaterThanOrEqual(2);

        const rows = extractRows(doc, best.preview.itemSelector, best.preview.fields);
        expect(rows.rows.length, `${site.name} extracted list rows`).toBe(best.preview.itemCount);
        expect(rows.rows.some((row) => Object.values(row).some((value) => String(value).trim()))).toBe(true);
      }
    },
    300000
  );
});
