import {
  detectBlockedReason,
  detectDetailBlockedReason,
  hasSubstantialDetailFields,
  hasSubstantialDetailRow
} from './blocked';
import { extractDetailRecord, suggestDetailFields } from './detail';
import { extractRows } from './extract';
import { extractHydrationBlobs } from './hydration';
import { compactPageTextForAi } from './readability-helper';
import type { BlockReasonCode, ContainerDna, FieldDef, ScrapedRow } from '../shared/types';

export interface HtmlFetchResult {
  ok: true;
  html: string;
  finalUrl: string;
  status: number;
}

export interface HtmlFetchFailure {
  ok: false;
  status?: number;
  reason: string;
}

export interface FastDetailEvalResult {
  usable: boolean;
  url: string;
  title: string;
  row: ScrapedRow;
  compactText?: string;
  blocked?: BlockReasonCode;
  populatedCount: number;
  reason?: 'blocked' | 'spa-shell' | 'insufficient-fields';
}

export interface FastSuggestEvalResult {
  usable: boolean;
  url: string;
  title: string;
  fields: FieldDef[];
  row: ScrapedRow;
  blocked?: BlockReasonCode;
  reason?: 'blocked' | 'spa-shell' | 'insufficient-fields';
}

export interface FastListEvalResult {
  usable: boolean;
  url: string;
  title: string;
  rows: ScrapedRow[];
  blocked?: BlockReasonCode;
  reason?: 'blocked' | 'spa-shell' | 'no-rows';
}

function isNonMetaField(field: FieldDef): boolean {
  const sel = field.selector || '';
  return sel !== 'title' && !sel.startsWith('meta[') && !sel.startsWith('link[');
}

/**
 * Parse raw HTML into a detached Document and inject `<base href>` so relative
 * URLs resolve against the fetched page URL just like a live browser tab.
 */
export function parseHtmlDocument(html: string, pageUrl: string): Document {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  try {
    if (pageUrl && !doc.querySelector('base[href]')) {
      const head = doc.head || doc.documentElement;
      if (head) {
        const base = doc.createElement('base');
        base.setAttribute('href', pageUrl);
        head.prepend(base);
      }
    }
  } catch {
    // ignore base injection errors
  }
  return doc;
}

/**
 * Heuristic check for empty client-side SPA shells (e.g. `<div id="root"></div>`)
 * whose real content only renders after JavaScript executes.
 */
export function isLikelySpaShell(doc: Document): boolean {
  const body = doc.body;
  if (!body) return true;

  // Measure visible text excluding <script>, <style>, <noscript>, and <template>.
  const clone = body.cloneNode(true) as HTMLElement;
  for (const el of Array.from(clone.querySelectorAll('script, style, noscript, template'))) {
    el.remove();
  }
  const textLen = (clone.textContent || '').replace(/\s+/g, ' ').trim().length;
  if (textLen >= 160) return false;

  const hasSpaMount = Boolean(
    doc.querySelector('#root, #app, #__next, #__nuxt, [data-reactroot], app-root, [ng-version]')
  );
  const noscriptText = (doc.querySelector('noscript')?.textContent || '').toLowerCase();
  const requiresJs = /enable javascript|javascript is required|turn on javascript/.test(noscriptText);

  if (textLen < 40) return true;
  if ((hasSpaMount || requiresJs) && textLen < 160) return true;
  return false;
}

/**
 * Evaluate raw HTML against configured detail fields. Returns `usable: true`
 * only when the page is unblocked, not an empty SPA shell, and populates enough
 * configured non-metadata fields to trust the fast-path extraction.
 */
export function evaluateFastDetailHtml(
  html: string,
  url: string,
  fields: FieldDef[],
  includeCompactText = false
): FastDetailEvalResult {
  const doc = parseHtmlDocument(html, url);
  const title = (doc.title || url).trim() || url;
  const row = extractDetailRecord(doc, fields);

  const nonEmptyFields = fields.filter((f) => String(row[f.id] ?? '').trim().length > 0);
  const substantial = hasSubstantialDetailRow(fields, row);
  const blocked = detectDetailBlockedReason(doc, substantial);
  if (blocked) {
    return {
      usable: false,
      url,
      title,
      row,
      blocked,
      populatedCount: nonEmptyFields.length,
      reason: 'blocked'
    };
  }

  if (fields.length === 0) {
    return { usable: false, url, title, row, populatedCount: 0, reason: 'insufficient-fields' };
  }

  const nonMetaConfigured = fields.filter(isNonMetaField);
  const nonMetaPopulated = nonEmptyFields.filter(isNonMetaField);

  // If the page looks like an empty SPA shell and only metadata fields matched, fall back to a real tab.
  if (isLikelySpaShell(doc) && nonMetaPopulated.length === 0) {
    return {
      usable: false,
      url,
      title,
      row,
      populatedCount: nonEmptyFields.length,
      reason: 'spa-shell'
    };
  }

  const requiredNonMeta =
    nonMetaConfigured.length > 0 ? Math.max(1, Math.ceil(nonMetaConfigured.length * 0.4)) : 0;
  const enoughFields =
    nonMetaConfigured.length > 0
      ? nonMetaPopulated.length >= requiredNonMeta
      : nonEmptyFields.length >= 1;

  if (!enoughFields) {
    return {
      usable: false,
      url,
      title,
      row,
      populatedCount: nonEmptyFields.length,
      reason: 'insufficient-fields'
    };
  }

  const hasMissingFields = nonEmptyFields.length < fields.length;
  const compactText = includeCompactText && hasMissingFields ? compactPageTextForAi(doc, 6000) : undefined;

  return {
    usable: true,
    url,
    title,
    row,
    ...(compactText ? { compactText } : {}),
    populatedCount: nonEmptyFields.length
  };
}

