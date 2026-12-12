import type { FieldDef, StoredRow } from '../shared/types';
import { resolveFieldValue } from './transforms';

interface AgSingleCondition {
  filterType?: string;
  type?: string;
  filter?: unknown;
  filterTo?: unknown;
  dateFrom?: string | null;
  dateTo?: string | null;
  values?: unknown[];
}

interface AgColumnFilterModel extends AgSingleCondition {
  operator?: 'AND' | 'OR';
  condition1?: AgSingleCondition;
  condition2?: AgSingleCondition;
  conditions?: AgSingleCondition[];
}

export type AgFilterModel = Record<string, AgColumnFilterModel | unknown>;

export function hasActiveAgFilterModel(model: Record<string, unknown> | null | undefined): boolean {
  return Boolean(model && typeof model === 'object' && Object.keys(model).length > 0);
}

function toFiniteNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/[$,%\s]/g, '').replace(/,/g, '');
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function toDateMs(raw: unknown): number | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  // Normalize AG Grid date strings ("YYYY-MM-DD HH:mm:ss" or "YYYY-MM-DD") to day start UTC when date-only
  const isoCandidate = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}/.test(s) ? s.replace(' ', 'T') : s;
  const parsed = Date.parse(isoCandidate);
  return Number.isNaN(parsed) ? null : parsed;
}

function evaluateSingleCondition(cellValue: string, cond: AgSingleCondition): boolean {
  const filterType = (cond.filterType ?? 'text').toLowerCase();
  const op = (cond.type ?? '').toLowerCase();
  const trimmed = cellValue.trim();

  if (filterType === 'set' && Array.isArray(cond.values)) {
    const allowed = new Set(cond.values.map((v) => String(v ?? '')));
    return allowed.has(cellValue);
  }

  if (op === 'blank') return trimmed.length === 0;
  if (op === 'notblank') return trimmed.length > 0;

  if (filterType === 'number') {
    const cellNum = toFiniteNumber(cellValue);
    const targetNum = toFiniteNumber(cond.filter);
    if (cellNum === null || targetNum === null) return false;
    switch (op) {
      case 'equals':
        return cellNum === targetNum;
      case 'notequal':
        return cellNum !== targetNum;
      case 'lessthan':
        return cellNum < targetNum;
      case 'lessthanorequal':
        return cellNum <= targetNum;
      case 'greaterthan':
        return cellNum > targetNum;
      case 'greaterthanorequal':
        return cellNum >= targetNum;
      case 'inrange': {
        const toNum = toFiniteNumber(cond.filterTo);
        if (toNum === null) return false;
        const low = Math.min(targetNum, toNum);
        const high = Math.max(targetNum, toNum);
        return cellNum >= low && cellNum <= high;
      }
      default:
        return true;
    }
  }

  if (filterType === 'date') {
    const cellMs = toDateMs(cellValue);
    const fromMs = toDateMs(cond.dateFrom ?? cond.filter);
    if (cellMs === null || fromMs === null) return false;
    const cellDay = new Date(cellMs).toISOString().slice(0, 10);
    const fromDay = new Date(fromMs).toISOString().slice(0, 10);
    switch (op) {
      case 'equals':
        return cellDay === fromDay;
      case 'notequal':
        return cellDay !== fromDay;
      case 'lessthan':
        return cellDay < fromDay;
      case 'lessthanorequal':
        return cellDay <= fromDay;
      case 'greaterthan':
        return cellDay > fromDay;
      case 'greaterthanorequal':
        return cellDay >= fromDay;
      case 'inrange': {
        const toMs = toDateMs(cond.dateTo ?? cond.filterTo);
        if (toMs === null) return false;
        const toDay = new Date(toMs).toISOString().slice(0, 10);
        return cellDay >= fromDay && cellDay <= toDay;
      }
      default:
        return true;
    }
  }

  // Default: text filter (case-insensitive to match AG Grid default text filter)
  const hay = cellValue.toLowerCase();
  const needle = String(cond.filter ?? '').toLowerCase();
  switch (op) {
    case 'contains':
      return hay.includes(needle);
    case 'notcontains':
      return !hay.includes(needle);
    case 'equals':
      return hay === needle;
    case 'notequal':
      return hay !== needle;
    case 'startswith':
      return hay.startsWith(needle);
    case 'endswith':
      return hay.endsWith(needle);
    default:
      return true;
  }
}

function evaluateColumnModel(cellValue: string, model: AgColumnFilterModel): boolean {
  if (Array.isArray(model.conditions) && model.conditions.length > 0) {
    const op = model.operator === 'OR' ? 'OR' : 'AND';
    return op === 'OR'
      ? model.conditions.some((c) => evaluateSingleCondition(cellValue, c))
      : model.conditions.every((c) => evaluateSingleCondition(cellValue, c));
  }
  if (model.condition1 && model.condition2) {
    const a = evaluateSingleCondition(cellValue, model.condition1);
    const b = evaluateSingleCondition(cellValue, model.condition2);
    return model.operator === 'OR' ? a || b : a && b;
  }
  return evaluateSingleCondition(cellValue, model);
}

/**
 * Evaluates an AG Grid `getFilterModel()` object against a `StoredRow` using
 * resolved (transformed/derived) field values so exports over >500-row
 * paginated IndexedDB datasets respect every column filter.
 */
export function matchesAgFilterModel(
  row: StoredRow,
  fields: FieldDef[],
  model: Record<string, unknown> | null | undefined
): boolean {
  if (!hasActiveAgFilterModel(model)) return true;
  const fieldById = new Map<string, FieldDef>();
  for (const field of fields) {
    fieldById.set(field.id, field);
  }
  for (const [colId, rawColModel] of Object.entries(model!)) {
    if (!rawColModel || typeof rawColModel !== 'object') continue;
    const field = fieldById.get(colId);
    const cellValue = field
      ? resolveFieldValue(row.data, field, fields, row.sourceUrl)
      : String(row.data[colId] ?? '');
    if (!evaluateColumnModel(cellValue, rawColModel as AgColumnFilterModel)) {
      return false;
    }
  }
  return true;
}
