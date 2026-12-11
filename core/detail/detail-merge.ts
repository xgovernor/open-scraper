import { normalizeText } from '../normalize';
import type { FieldDef, ScrapedRow } from '../../shared/types';
import {
  GENERIC_NAME_RE,
  fieldKey,
  fieldPriority,
  mergeFieldInto,
  semanticName,
  slugify
} from './detail-schema';

interface MergeGroup {
  key: string;
  field: FieldDef;
  count: number;
  order: number;
  names: Map<string, number>;
}

export interface DetailSamplePage {
  url: string;
  fields: FieldDef[];
  row: ScrapedRow;
}

export interface MergedDetailSampleResult {
  fields: FieldDef[];
  previewByUrl: Record<string, ScrapedRow>;
}

function mergeSampleGroups(
  samples: FieldDef[][],
  maxFields: number
): Array<{ key: string; field: FieldDef }> {
  if (samples.length === 0) return [];
  const groups = new Map<string, MergeGroup>();
  let order = 0;

  for (const sample of samples) {
    const seenInSample = new Set<string>();
    for (const field of sample) {
      const key = fieldKey(field);
      if (seenInSample.has(key)) continue;
      seenInSample.add(key);

      const existing = groups.get(key);
      if (existing) {
        existing.count += 1;
        existing.names.set(field.name, (existing.names.get(field.name) || 0) + 1);
        mergeFieldInto(existing.field, field);
      } else {
        const names = new Map<string, number>();
        names.set(field.name, 1);
        const copy: FieldDef = {
          ...field,
          fallbacks: field.fallbacks ? [...field.fallbacks] : undefined
        };
        groups.set(key, { key, field: copy, count: 1, order: order++, names });
      }
    }
  }

  const requiredCount = Math.max(1, Math.ceil(samples.length * 0.4));
  const ranked = Array.from(groups.values())
    .filter((group) => group.count >= requiredCount)
    .sort((a, b) => {
      const byPriority = fieldPriority(a.field) - fieldPriority(b.field);
      if (byPriority !== 0) return byPriority;
      if (b.count !== a.count) return b.count - a.count;
      return a.order - b.order;
    })
    .slice(0, maxFields);

  const usedIds = new Set<string>();
  const usedNames = new Set<string>();
  return ranked.map((group, index) => {
    const bestName =
      Array.from(group.names.entries())
        .filter(([name]) => !GENERIC_NAME_RE.test(normalizeText(name)))
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ||
      group.field.name ||
      `Detail ${index + 1}`;

    let name = semanticName(bestName);
    const baseName = name;
    let n = 2;
    while (usedNames.has(name.toLowerCase())) name = `${baseName} ${n++}`;
    usedNames.add(name.toLowerCase());

    let id = `detail_${slugify(name, `column_${index + 1}`)}`;
    const baseId = id;
    let m = 2;
    while (usedIds.has(id)) id = `${baseId}_${m++}`;
    usedIds.add(id);

    return { key: group.key, field: { ...group.field, id, name } };
  });
}

export function mergeDetailFieldSamples(samples: FieldDef[][], maxFields = 24): FieldDef[] {
  return mergeSampleGroups(samples, maxFields).map((entry) => entry.field);
}

export function mergeDetailSamplesWithPreview(
  pages: DetailSamplePage[],
  maxFields = 24
): MergedDetailSampleResult {
  if (pages.length === 0) return { fields: [], previewByUrl: {} };

  const mergedEntries = mergeSampleGroups(
    pages.map((page) => page.fields),
    maxFields
  );
  const fields = mergedEntries.map((entry) => entry.field);
  const keyToMergedId = new Map<string, string>(
    mergedEntries.map((entry) => [entry.key, entry.field.id])
  );

  const previewByUrl: Record<string, ScrapedRow> = {};
  for (const page of pages) {
    if (!page.url) continue;
    const mapped: ScrapedRow = {};
    for (const rawField of page.fields) {
      const mergedId = keyToMergedId.get(fieldKey(rawField));
      if (!mergedId || mapped[mergedId]) continue;
      const rawVal = page.row[rawField.id];
      const val = typeof rawVal === 'string' ? rawVal : rawVal != null ? String(rawVal) : '';
      if (val.trim()) {
        mapped[mergedId] = val;
      } else if (rawField.sampleValue && rawField.sampleValue.trim()) {
        mapped[mergedId] = rawField.sampleValue;
      }
    }
    if (Object.keys(mapped).length > 0) {
      previewByUrl[page.url] = mapped;
    }
  }

  return { fields, previewByUrl };
}
