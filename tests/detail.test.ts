// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  extractArticleBody,
  extractDetailRecord,
  mergeDetailFieldSamples,
  suggestDetailFields
} from '../core/detail';
import type { FieldDef } from '../shared/types';

function parse(html: string): Document {
  return new DOMParser().parseFromString(`<!doctype html><html><head></head><body>${html}</body></html>`, 'text/html');
}

function valueOf(row: Record<string, string>, fields: FieldDef[], name: string): string {
  const field = fields.find((candidate) => candidate.name === name);
  return field ? String(row[field.id] ?? '') : '';
}

function paragraphCount(text: string): number {
  return text.split('\n').filter((line) => line.trim().length > 0).length;
}

const jsonLdPage = (articleBody: string, extra: Record<string, unknown> = {}) => `
  <nav class="site-nav"><a href="/">Home</a><a href="/news">News</a></nav>
  <main>
    <article>
      <h1 class="headline">Title from JSON-LD</h1>
      <div class="story-content"><p>Rendered teaser.</p></div>
      <div class="print-tags"><div><a href="/section">City</a></div></div>
      <aside class="related"><a href="/other">Other story</a></aside>
    </article>
  </main>
  <script type="application/ld+json">
    ${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'NewsArticle',
      headline: 'Escaped body article',
      description: 'A short summary.',
      author: { '@type': 'Person', name: 'Reporter' },
      datePublished: '2026-12-09T22:12:49+06:00',
      image: 'https://example.test/photo.jpg',
      url: 'https://example.test/news/1',
      articleBody,
      ...extra
    })}
  </script>
`;

