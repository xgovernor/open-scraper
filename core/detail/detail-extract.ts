import { findNearbyLabelText, resolveElementByDna } from '../dna';
import { extractHydrationValue, isEmbeddedJsonSelector } from '../hydration';
import { normalizeText } from '../normalize';
import { querySelectorShadowAll } from '../shadow';
import type { FieldDef, ScrapedRow } from '../../shared/types';
import {
  extractArticleBody,
  extractReadableText,
  findBodyContainer,
  findContentRoot,
  isDocumentAnchoredSelector,
  isHeadSelector,
  isHiddenElement,
  isInsideNoise,
  isNoiseElement,
  stripLeadingRootScope,
  valueFromElement
} from './detail-dom';
import { cleanJsonLdText, getJsonLdMain, getJsonLdPath, isJunkText } from './detail-jsonld';
import { normalizeLabelCompare, resolveByLabelAnchor, stripLeadingLabel } from './detail-kv';

function selectorList(field: FieldDef): string[] {
  return [field.selector, ...(field.fallbacks || [])].filter(
    (selector) => selector && selector !== '@article-body' && !selector.startsWith('jsonld:')
  );
}

function resolveElement(
  doc: Document,
  root: Element | null,
  field: FieldDef,
  selectors: string[]
): Element | null {
  const hasScopedRoot = Boolean(root && root !== doc.body && root !== doc.documentElement);

  for (const selector of selectors) {
    const candidates: Element[] = [];

    if (isHeadSelector(selector)) {
      try {
        const el = doc.querySelector(selector);
        if (el) {
          const value = valueFromElement(el, field.kind, field.attribute);
          if (value && !isJunkText(value)) return el;
        }
      } catch {
        // ignore invalid selector
      }
      continue;
    }

    if (selector.includes('>>>')) {
      try {
        for (const el of querySelectorShadowAll(doc, selector, true).slice(0, 4)) candidates.push(el);
      } catch {
        // ignore invalid selector
      }
    } else if (isDocumentAnchoredSelector(selector)) {
      try {
        for (const el of querySelectorShadowAll(doc, selector, false).slice(0, 4)) {
          if (!hasScopedRoot || !root || root.contains(el) || el === root) candidates.push(el);
        }
      } catch {
        // ignore invalid selector
      }
      if (hasScopedRoot && root) {
        const relative = stripLeadingRootScope(selector);
        if (relative && relative !== selector) {
          try {
            const relEl = root.querySelector(relative);
            if (relEl && !candidates.includes(relEl)) candidates.push(relEl);
          } catch {
            // ignore invalid selector
          }
        }
      }
    } else {
      const scope: ParentNode = hasScopedRoot && root ? root : doc;
      try {
        const el = scope.querySelector(selector) ?? querySelectorShadowAll(scope, selector, false)[0];
        if (el) candidates.push(el);
      } catch {
        // ignore invalid selector
      }
    }

    for (const el of candidates) {
      if (isHiddenElement(el) || isNoiseElement(el)) continue;
      if (isInsideNoise(el, root ?? doc.body)) continue;
      const value = valueFromElement(el, field.kind, field.attribute);
      if (value && !isJunkText(value)) return el;
    }
  }
  return null;
}

function finalizeExtractedValue(el: Element, field: FieldDef): string {
  let value = valueFromElement(el, field.kind, field.attribute);
  if (field.kind === 'text' && field.labelAnchor) {
    value = stripLeadingLabel(value, field.labelAnchor);
  }
  if (value && field.kind === 'text' && normalizeText(value).length > 600) {
    value = extractReadableText(el);
  }
  return value;
}

function hasConflictingLabel(el: Element, field: FieldDef): boolean {
  if (!field.labelAnchor) return false;
  const expected = normalizeLabelCompare(field.labelAnchor);
  if (!expected) return false;
  const found = findNearbyLabelText(el);
  if (!found) return false;
  return normalizeLabelCompare(found) !== expected;
}

