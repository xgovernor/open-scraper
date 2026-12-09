export function cssEscape(value: string): string {
  const esc = (globalThis as unknown as { CSS?: { escape?: (v: string) => string } }).CSS?.escape;
  if (esc) return esc(value);
  return value.replace(/[^a-zA-Z0-9_-]/g, (m) => `\\${m}`);
}

function classSelector(el: Element): string {
  const classes = Array.from(el.classList)
    .filter((c) => c && !c.startsWith('openscrape-'))
    .slice(0, 2);
  return classes.length ? '.' + classes.map(cssEscape).join('.') : '';
}

export function selectorForElement(el: Element): string {
  if (el.id) return `#${cssEscape(el.id)}`;
  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur && cur.nodeType === 1 && cur.tagName.toLowerCase() !== 'html') {
    const tag = cur.tagName.toLowerCase();
    if (tag === 'body') {
      parts.unshift('body');
      break;
    }
    let part = tag + classSelector(cur);
    const parentEl: Element | null = cur.parentElement;
    if (parentEl) {
      const siblings = Array.from(parentEl.children).filter((c: Element) => {
        if (c.tagName !== cur!.tagName) return false;
        const a = classSelector(cur!);
        const b = classSelector(c);
        return a ? a === b : b === '';
      });
      if (siblings.length > 1) {
        const index = siblings.indexOf(cur) + 1;
        part += `:nth-of-type(${index})`;
      }
    }
    parts.unshift(part);
    if (cur.id) break;
    cur = parentEl;
    if (parts.length >= 4) break;
  }
  return parts.join(' > ');
}

export function findRepeatingItems(target: Element): { selector: string; items: Element[] } {
  let current: Element | null = target;
  while (current && current.parentElement) {
    const parent: Element = current.parentElement;
    const tag = current.tagName.toLowerCase();
    const cls = classSelector(current);
    const selector = cls ? `${tag}${cls}` : tag;
    const items = Array.from(parent.querySelectorAll(`:scope > ${selector}`));
    if (items.length >= 2) {
      // build a selector from body/root down to parent then child
      const parentSelector = selectorForElement(parent);
      const full = parentSelector ? `${parentSelector} > ${selector}` : selector;
      return { selector: full, items };
    }
    current = parent;
  }
  const fallback = selectorForElement(target);
  return { selector: fallback, items: [target] };
}
