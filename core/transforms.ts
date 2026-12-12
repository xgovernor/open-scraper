import type { ColumnTransform, FieldDef, ScrapedRow } from '../shared/types';
import { formatCountryLabel } from './phone-countries';
import { parseNaturalDateSync, parsePhoneValueSync } from './transform-parsers';

const EMAIL_EXTRACT_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}\b/;

function safeRegExp(pattern: string, flags?: string): RegExp | null {
  if (!pattern || pattern.length > 240) return null;
  const cleanFlags = (flags ?? '').replace(/[^gimsuy]/g, '');
  try {
    return new RegExp(pattern, cleanFlags);
  } catch {
    return null;
  }
}

/**
 * Parses international price/number strings cleanly:
 * - "$1,299.00" -> "1299"
 * - "€1.299,50" -> "1299.5"
 * - "1 299,50 €" -> "1299.5"
 * - "BDT 4,500" -> "4500"
 * - "-42.5%" -> "-42.5"
 */
export function parseLocaleNumber(raw: string): number | null {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  // Extract first numeric-looking token, preserving a leading +/- even before currency symbols (e.g. "-£250.75", "-$1,299")
  const match = value.match(/(?:([-+])\s*[^\d+-]{0,6}\s*)?([-+]?\d(?:[\d\s.,]*\d)?)/);
  if (!match) return null;
  const leadingSign = match[1] && !match[2].startsWith('-') && !match[2].startsWith('+') ? match[1] : '';
  let token = (leadingSign + match[2]).replace(/\s+/g, '');

  const lastDot = token.lastIndexOf('.');
  const lastComma = token.lastIndexOf(',');

  if (lastDot !== -1 && lastComma !== -1) {
    // Both present: whichever appears last is the decimal separator
    if (lastComma > lastDot) {
      // European: 1.299,50 -> 1299.50
      token = token.replace(/\./g, '').replace(',', '.');
    } else {
      // US/UK: 1,299.50 -> 1299.50
      token = token.replace(/,/g, '');
    }
  } else if (lastComma !== -1) {
    // Only comma(s): check if thousands grouping (e.g. 1,200 or 1,200,000) vs decimal (12,50)
    const commaParts = token.split(',');
    const isThousands =
      commaParts.length > 2 ||
      (commaParts.length === 2 && commaParts[1].length === 3 && commaParts[0].replace(/^[-+]/, '').length <= 3);
    token = isThousands ? token.replace(/,/g, '') : token.replace(',', '.');
  } else if (lastDot !== -1) {
    // Only dot(s): multiple dots means thousands grouping (1.299.000)
    const dotParts = token.split('.');
    if (dotParts.length > 2) {
      token = token.replace(/\./g, '');
    }
  }

  if (!/^[-+]?\d+(?:\.\d+)?$/.test(token)) return null;
  const num = Number(token);
  return Number.isFinite(num) ? num : null;
}

function parseIsoDateValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  // Reject pure numbers (e.g. prices or IDs like "2024" or "1299") from accidental Date.parse
  if (/^\d{1,3}$/.test(trimmed)) return trimmed;

  // Prefer natural-language parser first for relative/human phrases ("2 days ago", "Dec 11", "15 Jan 2026")
  const looksIso = /^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2})/.test(trimmed);
  if (looksIso) {
    const ms = Date.parse(trimmed);
    if (Number.isFinite(ms)) {
      try {
        return new Date(ms).toISOString();
      } catch {
        return trimmed;
      }
    }
  }

  const natural = parseNaturalDateSync(trimmed);
  if (natural) return natural;

  // Fallback to native Date.parse for standard RFC / date strings
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return raw;
  try {
    const d = new Date(ms);
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return trimmed;
    }
    return d.toISOString();
  } catch {
    return raw;
  }
}

