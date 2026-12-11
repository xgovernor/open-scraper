import { normalizeText } from '../normalize';
import type { FieldDef } from '../../shared/types';
import { SOCIAL_HOST_RE, isHiddenElement, isInsideNoise, valueFromElement } from './detail-dom';
import { JUNK_VALUE_RE, isJunkText } from './detail-jsonld';

export interface DiscoveredPair {
  label: string;
  valueEl: Element;
  value: string;
  kind: FieldDef['kind'];
  attribute?: string;
}

export function cleanLabelAnchor(raw: string): string {
  return normalizeText(raw)
    .replace(/[\s:*•·\-–—]+$/, '')
    .replace(/^[*•·\-–—\s]+/, '')
    .trim();
}

export function normalizeLabelCompare(raw: string): string {
  return cleanLabelAnchor(raw)
    .toLowerCase()
    .replace(/[:：]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isReasonableLabel(raw: string): boolean {
  const cleaned = cleanLabelAnchor(raw);
  if (cleaned.length < 2 || cleaned.length > 44) return false;
  if (/^\d+(?:[.,:/-]\d+)*$/.test(cleaned)) return false;
  if (/^https?:\/\//i.test(cleaned)) return false;
  if (JUNK_VALUE_RE.test(cleaned) || /^[.,;:•·|\-–—_/\\]+$/.test(cleaned)) return false;
  if (cleaned.split(/\s+/).length > 6) return false;
  return true;
}

export function stripLeadingLabel(value: string, labelAnchor?: string): string {
  const cleanVal = normalizeText(value);
  if (!labelAnchor || !cleanVal) return cleanVal;
  const escaped = cleanLabelAnchor(labelAnchor).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = cleanVal.match(new RegExp(`^${escaped}\\s*[:：\\-–—]?\\s*(.+)$`, 'i'));
  return match && match[1] ? normalizeText(match[1]) : cleanVal;
}

export function parseInlineLabelValue(text: string): { label: string; value: string } | null {
  const clean = normalizeText(text);
  if (!clean || clean.length < 5 || clean.length > 300) return null;
  const match = clean.match(/^([^:：]{2,42})\s*[:：]\s*(.+)$/);
  if (!match) return null;
  const label = cleanLabelAnchor(match[1]);
  const value = normalizeText(match[2]);
  if (!isReasonableLabel(label) || !value || isJunkText(value)) return null;
  if (/^https?$/i.test(label) || /^\d+$/.test(label)) return null;
  return { label, value };
}

function inferPairKind(el: Element): { kind: FieldDef['kind']; attribute?: string } {
  const tag = el.tagName.toLowerCase();
  if (tag === 'img') return { kind: 'image' };
  const anchor = tag === 'a' ? el : el.querySelector('a[href]');
  if (anchor) {
    const href = (anchor.getAttribute('href') || '').trim();
    const text = normalizeText(anchor.textContent).toLowerCase();
    if (
      /^https?:\/\//i.test(href) &&
      !SOCIAL_HOST_RE.test(href) &&
      (/^(?:website|visit|official|homepage|open|view|link|site|map|directions)/.test(text) || text.length < 4)
    ) {
      return { kind: 'link' };
    }
  }
  return { kind: 'text' };
}

export function extractKeyValuePairs(root: Element, bodyContainer: Element | null): DiscoveredPair[] {
  const pairs: DiscoveredPair[] = [];
  const seenElements = new Set<Element>();

  const pushPair = (labelRaw: string, valueEl: Element, explicitValue?: string) => {
    if (seenElements.has(valueEl)) return;
    if (isHiddenElement(valueEl) || isInsideNoise(valueEl, root)) return;
    if (bodyContainer && (valueEl === bodyContainer || bodyContainer.contains(valueEl))) return;
    const label = cleanLabelAnchor(labelRaw);
    if (!isReasonableLabel(label)) return;

    const { kind, attribute } = inferPairKind(valueEl);
    const rawVal = explicitValue ?? valueFromElement(valueEl, kind, attribute);
    const value = kind === 'text' ? stripLeadingLabel(rawVal, label) : rawVal;
    if (!value || isJunkText(value) || value.length > 400) return;

    seenElements.add(valueEl);
    pairs.push({ label, valueEl, value, kind, attribute });
  };

  for (const dt of Array.from(root.querySelectorAll('dl dt')).slice(0, 40)) {
    if (isHiddenElement(dt) || isInsideNoise(dt, root)) continue;
    let next = dt.nextElementSibling;
    while (next && next.tagName.toLowerCase() !== 'dd' && next.tagName.toLowerCase() !== 'dt') {
      next = next.nextElementSibling;
    }
    if (next && next.tagName.toLowerCase() === 'dd') pushPair(dt.textContent || '', next);
  }

  for (const tr of Array.from(root.querySelectorAll('table tr')).slice(0, 60)) {
    if (isHiddenElement(tr) || isInsideNoise(tr, root)) continue;
    const cells = Array.from(tr.children).filter((c) => {
      const tag = c.tagName.toLowerCase();
      return (tag === 'th' || tag === 'td') && !isHiddenElement(c);
    });
    if (cells.length === 2) {
      const [first, second] = cells;
      const firstText = normalizeText(first.textContent);
      const secondText = normalizeText(second.textContent);
      if (first.tagName.toLowerCase() === 'th' || (isReasonableLabel(firstText) && secondText && firstText !== secondText)) {
        pushPair(firstText, second);
      }
    }
  }

  const rowCandidates = Array.from(root.querySelectorAll('li, p, div')).slice(0, 260);
  for (const container of rowCandidates) {
    if (isHiddenElement(container) || isInsideNoise(container, root)) continue;
    if (bodyContainer && (container === bodyContainer || bodyContainer.contains(container))) continue;
    if (container.closest('dl, table')) continue;
    if (container.querySelector('table, dl, ul, ol, article, section')) continue;

    const visibleChildren = Array.from(container.children).filter((c) => !isHiddenElement(c));

    if (visibleChildren.length === 2) {
      const [first, second] = visibleChildren;
      const firstTag = first.tagName.toLowerCase();
      const secondTag = second.tagName.toLowerCase();
      if (
        !['img', 'svg', 'button', 'input', 'a'].includes(firstTag) &&
        !['button', 'input'].includes(secondTag) &&
        first.children.length <= 2 &&
        second.querySelectorAll('div, p, li').length <= 3
      ) {
        const labelText = normalizeText(first.textContent);
        const valueText = normalizeText(second.textContent);
        if (isReasonableLabel(labelText) && valueText && labelText !== valueText) {
          pushPair(labelText, second);
          continue;
        }
      }
    }

    if (visibleChildren.length >= 1 && visibleChildren.length <= 2) {
      const first = visibleChildren[0];
      if (['strong', 'b', 'label', 'span', 'dt'].includes(first.tagName.toLowerCase())) {
        const labelRaw = normalizeText(first.textContent);
        const fullText = normalizeText(container.textContent);
        if (
          isReasonableLabel(labelRaw) &&
          fullText.length > labelRaw.length + 1 &&
          fullText.toLowerCase().startsWith(labelRaw.toLowerCase())
        ) {
          const remainder = stripLeadingLabel(fullText, labelRaw);
          if (remainder && remainder !== fullText) {
            pushPair(labelRaw, visibleChildren.length === 2 ? visibleChildren[1] : container, remainder);
            continue;
          }
        }
      }
    }

    if (visibleChildren.length === 0) {
      const parsed = parseInlineLabelValue(container.textContent || '');
      if (parsed) pushPair(parsed.label, container, parsed.value);
    }
  }

  const telEl = root.querySelector('a[href^="tel:"]');
  if (telEl && !isHiddenElement(telEl) && !isInsideNoise(telEl, root)) {
    const telVal = normalizeText(telEl.textContent) || (telEl.getAttribute('href') || '').replace(/^tel:/i, '').trim();
    if (telVal) pushPair('Phone', telEl, telVal);
  }

  const mailEl = root.querySelector('a[href^="mailto:"]');
  if (mailEl && !isHiddenElement(mailEl) && !isInsideNoise(mailEl, root)) {
    const mailVal = normalizeText(mailEl.textContent) || (mailEl.getAttribute('href') || '').replace(/^mailto:/i, '').split('?')[0].trim();
    if (mailVal) pushPair('Email', mailEl, mailVal);
  }

  return pairs;
}

export function resolveByLabelAnchor(
  doc: Document,
  root: Element | null,
  labelAnchor: string,
  kind: FieldDef['kind'],
  attribute?: string
): { el: Element; value: string } | null {
  const targetNorm = normalizeLabelCompare(labelAnchor);
  if (!targetNorm) return null;

  const scope = root ?? doc.body ?? doc.documentElement;
  if (!scope) return null;

  const matchesLabel = (candidate: string): boolean => normalizeLabelCompare(candidate) === targetNorm;

  for (const dt of Array.from(scope.querySelectorAll('dl dt'))) {
    if (isHiddenElement(dt) || isInsideNoise(dt, scope)) continue;
    if (!matchesLabel(dt.textContent || '')) continue;
    let next = dt.nextElementSibling;
    while (next && next.tagName.toLowerCase() !== 'dd' && next.tagName.toLowerCase() !== 'dt') {
      next = next.nextElementSibling;
    }
    if (next && next.tagName.toLowerCase() === 'dd' && !isHiddenElement(next)) {
      const value = valueFromElement(next, kind, attribute);
      if (value && !isJunkText(value)) return { el: next, value };
    }
  }

  for (const tr of Array.from(scope.querySelectorAll('table tr'))) {
    if (isHiddenElement(tr) || isInsideNoise(tr, scope)) continue;
    const cells = Array.from(tr.children).filter((c) => {
      const tag = c.tagName.toLowerCase();
      return (tag === 'th' || tag === 'td') && !isHiddenElement(c);
    });
    if (cells.length >= 2 && matchesLabel(cells[0].textContent || '')) {
      const value = valueFromElement(cells[1], kind, attribute);
      if (value && !isJunkText(value)) return { el: cells[1], value };
    }
  }

  for (const container of Array.from(scope.querySelectorAll('li, p, div')).slice(0, 350)) {
    if (isHiddenElement(container) || isInsideNoise(container, scope)) continue;
    if (container.querySelector('table, dl, ul, ol, article, section')) continue;

    const visibleChildren = Array.from(container.children).filter((c) => !isHiddenElement(c));
    if (visibleChildren.length === 2 && matchesLabel(visibleChildren[0].textContent || '')) {
      const valueEl = visibleChildren[1];
      const raw = valueFromElement(valueEl, kind, attribute);
      const value = kind === 'text' ? stripLeadingLabel(raw, labelAnchor) : raw;
      if (value && !isJunkText(value)) return { el: valueEl, value };
    }

    if (visibleChildren.length >= 1 && visibleChildren.length <= 2) {
      const first = visibleChildren[0];
      if (['strong', 'b', 'label', 'span', 'dt'].includes(first.tagName.toLowerCase()) && matchesLabel(first.textContent || '')) {
        const targetEl = visibleChildren.length === 2 ? visibleChildren[1] : container;
        const raw = valueFromElement(targetEl, kind, attribute);
        const value = kind === 'text' ? stripLeadingLabel(raw, labelAnchor) : raw;
        if (value && !isJunkText(value)) return { el: targetEl, value };
      }
    }

    if (visibleChildren.length === 0) {
      const parsed = parseInlineLabelValue(container.textContent || '');
      if (parsed && matchesLabel(parsed.label)) {
        const value = kind === 'text' ? parsed.value : valueFromElement(container, kind, attribute);
        if (value && !isJunkText(value)) return { el: container, value };
      }
    }
  }

  if (['phone', 'telephone', 'mobile', 'hotline', 'contact'].includes(targetNorm)) {
    const tel = scope.querySelector('a[href^="tel:"]');
    if (tel && !isHiddenElement(tel) && !isInsideNoise(tel, scope)) {
      const val =
        kind === 'link'
          ? valueFromElement(tel, 'link', attribute)
          : normalizeText(tel.textContent) || (tel.getAttribute('href') || '').replace(/^tel:/i, '').trim();
      if (val) return { el: tel, value: val };
    }
  }
  if (['email', 'e-mail', 'mail'].includes(targetNorm)) {
    const mail = scope.querySelector('a[href^="mailto:"]');
    if (mail && !isHiddenElement(mail) && !isInsideNoise(mail, scope)) {
      const val =
        kind === 'link'
          ? valueFromElement(mail, 'link', attribute)
          : normalizeText(mail.textContent) || (mail.getAttribute('href') || '').replace(/^mailto:/i, '').split('?')[0].trim();
      if (val) return { el: mail, value: val };
    }
  }

  return null;
}
