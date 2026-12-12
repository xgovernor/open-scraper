import type { ApiReplayConfig, FieldDef, FieldKind, ScrapedRow, SelectionPreview } from '../shared/types';
import { expandUrlTemplate } from './url-range';

const MAX_WALK_DEPTH = 5;
const MAX_FLATTEN_DEPTH = 3;
const MAX_FIELDS = 32;
const IMAGE_URL_RE = /\.(?:avif|bmp|gif|ico|jpe?g|png|svg|webp)(?:[?#].*)?$/i;

const CURSOR_CANDIDATES: Array<{ path: string; param: string }> = [
  { path: 'nextCursor', param: 'cursor' },
  { path: 'next_cursor', param: 'cursor' },
  { path: 'nextPageToken', param: 'pageToken' },
  { path: 'next_page_token', param: 'page_token' },
  { path: 'pageInfo.endCursor', param: 'after' },
  { path: 'data.pageInfo.endCursor', param: 'after' },
  { path: 'pagination.nextCursor', param: 'cursor' },
  { path: 'pagination.next_cursor', param: 'cursor' },
  { path: 'meta.nextCursor', param: 'cursor' },
  { path: 'meta.next_cursor', param: 'cursor' },
  { path: 'links.next', param: 'page' },
  { path: 'next_page_url', param: 'page' },
  { path: 'nextUrl', param: 'page' },
  { path: 'next', param: 'cursor' }
];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function humanizePath(path: string): string {
  const leaf = path.split('.').slice(-2).join(' ');
  return leaf
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^./, (c) => c.toUpperCase()) || 'Value';
}

function makeFieldId(path: string, used: Set<string>): string {
  const base =
    path
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 32) || 'field';
  let candidate = base;
  let n = 2;
  while (used.has(candidate)) {
    candidate = `${base}_${n++}`;
  }
  used.add(candidate);
  return candidate;
}

/**
 * Resolves a dot/bracket JSON path such as `data.items`, `results[0].title`, or `$`.
 */
export function resolveJsonPath(root: unknown, path: string): unknown {
  if (!path || path === '$') return root;
  const cleaned = path.replace(/^\$\.?/, '');
  if (!cleaned) return root;
  const segments: Array<string | number> = [];
  const tokenRe = /([^.[\]]+)|\[(\d+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(cleaned)) !== null) {
    if (match[1] !== undefined) segments.push(match[1]);
    else if (match[2] !== undefined) segments.push(Number(match[2]));
  }
  let current: unknown = root;
  for (const seg of segments) {
    if (current == null) return undefined;
    if (typeof seg === 'number') {
      if (!Array.isArray(current)) return undefined;
      current = current[seg];
    } else if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[seg];
    } else {
      return undefined;
    }
  }
  return current;
}

function stringifyPrimitive(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

/**
 * Flattens a JSON object into a map of dotted key paths to string values.
 */
export function flattenJsonRecord(
  record: Record<string, unknown>,
  maxDepth = MAX_FLATTEN_DEPTH
): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (obj: Record<string, unknown>, prefix: string, depth: number) => {
    for (const [key, val] of Object.entries(obj)) {
      if (val === null || val === undefined) continue;
      const fullPath = prefix ? `${prefix}.${key}` : key;
      if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
        const s = stringifyPrimitive(val);
        if (s !== '') out[fullPath] = s;
      } else if (Array.isArray(val)) {
        if (val.length === 0) continue;
        if (val.every((item) => item === null || item === undefined || typeof item !== 'object')) {
          const joined = val.map(stringifyPrimitive).filter(Boolean).join(', ');
          if (joined) out[fullPath] = joined;
        } else if (depth < maxDepth && isPlainObject(val[0])) {
          walk(val[0], `${fullPath}[0]`, depth + 1);
        }
      } else if (depth < maxDepth && isPlainObject(val)) {
        walk(val, fullPath, depth + 1);
      }
    }
  };
  walk(record, '', 0);
  return out;
}

