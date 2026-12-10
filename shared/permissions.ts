export const PERMISSION_REQUIRED_PREFIX = 'PERMISSION_REQUIRED:';

/**
 * Converts an http/https URL (or already-normalized origin pattern) into a valid
 * MV3 host permission match pattern (`http(s)://<hostname>/*`).
 * Ports are intentionally omitted because browser match patterns do not accept ports.
 */
export function toOriginPattern(urlOrPattern: string | undefined | null, baseUrl?: string): string | null {
  const raw = String(urlOrPattern ?? '').trim();
  if (!raw) return null;

  // Allow already-formatted origin patterns such as `https://example.com/*`
  const cleaned = raw.endsWith('/*') ? raw.slice(0, -1) : raw;
  try {
    const parsed = baseUrl ? new URL(cleaned, baseUrl) : new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return `${parsed.protocol}//${parsed.hostname}/*`;
  } catch {
    return null;
  }
}

/**
 * Extracts a human-readable hostname from an http/https URL or origin match pattern.
 */
export function toHostname(urlOrPattern: string | undefined | null): string | null {
  const raw = String(urlOrPattern ?? '').trim();
  if (!raw) return null;
  const cleaned = raw.endsWith('/*') ? raw.slice(0, -1) : raw;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.hostname || null;
  } catch {
    return null;
  }
}

/**
 * Deduplicates a list of URLs into unique MV3 origin patterns, preserving order.
 */
export function extractUniqueOrigins(
  urls: Iterable<string | undefined | null>,
  baseUrl?: string
): string[] {
  const seen = new Set<string>();
  const origins: string[] = [];
  for (const url of urls) {
    const pattern = toOriginPattern(url, baseUrl);
    if (pattern && !seen.has(pattern)) {
      seen.add(pattern);
      origins.push(pattern);
    }
  }
  return origins;
}

export function formatPermissionRequiredError(origin: string): string {
  return `${PERMISSION_REQUIRED_PREFIX}${origin}`;
}

export function parsePermissionRequiredError(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const idx = raw.indexOf(PERMISSION_REQUIRED_PREFIX);
  if (idx === -1) return null;
  const rest = raw.slice(idx + PERMISSION_REQUIRED_PREFIX.length).trim();
  return rest || null;
}

export function isPermissionError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error ?? '')).toLowerCase();
  return (
    msg.includes(PERMISSION_REQUIRED_PREFIX.toLowerCase()) ||
    msg.includes('cannot access contents of') ||
    msg.includes('missing host permission') ||
    msg.includes('must request permission to access this host') ||
    msg.includes('host permission') ||
    msg.includes('cannot access a chrome://') ||
    msg.includes('cannot access a chrome-extension://') ||
    msg.includes('extensions gallery cannot be scripted') ||
    msg.includes('permission denied to access')
  );
}

export interface SiteAccessState {
  origin: string | null;
  hostname: string | null;
  granted: boolean;
  needsGrant: boolean;
}

export function buildSiteAccessState(
  url: string | undefined | null,
  granted: boolean,
  needsGrant: boolean
): SiteAccessState {
  const origin = toOriginPattern(url);
  const hostname = toHostname(origin ?? url);
  return {
    origin,
    hostname,
    granted: Boolean(origin && granted),
    needsGrant: Boolean(origin && !granted && needsGrant)
  };
}

function getPermissionsApi(): typeof browser.permissions | null {
  try {
    const api = (globalThis as { browser?: typeof browser; chrome?: typeof browser }).browser?.permissions
      ?? (globalThis as { chrome?: typeof browser }).chrome?.permissions;
    return api ?? null;
  } catch {
    return null;
  }
}

export async function hasOriginPermissions(origins: string[]): Promise<boolean> {
  const normalized = extractUniqueOrigins(origins);
  if (normalized.length === 0) return false;
  const api = getPermissionsApi();
  if (!api?.contains) return true;
  try {
    return await api.contains({ origins: normalized });
  } catch {
    return false;
  }
}

export async function hasOriginPermission(urlOrOrigin: string | undefined | null): Promise<boolean> {
  const origin = toOriginPattern(urlOrOrigin);
  if (!origin) return false;
  return hasOriginPermissions([origin]);
}

export async function requestOriginPermissions(origins: string[]): Promise<boolean> {
  const normalized = extractUniqueOrigins(origins);
  if (normalized.length === 0) return false;
  const api = getPermissionsApi();
  if (!api?.request) return true;
  try {
    return await api.request({ origins: normalized });
  } catch {
    return false;
  }
}

export async function listGrantedOrigins(): Promise<string[]> {
  const api = getPermissionsApi();
  if (!api?.getAll) return [];
  try {
    const all = await api.getAll();
    const rawOrigins = Array.isArray(all?.origins) ? all.origins : [];
    return rawOrigins
      .filter((o): o is string => typeof o === 'string' && (o.startsWith('http://') || o.startsWith('https://')))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

export async function revokeOriginPermission(origin: string): Promise<boolean> {
  const normalized = toOriginPattern(origin) ?? origin;
  const api = getPermissionsApi();
  if (!api?.remove) return false;
  try {
    return await api.remove({ origins: [normalized] });
  } catch {
    return false;
  }
}

export async function revokeAllOriginPermissions(): Promise<boolean> {
  const granted = await listGrantedOrigins();
  if (granted.length === 0) return true;
  const api = getPermissionsApi();
  if (!api?.remove) return false;
  try {
    return await api.remove({ origins: granted });
  } catch {
    return false;
  }
}
