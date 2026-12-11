import { describe, expect, it } from 'vitest';
import {
  buildDefaultMatchRule,
  describeMatchRule,
  findMatchingRecipes,
  scoreRecipeMatch
} from '../core/recipes/matcher';
import { parseRecipesJson, serializeRecipesEnvelope } from '../core/recipes/schema';
import type { SiteRecipe } from '../shared/types';

function makeRecipe(overrides: Partial<SiteRecipe> = {}): SiteRecipe {
  return {
    id: 'rec_1',
    schemaVersion: 1,
    name: 'Example Catalog',
    match: {
      kind: 'path-prefix',
      hostname: 'shop.example.com',
      pathPrefix: '/catalog'
    },
    sampleUrl: 'https://shop.example.com/catalog/widgets',
    createdAt: '2026-12-11T00:00:00.000Z',
    updatedAt: '2026-12-11T00:00:00.000Z',
    itemSelector: 'article.product',
    fields: [
      { id: 'col_title', name: 'Title', kind: 'text', selector: 'h2' },
      {
        id: 'col_phone',
        name: 'Phone',
        kind: 'text',
        selector: '.tel',
        transforms: [{ type: 'phone', country: 'US', format: 'e164' }]
      },
      {
        id: 'col_city',
        name: 'City',
        kind: 'text',
        selector: '.loc',
        derivedFrom: { sourceFieldId: 'col_loc', separator: ',', index: 0 }
      }
    ],
    mode: 'next-button',
    scrapeMode: 'list',
    dedupeKeyFieldId: null,
    nextSelector: 'a.next',
    ...overrides
  };
}

describe('core/recipes/schema (Valibot validation)', () => {
  it('round-trips a versioned recipe envelope and accepts single recipe or array JSON', () => {
    const recipe = makeRecipe();
    const serialized = serializeRecipesEnvelope([recipe]);
    const fromEnvelope = parseRecipesJson(serialized);
    expect(fromEnvelope.ok).toBe(true);
    if (fromEnvelope.ok) {
      expect(fromEnvelope.recipes).toHaveLength(1);
      expect(fromEnvelope.recipes[0].name).toBe('Example Catalog');
      expect(fromEnvelope.recipes[0].fields[1].transforms?.[0]).toEqual({
        type: 'phone',
        country: 'US',
        format: 'e164'
      });
    }

    const fromSingle = parseRecipesJson(JSON.stringify(recipe));
    expect(fromSingle.ok).toBe(true);

    const fromArray = parseRecipesJson(JSON.stringify([recipe]));
    expect(fromArray.ok).toBe(true);
  });

  it('rejects malformed JSON, unsafe javascript: URLs, invalid regexes, and oversized files', () => {
    expect(parseRecipesJson('{bad json').ok).toBe(false);

    const xssRecipe = makeRecipe({
      urlTemplate: 'javascript:alert(1)'
    });
    expect(parseRecipesJson(JSON.stringify(xssRecipe)).ok).toBe(false);

    const badRegexRecipe = makeRecipe({
      fields: [
        {
          id: 'c1',
          name: 'Bad',
          kind: 'text',
          selector: '.a',
          transforms: [{ type: 'regex-extract', pattern: '([unclosed' }]
        }
      ]
    });
    expect(parseRecipesJson(JSON.stringify(badRegexRecipe)).ok).toBe(false);

    const redosRecipe = makeRecipe({
      fields: [
        {
          id: 'c1',
          name: 'ReDoS',
          kind: 'text',
          selector: '.a',
          transforms: [{ type: 'regex-extract', pattern: '(a+)+$' }]
        }
      ]
    });
    expect(parseRecipesJson(JSON.stringify(redosRecipe)).ok).toBe(false);

    const huge = 'x'.repeat(2 * 1024 * 1024 + 10);
    expect(parseRecipesJson(huge).ok).toBe(false);
  });
});

describe('core/recipes/matcher', () => {
  it('builds sensible default match rules from URLs', () => {
    expect(buildDefaultMatchRule('https://www.example.com/shop/shoes/123')).toEqual({
      kind: 'path-prefix',
      hostname: 'example.com',
      pathPrefix: '/shop/shoes'
    });
    expect(buildDefaultMatchRule('https://www.example.com/')).toEqual({
      kind: 'domain',
      hostname: 'example.com'
    });
    expect(buildDefaultMatchRule('https://www.example.com/catalog/item')).toEqual({
      kind: 'path-prefix',
      hostname: 'example.com',
      pathPrefix: '/catalog'
    });
  });

  it('ranks url-pattern > path-prefix > exact domain > subdomain', () => {
    const url = 'https://shop.example.com/catalog/widgets?page=2';
    const domainRec = makeRecipe({
      id: 'rec_domain',
      match: { kind: 'domain', hostname: 'example.com' }
    });
    const exactHostRec = makeRecipe({
      id: 'rec_host',
      match: { kind: 'domain', hostname: 'shop.example.com' }
    });
    const prefixRec = makeRecipe({
      id: 'rec_prefix',
      match: { kind: 'path-prefix', hostname: 'shop.example.com', pathPrefix: '/catalog' }
    });
    const patternRec = makeRecipe({
      id: 'rec_pattern',
      match: { kind: 'url-pattern', hostname: 'shop.example.com', pattern: 'https://shop.example.com/catalog/*' }
    });
    const unrelatedRec = makeRecipe({
      id: 'rec_other',
      match: { kind: 'domain', hostname: 'other.test' }
    });

    expect(scoreRecipeMatch(unrelatedRec.match, url)).toBe(0);
    expect(scoreRecipeMatch(patternRec.match, url)).toBeGreaterThan(scoreRecipeMatch(prefixRec.match, url));
    expect(scoreRecipeMatch(prefixRec.match, url)).toBeGreaterThan(scoreRecipeMatch(exactHostRec.match, url));
    expect(scoreRecipeMatch(exactHostRec.match, url)).toBeGreaterThan(scoreRecipeMatch(domainRec.match, url));

    const ranked = findMatchingRecipes([domainRec, unrelatedRec, prefixRec, exactHostRec, patternRec], url);
    expect(ranked.map((m) => m.recipe.id)).toEqual(['rec_pattern', 'rec_prefix', 'rec_host', 'rec_domain']);
    expect(describeMatchRule(prefixRec.match)).toContain('shop.example.com/catalog');
  });
});