export function applyColumnTransform(
  raw: string,
  transform: ColumnTransform,
  baseUrl?: string
): string {
  const value = String(raw ?? '');

  switch (transform.type) {
    case 'trim':
      return value.replace(/\s+/g, ' ').trim();

    case 'regex-extract': {
      const re = safeRegExp(transform.pattern, transform.flags);
      if (!re) return value;
      const match = re.exec(value);
      if (!match) return '';
      const groupIdx =
        typeof transform.group === 'number' && Number.isFinite(transform.group) && transform.group >= 0
          ? Math.floor(transform.group)
          : match.length > 1
            ? 1
            : 0;
      return match[groupIdx] ?? '';
    }

    case 'regex-replace': {
      const flags = transform.flags ?? 'g';
      const re = safeRegExp(transform.pattern, flags);
      if (!re) return value;
      return value.replace(re, transform.replacement ?? '');
    }

    case 'split': {
      const sep = transform.separator ?? '';
      if (!sep) return value;
      const parts = value.split(sep);
      const idx = transform.index < 0 ? parts.length + transform.index : transform.index;
      const picked = parts[idx];
      return picked !== undefined ? picked.trim() : '';
    }

    case 'number': {
      const num = parseLocaleNumber(value);
      if (num === null) return '';
      if (typeof transform.decimals === 'number' && Number.isFinite(transform.decimals)) {
        const d = Math.max(0, Math.min(8, Math.floor(transform.decimals)));
        return num.toFixed(d);
      }
      return String(num);
    }

    case 'date-iso':
      return parseIsoDateValue(value);

    case 'email': {
      const match = EMAIL_EXTRACT_RE.exec(value);
      return match ? match[0].toLowerCase() : '';
    }

    case 'phone':
      return parsePhoneValueSync(value, transform.country, transform.format ?? 'e164');

    case 'resolve-url': {
      const trimmed = value.trim();
      if (!trimmed) return '';
      try {
        return baseUrl ? new URL(trimmed, baseUrl).href : new URL(trimmed).href;
      } catch {
        return trimmed;
      }
    }

    case 'affix':
      return value ? `${transform.prefix ?? ''}${value}${transform.suffix ?? ''}` : '';

    case 'case': {
      if (transform.mode === 'lower') return value.toLowerCase();
      if (transform.mode === 'upper') return value.toUpperCase();
      return value.replace(/\b(\p{L})(\p{L}*)/gu, (_m, first: string, rest: string) => first.toUpperCase() + rest.toLowerCase());
    }

    case 'replace': {
      const search = transform.search ?? '';
      if (!search) return value;
      const replacement = transform.replacement ?? '';
      if (transform.caseSensitive) {
        return value.split(search).join(replacement);
      }
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return value.replace(new RegExp(escaped, 'gi'), () => replacement);
    }

    default:
      return value;
  }
}

export function applyFieldTransforms(
  value: string | undefined,
  transforms: ColumnTransform[] | undefined,
  baseUrl?: string
): string {
  const initial = value ?? '';
  if (!transforms || transforms.length === 0) return initial;
  let current = initial;
  for (const transform of transforms) {
    current = applyColumnTransform(current, transform, baseUrl);
  }
  return current;
}

/**
 * Evaluates a field's display/export value for a row, supporting both standard
 * fields and non-destructive `derivedFrom` multi-column split fields.
 */
export function resolveFieldValue(
  row: ScrapedRow,
  field: FieldDef,
  allFields: FieldDef[],
  baseUrl?: string
): string {
  let raw = row[field.id];
  if (field.derivedFrom) {
    const { sourceFieldId, separator, index } = field.derivedFrom;
    const sourceField = allFields.find((f) => f.id === sourceFieldId);
    const sourceVal = sourceField
      ? applyFieldTransforms(row[sourceFieldId], sourceField.transforms, baseUrl)
      : String(row[sourceFieldId] ?? '');
    if (separator) {
      const parts = sourceVal.split(separator);
      const idx = index < 0 ? parts.length + index : index;
      raw = parts[idx] !== undefined ? parts[idx].trim() : '';
    } else {
      raw = sourceVal;
    }
  }
  return applyFieldTransforms(raw, field.transforms, baseUrl);
}

export function getVisibleFields(fields: FieldDef[]): FieldDef[] {
  return fields.filter((f) => !f.hidden);
}

export function projectRowWithTransforms(
  row: ScrapedRow,
  fields: FieldDef[],
  baseUrl?: string
): ScrapedRow {
  const out: ScrapedRow = { ...row };
  for (const field of fields) {
    if (field.derivedFrom || (field.transforms && field.transforms.length > 0)) {
      out[field.id] = resolveFieldValue(row, field, fields, baseUrl);
    }
  }
  return out;
}

export function describeTransform(t: ColumnTransform): string {
  switch (t.type) {
    case 'trim':
      return 'Trim whitespace';
    case 'regex-extract':
      return `Extract /${t.pattern}/`;
    case 'regex-replace':
      return `Replace /${t.pattern}/ -> "${t.replacement}"`;
    case 'split':
      return `Split "${t.separator}" [${t.index}]`;
    case 'number':
      return typeof t.decimals === 'number' ? `Number (.${t.decimals}f)` : 'Number / currency';
    case 'date-iso':
      return 'Normalize date (ISO)';
    case 'email':
      return 'Extract email';
    case 'phone': {
      const countryPart = formatCountryLabel(t.country);
      const fmt = t.format ?? 'e164';
      return `Phone (${countryPart}, ${fmt.toUpperCase()})`;
    }
    case 'resolve-url':
      return 'Absolute URL';
    case 'affix':
      return `${t.prefix ?? ''}{value}${t.suffix ?? ''}`;
    case 'case':
      return t.mode === 'lower' ? 'lowercase' : t.mode === 'upper' ? 'UPPERCASE' : 'Title Case';
    case 'replace':
      return `Replace "${t.search}" -> "${t.replacement}"`;
  }
}