function inferFieldKind(path: string, samples: string[]): FieldKind {
  const lowerPath = path.toLowerCase();
  const nonEmpty = samples.filter((s) => s.length > 0);
  if (nonEmpty.length === 0) return 'text';

  const looksLikeUrl = nonEmpty.some((s) => /^https?:\/\//i.test(s) || s.startsWith('/'));
  if (
    looksLikeUrl &&
    (/(?:img|image|photo|thumb|avatar|cover|banner|poster|icon|logo)/i.test(lowerPath) ||
      nonEmpty.some((s) => IMAGE_URL_RE.test(s)))
  ) {
    return 'image';
  }
  if (looksLikeUrl && (/(?:url|href|link|permalink|website)/i.test(lowerPath) || nonEmpty.every((s) => /^https?:\/\//i.test(s)))) {
    return 'link';
  }
  return 'text';
}

function detectCursorInfo(payload: unknown): { cursorPath: string; cursorParam: string } | undefined {
  if (!isPlainObject(payload)) return undefined;
  for (const candidate of CURSOR_CANDIDATES) {
    const val = resolveJsonPath(payload, candidate.path);
    if (typeof val === 'string' && val.trim().length > 0) {
      return { cursorPath: candidate.path, cursorParam: candidate.param };
    }
    if (typeof val === 'number' && Number.isFinite(val)) {
      return { cursorPath: candidate.path, cursorParam: candidate.param };
    }
  }
  return undefined;
}

function formatEndpointLabel(endpointUrl: string, arrayPath: string): string {
  try {
    const parsed = new URL(endpointUrl);
    const shortPath = parsed.pathname.length > 36 ? `…${parsed.pathname.slice(-35)}` : parsed.pathname;
    return arrayPath && arrayPath !== '$' ? `${shortPath} (${arrayPath})` : shortPath;
  } catch {
    return arrayPath || 'API JSON';
  }
}

export interface DiscoveredJsonApiCandidate {
  arrayPath: string;
  preview: SelectionPreview;
  cursorPath?: string;
  cursorParam?: string;
  score: number;
}

/**
 * Discovers tabular arrays of objects inside an API JSON payload and turns them
 * into `SelectionPreview` candidates with inferred fields and optional cursor info.
 */
export function extractJsonApiCandidates(
  payload: unknown,
  endpointUrl: string,
  pageUrl?: string,
  pageTitle?: string,
  maxRows = 100
): DiscoveredJsonApiCandidate[] {
  const discovered: Array<{ path: string; items: Record<string, unknown>[] }> = [];
  const visited = new Set<unknown>();

  const walk = (node: unknown, path: string, depth: number) => {
    if (depth > MAX_WALK_DEPTH || node == null || typeof node !== 'object') return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      const objItems = node.filter(isPlainObject);
      if (objItems.length > 0 && objItems.length >= Math.ceil(node.length * 0.5)) {
        discovered.push({ path: path || '$', items: objItems });
      }
      return;
    }

    for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
      const nextPath = path ? `${path}.${key}` : key;
      walk(val, nextPath, depth + 1);
    }
  };

  walk(payload, '', 0);
  if (discovered.length === 0) return [];

  const cursor = detectCursorInfo(payload);
  const candidates: DiscoveredJsonApiCandidate[] = [];

  for (const entry of discovered) {
    const sampleItems = entry.items.slice(0, Math.max(10, Math.min(maxRows, 50)));
    const flatSamples = sampleItems.map((item) => flattenJsonRecord(item));
    const pathCounts = new Map<string, { count: number; samples: string[] }>();

    for (const flat of flatSamples) {
      for (const [k, v] of Object.entries(flat)) {
        const cur = pathCounts.get(k) ?? { count: 0, samples: [] };
        cur.count++;
        if (cur.samples.length < 5) cur.samples.push(v);
        pathCounts.set(k, cur);
      }
    }

    const sortedPaths = Array.from(pathCounts.entries())
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, MAX_FIELDS);

    if (sortedPaths.length === 0) continue;

    const usedIds = new Set<string>();
    const fields: FieldDef[] = sortedPaths.map(([fieldPath, info]) => ({
      id: makeFieldId(fieldPath, usedIds),
      name: humanizePath(fieldPath),
      kind: inferFieldKind(fieldPath, info.samples),
      selector: fieldPath,
      source: 'embedded-json',
      path: fieldPath,
      sampleValue: info.samples[0] ?? ''
    }));

    const rows = extractRowsFromApiPayload(payload, entry.path, fields).slice(0, maxRows);
    const apiReplay: ApiReplayConfig = {
      endpointUrl,
      arrayPath: entry.path,
      cursorPath: cursor?.cursorPath,
      cursorParam: cursor?.cursorParam
    };

    const preview: SelectionPreview = {
      itemSelector: `api-json:${entry.path}`,
      itemCount: entry.items.length,
      fields,
      rows,
      pageUrl: pageUrl || endpointUrl,
      pageTitle: pageTitle || formatEndpointLabel(endpointUrl, entry.path),
      sourceKind: 'api-json',
      sourceDetail: formatEndpointLabel(endpointUrl, entry.path),
      apiReplay
    };

    const score = entry.items.length * Math.min(fields.length, 10) + (entry.items.length >= 2 ? 50 : 0);
    candidates.push({
      arrayPath: entry.path,
      preview,
      cursorPath: cursor?.cursorPath,
      cursorParam: cursor?.cursorParam,
      score
    });
  }

  return candidates.sort((a, b) => b.score - a.score);
}

