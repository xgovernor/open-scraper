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
});
