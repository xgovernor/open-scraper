// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { autoInspectPage, buildSelectionPreview, extractRows } from '../core/extract';

describe('buildSelectionPreview', () => {
  it('extracts repeated cards with text, link, image and alt fields', () => {
    document.body.innerHTML = `
      <main>
        <article class="card"><h2><a href="/hospital/a">Alpha</a></h2><p>Dhaka</p><img src="/a.jpg" alt="A"></article>
        <article class="card"><h2><a href="/hospital/b">Beta</a></h2><p>Chattogram</p><img src="/b.jpg" alt="B"></article>
        <article class="card"><h2><a href="/hospital/c">Gamma</a></h2><p>Khulna</p><img src="/c.jpg" alt="C"></article>
      </main>
    `;

    const clicked = document.querySelectorAll('.card')[1] as HTMLElement;
    const preview = buildSelectionPreview(clicked, 5);

    expect(preview.itemSelector).toContain('article');
    expect(preview.itemCount).toBe(3);
    expect(preview.fields.some((f) => f.kind === 'link')).toBe(true);
    expect(preview.fields.some((f) => f.kind === 'image')).toBe(true);
    expect(preview.fields.some((f) => f.kind === 'attribute' && f.attribute === 'alt')).toBe(true);

    const rows = extractRows(document, preview.itemSelector, preview.fields).rows;
    expect(rows).toHaveLength(3);
    const textValues = rows.flatMap((r) => Object.values(r));
    expect(textValues).toContain('Alpha');
    expect(textValues).toContain('Dhaka');
    expect(textValues).toContain('/hospital/b');
    expect(textValues).toContain('/c.jpg');
  });
});

