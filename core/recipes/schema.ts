import * as v from 'valibot';
import type { RecipeExportEnvelope, SiteRecipe } from '../../shared/types';

const MAX_STR = 500;
const MAX_SELECTOR = 600;
const MAX_FIELDS = 120;
const MAX_TRANSFORMS = 20;
const MAX_RECIPES_PER_IMPORT = 200;

function isSafeHttpUrl(value: string): boolean {
  if (!value) return true;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isSafeHttpUrlTemplate(value: string): boolean {
  if (!value) return true;
  const normalized = value.replace(/\{[^}]+\}/g, '1');
  return isSafeHttpUrl(normalized);
}

function isSafeRegexPattern(pattern: string): boolean {
  if (!pattern || pattern.length > 240) return false;
  // Guard against obvious catastrophic backtracking nested quantifiers
  if (/\([^)]*[+*][^)]*\)[+*{]/.test(pattern)) return false;
  try {
    // eslint-disable-next-line no-new
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

const SafeUrlString = v.pipe(
  v.string(),
  v.maxLength(2048),
  v.check(isSafeHttpUrl, 'Only http/https URLs are allowed')
);

const RegexPatternString = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(240),
  v.check(isSafeRegexPattern, 'Invalid or unsafe regular expression')
);

const PhoneOutputFormatSchema = v.picklist(['e164', 'international', 'national']);

const ColumnTransformSchema = v.variant('type', [
  v.object({ type: v.literal('trim') }),
  v.object({
    type: v.literal('regex-extract'),
    pattern: RegexPatternString,
    group: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(20))),
    flags: v.optional(v.pipe(v.string(), v.maxLength(8)))
  }),
  v.object({
    type: v.literal('regex-replace'),
    pattern: RegexPatternString,
    replacement: v.pipe(v.string(), v.maxLength(240)),
    flags: v.optional(v.pipe(v.string(), v.maxLength(8)))
  }),
  v.object({
    type: v.literal('split'),
    separator: v.pipe(v.string(), v.maxLength(40)),
    index: v.pipe(v.number(), v.integer(), v.minValue(-50), v.maxValue(50))
  }),
  v.object({
    type: v.literal('number'),
    decimals: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(8)))
  }),
  v.object({ type: v.literal('date-iso') }),
  v.object({ type: v.literal('resolve-url') }),
  v.object({
    type: v.literal('affix'),
    prefix: v.optional(v.pipe(v.string(), v.maxLength(80))),
    suffix: v.optional(v.pipe(v.string(), v.maxLength(80)))
  }),
  v.object({ type: v.literal('email') }),
  v.object({
    type: v.literal('phone'),
    country: v.optional(v.pipe(v.string(), v.maxLength(8))),
    format: v.optional(PhoneOutputFormatSchema)
  })
]);

const FieldDerivedFromSchema = v.object({
  sourceFieldId: v.pipe(v.string(), v.minLength(1), v.maxLength(120)),
  separator: v.pipe(v.string(), v.minLength(1), v.maxLength(40)),
  index: v.pipe(v.number(), v.integer(), v.minValue(-50), v.maxValue(50))
});

const AncestorSignatureSchema = v.object({
  tag: v.pipe(v.string(), v.maxLength(40)),
  id: v.optional(v.pipe(v.string(), v.maxLength(120))),
  classes: v.pipe(v.array(v.pipe(v.string(), v.maxLength(120))), v.maxLength(30)),
  role: v.optional(v.pipe(v.string(), v.maxLength(60)))
});

