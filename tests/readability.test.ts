// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { compactPageTextForAi, extractReadabilityArticle } from '../core/readability-helper';

describe('core/readability-helper', () => {
  it('extracts clean article content without mutating the source document', () => {
    document.body.innerHTML = `
      <header><nav><a href="/">Home</a><a href="/pricing">Pricing</a></nav></header>
      <main>
        <article>
          <h1>OpenScrape Architecture Guide</h1>
          <p class="byline">By Jane Doe</p>
          <p>Modern websites use multiple rendering strategies including server HTML, client hydration payloads, and shadow DOM components. Understanding each layer ensures dependable extraction.</p>
          <p>By cloning the document prior to parsing with Mozilla Readability, the extension keeps every live DOM node intact while stripping clutter from fallback text.</p>
        </article>
      </main>
      <script>window.__noise = true;</script>
    `;

    const beforeNodes = document.querySelectorAll('nav a').length;
    const article = extractReadabilityArticle(document);
    expect(article).not.toBeNull();
    expect(article!.textContent).toContain('Mozilla Readability');
    expect(document.querySelectorAll('nav a').length).toBe(beforeNodes);

    const compact = compactPageTextForAi(document, 200);
    expect(compact.length).toBeLessThanOrEqual(200);
    expect(compact).toContain('OpenScrape Architecture Guide');
  });

  it('falls back cleanly to stripped body text for short non-article fragments', () => {
    document.body.innerHTML = `
      <div>
        <span>SKU: AB-100</span>
        <span>Price: $49</span>
        <script>ignoredCode()</script>
      </div>
    `;
    const compact = compactPageTextForAi(document, 500);
    expect(compact).toContain('SKU: AB-100');
    expect(compact).not.toContain('ignoredCode');
  });
});
