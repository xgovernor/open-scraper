import type { ColumnTransform, FieldDef, ScrapedRow } from '../shared/types';

function safeRegExp(pattern: string, flags?: string): RegExp | null {
  if (!pattern || pattern.length > 240) return null;
  const cleanFlags = (flags ?? '').replace(/[^gimsuy]/g, '');
  try {
    return new RegExp(pattern, cleanFlags);
  } catch {
    return null;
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
      const cleaned = value
        .replace(/[^0-9.,\-+]/g, '')
        .replace(/,(?=\d{3}(?:\D|$))/g, '');
      const normalized =
        cleaned.includes(',') && !cleaned.includes('.')
          ? cleaned.replace(',', '.')
          : cleaned.replace(/,/g, '');
      if (!normalized || !/^-?\d+(?:\.\d+)?$/.test(normalized)) return '';
      const num = Number(normalized);
      if (!Number.isFinite(num)) return '';
      if (typeof transform.decimals === 'number' && Number.isFinite(transform.decimals)) {
        const d = Math.max(0, Math.min(8, Math.floor(transform.decimals)));
        return num.toFixed(d);
      }
      return String(num);
    }

    case 'date-iso': {
      const trimmed = value.trim();
      if (!trimmed) return '';
      const ms = Date.parse(trimmed);
      if (!Number.isFinite(ms)) return value;
      try {
        return new Date(ms).toISOString();
      } catch {
        return value;
      }
    }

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

export function projectRowWithTransforms(
  row: ScrapedRow,
  fields: FieldDef[],
  baseUrl?: string
): ScrapedRow {
  const out: ScrapedRow = { ...row };
  for (const field of fields) {
    if (field.transforms && field.transforms.length > 0) {
      out[field.id] = applyFieldTransforms(row[field.id], field.transforms, baseUrl);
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
      return typeof t.decimals === 'number' ? `Number (.${t.decimals}f)` : 'Parse number';
    case 'date-iso':
      return 'ISO-8601 date';
    case 'resolve-url':
      return 'Absolute URL';
    case 'affix':
      return `${t.prefix ?? ''}{value}${t.suffix ?? ''}`;
  }
}
