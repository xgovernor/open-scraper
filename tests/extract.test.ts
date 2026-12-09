// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { buildSelectionPreview, extractRows } from '../core/extract';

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
    expect(textValues).toContain('/hospital/b');
    expect(textValues).toContain('/c.jpg');
  });
});
