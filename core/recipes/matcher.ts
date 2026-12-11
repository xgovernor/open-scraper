import type { RecipeMatchRule, SiteRecipe } from '../../shared/types';

export function normalizeHostname(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^www\./, '');
}

function parseHttpUrl(rawUrl: string): URL | null {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u;
  } catch {
    return null;
  }
}

/**
 * Derives a sensible default match rule from a page URL:
 * - Root pages (`/` or empty) match the domain.
 * - Nested paths match the first 1–2 path segments (`path-prefix`) so
 *   `/products/page-2` and `/products/item-5` share the same recipe.
 */
export function buildDefaultMatchRule(rawUrl: string): RecipeMatchRule {
  const parsed = parseHttpUrl(rawUrl);
  if (!parsed) {
    return { kind: 'domain', hostname: 'example.com' };
  }
  const hostname = normalizeHostname(parsed.hostname);
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length === 0) {
    return { kind: 'domain', hostname };
  }
  const prefixSegments = segments.length >= 2 && /^\d+$/.test(segments[segments.length - 1])
    ? segments.slice(0, -1)
    : segments.slice(0, 1);
  const pathPrefix = '/' + prefixSegments.join('/');
  return { kind: 'path-prefix', hostname, pathPrefix };
}

function globToRegex(pattern: string): RegExp | null {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  try {
    return new RegExp(`^${escaped}$`, 'i');
  } catch {
    return null;
  }
}

function matchesUrlPattern(pattern: string, urlStr: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed) return false;

  const UrlPatternCtor = (globalThis as { URLPattern?: new (input: string) => { test(url: string): boolean } })
    .URLPattern;
  if (typeof UrlPatternCtor === 'function') {
    try {
      const compiled = new UrlPatternCtor(trimmed);
      if (compiled.test(urlStr)) return true;
    } catch {
      // Fall back to glob matcher if pattern is shorthand (e.g. "example.com/blog/*")
    }
  }

  const parsed = parseHttpUrl(urlStr);
  if (!parsed) return false;
  const normalizedTarget = `${normalizeHostname(parsed.hostname)}${parsed.pathname}`;
  const cleanPattern = trimmed
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '');
  const re = globToRegex(cleanPattern);
  return re ? re.test(normalizedTarget) : false;
}

/**
 * Scores how strongly a recipe matches a target URL (0 = no match).
 * Higher score = more specific match:
 * - url-pattern match: 300 + pattern length
 * - path-prefix match: 200 + prefix length
 * - exact domain match: 100
 * - subdomain match: 60
 */
export function scoreRecipeMatch(rule: RecipeMatchRule, rawUrl: string): number {
  const parsed = parseHttpUrl(rawUrl);
  if (!parsed) return 0;

  const targetHost = normalizeHostname(parsed.hostname);
  const ruleHost = normalizeHostname(rule.hostname);
  if (!ruleHost) return 0;

  const exactHost = targetHost === ruleHost;
  const subHost = !exactHost && targetHost.endsWith(`.${ruleHost}`);
  if (!exactHost && !subHost) return 0;

  if (rule.kind === 'url-pattern' && rule.pattern) {
    if (!matchesUrlPattern(rule.pattern, rawUrl)) return 0;
    return 300 + Math.min(99, rule.pattern.length);
  }

  if (rule.kind === 'path-prefix' && rule.pathPrefix) {
    const cleanPrefix = rule.pathPrefix.startsWith('/') ? rule.pathPrefix : `/${rule.pathPrefix}`;
    const targetPath = parsed.pathname || '/';
    const matchesPrefix =
      targetPath === cleanPrefix ||
      targetPath.startsWith(cleanPrefix.endsWith('/') ? cleanPrefix : `${cleanPrefix}/`);
    if (!matchesPrefix) return 0;
    return (exactHost ? 200 : 160) + Math.min(99, cleanPrefix.length);
  }

  return exactHost ? 100 : 60;
}

export interface MatchedRecipe {
  recipe: SiteRecipe;
  score: number;
}

export function findMatchingRecipes(recipes: SiteRecipe[], rawUrl: string): MatchedRecipe[] {
  const matches: MatchedRecipe[] = [];
  for (const recipe of recipes) {
    const score = scoreRecipeMatch(recipe.match, rawUrl);
    if (score > 0) matches.push({ recipe, score });
  }
  return matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.recipe.updatedAt.localeCompare(a.recipe.updatedAt);
  });
}

export function describeMatchRule(rule: RecipeMatchRule): string {
  if (rule.kind === 'url-pattern' && rule.pattern) return rule.pattern;
  if (rule.kind === 'path-prefix' && rule.pathPrefix) return `${rule.hostname}${rule.pathPrefix}*`;
  return rule.hostname;
}
