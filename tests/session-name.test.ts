import { describe, expect, it } from 'vitest';
import { generateSmartSessionName } from '../core/session-name';

describe('core/session-name', () => {
  it('combines hostname and cleaned page title while removing duplicate brand suffixes', () => {
    expect(
      generateSmartSessionName({
        url: 'https://books.toscrape.com/catalogue/category/books/travel_2/index.html',
        pageTitle: 'Travel | Books to Scrape - Sandbox'
      })
    ).toBe('books.toscrape.com — Travel');

    expect(
      generateSmartSessionName({
        url: 'https://www.amazon.com/s?k=keyboards',
        pageTitle: 'Wireless Keyboards | Amazon'
      })
    ).toBe('amazon.com — Wireless Keyboards');
  });

  it('falls back to readable path slug when title is missing or generic', () => {
    expect(
      generateSmartSessionName({
        url: 'https://shop.example.com/collections/running-shoes/2',
        pageTitle: 'Home'
      })
    ).toBe('shop.example.com — Running Shoes');

    expect(
      generateSmartSessionName({
        url: 'https://directory.acme.org/members/software-engineers',
        pageTitle: ''
      })
    ).toBe('directory.acme.org — Software Engineers');
  });

  it('strips notification counts and page suffixes, and appends table index or Details suffix when relevant', () => {
    expect(
      generateSmartSessionName({
        url: 'https://news.ycombinator.com/news?p=2',
        pageTitle: '(4) Hacker News (Page 2)',
        scrapeMode: 'details',
        candidateIndex: 1
      })
    ).toBe('news.ycombinator.com — Hacker News #2 (Details)');
  });

  it('handles missing URL/title gracefully with a dated fallback', () => {
    const fixedDate = new Date('2026-12-11T10:00:00Z');
    expect(generateSmartSessionName({ now: fixedDate })).toBe('OpenScrape 2026-12-11');
  });
});
