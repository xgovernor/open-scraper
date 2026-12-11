export interface SmartSessionNameInput {
  url?: string | null;
  pageTitle?: string | null;
  scrapeMode?: 'list' | 'details';
  candidateIndex?: number;
  now?: Date;
}

const TITLE_SEPARATOR_RE = /\s+(?:\||—|–|·|•|»|:|-{1,2})\s+/;
const NOISE_PATH_SEGMENTS = new Set([
  'index',
  'index.html',
  'index.php',
  'home',
  'default',
  'page',
  'pages',
  'en',
  'en-us',
  'en-gb',
  'bn',
  'www',
  'app',
  'web',
  'site',
  's',
  'p',
  'dp',
  'gp',
  'b',
  'c'
]);

const GENERIC_TITLES = new Set([
  'home',
  'welcome',
  'index',
  'untitled',
  'loading',
  'page',
  'openscrape'
]);

function normalizeSpaces(text: string): string {
  return text.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

function toTitleWords(slug: string): string {
  const decoded = (() => {
    try {
      return decodeURIComponent(slug);
    } catch {
      return slug;
    }
  })();
  const cleaned = decoded
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/[^a-zA-Z0-9\u00C0-\u024F\u0980-\u09FF\s]/g, ' ');
  const compact = normalizeSpaces(cleaned);
  if (!compact) return '';
  return compact
    .split(' ')
    .map((word) => (word.length > 0 ? word[0].toUpperCase() + word.slice(1) : ''))
    .join(' ');
}

function extractDomainLabel(rawUrl?: string | null): { host: string; brand: string; pathLabel: string } {
  if (!rawUrl) return { host: '', brand: '', pathLabel: '' };
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return { host: '', brand: '', pathLabel: '' };
    }
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const hostParts = host.split('.').filter(Boolean);
    // Pick the primary domain label (e.g. "shop.amazon.co.uk" -> "amazon", "books.toscrape.com" -> "toscrape")
    let brand = host;
    if (hostParts.length >= 3 && hostParts[hostParts.length - 1].length === 2 && hostParts[hostParts.length - 2].length <= 3) {
      brand = hostParts[hostParts.length - 3];
    } else if (hostParts.length >= 2) {
      brand = hostParts[hostParts.length - 2];
    } else if (hostParts.length === 1) {
      brand = hostParts[0];
    }

    const segments = u.pathname
      .split('/')
      .map((s) => s.trim())
      .filter((s) => {
        if (!s) return false;
        const lower = s.toLowerCase();
        if (NOISE_PATH_SEGMENTS.has(lower)) return false;
        if (/^\d+$/.test(s)) return false;
        if (/^[0-9a-f]{16,}$/i.test(s)) return false;
        return true;
      });

    const chosenSegment = segments.length > 0 ? segments[segments.length - 1] : '';
    const pathLabel = chosenSegment ? toTitleWords(chosenSegment) : '';

    return { host, brand, pathLabel };
  } catch {
    return { host: '', brand: '', pathLabel: '' };
  }
}

function cleanPageTitle(rawTitle: string | null | undefined, host: string, brand: string): string {
  if (!rawTitle) return '';
  let title = normalizeSpaces(rawTitle)
    // Strip leading notification counts like "(3) Inbox" or "[12]"
    .replace(/^(?:\(\d+\)|\[\d+\])\s*/, '')
    // Strip trailing page indicators like "Page 2 of 10" or "(Page 3)"
    .replace(/\s*\(?\bpage\s+\d+(?:\s+of\s+\d+)?\)?$/i, '')
    .trim();

  if (!title) return '';

  // Split title on common separators ("Product List | BrandName" -> ["Product List", "BrandName"])
  const parts = title
    .split(TITLE_SEPARATOR_RE)
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length > 1) {
    const brandLower = brand.toLowerCase();
    const hostLower = host.toLowerCase();
    const meaningful = parts.filter((part) => {
      const lower = part.toLowerCase().replace(/[^a-z0-9]/g, '');
      const cleanBrand = brandLower.replace(/[^a-z0-9]/g, '');
      const cleanHost = hostLower.replace(/[^a-z0-9]/g, '');
      if (!lower) return false;
      if (cleanBrand && (lower === cleanBrand || lower === `${cleanBrand}com`)) return false;
      if (cleanHost && lower === cleanHost) return false;
      return true;
    });
    title = (meaningful[0] ?? parts[0]).trim();
  }

  if (GENERIC_TITLES.has(title.toLowerCase())) return '';
  return title;
}

function truncateClean(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const sliced = text.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(' ');
  const base = lastSpace >= Math.floor(maxLen * 0.6) ? sliced.slice(0, lastSpace) : sliced;
  return base.replace(/[\s—–|:,-]+$/, '') + '…';
}

/**
 * Generates a concise, readable session name derived from the current site
 * hostname, cleaned page title, path context, and scrape mode.
 * Examples:
 * - "books.toscrape.com — Travel"
 * - "github.com — Trending Repositories"
 * - "shop.example.com — Running Shoes (Details)"
 */
export function generateSmartSessionName(input: SmartSessionNameInput): string {
  const { host, brand, pathLabel } = extractDomainLabel(input.url);
  const cleanedTitle = cleanPageTitle(input.pageTitle, host, brand);

  const context = cleanedTitle || pathLabel;
  const modeSuffix = input.scrapeMode === 'details' ? ' (Details)' : '';
  const tableSuffix =
    typeof input.candidateIndex === 'number' && input.candidateIndex > 0
      ? ` #${input.candidateIndex + 1}`
      : '';
  const suffix = `${tableSuffix}${modeSuffix}`;

  let base = '';
  if (host && context) {
    const contextLower = context.toLowerCase();
    const hostAlreadyInContext =
      contextLower.includes(host) || (brand.length >= 4 && contextLower.startsWith(brand.toLowerCase()));
    base = hostAlreadyInContext ? context : `${host} — ${context}`;
  } else if (context) {
    base = context;
  } else if (host) {
    base = host;
  } else {
    const d = input.now ?? new Date();
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    base = `OpenScrape ${stamp}`;
  }

  const maxBaseLen = Math.max(18, 52 - suffix.length);
  return `${truncateClean(base, maxBaseLen)}${suffix}`;
}