const ElementDnaSchema = v.object({
  version: v.literal(1),
  tag: v.pipe(v.string(), v.maxLength(40)),
  id: v.optional(v.pipe(v.string(), v.maxLength(120))),
  classes: v.pipe(v.array(v.pipe(v.string(), v.maxLength(120))), v.maxLength(40)),
  role: v.optional(v.pipe(v.string(), v.maxLength(60))),
  type: v.optional(v.pipe(v.string(), v.maxLength(60))),
  rel: v.optional(v.pipe(v.string(), v.maxLength(60))),
  ariaLabel: v.optional(v.pipe(v.string(), v.maxLength(240))),
  title: v.optional(v.pipe(v.string(), v.maxLength(240))),
  name: v.optional(v.pipe(v.string(), v.maxLength(120))),
  dataAttrs: v.record(v.pipe(v.string(), v.maxLength(80)), v.pipe(v.string(), v.maxLength(240))),
  hrefPattern: v.optional(v.pipe(v.string(), v.maxLength(240))),
  text: v.optional(v.pipe(v.string(), v.maxLength(240))),
  textTokens: v.pipe(v.array(v.pipe(v.string(), v.maxLength(80))), v.maxLength(30)),
  nthFromStart: v.pipe(v.number(), v.integer(), v.minValue(0)),
  nthFromEnd: v.pipe(v.number(), v.integer(), v.minValue(0)),
  ancestors: v.pipe(v.array(AncestorSignatureSchema), v.maxLength(12)),
  primarySelector: v.pipe(v.string(), v.maxLength(MAX_SELECTOR)),
  fallbackSelector: v.pipe(v.string(), v.maxLength(MAX_SELECTOR)),
  labelAnchor: v.optional(v.pipe(v.string(), v.maxLength(120)))
});

const ContainerDnaSchema = v.object({
  version: v.literal(1),
  itemTag: v.pipe(v.string(), v.maxLength(40)),
  itemClasses: v.pipe(v.array(v.pipe(v.string(), v.maxLength(120))), v.maxLength(40)),
  parentDna: ElementDnaSchema,
  childTags: v.pipe(v.array(v.pipe(v.string(), v.maxLength(40))), v.maxLength(40)),
  primarySelector: v.pipe(v.string(), v.maxLength(MAX_SELECTOR))
});

const FieldDefSchema = v.object({
  id: v.pipe(v.string(), v.minLength(1), v.maxLength(120)),
  name: v.pipe(v.string(), v.maxLength(160)),
  kind: v.picklist(['text', 'link', 'image', 'attribute']),
  selector: v.pipe(v.string(), v.maxLength(MAX_SELECTOR)),
  attribute: v.optional(v.pipe(v.string(), v.maxLength(80))),
  dna: v.optional(ElementDnaSchema),
  fallbacks: v.optional(v.pipe(v.array(v.pipe(v.string(), v.maxLength(MAX_SELECTOR))), v.maxLength(10))),
  source: v.optional(
    v.picklist(['selector', 'jsonld', 'article-body', 'label-value', 'microdata', 'meta', 'embedded-json', 'ai-fallback'])
  ),
  path: v.optional(v.pipe(v.string(), v.maxLength(240))),
  jsonRootSelector: v.optional(v.pipe(v.string(), v.maxLength(240))),
  labelAnchor: v.optional(v.pipe(v.string(), v.maxLength(120))),
  sampleValue: v.optional(v.pipe(v.string(), v.maxLength(400))),
  transforms: v.optional(v.pipe(v.array(ColumnTransformSchema), v.maxLength(MAX_TRANSFORMS))),
  derivedFrom: v.optional(FieldDerivedFromSchema),
  hidden: v.optional(v.boolean())
});

const PreExtractActionSchema = v.object({
  type: v.picklist(['click', 'dismiss', 'wait']),
  selector: v.optional(v.pipe(v.string(), v.maxLength(MAX_SELECTOR))),
  dna: v.optional(ElementDnaSchema),
  waitMs: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(30000))),
  label: v.optional(v.pipe(v.string(), v.maxLength(160)))
});

const DetailConfigSchema = v.object({
  enabled: v.boolean(),
  urlFieldId: v.pipe(v.string(), v.maxLength(120)),
  fields: v.pipe(v.array(FieldDefSchema), v.maxLength(MAX_FIELDS)),
  sampleCount: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(50))
});

const RecipeMatchRuleSchema = v.object({
  kind: v.picklist(['domain', 'path-prefix', 'url-pattern']),
  hostname: v.pipe(v.string(), v.minLength(1), v.maxLength(255)),
  pathPrefix: v.optional(v.pipe(v.string(), v.maxLength(MAX_STR))),
  pattern: v.optional(v.pipe(v.string(), v.maxLength(MAX_STR)))
});

