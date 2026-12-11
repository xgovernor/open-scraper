// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { autoInspectPage, extractRows } from '../core/extract';
import {
  buildShadowAwareSelector,
  collectSearchRoots,
  querySelectorShadow,
  querySelectorShadowAll
} from '../core/shadow';

describe('core/shadow', () => {
  it('discovers and extracts repeating cards inside open Shadow DOM with >>> chain', () => {
    document.body.innerHTML = `<main><product-catalog id="catalog-host"></product-catalog></main>`;
    const host = document.getElementById('catalog-host')!;
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <div class="shadow-grid">
        <article class="shadow-card">
          <h3 class="title">Shadow Sensor Alpha</h3>
          <span class="price">$99.00</span>
          <a href="/sensor/alpha">View</a>
        </article>
        <article class="shadow-card">
          <h3 class="title">Shadow Sensor Beta</h3>
          <span class="price">$129.00</span>
          <a href="/sensor/beta">View</a>
        </article>
        <article class="shadow-card">
          <h3 class="title">Shadow Sensor Gamma</h3>
          <span class="price">$159.00</span>
          <a href="/sensor/gamma">View</a>
        </article>
      </div>
    `;

    const candidates = autoInspectPage(document, 10, 5);
    expect(candidates.length).toBeGreaterThan(0);
    const shadowCandidate = candidates.find((c) => c.itemSelector.includes('>>>'));
    expect(shadowCandidate).toBeDefined();
    expect(shadowCandidate!.itemCount).toBe(3);

    const extracted = extractRows(document, shadowCandidate!.itemSelector, shadowCandidate!.fields);
    expect(extracted.rows).toHaveLength(3);
    const values = extracted.rows.flatMap((r) => Object.values(r));
    expect(values).toContain('Shadow Sensor Alpha');
    expect(values).toContain('$129.00');
    expect(values).toContain('/sensor/gamma');
  });

  it('builds >>> selector chain across nested open shadow roots and resolves via querySelectorShadowAll', () => {
    document.body.innerHTML = `<section><outer-shell id="outer"></outer-shell></section>`;
    const outerHost = document.getElementById('outer')!;
    const outerShadow = outerHost.attachShadow({ mode: 'open' });
    outerShadow.innerHTML = `<inner-widget class="widget"></inner-widget>`;
    const innerHost = outerShadow.querySelector('inner-widget')!;
    const innerShadow = innerHost.attachShadow({ mode: 'open' });
    innerShadow.innerHTML = `<button class="reveal-btn">Show specs</button>`;

    const btn = innerShadow.querySelector('.reveal-btn')!;
    const chain = buildShadowAwareSelector(btn, document);
    expect(chain.split('>>>').length).toBe(3);

    const matched = querySelectorShadow(document, chain);
    expect(matched).toBe(btn);
  });

  it('traverses closed Shadow DOM via chrome.dom.openOrClosedShadowRoot fallback', () => {
    document.body.innerHTML = `<closed-host id="closed-root"></closed-host>`;
    const host = document.getElementById('closed-root')!;
    const closedShadow = host.attachShadow({ mode: 'closed' });
    closedShadow.innerHTML = `<div class="secret-item">Hidden Spec 42</div>`;

    const chromeGlobal = globalThis as unknown as {
      chrome?: { dom?: { openOrClosedShadowRoot?: (node: HTMLElement) => ShadowRoot | null } };
    };
    const prevChrome = chromeGlobal.chrome;
    chromeGlobal.chrome = {
      ...prevChrome,
      dom: {
        openOrClosedShadowRoot: (node: HTMLElement) => (node === host ? closedShadow : null)
      }
    };

    try {
      const roots = collectSearchRoots(document);
      expect(roots.some((r) => r.kind === 'shadow')).toBe(true);
      const matches = querySelectorShadowAll(document, '.secret-item');
      expect(matches).toHaveLength(1);
      expect(matches[0].textContent).toBe('Hidden Spec 42');
    } finally {
      if (prevChrome) {
        chromeGlobal.chrome = prevChrome;
      } else {
        delete chromeGlobal.chrome;
      }
    }
  });
});
