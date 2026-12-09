// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  captureElementDna,
  detectNextButton,
  isElementDisabled,
  normalizeHrefPattern,
  resolveElementByDna,
  resolveNextButton
} from '../core/dna';
import { buildSelectionPreview, extractRows } from '../core/extract';

describe('core/dna', () => {
  it('normalizes pagination href patterns across pages', () => {
    expect(normalizeHrefPattern('https://ratings.com.bd/hospital/page/2/')).toBe('/hospital/page/{n}/');
    expect(normalizeHrefPattern('/items?sort=asc&page=14')).toBe('/items?page={n}&sort=asc');
    expect(normalizeHrefPattern('#')).toBeUndefined();
    expect(normalizeHrefPattern('javascript:void(0)')).toBeUndefined();
  });

  it('heals Next button even when positional selector shifts to Prev on Page 2', () => {
    document.body.innerHTML = `
      <nav class="pager">
        <a class="pg-btn active" href="/hospital/page/1/">1</a>
        <a class="pg-btn" href="/hospital/page/2/">2</a>
        <a class="pg-btn" href="/hospital/page/2/">Next »</a>
      </nav>
    `;
    const page1Next = Array.from(document.querySelectorAll('a')).find((a) => a.textContent === 'Next »')!;
    const nextDna = captureElementDna(page1Next, document);
    // Simulate a brittle positional primarySelector saved from Page 1
    nextDna.primarySelector = 'nav.pager > a.pg-btn:nth-of-type(3)';
    nextDna.fallbackSelector = 'nav.pager > a.pg-btn:nth-of-type(3)';

    // Page 2 inserts Previous at index 1 and shifts Next to index 5 (index 3 is now page "1" or "Prev")
    document.body.innerHTML = `
      <nav class="pager">
        <a class="pg-btn" href="/hospital/page/1/">« Prev</a>
        <a class="pg-btn" href="/hospital/page/1/">1</a>
        <a class="pg-btn active" href="/hospital/page/2/">2</a>
        <a class="pg-btn" href="/hospital/page/3/">3</a>
        <a class="pg-btn" href="/hospital/page/3/">Next »</a>
      </nav>
    `;
    const page2Next = Array.from(document.querySelectorAll('a')).find((a) => a.textContent === 'Next »')!;
    const resolved = resolveNextButton(nextDna.primarySelector, nextDna, document, 'https://example.com/hospital/page/2/');
    expect(resolved).toBe(page2Next);
  });

  it('never clicks Prev or numeric pages when Next disappears on the last page', () => {
    document.body.innerHTML = `
      <nav class="pager">
        <a class="pg-btn" href="/page/2/">Next »</a>
      </nav>
    `;
    const page1Next = document.querySelector('a')!;
    const nextDna = captureElementDna(page1Next, document);

    // Last page: only Prev and numeric pages remain
    document.body.innerHTML = `
      <nav class="pager">
        <a class="pg-btn" href="/page/9/">« Prev</a>
        <a class="pg-btn" href="/page/9/">9</a>
        <a class="pg-btn active" href="/page/10/">10</a>
      </nav>
    `;
    const resolved = resolveNextButton(nextDna.primarySelector, nextDna, document, 'https://example.com/page/10/');
    expect(resolved).toBeNull();
  });

  it('auto-detects enabled Next button and skips disabled ones', () => {
    document.body.innerHTML = `
      <ul class="pagination">
        <li class="page-item"><a class="page-link" href="/p/1">Previous</a></li>
        <li class="page-item"><a class="page-link" href="/p/3">Next</a></li>
      </ul>
    `;
    const detected = detectNextButton(document);
    expect(detected?.element.textContent).toBe('Next');
    expect(isElementDisabled(detected!.element)).toBe(false);

    document.body.innerHTML = `
      <ul class="pagination">
        <li class="page-item"><a class="page-link" href="/p/1">Previous</a></li>
        <li class="page-item disabled"><a class="page-link" href="#">Next</a></li>
      </ul>
    `;
    expect(detectNextButton(document)).toBeNull();
  });

  it('heals repeating item container when wrapper ID changes across pages', () => {
    document.body.innerHTML = `
      <main>
        <div id="results-page-1" class="listing-grid">
          <article class="hospital-card"><h3>Hospital A</h3><p class="city">Dhaka</p></article>
          <article class="hospital-card"><h3>Hospital B</h3><p class="city">Khulna</p></article>
        </div>
      </main>
    `;
    const clicked = document.querySelector('.hospital-card')!;
    const preview = buildSelectionPreview(clicked, 10);
    expect(preview.itemDna).toBeDefined();

    // Simulate Page 2 where container ID changed to results-page-2
    document.body.innerHTML = `
      <main>
        <div id="results-page-2" class="listing-grid">
          <article class="hospital-card"><h3>Hospital C</h3><p class="city">Sylhet</p></article>
          <article class="hospital-card"><h3>Hospital D</h3><p class="city">Rajshahi</p></article>
        </div>
      </main>
    `;
    const extracted = extractRows(document, preview.itemSelector, preview.fields, preview.itemDna);
    expect(extracted.itemCount).toBe(2);
    const values = extracted.rows.flatMap((r) => Object.values(r));
    expect(values).toContain('Hospital C');
    expect(values).toContain('Rajshahi');
  });

  it('heals field extraction inside cards when an optional sibling shifts element index', () => {
    document.body.innerHTML = `
      <div class="list">
        <div class="row-card">
          <h3>Item 1</h3>
          <div class="meta"><span class="badge">Top</span><span class="phone">+8801711111111</span></div>
        </div>
        <div class="row-card">
          <h3>Item 2</h3>
          <div class="meta"><span class="phone">+8801822222222</span></div>
        </div>
      </div>
    `;
    const firstPhone = document.querySelectorAll('.phone')[0];
    const card1 = document.querySelectorAll('.row-card')[0];
    const phoneDna = captureElementDna(firstPhone, card1);
    // Simulate brittle nth-of-type selector that fails on card 2
    phoneDna.primarySelector = 'div.meta > span:nth-of-type(2)';
    phoneDna.fallbackSelector = 'div.meta > span:nth-of-type(2)';

    const card2 = document.querySelectorAll('.row-card')[1];
    const healed = resolveElementByDna(phoneDna, card2, { kind: 'field', minConfidence: 0.45 });
    expect(healed?.element.textContent).toBe('+8801822222222');
  });
});
