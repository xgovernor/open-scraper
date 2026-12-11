import { unflatten } from 'devalue';
import { normalizeText } from './normalize';
import type { FieldDef, ScrapedRow, SelectionPreview } from '../shared/types';

export interface HydrationBlob {
  framework: 'nextjs' | 'nextjs-rsc' | 'nuxt' | 'json-script';
  scriptSelector: string;
  data: unknown;
}

const EMBEDDED_PREFIX = 'embedded-json:';
const NEXT_F_CHUNK_RE = /self\.__next_f\.push\(\[\s*\d+\s*,\s*("(?:\\.|[^"\\])*")\s*\]\)/g;

export function isEmbeddedJsonSelector(selector: string | undefined | null): boolean {
  return Boolean(selector && selector.startsWith(EMBEDDED_PREFIX));
}

export function parseEmbeddedJsonSelector(
  selector: string
): { scriptSelector: string; arrayPath: string } | null {
  if (!isEmbeddedJsonSelector(selector)) return null;
  const raw = selector.slice(EMBEDDED_PREFIX.length);
  const idx = raw.indexOf('::');
  if (idx === -1) return { scriptSelector: raw, arrayPath: '' };
  return {
    scriptSelector: raw.slice(0, idx),
    arrayPath: raw.slice(idx + 2)
  };
}

function tryJsonParse(raw: string | null | undefined): unknown | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

/**
 * Extracts valid JSON object/array slices embedded inside Next.js App Router
 * `self.__next_f.push([1, "..."])` flight chunks without ever executing code.
 */
function parseNextFlightPayloads(doc: Document): unknown[] {
  const chunks: string[] = [];
  for (const script of Array.from(doc.querySelectorAll('script'))) {
    if (script.type && script.type !== 'text/javascript' && script.type !== 'application/javascript') {
      continue;
    }
    const code = script.textContent || '';
    if (!code.includes('__next_f.push')) continue;
    let match: RegExpExecArray | null;
    NEXT_F_CHUNK_RE.lastIndex = 0;
    while ((match = NEXT_F_CHUNK_RE.exec(code)) !== null) {
      try {
        const decoded = JSON.parse(match[1]);
        if (typeof decoded === 'string') chunks.push(decoded);
      } catch {
        // skip malformed string literal
      }
    }
  }
  if (chunks.length === 0) return [];

  const combined = chunks.join('\n');
  const payloads: unknown[] = [];

  for (const line of combined.split(/\r?\n/)) {
    const colonIdx = line.indexOf(':');
    const jsonPart = colonIdx > 0 && colonIdx <= 8 ? line.slice(colonIdx + 1).trim() : line.trim();
    if (!jsonPart || (jsonPart[0] !== '{' && jsonPart[0] !== '[')) continue;
    const parsed = tryJsonParse(jsonPart);
    if (parsed !== undefined) {
      payloads.push(parsed);
    }
  }
  return payloads;
}

/**
 * Reads safe, declarative hydration JSON scripts (`__NEXT_DATA__`, `__NUXT_DATA__`,
 * `__next_f` flight streams, and generic `<script type="application/json">` blobs).
 */
export function extractHydrationBlobs(doc: Document): HydrationBlob[] {
  const blobs: HydrationBlob[] = [];

  const nextDataEl = doc.querySelector('script#__NEXT_DATA__');
  if (nextDataEl) {
    const parsed = tryJsonParse(nextDataEl.textContent);
    if (parsed !== undefined) {
      blobs.push({
        framework: 'nextjs',
        scriptSelector: 'script#__NEXT_DATA__',
        data: parsed
      });
    }
  }

  const nuxtDataEl = doc.querySelector('script#__NUXT_DATA__');
  if (nuxtDataEl) {
    const rawArr = tryJsonParse(nuxtDataEl.textContent);
    if (Array.isArray(rawArr)) {
      try {
        const hydrated = unflatten(rawArr as Parameters<typeof unflatten>[0]);
        blobs.push({
          framework: 'nuxt',
          scriptSelector: 'script#__NUXT_DATA__',
          data: hydrated
        });
      } catch {
        blobs.push({
          framework: 'nuxt',
          scriptSelector: 'script#__NUXT_DATA__',
          data: rawArr
        });
      }
    }
  }

  for (const script of Array.from(doc.querySelectorAll('script[type="application/json"]'))) {
    const id = script.id ? `#${script.id}` : '';
    if (id === '#__NEXT_DATA__' || id === '#__NUXT_DATA__') continue;
    const parsed = tryJsonParse(script.textContent);
    if (parsed === undefined) continue;
    const sel = id
      ? `script${id}`
      : script.getAttribute('data-nuxt-data')
        ? 'script[data-nuxt-data]'
        : 'script[type="application/json"]';
    blobs.push({
      framework: 'json-script',
      scriptSelector: sel,
      data: parsed
    });
  }

  const flightPayloads = parseNextFlightPayloads(doc);
  if (flightPayloads.length > 0) {
    blobs.push({
      framework: 'nextjs-rsc',
      scriptSelector: 'script[data-next-f]',
      data: flightPayloads.length === 1 ? flightPayloads[0] : flightPayloads
    });
  }

  return blobs;
}

function getAtPath(obj: unknown, path: string): unknown {
  if (!path) return obj;
  const parts = path.split('.').filter(Boolean);
  let cur: unknown = obj;
  for (const part of parts) {
    if (cur == null) return undefined;
    if (Array.isArray(cur) && /^\d+$/.test(part)) {
      cur = cur[Number(part)];
    } else if (typeof cur === 'object') {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return cur;
}

function stringifyScalar(val: unknown): string {
  if (val == null) return '';
  if (typeof val === 'string') return normalizeText(val);
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (Array.isArray(val)) {
    const scalars = val
      .map((item) => stringifyScalar(item))
      .filter(Boolean)
      .slice(0, 6);
    return scalars.join(', ');
  }
  if (typeof val === 'object') {
    const rec = val as Record<string, unknown>;
    for (const key of ['name', 'title', 'label', 'value', 'text', 'url', 'href']) {
      if (typeof rec[key] === 'string' && rec[key]) return normalizeText(rec[key]);
    }
  }
  return '';
}

function formatFieldLabel(key: string): string {
  const spaced = key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_.-]+/g, ' ')
    .trim();
  if (!spaced) return 'Field';
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

interface ArrayCandidate {
  path: string;
  items: Array<Record<string, unknown>>;
  keys: string[];
  score: number;
}

function collectObjectArrays(root: unknown, maxDepth = 7): ArrayCandidate[] {
  const found: ArrayCandidate[] = [];
  const visited = new Set<object>();

  function walk(node: unknown, path: string, depth: number): void {
    if (depth > maxDepth || !node || typeof node !== 'object') return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      if (node.length >= 2) {
        const objItems = node.filter(
          (item): item is Record<string, unknown> =>
            Boolean(item && typeof item === 'object' && !Array.isArray(item))
        );
        if (objItems.length >= 2 && objItems.length >= node.length * 0.6) {
          const keyCounts = new Map<string, number>();
          for (const item of objItems.slice(0, 12)) {
            for (const [k, v] of Object.entries(item)) {
              if (k.startsWith('$') || k.startsWith('_')) continue;
              if (stringifyScalar(v)) {
                keyCounts.set(k, (keyCounts.get(k) ?? 0) + 1);
              }
            }
          }
          const usefulKeys = Array.from(keyCounts.entries())
            .filter(([, count]) => count >= Math.min(2, objItems.length))
            .sort((a, b) => b[1] - a[1])
            .map(([k]) => k)
            .slice(0, 14);
          if (usefulKeys.length >= 2) {
            const nameBoost = /(item|product|result|list|record|post|article|listing|row|entry|hit)s?/i.test(path)
              ? 35
              : 0;
            const score = Math.min(objItems.length, 40) * 3 + usefulKeys.length * 8 + nameBoost;
            found.push({ path, items: objItems, keys: usefulKeys, score });
            return;
          }
        }
      }
      node.slice(0, 12).forEach((child, idx) => {
        walk(child, path ? `${path}.${idx}` : String(idx), depth + 1);
      });
      return;
    }

    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k === '__N_SSP' || k === '__N_SSG' || k === 'buildId' || k === 'assetPrefix') continue;
      walk(v, path ? `${path}.${k}` : k, depth + 1);
    }
  }

  walk(root, '', 0);
  found.sort((a, b) => b.score - a.score);
  return found;
}