export function extractDetailRecord(doc: Document, fields: FieldDef[]): ScrapedRow {
  const root = findContentRoot(doc);
  const bodyContainer = root ? findBodyContainer(doc, root) : null;
  const main = getJsonLdMain(doc);
  const row: ScrapedRow = {};

  for (const field of fields) {
    const usesJsonLdSelector = field.selector.startsWith('jsonld:');
    const isJsonLd = usesJsonLdSelector || (field.source === 'jsonld' && !field.selector && Boolean(field.path));
    const path = usesJsonLdSelector ? field.selector.slice('jsonld:'.length) : (field.path || '');

    if (field.source === 'article-body' || field.selector === '@article-body') {
      row[field.id] = extractArticleBody(doc, root, bodyContainer, main);
      continue;
    }

    if (isJsonLd && path) {
      const paths = [field.selector, ...(field.fallbacks || [])]
        .filter((selector) => selector.startsWith('jsonld:'))
        .map((selector) => selector.slice('jsonld:'.length));
      if (path && !paths.includes(path)) paths.unshift(path);
      const value = main
        ? paths.map((candidate) => cleanJsonLdText(getJsonLdPath(main, candidate))).find(Boolean) || ''
        : '';
      if (value) {
        row[field.id] = value;
        continue;
      }
      if (field.labelAnchor) {
        const anchored = resolveByLabelAnchor(doc, root, field.labelAnchor, field.kind, field.attribute);
        if (anchored) {
          row[field.id] = anchored.value;
          continue;
        }
      }
      const el = resolveElement(doc, root, field, selectorList(field));
      if (el && !hasConflictingLabel(el, field)) {
        row[field.id] = finalizeExtractedValue(el, field);
        continue;
      }
      if (field.dna) {
        const healed = resolveElementByDna(field.dna, root ?? doc, { kind: 'detail-field', minConfidence: 0.42 });
        if (
          healed?.element &&
          !isHiddenElement(healed.element) &&
          !isInsideNoise(healed.element, root ?? doc.body) &&
          !hasConflictingLabel(healed.element, field)
        ) {
          row[field.id] = finalizeExtractedValue(healed.element, field);
          continue;
        }
      }
      row[field.id] = '';
      continue;
    }

    if (field.source === 'embedded-json' || isEmbeddedJsonSelector(field.selector)) {
      const value = extractHydrationValue(doc, field);
      if (value) {
        row[field.id] = value;
        continue;
      }
    }

    if (field.selector === 'title') {
      row[field.id] = normalizeText(doc.title);
      continue;
    }

    if (field.labelAnchor && field.source === 'label-value') {
      const anchored = resolveByLabelAnchor(doc, root, field.labelAnchor, field.kind, field.attribute);
      if (anchored) {
        row[field.id] = anchored.value;
        continue;
      }
    }

    const el = resolveElement(doc, root, field, selectorList(field));
    if (el && !hasConflictingLabel(el, field)) {
      row[field.id] = finalizeExtractedValue(el, field);
      continue;
    }

    if (field.labelAnchor) {
      const anchored = resolveByLabelAnchor(doc, root, field.labelAnchor, field.kind, field.attribute);
      if (anchored) {
        row[field.id] = anchored.value;
        continue;
      }
    }

    if (field.dna) {
      const healed = resolveElementByDna(field.dna, root ?? doc, { kind: 'detail-field', minConfidence: 0.42 });
      if (
        healed?.element &&
        !isHiddenElement(healed.element) &&
        !isInsideNoise(healed.element, root ?? doc.body) &&
        !hasConflictingLabel(healed.element, field)
      ) {
        const value = finalizeExtractedValue(healed.element, field);
        if (value && !isJunkText(value)) {
          row[field.id] = value;
          continue;
        }
      }
    }

    row[field.id] = '';
  }
  return row;
}