/**
 * Evaluate raw HTML for initial detail-column discovery (5-page scan).
 */
export function evaluateFastSuggestHtml(
  html: string,
  url: string,
  maxFields = 24
): FastSuggestEvalResult {
  const doc = parseHtmlDocument(html, url);
  const title = (doc.title || url).trim() || url;

  if (isLikelySpaShell(doc) && extractHydrationBlobs(doc).length === 0) {
    const blocked = detectDetailBlockedReason(doc, false);
    return {
      usable: false,
      url,
      title,
      fields: [],
      row: {},
      blocked,
      reason: blocked ? 'blocked' : 'spa-shell'
    };
  }

  const suggested = suggestDetailFields(doc, maxFields);
  const row = extractDetailRecord(doc, suggested);
  const nonEmpty: FieldDef[] = suggested
    .map((f): FieldDef | null => {
      const val = String(row[f.id] ?? '').trim();
      return val ? { ...f, sampleValue: f.sampleValue || val.slice(0, 140) } : null;
    })
    .filter((f): f is FieldDef => f !== null);

  const substantial = hasSubstantialDetailFields(nonEmpty);
  const blocked = detectDetailBlockedReason(doc, substantial);
  if (blocked) {
    return { usable: false, url, title, fields: [], row: {}, blocked, reason: 'blocked' };
  }

  if (!substantial) {
    return { usable: false, url, title, fields: nonEmpty, row, reason: 'insufficient-fields' };
  }

  return {
    usable: true,
    url,
    title,
    fields: nonEmpty,
    row
  };
}

/**
 * Evaluate raw HTML for URL-Range list extraction.
 */
export function evaluateFastListHtml(
  html: string,
  url: string,
  itemSelector: string,
  fields: FieldDef[],
  itemDna?: ContainerDna
): FastListEvalResult {
  const doc = parseHtmlDocument(html, url);
  const title = (doc.title || url).trim() || url;
  const { rows } = extractRows(doc, itemSelector, fields, itemDna);
  const blocked = detectBlockedReason(doc, rows.length);
  if (blocked) {
    return { usable: false, url, title, rows: [], blocked, reason: 'blocked' };
  }
  const hasContent = rows.some((r) =>
    fields.some((f) => String(r[f.id] ?? '').trim().length > 0)
  );
  if (!hasContent) {
    return {
      usable: false,
      url,
      title,
      rows: [],
      reason: isLikelySpaShell(doc) ? 'spa-shell' : 'no-rows'
    };
  }
  return { usable: true, url, title, rows };
}

/**
 * Fetch HTML directly from the extension dashboard context (CORS-exempt via
 * host_permissions, carrying browser session cookies). Never call in Incognito
 * Sandbox mode.
 */
export async function fetchHtmlPage(
  url: string,
  timeoutMs = 15000
): Promise<HtmlFetchResult | HtmlFetchFailure> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
  try {
    const res = await fetch(url, {
      method: 'GET',
      credentials: 'include',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      }
    });
    if (!res.ok) {
      return { ok: false, status: res.status, reason: `HTTP ${res.status}` };
    }
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType && !contentType.includes('html') && !contentType.includes('xml')) {
      return { ok: false, status: res.status, reason: `Non-HTML content-type: ${contentType}` };
    }
    const html = await res.text();
    return {
      ok: true,
      html,
      finalUrl: res.url || url,
      status: res.status
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: msg };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Per-run circuit breaker: if consecutive fast-fetch attempts fail and succeed
 * via full tab rendering, automatically marks the target site as SPA-rendered
 * so remaining URLs skip redundant HTTP fetches.
 */
export class AdaptiveSpaTracker {
  private consecutiveFallbacks = 0;
  private spaDetected = false;
  private readonly threshold: number;

  constructor(threshold = 2) {
    this.threshold = Math.max(1, threshold);
  }

  shouldTryFastFetch(): boolean {
    return !this.spaDetected;
  }

  isSpaDetected(): boolean {
    return this.spaDetected;
  }

  recordFastFetchSuccess(): void {
    this.consecutiveFallbacks = 0;
  }

  recordFastFetchFallback(tabSucceeded: boolean): void {
    if (!tabSucceeded) return;
    this.consecutiveFallbacks++;
    if (this.consecutiveFallbacks >= this.threshold) {
      this.spaDetected = true;
    }
  }
}

/**
 * Bounded concurrency worker pool (`1..5` workers) with immediate cancellation
 * support via `shouldStop`.
 */
export async function runBoundedPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number, slot: number) => Promise<void>,
  shouldStop?: () => boolean
): Promise<void> {
  if (items.length === 0) return;
  const workerCount = Math.max(1, Math.min(5, Math.floor(concurrency || 1), items.length));
  let cursor = 0;
  let fatalError: unknown = null;

  const runSlot = async (slot: number) => {
    while (true) {
      if (fatalError !== null || shouldStop?.()) return;
      const index = cursor++;
      if (index >= items.length) return;
      try {
        await worker(items[index], index, slot);
      } catch (err) {
        if (fatalError === null) fatalError = err;
        return;
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, (_, slot) => runSlot(slot)));
  if (fatalError !== null) throw fatalError;
}