describe('detail extraction', () => {
  it('decodes JSON-LD articleBody HTML into newline separated paragraphs', () => {
    const body =
      '&lt;p&gt;First paragraph of the story.&lt;/p&gt;' +
      '&lt;p&gt;Second paragraph with &lt;b&gt;markup&lt;/b&gt; inside.&lt;/p&gt;' +
      '&lt;p&gt;Third paragraph.&lt;/p&gt;';
    const doc = parse(jsonLdPage(body));
    const fields = suggestDetailFields(doc, 24);
    const row = extractDetailRecord(doc, fields);
    const articleBody = valueOf(row, fields, 'Article Body');

    expect(paragraphCount(articleBody)).toBe(3);
    expect(articleBody).toContain('First paragraph of the story.');
    expect(articleBody).toContain('Second paragraph with markup inside.');
    expect(articleBody).not.toContain('<p>');
    expect(articleBody).not.toContain('&lt;');
  });

  it('extracts a body that uses nested div/span blocks and <br> instead of <p>', () => {
    const html = `
      <header class="masthead"><a href="/">Home</a></header>
      <div class="container">
        <div class="col">
          <div id="toPrint" class="dtl">
            <h1>No paragraph article</h1>
            <div class="meta"><span class="author">Reporter</span><time datetime="2026-12-09T18:46:33+06:00">Today</time></div>
            <div id="f">
              <div><span>First block of the article body text, long enough to count.</span></div>
              <div><span>Second block continues the article body after a break.</span></div>
              <div><span>Third block finishes the article body text here.</span></div>
            </div>
          </div>
          <aside class="related"><a href="/other">Related one</a><a href="/two">Related two</a></aside>
        </div>
      </div>
    `;
    const doc = parse(html);
    const articleBody = extractArticleBody(doc);
    expect(paragraphCount(articleBody)).toBeGreaterThanOrEqual(3);
    expect(articleBody).toContain('First block');
    expect(articleBody).toContain('Third block');
    expect(articleBody).not.toContain('Related one');
    expect(articleBody).not.toContain('Home');
  });

  it('merges sampled pages into unique, stable columns that stay non-empty across pages', () => {
    const page = (id: string, section: string) => `
      <nav><a href="/">Home</a></nav>
      <article>
        <h1 class="headline">Story ${id}</h1>
        <div class="byline"><span class="author-name">Reporter ${id}</span></div>
        <div class="story-body">
          <p>Paragraph one for story ${id}, enough text to be content.</p>
          <p>Paragraph two for story ${id}, also enough text to be content.</p>
        </div>
        <div class="print-tags"><div><a href="/${section}">${section}</a></div></div>
        <aside class="related"><a href="/other-${id}">Related</a></aside>
      </article>
    `;

    const docs = [parse(page('one', 'city')), parse(page('two', 'sport'))];
    const samples = docs.map((doc) => {
      const fields = suggestDetailFields(doc, 24);
      const row = extractDetailRecord(doc, fields);
      return fields.filter((field) => String(row[field.id] ?? '').trim().length > 0);
    });

    const merged = mergeDetailFieldSamples(samples, 24);
    const ids = merged.map((field) => field.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => id.startsWith('detail_'))).toBe(true);
    expect(merged.some((field) => field.name === 'Article Body')).toBe(true);
    expect(merged.some((field) => field.name === 'Title')).toBe(true);

    for (const doc of docs) {
      const row = extractDetailRecord(doc, merged);
      const empties = merged.filter((field) => !String(row[field.id] ?? '').trim());
      expect(empties.map((field) => field.name)).toEqual([]);
    }
  });

  it('falls back to the next selector when the primary selector misses a page', () => {
    const doc = parse(`
      <article>
        <div class="layout-b"><span class="writer-name">Fallback Author</span></div>
        <p>Body text long enough for extraction to consider this an article.</p>
        <p>Another paragraph to make the body mass realistic.</p>
      </article>
    `);
    const fields: FieldDef[] = [
      {
        id: 'author',
        name: 'Author',
        kind: 'text',
        selector: '.missing-author',
        fallbacks: ['.writer-name']
      }
    ];
    const row = extractDetailRecord(doc, fields);
    expect(row.author).toBe('Fallback Author');
  });

  it('tries alternate JSON-LD paths when a template omits the primary field', () => {
    const doc = parse(jsonLdPage('&lt;p&gt;Body fallback paragraph one.&lt;/p&gt;&lt;p&gt;Body fallback paragraph two.&lt;/p&gt;', {
      headline: undefined,
      name: 'Name-based headline'
    }));
    const fields: FieldDef[] = [
      {
        id: 'title',
        name: 'Title',
        kind: 'text',
        selector: 'jsonld:headline',
        source: 'jsonld',
        path: 'headline',
        fallbacks: ['jsonld:name']
      }
    ];
    const row = extractDetailRecord(doc, fields);
    expect(row.title).toBe('Name-based headline');
  });

  it('honours a manually edited CSS selector on a JSON-LD backed column', () => {
    const doc = parse(jsonLdPage('&lt;p&gt;Body paragraph one here.&lt;/p&gt;&lt;p&gt;Body paragraph two here.&lt;/p&gt;'));
    const fields: FieldDef[] = [
      {
        id: 'detail_title',
        name: 'Title',
        kind: 'text',
        selector: 'h1.headline',
        source: 'jsonld',
        path: 'headline'
      }
    ];
    const row = extractDetailRecord(doc, fields);
    expect(row.detail_title).toBe('Title from JSON-LD');
  });

  it('gives every suggested column a unique id and name', () => {
    const doc = parse(jsonLdPage('&lt;p&gt;Body paragraph one here.&lt;/p&gt;&lt;p&gt;Body paragraph two here.&lt;/p&gt;'));
    const fields = suggestDetailFields(doc, 24);
    const ids = fields.map((field) => field.id);
    const names = fields.map((field) => field.name.toLowerCase());
    expect(ids.every(Boolean)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(names).size).toBe(names.length);
  });

  it('does not extract a selector match from outside the content root', () => {
    const p = 'Real body paragraph with enough text to be the article body content for extraction. ';
    const doc = parse(`
      <div>
        <article class="post">
          <h1>Real title</h1>
          <p>${p}${p}</p>
          <p>${p}${p}</p>
          <p>${p}${p}</p>
        </article>
        <div class="other-box"><span class="reporter">Wrong Outside Reporter</span></div>
      </div>
    `);
    const fields: FieldDef[] = [{ id: 'reporter', name: 'Reporter', kind: 'text', selector: '.reporter' }];
    const row = extractDetailRecord(doc, fields);
    expect(row.reporter).toBe('');
  });
});
