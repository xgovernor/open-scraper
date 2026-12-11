// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  discoverHydrationTables,
  extractHydrationBlobs,
  extractHydrationRows,
  extractHydrationValue,
  suggestHydrationDetailFields
} from '../core/hydration';

describe('core/hydration', () => {
  it('discovers repeating arrays in Next.js __NEXT_DATA__ as table candidates and detail fields', () => {
    const nextPayload = {
      props: {
        pageProps: {
          catalogName: 'Audio Gear',
          products: [
            { title: 'Studio Monitor X1', price: '$349', url: '/p/x1', image: '/img/x1.jpg' },
            { title: 'Preamp Pro 2', price: '$219', url: '/p/p2', image: '/img/p2.jpg' },
            { title: 'Ribbon Mic R9', price: '$499', url: '/p/r9', image: '/img/r9.jpg' }
          ],
          featuredItem: {
            sku: 'AUD-900',
            warrantyYears: 3
          }
        }
      },
      buildId: 'test-build'
    };

    document.body.innerHTML = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextPayload)}</script>`;

    const tables = discoverHydrationTables(document, 'https://shop.example.com/audio');
    expect(tables).toHaveLength(1);
    expect(tables[0].itemSelector).toContain('embedded-json:script#__NEXT_DATA__::props.pageProps.products');
    expect(tables[0].itemCount).toBe(3);
    expect(tables[0].rows[0]).toMatchObject({
      json_title: 'Studio Monitor X1',
      json_price: '$349'
    });

    const reExtracted = extractHydrationRows(document, tables[0].itemSelector, tables[0].fields);
    expect(reExtracted?.rows).toHaveLength(3);

    const detailFields = suggestHydrationDetailFields(document);
    const skuField = detailFields.find((f) => f.name === 'Sku');
    expect(skuField).toBeDefined();
    expect(extractHydrationValue(document, skuField!)).toBe('AUD-900');
  });

  it('unflattens Nuxt __NUXT_DATA__ payloads using devalue', () => {
    // Represents: { listings: [{ name: 'Desk Lamp', cost: '$45' }, { name: 'Monitor Arm', cost: '$89' }] }
    const devaluePayload = [
      { listings: 1 },
      [2, 5],
      { name: 3, cost: 4 },
      'Desk Lamp',
      '$45',
      { name: 6, cost: 7 },
      'Monitor Arm',
      '$89'
    ];
    document.body.innerHTML = `<script id="__NUXT_DATA__" type="application/json">${JSON.stringify(devaluePayload)}</script>`;

    const blobs = extractHydrationBlobs(document);
    expect(blobs[0]?.framework).toBe('nuxt');

    const tables = discoverHydrationTables(document, 'https://nuxt.example.com/');
    expect(tables).toHaveLength(1);
    expect(tables[0].rows).toHaveLength(2);
    const allVals = tables[0].rows.flatMap((r) => Object.values(r));
    expect(allVals).toContain('Desk Lamp');
    expect(allVals).toContain('$89');
  });

  it('parses Next.js App Router self.__next_f flight chunks safely without eval', () => {
    const chunkJson = JSON.stringify({
      items: [
        { name: 'RSC Item One', sku: 'RSC-1' },
        { name: 'RSC Item Two', sku: 'RSC-2' }
      ]
    });
    const escapedLine = `1:${chunkJson}`;
    document.body.innerHTML = `<script>self.__next_f.push([1,${JSON.stringify(escapedLine)}])</script>`;

    const blobs = extractHydrationBlobs(document);
    expect(blobs.some((b) => b.framework === 'nextjs-rsc')).toBe(true);

    const tables = discoverHydrationTables(document, 'https://rsc.example.com/');
    expect(tables.length).toBeGreaterThan(0);
    expect(tables[0].rows.flatMap((r) => Object.values(r))).toContain('RSC Item One');
  });
});
