// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  buildDetailFieldFromElement,
  extractArticleBody,
  extractDetailRecord,
  mergeDetailFieldSamples,
  mergeDetailSamplesWithPreview,
  suggestDetailFields,
  type DetailSamplePage
} from '../core/detail';
import { mergeDetailPreviewIntoRows } from '../entrypoints/dashboard/engine/types';
import type { FieldDef, ScrapedRow } from '../shared/types';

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

  it('extracts <meta> and <link rel="canonical"> from <head> even when content root is scoped', () => {
    const p = 'Detailed article content paragraph long enough to trigger a scoped article content root. ';
    const doc = new DOMParser().parseFromString(
      `<!doctype html><html><head>
        <meta property="og:title" content="OG Headline Value" />
        <meta name="description" content="OG Summary Description" />
        <link rel="canonical" href="https://example.test/canonical-story" />
      </head><body>
        <article class="post">
          <h1>Visible Story Heading</h1>
          <p>${p}${p}</p>
          <p>${p}${p}</p>
          <p>${p}${p}</p>
        </article>
      </body></html>`,
      'text/html'
    );

    // Direct head-tag extraction must work despite scoped <article> root
    const metaFields: FieldDef[] = [
      { id: 'og_title', name: 'Title', kind: 'attribute', selector: 'meta[property="og:title"]', attribute: 'content', source: 'meta' },
      { id: 'meta_desc', name: 'Summary', kind: 'attribute', selector: 'meta[name="description"]', attribute: 'content', source: 'meta' },
      { id: 'canon_url', name: 'URL', kind: 'link', selector: 'link[rel="canonical"]', attribute: 'href', source: 'meta' }
    ];
    const directRow = extractDetailRecord(doc, metaFields);
    expect(directRow.og_title).toBe('OG Headline Value');
    expect(directRow.meta_desc).toBe('OG Summary Description');
    expect(directRow.canon_url).toBe('https://example.test/canonical-story');

    // Auto-suggest must NOT let <meta> clobber the visible DOM <h1> title selector
    const suggested = suggestDetailFields(doc, 24);
    const titleField = suggested.find((f) => f.name === 'Title');
    expect(titleField).toBeDefined();
    expect(titleField?.selector.startsWith('meta[')).toBe(false);
    const row = extractDetailRecord(doc, suggested);
    expect(valueOf(row, suggested, 'Title')).toBe('Visible Story Heading');
    expect(valueOf(row, suggested, 'Summary')).toBe('OG Summary Description');
    expect(valueOf(row, suggested, 'URL')).toBe('https://example.test/canonical-story');
  });

  it('resolves document-anchored selectors like "article h1.headline" inside a scoped content root', () => {
    const p = 'Long article body paragraph so article becomes the scoped content root cleanly. ';
    const doc = parse(`
      <main>
        <article>
          <h1 class="headline">Anchored Title</h1>
          <div class="meta-bar"><span class="byline-author">Jane Doe</span></div>
          <p>${p}${p}</p>
          <p>${p}${p}</p>
        </article>
      </main>
    `);
    const fields: FieldDef[] = [
      { id: 'f1', name: 'Title', kind: 'text', selector: 'article h1.headline' },
      { id: 'f2', name: 'Author', kind: 'text', selector: 'main .byline-author' }
    ];
    const row = extractDetailRecord(doc, fields);
    expect(row.f1).toBe('Anchored Title');
    expect(row.f2).toBe('Jane Doe');
  });

  it('extracts structured directory / hospital detail pages (<dl>, spec <table>, Label: Value, tel/mailto, Tailwind rows)', () => {
    const page1 = parse(`
      <header class="site-header"><a href="/">Directory</a></header>
      <main class="p-6 max-w-4xl mx-auto">
        <h1 class="text-2xl font-bold">Dhaka Medical College Hospital</h1>
        <dl class="grid gap-2">
          <dt>Division</dt><dd>Dhaka</dd>
          <dt>Beds</dt><dd>2600</dd>
        </dl>
        <table class="specs">
          <tr><th>Hospital Type</th><td>Government Tertiary</td></tr>
          <tr><td>Emergency</td><td>24/7 Open</td></tr>
        </table>
        <ul class="contact-list">
          <li><strong>Address:</strong> Secretariat Road, Dhaka 1000</li>
          <li>Website: <a href="https://dmch.gov.bd">Visit Website</a></li>
        </ul>
        <div class="flex justify-between">
          <span class="text-gray-500">Hotline</span>
          <span class="font-medium">16263</span>
        </div>
        <a href="tel:+880255165088">+880-2-55165088</a>
        <a href="mailto:info@dmch.gov.bd">info@dmch.gov.bd</a>
      </main>
    `);

    const fields = suggestDetailFields(page1, 24);
    const row1 = extractDetailRecord(page1, fields);

    expect(valueOf(row1, fields, 'Title')).toBe('Dhaka Medical College Hospital');
    expect(valueOf(row1, fields, 'Division')).toBe('Dhaka');
    expect(valueOf(row1, fields, 'Beds')).toBe('2600');
    expect(valueOf(row1, fields, 'Hospital Type')).toBe('Government Tertiary');
    expect(valueOf(row1, fields, 'Emergency')).toBe('24/7 Open');
    expect(valueOf(row1, fields, 'Address')).toBe('Secretariat Road, Dhaka 1000');
    expect(valueOf(row1, fields, 'Hotline')).toBe('16263');
    expect(valueOf(row1, fields, 'Phone')).toBe('+880-2-55165088');
    expect(valueOf(row1, fields, 'Email')).toBe('info@dmch.gov.bd');

    // Page 2 has REORDERED rows, missing optional row (Emergency), and different wrapper classes!
    const page2 = parse(`
      <main class="p-4 container-alt">
        <h1 class="text-3xl font-semibold">Chittagong Medical College Hospital</h1>
        <dl>
          <dt>Beds</dt><dd>1313</dd>
          <dt>Division</dt><dd>Chattogram</dd>
        </dl>
        <table>
          <tr><th>Hospital Type</th><td>Government Medical College</td></tr>
        </table>
        <div class="card-row"><span>Hotline</span><strong>16264</strong></div>
        <p><strong>Address:</strong> K.B. Fazlul Kader Road, Chattogram</p>
        <a href="tel:+88031619400">+880-31-619400</a>
      </main>
    `);

    const row2 = extractDetailRecord(page2, fields);
    expect(valueOf(row2, fields, 'Title')).toBe('Chittagong Medical College Hospital');
    expect(valueOf(row2, fields, 'Division')).toBe('Chattogram');
    expect(valueOf(row2, fields, 'Beds')).toBe('1313');
    expect(valueOf(row2, fields, 'Hospital Type')).toBe('Government Medical College');
    expect(valueOf(row2, fields, 'Address')).toBe('K.B. Fazlul Kader Road, Chattogram');
    expect(valueOf(row2, fields, 'Hotline')).toBe('16264');
    expect(valueOf(row2, fields, 'Phone')).toBe('+880-31-619400');
    expect(valueOf(row2, fields, 'Emergency')).toBe('');
  });

  it('extracts e-commerce Microdata and JSON-LD product details accurately', () => {
    const doc = parse(`
      <main itemscope itemtype="https://schema.org/Product">
        <h1 itemprop="name">Noise Cancelling Headphones</h1>
        <span itemprop="brand">SoundLab</span>
        <span itemprop="sku">SL-900-BLK</span>
        <span itemprop="price" content="249.99">$249.99</span>
        <div class="specs">
          <div class="spec-row"><span class="k">Battery Life</span><span class="v">40 hours</span></div>
        </div>
      </main>
    `);
    const fields = suggestDetailFields(doc, 24);
    const row = extractDetailRecord(doc, fields);

    expect(valueOf(row, fields, 'Name') || valueOf(row, fields, 'Title')).toBe('Noise Cancelling Headphones');
    expect(valueOf(row, fields, 'Brand')).toBe('SoundLab');
    expect(valueOf(row, fields, 'SKU')).toBe('SL-900-BLK');
    expect(valueOf(row, fields, 'Price')).toBe('$249.99');
    expect(valueOf(row, fields, 'Battery Life')).toBe('40 hours');
  });

  it('self-heals shifted detail elements via Detail Element DNA when CSS selectors break', () => {
    const doc1 = parse(`
      <main>
        <section class="profile-card">
          <div class="badge-wrap" data-role="license-box">
            <span class="old-cls-a1b2">REG-2026-001</span>
          </div>
        </section>
      </main>
    `);
    const target1 = doc1.querySelector('.old-cls-a1b2')!;
    const { field } = buildDetailFieldFromElement(target1, doc1);
    // Simulate a brittle selector that misses on Page 2
    const brittleField: FieldDef = {
      ...field,
      selector: '.nonexistent-selector-page2',
      fallbacks: [],
      labelAnchor: undefined
    };

    // Page 2 changes class name and text completely, keeping structural context & data attribute
    const doc2 = parse(`
      <main>
        <section class="profile-card">
          <div class="badge-wrap" data-role="license-box">
            <span class="new-cls-z9y8">REG-2026-999</span>
          </div>
        </section>
      </main>
    `);
    const row2 = extractDetailRecord(doc2, [brittleField]);
    expect(row2[brittleField.id]).toBe('REG-2026-999');
  });

  it('retains optional detail fields present on at least 40% of sampled pages and drops one-off noise', () => {
    const mk = (id: string, name: string): FieldDef => ({
      id,
      name,
      kind: 'text',
      selector: `.${id}`,
      sampleValue: `Sample ${name}`
    });
    const samples: FieldDef[][] = [
      [mk('title', 'Title'), mk('phone', 'Phone'), mk('fax', 'Fax'), mk('promo', 'Promo Banner')],
      [mk('title', 'Title'), mk('phone', 'Phone'), mk('fax', 'Fax')],
      [mk('title', 'Title'), mk('phone', 'Phone')],
      [mk('title', 'Title'), mk('phone', 'Phone')],
      [mk('title', 'Title'), mk('phone', 'Phone')]
    ];
    // 5 pages -> 40% = 2 pages required
    const merged = mergeDetailFieldSamples(samples, 24);
    const names = merged.map((f) => f.name);
    expect(names).toContain('Title'); // 5/5 (100%)
    expect(names).toContain('Phone'); // 5/5 (100%)
    expect(names).toContain('Fax'); // 2/5 (40%) -> KEPT!
    expect(names).not.toContain('Promo Banner'); // 1/5 (20%) -> DROPPED!
  });

  it('builds a resilient label-anchored FieldDef with DNA and sampleValue from a visually picked element', () => {
    const doc = parse(`
      <main>
        <h1>Apollo Hospital</h1>
        <dl>
          <dt>Emergency Phone:</dt>
          <dd class="css-x8k2">+880-1713-000111</dd>
        </dl>
      </main>
    `);
    const dd = doc.querySelector('dd')!;
    const { field, sampleValue } = buildDetailFieldFromElement(dd, doc);

    expect(field.name).toBe('Emergency Phone');
    expect(field.labelAnchor).toBe('Emergency Phone');
    expect(field.source).toBe('label-value');
    expect(field.dna?.labelAnchor).toBe('Emergency Phone');
    expect(sampleValue).toBe('+880-1713-000111');

    // Verify the picked field extracts cleanly from another page with different class and row order
    const doc2 = parse(`
      <main>
        <h1>Square Hospital</h1>
        <dl>
          <dt>City:</dt><dd>Dhaka</dd>
          <dt>Emergency Phone</dt><dd class="css-m3p9">+880-1713-999222</dd>
        </dl>
      </main>
    `);
    const row = extractDetailRecord(doc2, [field]);
    expect(row[field.id]).toBe('+880-1713-999222');
  });

  it('remaps extracted values from the 5-page discovery scan to canonical merged column IDs and populates matching datatable rows', () => {
    const mk = (id: string, name: string): FieldDef => ({
      id,
      name,
      kind: 'text',
      selector: `.${id}`
    });

    const pages: DetailSamplePage[] = [
      {
        url: 'https://example.com/item/1',
        fields: [mk('raw_t1', 'Title'), mk('raw_p1', 'Price'), mk('raw_f1', 'Fax'), mk('raw_noise', 'Promo')],
        row: { raw_t1: 'Widget One', raw_p1: '$10', raw_f1: '111-0001', raw_noise: 'Sale!' }
      },
      {
        url: 'https://example.com/item/2',
        fields: [mk('raw_t2', 'Title'), mk('raw_p2', 'Price'), mk('raw_f2', 'Fax')],
        row: { raw_t2: 'Widget Two', raw_p2: '$20', raw_f2: '111-0002' }
      },
      {
        url: 'https://example.com/item/3',
        fields: [mk('raw_t3', 'Title'), mk('raw_p3', 'Price')],
        row: { raw_t3: 'Widget Three', raw_p3: '$30' }
      },
      {
        url: 'https://example.com/item/4',
        fields: [mk('raw_t4', 'Title'), mk('raw_p4', 'Price')],
        row: { raw_t4: 'Widget Four', raw_p4: '$40' }
      },
      {
        url: 'https://example.com/item/5',
        fields: [mk('raw_t5', 'Title'), mk('raw_p5', 'Price')],
        row: { raw_t5: 'Widget Five', raw_p5: '$50' }
      }
    ];

    const { fields, previewByUrl } = mergeDetailSamplesWithPreview(pages, 24);
    const titleCol = fields.find((f) => f.name === 'Title')!;
    const priceCol = fields.find((f) => f.name === 'Price')!;
    const faxCol = fields.find((f) => f.name === 'Fax')!;
    expect(titleCol).toBeTruthy();
    expect(priceCol).toBeTruthy();
    expect(faxCol).toBeTruthy();
    expect(fields.find((f) => f.name === 'Promo')).toBeUndefined();

    // All 5 scanned pages have remapped preview values keyed by canonical merged column IDs
    expect(previewByUrl['https://example.com/item/1']).toEqual({
      [titleCol.id]: 'Widget One',
      [priceCol.id]: '$10',
      [faxCol.id]: '111-0001'
    });
    expect(previewByUrl['https://example.com/item/5']).toEqual({
      [titleCol.id]: 'Widget Five',
      [priceCol.id]: '$50'
    });

    // Overlay onto datatable preview rows (including relative URLs, an unscanned 6th row, and an already-populated row)
    const listRows: ScrapedRow[] = [
      { list_title: 'Item 1', list_url: '/item/1' },
      { list_title: 'Item 2', list_url: '/item/2', [priceCol.id]: '$20-saved' },
      { list_title: 'Item 6', list_url: '/item/6' }
    ];

    const mergedRows = mergeDetailPreviewIntoRows(
      listRows,
      previewByUrl,
      fields,
      'list_url',
      'https://example.com/catalog'
    );

    expect(mergedRows[0][titleCol.id]).toBe('Widget One');
    expect(mergedRows[0][priceCol.id]).toBe('$10');
    expect(mergedRows[0][faxCol.id]).toBe('111-0001');
    // Preserves already-scraped values while filling empty detail columns
    expect(mergedRows[1][titleCol.id]).toBe('Widget Two');
    expect(mergedRows[1][priceCol.id]).toBe('$20-saved');
    expect(mergedRows[1][faxCol.id]).toBe('111-0002');
    // Leaves unscanned rows untouched
    expect(mergedRows[2]).toBe(listRows[2]);
  });
});