describe('autoInspectPage', () => {
  it('detects the main repeating list over navigation and includes optional columns', () => {
    document.body.innerHTML = `
      <header>
        <nav>
          <a href="/">Home</a>
          <a href="/about">About</a>
        </nav>
      </header>
      <main>
        <div class="listing">
          <div class="hospital-card">
            <h3>Ibna Sina Hospital</h3>
            <p class="address">Boydanga Bazar, Jhenaidah</p>
            <span class="tags">Jhenaidah</span>
          </div>
          <div class="hospital-card">
            <h3>Jamuna Clinic</h3>
            <p class="address">Hospital Road, Gaibandha</p>
            <span class="tags">Gaibandha</span>
            <span class="phone">+8801713564569</span>
          </div>
          <div class="hospital-card">
            <h3>Akij Medical College</h3>
            <p class="address">Boyra, Khulna</p>
            <span class="tags">Khulna</span>
            <span class="phone">+8802477701311</span>
          </div>
        </div>
      </main>
    `;

    const candidates = autoInspectPage(document, 10, 5);
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates[0].itemSelector).toContain('hospital-card');
    expect(candidates[0].itemCount).toBe(3);
    const rowValues = candidates[0].rows.flatMap((r) => Object.values(r));
    expect(rowValues).toContain('Ibna Sina Hospital');
    expect(rowValues).toContain('+8801713564569');
  });

  it('extracts HTML table rows using thead headers', () => {
    document.body.innerHTML = `
      <main>
        <table>
          <thead><tr><th>Name</th><th>City</th></tr></thead>
          <tbody>
            <tr><td>Clinic A</td><td>Dhaka</td></tr>
            <tr><td>Clinic B</td><td>Khulna</td></tr>
          </tbody>
        </table>
      </main>
    `;

    const candidates = autoInspectPage(document, 10, 5);
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates[0].fields.map((f) => f.name)).toEqual(['Name', 'City']);
    expect(candidates[0].rows[0]).toMatchObject({
      [candidates[0].fields[0].id]: 'Clinic A',
      [candidates[0].fields[1].id]: 'Dhaka'
    });
  });

  it('extracts separate fields from single-wrapper grid cards, aligns optional chips, and prunes duplicate links', () => {
    document.body.innerHTML = `
      <main>
        <div class="hospitals grid">
          <article class="card-paper group relative">
            <div class="grid grid-cols-2 p-4">
              <div><img src="https://ratings.com.bd/hospital.svg" alt="" /></div>
              <div class="min-w-0">
                <div class="u-kicker">Hospital</div>
                <h2 class="entry-title"><a href="https://ratings.com.bd/hospital/alpha/">Alpha Hospital</a></h2>
                <div class="mt-2 flex">
                  <svg aria-hidden="true"></svg>
                  <span class="line-clamp-2">Boydanga Bazar, Jhenaidah</span>
                </div>
                <div class="mt-3"><span class="tag-chip">Jhenaidah</span></div>
              </div>
              <div>
                <span class="font-mono">No reviews yet</span>
                <a aria-hidden="true" class="btn-editorial" href="https://ratings.com.bd/hospital/alpha/">View hospital</a>
              </div>
            </div>
          </article>
          <article class="card-paper group relative">
            <div class="grid grid-cols-2 p-4">
              <div><img src="https://ratings.com.bd/hospital.svg" alt="" /></div>
              <div class="min-w-0">
                <div class="u-kicker">Hospital</div>
                <h2 class="entry-title"><a href="https://ratings.com.bd/hospital/beta/">Beta Dental</a></h2>
                <div class="mt-2 flex">
                  <svg aria-hidden="true"></svg>
                  <span class="line-clamp-2">625 Runnymede Road, Toronto</span>
                </div>
              </div>
              <div>
                <span class="font-mono">No reviews yet</span>
                <a aria-hidden="true" class="btn-editorial" href="https://ratings.com.bd/hospital/beta/">View hospital</a>
              </div>
            </div>
          </article>
        </div>
      </main>
    `;

    const candidates = autoInspectPage(document, 10, 5);
    expect(candidates.length).toBeGreaterThan(0);
    const top = candidates[0];
    expect(top.itemCount).toBe(2);

    // Must NOT collapse into one ':scope' card blob
    expect(top.fields.some((f) => f.selector === ':scope')).toBe(false);
    // Must extract distinct text columns + deduplicated link + image, without empty Image alt
    const linkFields = top.fields.filter((f) => f.kind === 'link');
    expect(linkFields).toHaveLength(1);
    expect(top.fields.some((f) => f.kind === 'image')).toBe(true);
    expect(top.fields.some((f) => f.attribute === 'alt')).toBe(false);

    const row0Vals = Object.values(top.rows[0]);
    expect(row0Vals).toContain('Alpha Hospital');
    expect(row0Vals).toContain('Boydanga Bazar, Jhenaidah');
    expect(row0Vals).toContain('Jhenaidah');
    expect(row0Vals).toContain('https://ratings.com.bd/hospital/alpha/');
    expect(row0Vals).toContain('https://ratings.com.bd/hospital.svg');

    const row1Vals = Object.values(top.rows[1]);
    expect(row1Vals).toContain('Beta Dental');
    expect(row1Vals).toContain('625 Runnymede Road, Toronto');
    expect(row1Vals).toContain(''); // missing tag-chip in card 2 stays cleanly empty
  });

  it('keeps fields aligned via semantic classes even when optional blocks shift nth-of-type order', () => {
    document.body.innerHTML = `
      <main>
        <div class="products">
          <div class="product-card">
            <h3 class="title">Mouse</h3>
            <span class="price">$29</span>
          </div>
          <div class="product-card">
            <h3 class="title">Keyboard</h3>
            <span class="badge">New</span>
            <span class="price">$79</span>
          </div>
        </div>
      </main>
    `;

    const candidates = autoInspectPage(document, 10, 5);
    const top = candidates[0];
    const priceField = top.fields.find((f) => f.name.toLowerCase() === 'price');
    expect(priceField).toBeDefined();
    expect(top.rows.map((r) => r[priceField!.id])).toEqual(['$29', '$79']);
  });

  it('extracts lazy-loaded image URLs from data-src, srcset, and picture source elements', async () => {
    const { extractImageUrl } = await import('../core/extract-value');
    const { buildListFieldFromElement } = await import('../core/extract-fields');

    document.body.innerHTML = `
      <div class="list">
        <article class="item">
          <img class="lazy" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="https://cdn.example.com/real.jpg" />
          <img class="responsive" srcset="https://cdn.example.com/sm.jpg 320w, https://cdn.example.com/lg.jpg 1280w" />
          <picture>
            <source srcset="https://cdn.example.com/webp-hi.webp 2x, https://cdn.example.com/webp-lo.webp 1x" />
            <img class="pic-img" src="data:image/svg+xml,<svg/>" />
          </picture>
          <span class="badge-sku">SKU-77</span>
        </article>
        <article class="item">
          <span class="badge-sku">SKU-88</span>
        </article>
      </div>
    `;

    expect(extractImageUrl(document.querySelector('.lazy')!)).toBe('https://cdn.example.com/real.jpg');
    expect(extractImageUrl(document.querySelector('.responsive')!)).toBe('https://cdn.example.com/lg.jpg');
    expect(extractImageUrl(document.querySelector('.pic-img')!)).toBe('https://cdn.example.com/webp-hi.webp');

    const items = Array.from(document.querySelectorAll('.item'));
    const skuEl = items[0].querySelector('.badge-sku')!;
    const picked = buildListFieldFromElement(skuEl, items, []);
    expect(picked).not.toBeNull();
    expect(picked!.field.kind).toBe('text');
    expect(picked!.sampleValue).toBe('SKU-77');
    const rows = extractRows(document, '.item', [picked!.field]).rows;
    expect(rows.map((r) => r[picked!.field.id])).toEqual(['SKU-77', 'SKU-88']);
  });
});