function inferKeyKind(key: string, sample: string): FieldDef['kind'] {
  const lower = key.toLowerCase();
  if (/image|img|avatar|thumb|photo|logo|poster/.test(lower) && /^https?:\/\/|^\//i.test(sample)) {
    return 'image';
  }
  if (/^(url|href|link|slug|permalink)$/.test(lower) || (/(url|href|link)$/.test(lower) && /^https?:\/\/|^\//i.test(sample))) {
    return 'link';
  }
  return 'text';
}

function resolveBlobRoot(doc: Document, scriptSelector: string): HydrationBlob | null {
  const blobs = extractHydrationBlobs(doc);
  return (
    blobs.find((b) => b.scriptSelector === scriptSelector) ??
    blobs[0] ??
    null
  );
}

/**
 * Discovers structured array records embedded in `__NEXT_DATA__`, `__NUXT_DATA__`,
 * `__next_f` RSC streams, or `<script type="application/json">` blocks as selectable
 * table candidates compatible with `extractRows`.
 */
export function discoverHydrationTables(
  doc: Document,
  pageUrl: string,
  maxRows = 50,
  maxCandidates = 4
): SelectionPreview[] {
  const blobs = extractHydrationBlobs(doc);
  const candidates: Array<{ preview: SelectionPreview; score: number }> = [];

  for (const blob of blobs) {
    const arrays = collectObjectArrays(blob.data);
    for (const arr of arrays.slice(0, 3)) {
      const fields: FieldDef[] = arr.keys.map((key, idx) => {
        const firstVal = stringifyScalar(arr.items[0]?.[key]);
        return {
          id: `json_${key.replace(/[^a-zA-Z0-9_]+/g, '_').toLowerCase() || idx}`,
          name: formatFieldLabel(key),
          kind: inferKeyKind(key, firstVal),
          selector: `json:${key}`,
          source: 'embedded-json',
          path: key,
          jsonRootSelector: blob.scriptSelector
        };
      });

      const rows: ScrapedRow[] = arr.items.slice(0, maxRows).map((item) => {
        const row: ScrapedRow = {};
        for (const f of fields) {
          row[f.id] = stringifyScalar(item[f.path || f.id]);
        }
        return row;
      });

      const sourceDetail =
        blob.framework === 'nextjs'
          ? 'Next.js'
          : blob.framework === 'nextjs-rsc'
            ? 'Next.js RSC'
            : blob.framework === 'nuxt'
              ? 'Nuxt'
              : 'App JSON';

      candidates.push({
        score: arr.score,
        preview: {
          itemSelector: `${EMBEDDED_PREFIX}${blob.scriptSelector}::${arr.path}`,
          itemCount: arr.items.length,
          fields,
          rows,
          pageUrl,
          pageTitle: normalizeText(doc.title) || pageUrl,
          sourceKind: 'embedded-json',
          sourceDetail
        }
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, maxCandidates).map((c) => c.preview);
}

export function extractHydrationRows(
  doc: Document,
  itemSelector: string,
  fields: FieldDef[]
): { rows: ScrapedRow[]; itemCount: number } | null {
  const parsed = parseEmbeddedJsonSelector(itemSelector);
  if (!parsed) return null;
  const blob = resolveBlobRoot(doc, parsed.scriptSelector);
  if (!blob) return { rows: [], itemCount: 0 };

  const target = getAtPath(blob.data, parsed.arrayPath);
  const items = Array.isArray(target)
    ? target.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
    : [];

  const rows = items.map((item) => {
    const row: ScrapedRow = {};
    for (const field of fields) {
      const key =
        field.path ||
        (field.selector.startsWith('json:') ? field.selector.slice(5) : field.id);
      row[field.id] = stringifyScalar(getAtPath(item, key));
    }
    return row;
  });

  return { rows, itemCount: items.length };
}

/**
 * Extracts scalar detail-page fields from embedded Next.js / Nuxt hydration payloads.
 */
export function suggestHydrationDetailFields(doc: Document, maxFields = 12): FieldDef[] {
  const blobs = extractHydrationBlobs(doc);
  if (blobs.length === 0) return [];

  const fields: FieldDef[] = [];
  const seenPaths = new Set<string>();

  function walkDetailObj(
    obj: Record<string, unknown>,
    prefix: string,
    scriptSelector: string,
    depth: number
  ): void {
    if (depth > 5 || fields.length >= maxFields) return;
    for (const [k, v] of Object.entries(obj)) {
      if (fields.length >= maxFields) break;
      if (k.startsWith('$') || k.startsWith('_') || /^(buildId|assetPrefix|gssp|gip|isFallback|locale|locales)$/.test(k)) {
        continue;
      }
      const nextPath = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        walkDetailObj(v as Record<string, unknown>, nextPath, scriptSelector, depth + 1);
        continue;
      }
      if (Array.isArray(v) && v.some((item) => item && typeof item === 'object')) continue;
      const str = stringifyScalar(v);
      if (!str || str.length < 2 || str.length > 500) continue;
      if (seenPaths.has(nextPath)) continue;
      seenPaths.add(nextPath);

      fields.push({
        id: `detail_json_${k.replace(/[^a-zA-Z0-9_]+/g, '_').toLowerCase()}`,
        name: formatFieldLabel(k),
        kind: inferKeyKind(k, str),
        selector: `embedded-json:${nextPath}`,
        source: 'embedded-json',
        path: nextPath,
        jsonRootSelector: scriptSelector,
        sampleValue: str.slice(0, 140)
      });
    }
  }

  for (const blob of blobs) {
    if (blob.data && typeof blob.data === 'object' && !Array.isArray(blob.data)) {
      const rootObj = blob.data as Record<string, unknown>;
      const preferred =
        (rootObj.props as Record<string, unknown> | undefined)?.pageProps ??
        rootObj.data ??
        rootObj.state ??
        rootObj;
      if (preferred && typeof preferred === 'object' && !Array.isArray(preferred)) {
        const startPath = preferred === (rootObj.props as Record<string, unknown> | undefined)?.pageProps
          ? 'props.pageProps'
          : '';
        walkDetailObj(preferred as Record<string, unknown>, startPath, blob.scriptSelector, 0);
      }
    }
  }

  return fields;
}

export function extractHydrationValue(doc: Document, field: FieldDef): string {
  const path =
    field.path ||
    (field.selector.startsWith(EMBEDDED_PREFIX) ? field.selector.slice(EMBEDDED_PREFIX.length) : '');
  if (!path) return '';
  const blobs = extractHydrationBlobs(doc);
  const preferred = field.jsonRootSelector
    ? blobs.filter((b) => b.scriptSelector === field.jsonRootSelector).concat(blobs)
    : blobs;

  for (const blob of preferred) {
    const val = stringifyScalar(getAtPath(blob.data, path));
    if (val) return val;
  }
  return '';
}