const PartialCrawlConfigSchema = v.object({
  delayMs: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(60000))),
  jitterMs: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(30000))),
  timeoutMs: v.optional(v.pipe(v.number(), v.minValue(1000), v.maxValue(120000))),
  maxRetries: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(10))),
  maxPages: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100000))),
  maxScrollsPerPage: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(500))),
  concurrency: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(10)))
});

export const SiteRecipeSchema = v.object({
  id: v.pipe(v.string(), v.minLength(1), v.maxLength(120)),
  schemaVersion: v.literal(1),
  name: v.pipe(v.string(), v.minLength(1), v.maxLength(160)),
  createdAt: v.pipe(v.string(), v.maxLength(64)),
  updatedAt: v.pipe(v.string(), v.maxLength(64)),
  match: RecipeMatchRuleSchema,
  sampleUrl: SafeUrlString,
  mode: v.picklist(['single-page', 'url-range', 'next-button', 'infinite-scroll', 'load-more']),
  scrapeMode: v.picklist(['list', 'details']),
  itemSelector: v.pipe(v.string(), v.minLength(1), v.maxLength(MAX_SELECTOR)),
  itemDna: v.optional(ContainerDnaSchema),
  fields: v.pipe(v.array(FieldDefSchema), v.minLength(1), v.maxLength(MAX_FIELDS)),
  dedupeKeyFieldId: v.nullable(v.pipe(v.string(), v.maxLength(120))),
  nextSelector: v.optional(v.pipe(v.string(), v.maxLength(MAX_SELECTOR))),
  nextDna: v.optional(ElementDnaSchema),
  virtualScroll: v.optional(v.boolean()),
  preExtractActions: v.optional(v.pipe(v.array(PreExtractActionSchema), v.maxLength(20))),
  urlTemplate: v.optional(
    v.pipe(v.string(), v.maxLength(2048), v.check(isSafeHttpUrlTemplate, 'Only http/https URL templates are allowed'))
  ),
  detail: v.optional(DetailConfigSchema),
  config: v.optional(PartialCrawlConfigSchema)
});

export const RecipeExportEnvelopeSchema = v.object({
  schemaVersion: v.literal(1),
  app: v.literal('openscrape'),
  exportedAt: v.pipe(v.string(), v.maxLength(64)),
  recipes: v.pipe(v.array(SiteRecipeSchema), v.minLength(1), v.maxLength(MAX_RECIPES_PER_IMPORT))
});

export type RecipeImportResult =
  | { ok: true; recipes: SiteRecipe[] }
  | { ok: false; error: string };

export function parseRecipesJson(rawJson: string): RecipeImportResult {
  if (!rawJson || rawJson.length > 2_000_000) {
    return { ok: false, error: 'Recipe JSON is empty or exceeds the 2 MB safety limit.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: 'Invalid JSON syntax.' };
  }

  // Support exporting/importing either a RecipeExportEnvelope, a single SiteRecipe, or a raw array of recipes.
  const envelopeRes = v.safeParse(RecipeExportEnvelopeSchema, parsed);
  if (envelopeRes.success) {
    return { ok: true, recipes: envelopeRes.output.recipes as SiteRecipe[] };
  }

  const singleRes = v.safeParse(SiteRecipeSchema, parsed);
  if (singleRes.success) {
    return { ok: true, recipes: [singleRes.output as SiteRecipe] };
  }

  if (Array.isArray(parsed)) {
    const listRes = v.safeParse(v.pipe(v.array(SiteRecipeSchema), v.minLength(1), v.maxLength(MAX_RECIPES_PER_IMPORT)), parsed);
    if (listRes.success) {
      return { ok: true, recipes: listRes.output as SiteRecipe[] };
    }
    const firstIssue = listRes.issues[0];
    return { ok: false, error: firstIssue?.message || 'Recipe list validation failed.' };
  }

  const issue = envelopeRes.issues[0] ?? singleRes.issues[0];
  return { ok: false, error: issue?.message || 'Unsupported or invalid recipe JSON format.' };
}

export function serializeRecipesEnvelope(recipes: SiteRecipe[]): string {
  const envelope: RecipeExportEnvelope = {
    schemaVersion: 1,
    app: 'openscrape',
    exportedAt: new Date().toISOString(),
    recipes
  };
  return JSON.stringify(envelope, null, 2);
}