/**
 * Extracts normalized string rows from a JSON payload using the configured field paths.
 */
export function extractRowsFromApiPayload(
  payload: unknown,
  arrayPath: string,
  fields: FieldDef[]
): ScrapedRow[] {
  const target = resolveJsonPath(payload, arrayPath);
  if (!Array.isArray(target)) return [];
  const rows: ScrapedRow[] = [];

  for (const item of target) {
    if (!isPlainObject(item)) continue;
    const row: ScrapedRow = {};
    let hasAnyValue = false;
    for (const field of fields) {
      if (field.derivedFrom) continue;
      const fieldPath = field.path || field.selector;
      const raw = resolveJsonPath(item, fieldPath);
      let str = '';
      if (Array.isArray(raw)) {
        str = raw.map(stringifyPrimitive).filter(Boolean).join(', ');
      } else if (isPlainObject(raw)) {
        str = JSON.stringify(raw);
      } else {
        str = stringifyPrimitive(raw);
      }
      row[field.id] = str;
      if (str !== '') hasAnyValue = true;
    }
    if (hasAnyValue) rows.push(row);
  }
  return rows;
}

const PAGE_QUERY_PARAMS = ['page', 'p', 'pageNumber', 'page_number', 'page_num', 'pg'];

/**
 * Computes the next API request URL for multi-page replay:
 * 1. Explicit `urlTemplate` (`{1..10}` range or `{page}` token)
 * 2. Cursor token / next URL extracted from `lastPayload` at `cursorPath`
 * 3. Query-parameter page increment (`?page=2`, `?p=2`, etc.)
 */
export function buildNextApiUrl(
  currentUrl: string,
  pageNum: number,
  opts?: {
    urlTemplate?: string;
    cursorPath?: string;
    cursorParam?: string;
    lastPayload?: unknown;
  }
): string | null {
  const template = opts?.urlTemplate?.trim();
  if (template) {
    if (template.includes('{page}')) {
      return template.replace(/\{page\}/g, String(pageNum));
    }
    if (/\{\d+\.\.\d+\}/.test(template)) {
      const expanded = expandUrlTemplate(template);
      return expanded[pageNum - 1] ?? null;
    }
  }

  if (pageNum <= 1) return currentUrl;

  if (opts?.cursorPath && opts.lastPayload !== undefined) {
    const rawCursor = resolveJsonPath(opts.lastPayload, opts.cursorPath);
    const token = stringifyPrimitive(rawCursor);
    if (!token) return null;
    if (/^https?:\/\//i.test(token)) {
      return token === currentUrl ? null : token;
    }
    try {
      const parsed = new URL(currentUrl);
      if (token.startsWith('/')) {
        const nextUrl = new URL(token, parsed.origin).toString();
        return nextUrl === currentUrl ? null : nextUrl;
      }
      parsed.searchParams.set(opts.cursorParam || 'cursor', token);
      const nextUrl = parsed.toString();
      return nextUrl === currentUrl ? null : nextUrl;
    } catch {
      return null;
    }
  }

  try {
    const parsed = new URL(currentUrl);
    for (const key of PAGE_QUERY_PARAMS) {
      if (parsed.searchParams.has(key)) {
        parsed.searchParams.set(key, String(pageNum));
        const nextUrl = parsed.toString();
        return nextUrl === currentUrl ? null : nextUrl;
      }
    }
  } catch {
    return null;
  }

  return null;
}
