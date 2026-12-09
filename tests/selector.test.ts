// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { findNextElement, isElementDisabled, selectorForElement, selectorForNextButton } from '../core/selector';

describe('selectorForElement', () => {
  it('computes accurate :nth-of-type across siblings with mixed classes', () => {
    document.body.innerHTML = `
      <ul class="pagination">
        <li class="page-item active"><a class="page-link" href="/1">1</a></li>
        <li class="page-item"><a class="page-link" href="/2">2</a></li>
        <li class="page-item"><a class="page-link" href="/3">3</a></li>
      </ul>
    `;
    const thirdLink = document.querySelectorAll('li.page-item > a')[2];
    const sel = selectorForElement(thirdLink);
    expect(document.querySelector(sel)).toBe(thirdLink);
  });
});

describe('selectorForNextButton & findNextElement', () => {
  it('stays valid from Page 1 (no Prev) to Page 2 (with Prev) and stops when disabled', () => {
    // Page 1: no Previous button
    document.body.innerHTML = `
      <nav aria-label="Pagination">
        <ul class="pagination">
          <li class="page-item active"><span class="page-link">1</span></li>
          <li class="page-item"><a class="page-link" href="/page/2">2</a></li>
          <li class="page-item"><a class="page-link" href="/page/3">3</a></li>
          <li class="page-item"><a class="page-link" href="/page/2">Next »</a></li>
        </ul>
      </nav>
    `;
    const page1Next = Array.from(document.querySelectorAll('a')).find((a) => a.textContent === 'Next »')!;
    const nextSelector = selectorForNextButton(page1Next, document);
    expect(findNextElement(document, nextSelector)).toBe(page1Next);

    // Page 2: Previous button shifts all li indices
    document.body.innerHTML = `
      <nav aria-label="Pagination">
        <ul class="pagination">
          <li class="page-item"><a class="page-link" href="/page/1">« Prev</a></li>
          <li class="page-item"><a class="page-link" href="/page/1">1</a></li>
          <li class="page-item active"><span class="page-link">2</span></li>
          <li class="page-item"><a class="page-link" href="/page/3">3</a></li>
          <li class="page-item"><a class="page-link" href="/page/3">Next »</a></li>
        </ul>
      </nav>
    `;
    const page2Next = Array.from(document.querySelectorAll('a')).find((a) => a.textContent === 'Next »')!;
    const foundOnPage2 = findNextElement(document, nextSelector);
    expect(foundOnPage2).toBe(page2Next);
    expect(isElementDisabled(foundOnPage2!)).toBe(false);

    // Last page: Next wrapped in .disabled <li>
    document.body.innerHTML = `
      <nav aria-label="Pagination">
        <ul class="pagination">
          <li class="page-item"><a class="page-link" href="/page/2">« Prev</a></li>
          <li class="page-item active"><span class="page-link">3</span></li>
          <li class="page-item disabled"><a class="page-link" href="#">Next »</a></li>
        </ul>
      </nav>
    `;
    const foundOnLast = findNextElement(document, nextSelector);
    expect(foundOnLast).not.toBeNull();
    expect(isElementDisabled(foundOnLast!)).toBe(true);
  });

  it('prefers semantic rel="next" when available', () => {
    document.body.innerHTML = `
      <div class="pager">
        <a rel="prev" href="/1">Prev</a>
        <a rel="next" href="/3">Next</a>
      </div>
    `;
    const nextEl = document.querySelector('a[rel="next"]')!;
    const sel = selectorForNextButton(nextEl, document);
    expect(sel).toBe('a[rel="next"]');
    expect(findNextElement(document, sel)).toBe(nextEl);
  });
});
